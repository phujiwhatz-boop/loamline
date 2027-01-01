// The look of the ground. Two materials share one shader: `hill` (terrain chunks) and `trail` (ribbon meshes, which carry
// wear, damp and braking data per vertex). Five PBR layers live in two texture arrays, so the whole mountain costs 4 samplers.
import * as THREE from 'three';
import { assetURL } from '../core/assets.js';
import { terrainMaterial } from '../render/materials.js';
import { WORLD_SIZE } from '../core/config.js';
import { MAP } from '../maps/current.js';

const TH = MAP.theme, f1 = v => (+v).toFixed(4), v3 = a => `vec3( ${a.map(f1).join(', ')} )`, TINT = TH.tint || [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]];
// the same boxes as clay() in data.js
function claySrc(b) { return `float wClay( vec2 p ) { float d = 1e9; ${b.map(([x, z, X, Z]) => `d = min( d, max( max( ${f1(x)} - p.x, p.x - ${f1(X)} ), max( ${f1(z)} - p.y, p.y - ${f1(Z)} ) ) );`).join(' ')} return 1.0 - smoothstep( -1.0, 4.0, d ); }\n`; }
const DEFS = `#define WDUG vec2( ${TH.snow ? '1.6, 4.5' : '3.0, 9.0'} )\n#define WSIZE ${f1(WORLD_SIZE)}\n#define WHIGH ${f1(TH.desert ? 9000 : TH.crag[0] + 10)}\n${TH.snow ? `#define SNOW vec2( ${f1(TH.snow[0])}, ${f1(TH.snow[1])} )\n` : ''}${TH.desert ? '#define DESERT\n' : ''}${TH.clay ? '#define CLAY\n' + claySrc(TH.clay) : ''}const vec3 wTint[5] = vec3[5]( ${TINT.map(v3).join(', ')} );\n`;

const LAYERS = ['loam', 'duff', 'grass', 'rock', 'gravel'], SIZE = 1024;

async function pixels(name) {
  const r = await fetch(assetURL('tex/' + name)); if (!r.ok) throw new Error(name);
  const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), c = document.createElement('canvas'); c.width = c.height = SIZE;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, SIZE, SIZE); bmp.close(); return g.getImageData(0, 0, SIZE, SIZE).data;
}
async function textureArray(suffix, srgb, fallback) {
  const data = new Uint8Array(SIZE * SIZE * 4 * LAYERS.length);
  for (let i = 0; i < LAYERS.length; i++) { // one at a time: five decoded 1k images at once is a needless memory spike
    try { data.set(await pixels(LAYERS[i] + suffix), i * SIZE * SIZE * 4); }
    catch (e) { console.warn('terrain texture missing:', e.message); for (let k = i * SIZE * SIZE * 4, n = k + SIZE * SIZE * 4; k < n; k += 4) data.set(fallback, k); }
  }
  const t = new THREE.DataArrayTexture(data, SIZE, SIZE, LAYERS.length); t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  t.onUpdate = () => { t.image.data = null; t.onUpdate = null; }; // GPU owns it now
  return t;
}

/** Coarse maps over the whole world. cover: rock, grass, wet, canopy. trailMask: how the trails read from across the valley. */
function buildMaps(world) {
  const N = 512, cover = new Uint8Array(N * N * 4), o = {}, S = WORLD_SIZE;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = (i + 0.5) / N * S - S / 2, z = (j + 0.5) / N * S - S / 2, k = (j * N + i) * 4; world.density(x, z, o); cover[k] = o.rk * 255; cover[k + 1] = Math.min(1, o.open) * 255; cover[k + 2] = o.wet * 255; cover[k + 3] = o.forest * 255; }
  const M = 2048, mask = new Uint8Array(M * M * 2), px = S / M;
  for (const t of world.trails) for (let i = 0; i < t.n; i++) { const R = t.half[i] + 1.4, u = (t.x[i] + S / 2) / px - 0.5, v = (t.z[i] + S / 2) / px - 0.5, r = Math.ceil(R / px + 1); for (let b = Math.round(v) - r; b <= Math.round(v) + r; b++) for (let a = Math.round(u) - r; a <= Math.round(u) + r; a++) { if (a < 0 || b < 0 || a >= M || b >= M) continue; const d = Math.hypot(a - u, b - v) * px, w = Math.max(0, Math.min(1, (R - d) / 1.8 + 0.1)) * 255, k = (b * M + a) * 2; if (w > mask[k]) mask[k] = w; } }
  for (const h of world.hubs) { const R = h.r * (h.name === 'village' ? 0.55 : 0.62), r = Math.ceil(R * 1.3 / px), u = (h.x + S / 2) / px, v = (h.z + S / 2) / px; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const k = (((v | 0) + b) * M + (u | 0) + a) * 2, d = Math.hypot(a, b) * px; mask[k + 1] = Math.max(mask[k + 1], 255 * Math.max(0, Math.min(1, (R * 1.15 - d) / (R * 0.4)))); } }
  const tex = (d, n, f) => { const t = new THREE.DataTexture(d, n, n, f, THREE.UnsignedByteType); t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t; };
  return { cover: tex(cover, N, THREE.RGBAFormat), mask: tex(mask, M, THREE.RGFormat) };
}

