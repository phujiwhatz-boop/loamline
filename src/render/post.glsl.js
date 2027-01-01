// Fragment sources of the post pipeline, in the order they run. See renderer.js for wiring.
import { GLSL_FOG, GLSL_NOISE, GLSL_SHADOW } from './shared.js';

const VIEW = `
uniform sampler2D tDepth; uniform vec4 proj;      // 1/P00, 1/P11, near, far
float linZ(float d) { return proj.z * proj.w / max(proj.w - d * (proj.w - proj.z), 1e-6); }
vec3 viewPos(vec2 p, float z) { return vec3((p * 2.0 - 1.0) * proj.xy * z, -z); }
// Half-res pixels sit on full-res texel corners, where nearest sampling is a coin toss: always read the lower-left texel of the 2x2.
vec2 fullUV(vec2 halfPix) { return (floor(halfPix) * 2.0 + 0.5) / vec2(textureSize(tDepth, 0)); }
`;

/** Camera motion for every pixel, from depth. rg = uv motion since last frame, b = view depth, a = 1 on objects drawn later by the per-object pass. */
export const VELOCITY = `${VIEW}
uniform mat4 reproj;                              // previous clip <- current clip, both without jitter
void main() { float d = textureLod(tDepth, uv, 0.0).r; vec4 q = reproj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec2 v = q.w > 0.0 ? uv - (q.xy / q.w * 0.5 + 0.5) : vec2(0.0); o = vec4(clamp(v, -1.0, 1.0), min(linZ(d), 60000.0), 0.0); }`;

/** Horizon-based ambient visibility (GTAO), half resolution. */
export const GTAO = `${VIEW}${GLSL_NOISE}
uniform vec2 px; uniform float frame; uniform vec2 aoP;   // full-res pixel size; radius (m), pixels per metre at 1 m
vec3 vp(vec2 p) { return viewPos(p, linZ(textureLod(tDepth, p, 0.0).r)); }
void main() {
  vec2 uv = fullUV(gl_FragCoord.xy); float d0 = textureLod(tDepth, uv, 0.0).r, z = linZ(d0); if (z > 260.0) { o = vec4(1.0, z, 0.0, 1.0); return; }
  vec3 P = viewPos(uv, z), r = vp(uv + vec2(px.x, 0.0)), l = vp(uv - vec2(px.x, 0.0)), t = vp(uv + vec2(0.0, px.y)), b = vp(uv - vec2(0.0, px.y));
  vec3 dx = abs(r.z - P.z) < abs(P.z - l.z) ? r - P : P - l, dy = abs(t.z - P.z) < abs(P.z - b.z) ? t - P : P - b;
  vec3 N = normalize(cross(dx, dy)), V = normalize(-P); P += N * z * 0.0012;
  float n1 = llIGN(gl_FragCoord.xy + 5.588 * frame), n2 = fract(n1 * 7.31 + 0.37 + frame * 0.6180340);
  float R = clamp(aoP.x * aoP.y / z, 5.0, 90.0), vis = 0.0; float rad = R * z / aoP.y;
  for (int s = 0; s < 2; s++) {
    float phi = (float(s) + n1) * 1.5707963; vec2 dir = vec2(cos(phi), sin(phi));
    vec3 D = vec3(dir, 0.0), oD = D - V * dot(D, V), ax = cross(D, V), pN = N - ax * (dot(N, ax) / max(dot(ax, ax), 1e-5));
    float ln = length(pN), cn = clamp(dot(pN, V) / max(ln, 1e-4), -1.0, 1.0), n = sign(dot(oD, pN)) * acos(cn), sn = sin(n), h[2]; h[0] = cos(n + 1.5707963); h[1] = cos(n - 1.5707963);
    float hp = cos(n + 1.5707963), hm = cos(n - 1.5707963);
    for (int k = 0; k < 4; k++) {
      float u = (float(k) + n2) / 4.0; vec2 off = dir * px * max(R * u * u, 1.0 + float(k));
      vec3 a = vp(uv + off) - P, c = vp(uv - off) - P; float la = length(a), lc = length(c);
      hp = max(hp, mix(hp, dot(a, V) / max(la, 1e-4), clamp(1.6 - la * 1.6 / rad, 0.0, 1.0)));
      hm = max(hm, mix(hm, dot(c, V) / max(lc, 1e-4), clamp(1.6 - lc * 1.6 / rad, 0.0, 1.0)));
    }
    float h1 = n + min(acos(clamp(hp, -1.0, 1.0)) - n, 1.5707963), h0 = n + max(-acos(clamp(hm, -1.0, 1.0)) - n, -1.5707963);
    vis += ln * 0.25 * ((-cos(2.0 * h0 - n) + cn + 2.0 * h0 * sn) + (-cos(2.0 * h1 - n) + cn + 2.0 * h1 * sn));
  }
  vis = clamp(vis * 0.5, 0.0, 1.0); o = vec4(mix(vis, 1.0, smoothstep(160.0, 260.0, z)), z, 0.0, 1.0);
}`.replace(', h[2]; h[0] = cos(n + 1.5707963); h[1] = cos(n - 1.5707963);', ';');

/** Depth-aware 4x4 box for AO (x = value, y = depth). */
export const AO_BLUR = `
uniform sampler2D t0; uniform vec2 px;
void main() { vec4 c = textureLod(t0, uv, 0.0); float s = 0.0, w = 0.0;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) { vec4 q = textureLod(t0, uv + (vec2(x, y) + 0.5) * px, 0.0); float k = max(0.0, 1.0 - abs(q.y - c.y) / (0.04 * c.y + 0.05)) + 1e-4; s += q.x * k; w += k; }
  o = vec4(s / w, c.y, 0.0, 1.0); }`;

/** Sun shafts: march the view ray through the shadow cascades. rgb = light gathered, a = transmittance. Depth packed separately by re-reading. */
export const VOLUME = `${VIEW}${GLSL_NOISE}${GLSL_FOG}${GLSL_SHADOW}
uniform mat4 camW; uniform vec3 camP; uniform vec3 llSunCol; uniform float frame; uniform float time; uniform vec4 volP;  // steps, reach, density, -
void main() {
  vec2 uv = fullUV(gl_FragCoord.xy); float z = linZ(textureLod(tDepth, uv, 0.0).r); vec3 vp = viewPos(uv, 1.0), rd = mat3(camW) * vp; float k = length(rd); rd /= k;
  float L = min(z * k, volP.y), n = llIGN(gl_FragCoord.xy + 5.588 * frame), mu = dot(rd, llSunDir);
  float ph = mix(llHG(mu, 0.72), 0.0796, 0.22); vec3 amb = llHazeCool * 0.20;
  vec3 S = vec3(0.0); float T = 1.0, prev = 0.0; int N = int(volP.x);
  for (int i = 0; i < 40; i++) {
    if (i >= N) break;
    float a = (float(i) + n) / volP.x, t = L * a * (0.35 + 0.65 * a), e = (float(i) + 1.0) / volP.x, t1 = L * e * (0.35 + 0.65 * e), dt = t1 - prev; prev = t1;
    vec3 p = camP + rd * t;
    float m = llNoise3(p * 0.075 + vec3(time * 0.10, -time * 0.02, time * 0.06)) * 0.65 + llNoise3(p * 0.29 - time * 0.05) * 0.35;
    float ds = volP.z * (0.25 + 1.5 * m * m * 1.6) * exp(-0.0012 * max(p.y, 0.0)) * (1.0 - smoothstep(0.55, 1.0, t / volP.y));
    float s = llShadow1(p, n); vec3 li = llSunCol * s * ph + amb;
    float a1 = exp(-ds * dt); S += T * (1.0 - a1) * li; T *= a1;
  }
  o = vec4(S, T);
}`;
export const VOL_BLUR = `${VIEW}
uniform sampler2D t0; uniform vec2 dir;
void main() { float z = linZ(textureLod(tDepth, fullUV(gl_FragCoord.xy), 0.0).r), w = 0.0; vec4 s = vec4(0.0);
  for (int i = -3; i <= 3; i++) { vec2 p = uv + dir * float(i); float q = linZ(textureLod(tDepth, fullUV(gl_FragCoord.xy + step(1e-9, dir) * float(i)), 0.0).r), k = exp(-float(i * i) * 0.16) * max(0.0, 1.0 - abs(q - z) / (0.12 * z + 0.4)) + 1e-5; s += textureLod(t0, p, 0.0) * k; w += k; }
  o = s / w; }`;