const VERT_PARS = `
attribute vec2 aMorph;
uniform vec3 wCam; varying vec3 wP; varying vec3 wN;
#ifdef RIBBON
attribute vec4 aT; attribute vec4 aU; varying vec4 vT; varying vec4 vU;
#else
attribute float aEdge; varying float vEdge;
#endif
`;
// Geomorph: odd vertices slide onto the next coarser grid before the chunk is swapped, so LOD changes never pop.
const VERT_MAIN = `
#ifdef RIBBON
  vT = aT; vU = aU;
#else
  vEdge = aEdge;
  { float md = distance( ( modelMatrix * vec4( transformed, 1.0 ) ).xz, wCam.xz ); transformed.y += aMorph.x * smoothstep( aMorph.y * 0.72, aMorph.y * 0.97, md ); }
#endif
  wP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz; wN = normal;
`;

const FRAG_PARS = `
precision highp sampler2DArray;
uniform sampler2DArray wC; uniform sampler2DArray wNm; uniform sampler2D wCover; uniform sampler2D wMask; uniform float wCut; uniform vec3 wCam; uniform float wLake;
varying vec3 wP; varying vec3 wN;
#ifdef RIBBON
varying vec4 vT; varying vec4 vU;
#else
varying float vEdge;
#endif
float wh( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1130 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float wn( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f ); return mix( mix( wh( i ), wh( i + vec2( 1, 0 ) ), f.x ), mix( wh( i + vec2( 0, 1 ) ), wh( i + vec2( 1, 1 ) ), f.x ), f.y ); }
const float wTile[5] = float[5]( 1.0 / 2.2, 1.0 / 3.0, 1.0 / 3.0, 1.0 / 6.0, 1.0 / 2.5 );
// One layer, de-tiled: a second copy, turned and rescaled, takes over in blobs. Returns albedo+rough and normal.xy+height.
void wLayer( int L, vec2 p, vec2 dx, vec2 dy, float m, out vec4 c, out vec4 n ) {
  float k = wTile[ L ], fl = float( L ); const mat2 Q = mat2( 0.7986, 0.6018, -0.6018, 0.7986 );
  vec2 a = p * k, b = Q * p * k * 0.83 + 0.37; float s = smoothstep( 0.42, 0.58, m );
  vec4 c0 = vec4( 0.0 ), c1 = c0, n0 = c0, n1 = c0;
  if ( s < 0.999 ) { c0 = textureGrad( wC, vec3( a, fl ), dx * k, dy * k ); n0 = textureGrad( wNm, vec3( a, fl ), dx * k, dy * k ); n0.xy = n0.xy * 2.0 - 1.0; }
  if ( s > 0.001 ) { vec2 ex = Q * dx * k * 0.83, ey = Q * dy * k * 0.83; c1 = textureGrad( wC, vec3( b, fl ), ex, ey ); n1 = textureGrad( wNm, vec3( b, fl ), ex, ey ); n1.xy = ( n1.xy * 2.0 - 1.0 ) * Q; }
  c = mix( c0, c1, s );
#ifdef DESERT
  if ( L == 1 || L == 2 ) c.rgb = mix( c.rgb, dot( c.rgb, vec3( 0.34, 0.46, 0.20 ) ) * ( L == 2 ? vec3( 1.50, 1.08, 0.66 ) : vec3( 1.62, 0.92, 0.56 ) ), 0.88 );      // sand and dead stalks, whatever the texture grew
#endif
  c.rgb *= wTint[ L ]; n = mix( n0, n1, s );
}
`;