/** Ambient occlusion on the ambient share of light, aerial perspective, sun shafts. */
export const COMPOSITE = `${VIEW}${GLSL_FOG}
uniform sampler2D tCol; uniform sampler2D tAO; uniform sampler2D tVol; uniform vec4 on; uniform vec4 lo; uniform mat4 camW; uniform vec3 camP; uniform int dbg;  // on: ao, vol, fog ; lo: half-res size, px
vec4 upsample(sampler2D t, float z) {               // depth-aware: a half-res texel only counts if it lies on the same surface
  vec2 p = uv * lo.xy - 0.5, f = fract(p), b = (floor(p) + 0.5) * lo.zw; vec4 s = vec4(0.0); float w = 0.0;
  for (int i = 0; i < 4; i++) { vec2 g = vec2(i & 1, i >> 1), q = b + g * lo.zw; float zq = linZ(textureLod(tDepth, fullUV(q * lo.xy), 0.0).r), bl = mix(1.0 - f.x, f.x, g.x) * mix(1.0 - f.y, f.y, g.y);
    float k = (bl + 0.02) / (0.02 + abs(zq - z) / z * 12.0); s += textureLod(t, q, 0.0) * k; w += k; }
  return s / w; }
void main() {
  vec4 c = textureLod(tCol, uv, 0.0); float d = textureLod(tDepth, uv, 0.0).r, z = linZ(d); vec3 col = c.rgb;
  float ao = 1.0; if (on.x > 0.0 && d < 1.0) { ao = upsample(tAO, z).r; ao = pow(max(ao, 0.0), on.x); }
  vec3 al = clamp(col / 3.0, 0.0, 0.5); vec3 mb = max(vec3(ao), ((ao * (2.0404 * al - 0.3324) + (-4.7951 * al + 0.6417)) * ao + (2.7552 * al + 0.6903)) * ao);  // coloured bounce in crevices
  col *= mix(mb, vec3(1.0), clamp(c.a * 0.85, 0.0, 1.0));
  vec3 rd = mat3(camW) * viewPos(uv, 1.0); float k = length(rd); rd /= k;
  if (on.z > 0.0 && d < 1.0) col = mix(col, llApplyFog(col, camP, rd, z * k), on.z);
  vec4 v = vec4(0.0, 0.0, 0.0, 1.0); if (on.y > 0.0) { v = upsample(tVol, z); v = mix(vec4(0.0, 0.0, 0.0, 1.0), v, on.y); col = col * v.a + v.rgb; }
  if (dbg == 1) col = vec3(ao); if (dbg == 2) col = v.rgb; if (dbg == 3) col = vec3(z / (z + 20.0));
  o = vec4(max(col, 0.0), 1.0);
}`;

const YC = `
vec3 toY(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 toR(vec3 c) { float t = c.x - c.z; return vec3(t + c.y, c.x + c.z, t - c.y); }
vec3 tm(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 itm(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }`;

/** Temporal AA that also upsamples: input at internal resolution, history at output resolution. */
export const TAA = `${YC}
uniform sampler2D tCol; uniform sampler2D tHist; uniform sampler2D tVel; uniform vec4 inS; uniform vec4 outS; uniform vec2 jit; uniform float reset;  // size, 1/size ; jitter in uv
vec3 hist(vec2 p) {                                // 5-tap Catmull-Rom keeps history crisp
  vec2 q = p * outS.xy, c = floor(q - 0.5) + 0.5, f = q - c, f2 = f * f, f3 = f2 * f;
  vec2 w0 = -0.5 * f3 + f2 - 0.5 * f, w1 = 1.5 * f3 - 2.5 * f2 + 1.0, w2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f, w3 = 0.5 * f3 - 0.5 * f2, w12 = w1 + w2;
  vec2 t0 = (c - 1.0) * outS.zw, t3 = (c + 2.0) * outS.zw, t12 = (c + w2 / w12) * outS.zw;
  vec4 s = vec4(textureLod(tHist, vec2(t12.x, t0.y), 0.0).rgb, 1.0) * (w12.x * w0.y) + vec4(textureLod(tHist, vec2(t0.x, t12.y), 0.0).rgb, 1.0) * (w0.x * w12.y)
    + vec4(textureLod(tHist, t12, 0.0).rgb, 1.0) * (w12.x * w12.y) + vec4(textureLod(tHist, vec2(t3.x, t12.y), 0.0).rgb, 1.0) * (w3.x * w12.y) + vec4(textureLod(tHist, vec2(t12.x, t3.y), 0.0).rgb, 1.0) * (w12.x * w3.y);
  return max(s.rgb / s.a, 0.0); }
void main() {
  vec2 p = uv * inS.xy, c = floor(p) + 0.5; vec3 m1 = vec3(0.0), m2 = vec3(0.0), cur = vec3(0.0), mn = vec3(1e9), mx = vec3(-1e9); float w = 0.0, zb = 1e9, near = 0.0, react = 1.0; vec2 vel = vec2(0.0);
  vec2 off = c - p - jit * inS.xy;                 // where this frame's sample really sat, relative to the output pixel
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec4 s0 = textureLod(tCol, (c + g) * inS.zw, 0.0); vec3 s = toY(tm(s0.rgb)); vec2 d = off + g; float k = exp(-dot(d, d) * 2.4);
    cur += s * k; w += k; m1 += s; m2 += s * s; mn = min(mn, s); mx = max(mx, s); near = max(near, k);
    if (abs(x) + abs(y) < 2) react = min(react, s0.a);
    vec3 v = textureLod(tVel, (c + g) * inS.zw, 0.0).rgb; if (v.z < zb) { zb = v.z; vel = v.xy; }
  }
  cur /= w; m1 /= 9.0; vec3 sd = sqrt(max(m2 / 9.0 - m1 * m1, 0.0)); vec2 pp = uv - vel;
  float mv = length(vel * outS.xy);
  if (reset > 0.5 || any(lessThan(pp, vec2(0.0))) || any(greaterThan(pp, vec2(1.0)))) { o = vec4(max(itm(toR(cur)), 0.0), 1.0); return; }
  float gam = mix(1.35, 0.9, clamp(mv * 0.05, 0.0, 1.0)); vec3 lo = max(m1 - sd * gam, mn), hi = min(m1 + sd * gam, mx);
  vec3 h = toY(tm(hist(pp))), ce = (lo + hi) * 0.5, ex = (hi - lo) * 0.5 + 1e-4, dl = h - ce, u = abs(dl / ex); float mm = max(u.x, max(u.y, u.z)); if (mm > 1.0) h = ce + dl / mm;
  float a = clamp(mix(0.055, 0.10, clamp(mv * 0.1, 0.0, 1.0)) * (0.35 + 0.65 * near) + (1.0 - react) * 0.45, 0.02, 1.0);
  o = vec4(max(itm(toR(mix(h, cur, a))), 0.0), 1.0);
}`;
export const UPSCALE = `uniform sampler2D tCol; void main() { o = vec4(textureLod(tCol, uv, 0.0).rgb, 1.0); }`;

/** Per-object motion blur: fastest motion per tile, spread one tile outward, then a depth-aware gather along it. */
export const TILE = `
uniform sampler2D tVel; uniform vec2 px; uniform float tile; uniform vec2 aspect;
void main() { vec2 m = vec2(0.0), b = floor(gl_FragCoord.xy) * tile; float l = 0.0;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) { vec2 v = textureLod(tVel, (b + (vec2(x, y) + 0.5) * tile / 8.0) * px, 0.0).xy, q = v * aspect; float d = dot(q, q); if (d > l) { l = d; m = v; } }
  o = vec4(m, 0.0, 1.0); }`;