const FRAG_MAIN = `
  float wDist = distance( wP.xz, wCam.xz );
#ifdef RIBBON
  if ( wDist > wCut ) discard;
#else
  if ( vEdge < -0.22 && wDist < wCut ) discard;      // the ribbon mesh takes over here
#endif
  vec3 wG = normalize( wN ); float wSl = wG.y; vec2 wUV = wP.xz / WSIZE + 0.5;
  vec4 wCv = texture2D( wCover, wUV ); vec2 wMk = texture2D( wMask, wUV ).rg;
  float wB1 = wn( wP.xz * 0.31 ), wB2 = wn( wP.xz * 0.043 + 7.0 ), wB3 = wn( wP.xz * 1.7 + 3.0 );
  { float bd = smoothstep( WSIZE * 0.5 - 108.0, WSIZE * 0.5 - 8.0, max( abs( wP.x ), abs( wP.z ) ) ); // beyond the map the cover map has nothing to say
#ifdef DESERT
    const float bf = 0.0;
#else
    const float bf = 0.9;
#endif
    float rk = clamp( smoothstep( 0.82, 0.66, wSl ) + smoothstep( WHIGH + 20.0, WHIGH + 250.0, wP.y + 160.0 * ( wB2 - 0.5 ) ), 0.0, 1.0 ); wCv = mix( wCv, vec4( rk, 0.15 * ( 1.0 - rk ), 0.0, bf * ( 1.0 - rk ) ), bd ); wMk *= 1.0 - bd; }
  // how much of each layer
  float w[5];
  float tr = 0.0, wear = 0.0, damp = wCv.b * 0.5, brake = 0.0, gard = 0.0, inT = 0.0, slabW = 0.0;
#ifdef RIBBON
  tr = smoothstep( 0.22, 0.72, vU.x + 0.42 * ( wB3 - 0.5 ) + 0.2 * ( wB1 - 0.5 ) ); wear = vT.z * tr; damp = vT.w; brake = vU.w; gard = min( vU.y, 1.0 ); slabW = smoothstep( 1.05, 1.5, vU.y + 0.35 * ( wB3 - 0.5 ) ) * tr; inT = tr;
#else
  tr = smoothstep( 0.25, 0.75, wMk.r + 0.25 * ( wB3 - 0.5 ) ) * smoothstep( wCut * 0.8, wCut, wDist ); wear = tr * 0.45;
#endif
#ifdef CLAY
  float clay = wClay( wP.xz + 4.0 * ( wB1 - 0.5 ) ); tr = max( tr, clay ); inT = max( inT, clay ); wear = max( wear, clay * ( 0.25 + 0.5 * wB2 ) );
#endif
  float steep = smoothstep( 0.80, 0.66, wSl + 0.12 * ( wB1 - 0.5 ) );
  // whatever was cut or piled up to build the trail is dirt, however steep: bare rock belongs to the mountain
#ifdef RIBBON
  float dug = 1.0;
#else
  float dug = 1.0 - smoothstep( WDUG.x, WDUG.y, vEdge );
#endif
  tr = max( tr, steep * dug * 0.92 ); inT = max( inT, steep * dug );
  float high = smoothstep( WHIGH, WHIGH + 90.0, wP.y + 60.0 * ( wB2 - 0.5 ) );
  float rockW = clamp( max( wCv.r * 1.15 + 0.5 * ( wB1 - 0.5 ), steep * 0.9 * step( inT, 0.5 ) ), 0.0, 1.0 );
  float grassW = clamp( wCv.g * 1.25 + 0.55 * ( wB2 - 0.5 ) + 0.35 * ( wB1 - 0.5 ), 0.0, 1.0 ) * ( 1.0 - 0.75 * high );
  float gravW = max( high * 0.85, smoothstep( 1.9, 0.35, wP.y - wLake ) );
  gravW = max( gravW, wMk.g * smoothstep( 0.2, 0.55, wB1 * 0.6 + wMk.g * 0.5 ) );
  float off = 1.0 - tr;
  w[3] = rockW * off; w[4] = gravW * ( 1.0 - rockW ) * off; w[2] = grassW * ( 1.0 - rockW ) * ( 1.0 - gravW ) * off; w[1] = max( 0.0, ( 1.0 - rockW ) * ( 1.0 - gravW ) * ( 1.0 - grassW ) ) * off;
  w[0] = tr * ( 1.0 - 0.55 * high ) * ( 1.0 - gard * smoothstep( 0.35, 0.6, wB3 ) ); w[3] += tr * gard * smoothstep( 0.35, 0.6, wB3 ); w[4] += tr * high * 0.5;
  w[0] *= 1.0 - slabW; w[3] = mix( w[3], 1.0, slabW ); wear *= 1.0 - 0.6 * slabW;
  // two strongest layers, decided by weight and then by height
  int A = 0, B = 1; if ( w[1] > w[0] ) { A = 1; B = 0; }
  for ( int i = 2; i < 5; i ++ ) { if ( w[i] > w[A] ) { B = A; A = i; } else if ( w[i] > w[B] ) B = i; }
  // steep faces are mapped from the side; a dithered choice of plane costs nothing extra and the temporal filter melts it
  vec3 ab = abs( wG ); float side = smoothstep( 0.72, 0.60, wSl + 0.10 * ( llN - 0.5 ) ) > llN ? 1.0 : 0.0; if ( inT > 0.5 && A == 0 ) side = smoothstep( 0.62, 0.52, wSl ) > llN ? 1.0 : 0.0;
  vec3 T = vec3( 1, 0, 0 ), Bt = vec3( 0, 0, - 1 ); vec2 wp = vec2( wP.x, - wP.z ), wdx = vec2( dFdx( wP.x ), - dFdx( wP.z ) ), wdy = vec2( dFdy( wP.x ), - dFdy( wP.z ) );
  if ( side > 0.5 ) { Bt = vec3( 0, 1, 0 ); if ( ab.x > ab.z ) { T = vec3( 0, 0, 1 ); wp = wP.zy; wdx = dFdx( wP ).zy; wdy = dFdy( wP ).zy; } else { wp = wP.xy; wdx = dFdx( wP ).xy; wdy = dFdy( wP ).xy; } }
  vec4 cA, nA, cB, nB; wLayer( A, wp, wdx, wdy, wB2 * 0.45 + wB1 * 0.55, cA, nA );
  float total = w[A] + w[B] + 1e-4, mixB = w[B] / total;
  if ( mixB > 0.02 ) { wLayer( B, wp, wdx, wdy, wB2 * 0.45 + wB1 * 0.55, cB, nB ); float ha = nA.z + ( 1.0 - mixB ) * 1.6, hb = nB.z + mixB * 1.6, m = max( ha, hb ) - 0.28; ha = max( ha - m, 0.0 ); hb = max( hb - m, 0.0 ); mixB = hb / ( ha + hb + 1e-4 ); cA = mix( cA, cB, mixB ); nA = mix( nA, nB, mixB ); }
  vec3 alb = cA.rgb; float rgh = cA.a, hgt = nA.z; vec2 nxy = nA.xy; float nk = 1.0;
  if ( rgh < 0.05 || rgh > 0.995 ) rgh = 0.9;
  alb *= 0.80 + 0.40 * wB2; alb *= 0.90 + 0.20 * wn( wP.xz * 0.009 );                 // patches of light and dark at walking and hillside scale
#ifdef DESERT
  { float band = wn( vec2( wP.y * 0.33 + 1.6 * wB2, 4.0 ) ); float cl = clamp( w[3] + steep, 0.0, 1.0 ); alb *= mix( vec3( 1.0 ), mix( vec3( 0.74, 0.66, 0.62 ), vec3( 1.28, 1.16, 1.02 ), band ), cl * 0.85 ); }      // bedded sandstone
#else
  alb *= mix( vec3( 1.0 ), vec3( 0.72, 0.70, 0.62 ), tr * ( 1.0 - 0.7 * high ) * ( 1.0 - gard * 0.7 ) );          // tacky chocolate loam, not red clay
#endif
  float cav = smoothstep( 0.05, 0.55, hgt );
#ifdef RIBBON
  {
    // what tyres do: pack, darken and polish one line, and leave shallow grooves along it
    float s = vT.y, d = vT.x, near = smoothstep( 40.0, 12.0, wDist );
    float gr = sin( d * 23.0 + 2.2 * wn( vec2( s * 0.22, 3.0 ) ) * 3.0 + sin( s * 0.37 ) ) * 0.5 + 0.5; gr = smoothstep( 0.55, 0.95, gr ) * ( 0.35 + 0.65 * wn( vec2( d * 3.0, s * 0.35 ) ) );
    float pk = wear * ( 1.0 - gard );
    alb = mix( alb, alb * vec3( 0.66, 0.62, 0.60 ), pk * 0.85 ); nk *= 1.0 - 0.45 * pk; rgh = mix( rgh, rgh * 0.80, pk );
    alb *= 1.0 - 0.26 * gr * pk * near; 
    float knob = sin( s * 62.8 ) * sin( d * 110.0 + 1.7 * floor( fract( s * 5.0 ) * 2.0 ) ); alb *= 1.0 - 0.10 * smoothstep( 0.2, 0.8, knob ) * gr * pk * smoothstep( 14.0, 4.0, wDist );
    // braking bumps: soft corrugation just ahead of corners
    float bb = sin( s * 8.4 + 0.9 * sin( d * 1.3 ) ); alb *= 1.0 - 0.16 * brake * smoothstep( 0.0, 1.0, - bb ); llAmb *= 1.0 - 0.25 * brake * smoothstep( 0.0, 1.0, - bb );
    // loose, dry marbles pushed to the outside of the line
    float loose = tr * ( 1.0 - wear ) * smoothstep( 0.45, 0.8, wB3 ); alb = mix( alb, alb * 1.28 + 0.008, loose * 0.5 );
  }
#endif
  damp = clamp( damp * ( 0.65 + 0.7 * wB2 ) + 0.25 * smoothstep( 1.6, 0.0, wP.y - wLake ), 0.0, 1.0 ) * ( 1.0 - high );
#ifdef SNOW
  { float sn = smoothstep( SNOW.x, SNOW.y, wP.y + 90.0 * ( wB2 - 0.5 ) + 30.0 * ( wB1 - 0.5 ) ) * smoothstep( 0.62, 0.82, wSl ) * ( 1.0 - 0.94 * max( tr, smoothstep( 1.2, 0.0, 1.0 - tr ) * 0.0 ) ); sn = clamp( sn * 1.35 - 0.35 * hgt * ( 1.0 - sn ), 0.0, 1.0 );
    alb = mix( alb, vec3( 0.80, 0.84, 0.90 ), sn ); rgh = mix( rgh, 0.62, sn ); nk *= 1.0 - 0.75 * sn; cav = mix( cav, 1.0, sn ); }
#endif
  llWetL = max( llWetL, damp * mix( 0.55, 0.85, 1.0 - cav ) * 0.62 );
  // under the canopy: needle-dark and short of sky; from afar the slope reads as forest
  float can = wCv.a * off; llAmb *= mix( 1.0, 0.62, can ); llAmb *= mix( 0.55, 1.0, cav );
  float farF = can * smoothstep( 500.0, 1300.0, wDist ); alb = mix( alb, vec3( 0.022, 0.036, 0.019 ) * ( 0.7 + 0.6 * wB1 ), farF * 0.85 ); rgh = mix( rgh, 0.95, farF );
  nk *= mix( 1.0, 0.35, smoothstep( 40.0, 260.0, wDist ) );
  diffuseColor.rgb = alb;
  vec3 wNrm = normalize( wG + ( T * nxy.x + Bt * nxy.y ) * nk );
`;

export async function createTerrainLook(world) {
  const maps = buildMaps(world), [C, N] = await Promise.all([textureArray('_c.webp', true, [92, 66, 46, 230]), textureArray('_n.webp', false, [128, 128, 128, 255])]);
  const uniforms = { wC: { value: C }, wNm: { value: N }, wCover: { value: maps.cover }, wMask: { value: maps.mask }, wCut: { value: 0 }, wCam: { value: new THREE.Vector3() }, wLake: { value: world.LAKE_Y } };
  const make = ribbon => {
    const m = terrainMaterial({ color: 0xffffff }); if (ribbon) m.defines = { ...m.defines, RIBBON: '' }; m.name = ribbon ? 'trail' : 'hill';
    m.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_PARS).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + DEFS + FRAG_PARS).replace('#include <map_fragment>', FRAG_MAIN)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp( rgh, 0.30, 1.0 );')
        .replace('#include <normal_fragment_maps>', 'normal = normalize( ( viewMatrix * vec4( wNrm, 0.0 ) ).xyz );');
    };
    m.customProgramCacheKey = () => 'terrain' + (ribbon ? 1 : 0);
    return m;
  };
  return { uniforms, hill: make(false), trail: make(true) };
}