export const TILE_NEIGH = `
uniform sampler2D t0; uniform vec2 px; uniform vec2 aspect;
void main() { vec2 m = vec2(0.0); float l = -1.0; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 v = textureLod(t0, uv + vec2(x, y) * px, 0.0).xy, q = v * aspect; float d = dot(q, q); if (d > l) { l = d; m = v; } } o = vec4(m, 0.0, 1.0); }`;
export const MBLUR = `${GLSL_NOISE}
uniform sampler2D tCol; uniform sampler2D tVel; uniform sampler2D tTile; uniform vec4 outS; uniform vec4 mb; uniform float frame; uniform vec2 radial;  // mb: shutter, max px, taps, - ; radial: strength, -
vec2 lim(vec2 v) { v *= mb.x; vec2 q = v * outS.xy; float l = length(q); return l > mb.y ? v * mb.y / l : v; }
void main() {
  vec4 vc = textureLod(tVel, uv, 0.0); vec2 cx = uv - 0.5; float edge = dot(cx, cx); vec2 rad = cx * radial.x * edge * (1.0 - vc.a);
  float n = llIGN(gl_FragCoord.xy + 3.1 * frame) - 0.5; vec2 tj = vec2(n, fract(n * 13.7 + 0.5) - 0.5) * 0.5;   // hides tile borders
  vec2 vt = lim(textureLod(tTile, uv + tj * outS.zw * 20.0, 0.0).xy) + rad, own = lim(vc.xy) + rad; float lt = length(vt * outS.xy), lo = length(own * outS.xy);
  vec3 c0 = textureLod(tCol, uv, 0.0).rgb; if (max(lt, lo) < 0.75) { o = vec4(c0, 1.0); return; }
  int N = int(mb.z); float w = 1.0 / (1.0 + max(lo, 0.5) * 0.35), W = w; vec3 S = c0 * w;
  for (int i = 0; i < 24; i++) {
    if (i >= N) break;
    float t = (float(i) + 0.5 + n) / mb.z * 2.0 - 1.0; vec2 dv = (i & 1) == 0 ? vt : own; vec2 p = uv + dv * t * 0.5; float dist = abs(t) * 0.5 * length(dv * outS.xy);
    vec4 vs = textureLod(tVel, p, 0.0); float ls = length((lim(vs.xy) + rad) * outS.xy) * 0.5, sc = 0.03 * min(vs.z, vc.z) + 0.04;
    float fg = clamp(1.0 - (vs.z - vc.z) / sc, 0.0, 1.0), bg = clamp(1.0 - (vc.z - vs.z) / sc, 0.0, 1.0);   // sample in front of / behind this pixel
    // in front: counts if ITS motion reaches here. behind: counts if OUR motion uncovers it. both: counts if both move alike.
    float k = fg * clamp(1.0 + ls - dist, 0.0, 1.0) + bg * clamp(1.0 + lo * 0.5 - dist, 0.0, 1.0) * step(0.75, lo) + 0.5 * clamp(1.0 + min(ls, lo * 0.5) - dist, 0.0, 1.0);
    // a sharp moving object must not be sampled into the streaking background behind it, nor the other way round
    k *= vs.a > vc.a + 0.5 && ls < dist ? 0.0 : 1.0; S += textureLod(tCol, clamp(p, outS.zw, 1.0 - outS.zw), 0.0).rgb * k; W += k;
  }
  o = vec4(S / W, 1.0);
}`;

export const BLOOM_DOWN = `
uniform sampler2D t0; uniform vec2 px; uniform float first;
vec3 s(vec2 q) { return textureLod(t0, uv + q * px, 0.0).rgb; } float kw(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * first); }
void main() { vec3 a = s(vec2(-1.0, 1.0)), b = s(vec2(1.0, 1.0)), c = s(vec2(-1.0, -1.0)), d = s(vec2(1.0, -1.0)), e = s(vec2(0.0)), f = s(vec2(-2.0, 0.0)), g = s(vec2(2.0, 0.0)), h = s(vec2(0.0, 2.0)), i = s(vec2(0.0, -2.0));
  float wa = kw(a), wb = kw(b), wc = kw(c), wd = kw(d), we = kw(e), w2 = kw(f + g + h + i) * 0.25;
  o = vec4((a * wa + b * wb + c * wc + d * wd + e * we + (f + g + h + i) * w2) / (wa + wb + wc + wd + we + 4.0 * w2), 1.0); }`;
export const BLOOM_UP = `
uniform sampler2D t0; uniform vec2 px; uniform float k;
void main() { vec3 c = textureLod(t0, uv, 0.0).rgb * 4.0; for (int i = 0; i < 4; i++) { vec2 a = vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0); c += textureLod(t0, uv + a * px, 0.0).rgb + textureLod(t0, uv + vec2(i < 2 ? a.x : 0.0, i < 2 ? 0.0 : a.y) * px * 1.4, 0.0).rgb * 2.0; } o = vec4(c / 16.0 * k, 1.0); }`;

/** Eye adaptation toward the log-average of the centre-weighted picture. Gentle: shade opens up about one stop at most. */
export const EXPOSE = `
uniform sampler2D t0; uniform sampler2D tPrev; uniform float rate;
void main() { float s = 0.0, w = 0.0; for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++) { vec2 p = (vec2(x, y) + 0.5) / vec2(12.0, 8.0), c = p - vec2(0.5, 0.42); float k = exp(-dot(c, c) * 5.0) * (p.y > 0.62 ? 0.35 : 1.0), l = dot(textureLod(t0, p, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722)); s += log(clamp(l, 0.008, 1.1)) * k; w += k; }
  float a = exp(s / w), p = textureLod(tPrev, vec2(0.5), 0.0).r; o = vec4(p > 0.0 ? mix(p, a, rate) : a, 0.0, 0.0, 1.0); }`;

/** Lens, exposure, grade in ACEScct, ACES filmic (RRT + ODT fit), display encoding. */
export const FINAL = `${GLSL_NOISE}
uniform sampler2D tCol; uniform sampler2D tBloom; uniform sampler2D tExp; uniform vec4 outS; uniform vec4 lens; uniform vec4 ex; uniform vec4 gr; uniform vec3 lift; uniform vec3 gam; uniform vec3 gain; uniform float time; uniform int mode;
// lens: sharpen, chroma, vignette, grain ; ex: exposure, auto 0..1, key, bloom ; gr: saturation, contrast, aces on, -
const mat3 TO_AP1 = mat3(0.613097, 0.070194, 0.020616, 0.339523, 0.916354, 0.109570, 0.047379, 0.013452, 0.869815);
const mat3 FROM_AP1 = mat3(1.704859, -0.130078, -0.023964, -0.621715, 1.140734, -0.128975, -0.083299, -0.010560, 1.153013);
const mat3 ACES_IN = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const mat3 ACES_OUT = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
vec3 cct(vec3 x) { return mix(10.5402377 * x + 0.0729055, (log2(max(x, 1e-6)) + 9.72) / 17.52, step(0.0078125, x)); }
vec3 icct(vec3 x) { return mix((x - 0.0729055) / 10.5402377, exp2(x * 17.52 - 9.72), step(0.155251, x)); }
vec3 aces(vec3 c) { c = ACES_IN * c; c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081); return clamp(ACES_OUT * c, 0.0, 1.0); }
vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 T(vec2 p) { return textureLod(tCol, p, 0.0).rgb; } vec3 sq(vec3 c) { return c / (1.0 + c); }
void main() {
  vec2 cx = uv - 0.5; float r2 = dot(cx * vec2(1.0, 0.8), cx * vec2(1.0, 0.8)); vec3 c = T(uv);
  if (mode > 0) { o = vec4(mode == 2 ? clamp(c, 0.0, 1.0) : srgb(clamp(c * (mode == 3 ? 1.0 : 0.5), 0.0, 1.0)), 1.0); return; }
  if (lens.y > 0.0) { vec2 ca = cx * r2 * lens.y; c.r = T(uv - ca).r; c.b = T(uv + ca).b; }
  if (lens.x > 0.0) { vec3 a = T(uv + vec2(outS.z, 0.0)), b = T(uv - vec2(outS.z, 0.0)), d = T(uv + vec2(0.0, outS.w)), e = T(uv - vec2(0.0, outS.w)); vec3 q = sq(c), mn = min(q, min(min(sq(a), sq(b)), min(sq(d), sq(e)))), mx = max(q, max(max(sq(a), sq(b)), max(sq(d), sq(e))));
    vec3 s = clamp(q + (q * 4.0 - sq(a) - sq(b) - sq(d) - sq(e)) * lens.x * 0.25, mix(mn, q, 0.35), mix(mx, q, 0.35)); s = min(s, 0.985); c = s / (1.0 - s); }
  c = mix(c, textureLod(tBloom, uv, 0.0).rgb, ex.w);
  float avg = max(textureLod(tExp, vec2(0.5), 0.0).r, 1e-3), auto_ = clamp(pow(ex.z / avg, 0.55), 0.75, 2.3); c *= ex.x * mix(1.0, auto_, ex.y);
  c *= 1.0 - lens.z * smoothstep(0.10, 0.62, r2);
  if (gr.z > 0.5) {
    vec3 g = cct(max(TO_AP1 * c, 0.0)); g = (g - 0.4135884) * gr.y + 0.4135884;
    g = pow(max(g * gain + lift * (1.0 - g), 0.0), 1.0 / gam); g = mix(vec3(dot(g, vec3(0.2722, 0.6741, 0.0537))), g, gr.x);
    c = aces(max(FROM_AP1 * icct(g), 0.0) / 0.6 * 0.78);
  } else c = clamp(c, 0.0, 1.0);
  c = srgb(c); float l = dot(c, vec3(0.33)); float n = llIGN(gl_FragCoord.xy + fract(time * 7.13) * 117.0) + llIGN(gl_FragCoord.yx * 1.31 + fract(time * 3.7) * 61.0) - 1.0;
  o = vec4(c + n * (lens.w * (1.0 - l * 0.6) + 0.5 / 255.0), 1.0);
}`;
