/*
 * LOAMLINE materials. How any module's material joins the renderer:
 *
 *   import { patchStandard } from '../render/materials.js';
 *   const mat = patchStandard(new THREE.MeshStandardMaterial({...}), { sss, wetness, mud, ... });
 *
 * - Works on MeshStandard / MeshPhysical / MeshLambert. Adds cascaded sun shadows (always received), spec AA, and optional features.
 *   May be called before createRenderer(): shared uniforms are module singletons.
 * - Your own `mat.onBeforeCompile = fn` and `mat.customProgramCacheKey = fn` may be set BEFORE OR AFTER patching: both are intercepted
 *   and chained (yours runs first and still sees the untouched `#include <...>` lines). Closures that build different GLSL need a cache key.
 * - Added texture units: 1 (shadow atlas). The environment map is 1 more (three's own). Never put a sampler named llSM in your code.
 * - Variables your injected fragment code may set before lighting: `llAmb` (float, scales ambient: canopy/cavity occlusion),
 *   `llWetL` (float 0..1, extra local wetness), `llSunVis` (float, multiplies sun).
 *   World position of the fragment is `llWP` (vec3), available from the start of main().
 * - Vertex displacement needs a matching `mesh.customDepthMaterial`. foliageMaterial() makes one: use `foliageMesh(mesh)` or let the
 *   renderer assign it (it scans the scene for new meshes and also patches any material that was forgotten).
 * - Shadow casters: set mesh.castShadow. Layer 1 meshes (grass, ferns) only cast into the nearest cascade.
 *   In `mesh.onBeforeShadow(r, obj, cam, shadowCam)` `shadowCam.userData.cascade` is 0..2, for picking a LOD.
 * - Per-material live values: `mat.llUniforms.llWet.value`, `.llMud.value.x`, `.llSSSp.value` ...
 * - Opaque materials write "share of direct light" in alpha, so ambient occlusion darkens ambient light only.
 */
import * as THREE from 'three';
import { LL, GLSL_NOISE, GLSL_FOG, GLSL_SHADOW } from './shared.js';
export { LL } from './shared.js';

const col = c => c instanceof THREE.Color ? c.clone() : Array.isArray(c) ? new THREE.Color(c[0], c[1], c[2]) : new THREE.Color(c);

const FRAG_PARS = `
uniform float llFrame; uniform float llDbg; uniform float llSSSk; uniform vec3 llFill; uniform float llWet; uniform vec4 llMud; uniform vec3 llMudCol; uniform vec3 llSSS; uniform vec4 llSSSp;
#if defined(LL_MUD)
varying vec3 vLLP;
#endif
${GLSL_NOISE}${GLSL_FOG}${GLSL_SHADOW}
`;

const FRAG_MAIN = `
  float llAmb = 1.0, llWetL = 0.0, llSunVis = 1.0, llLit = 0.0; vec3 llTrans = vec3( 0.0 );
  vec3 llWP = cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;
  float llN = llIGN( gl_FragCoord.xy + 5.588238 * llFrame );
`;

// Mud and water act on albedo + roughness before the BRDF is set up.
const FRAG_SURFACE = `
#if defined(LL_MUD)
  {
    float mn = llNoise3( vLLP * 9.0 ) * 0.55 + llNoise3( vLLP * 31.0 ) * 0.3 + llNoise3( vLLP * 95.0 ) * 0.15;
    float lowBias = llMud.y > 0.0 ? clamp( 1.0 - ( vLLP.y - llMud.z ) / llMud.y, 0.0, 1.0 ) : 0.6;
    float m = llMud.x > 0.001 ? smoothstep( 0.0, 0.10, mn - ( 1.0 - llMud.x * ( 0.35 + 0.65 * lowBias ) ) * 0.92 ) : 0.0;
    float speck = llMud.x > 0.001 ? smoothstep( 0.02, 0.05, llNoise3( vLLP * 60.0 + 7.0 ) - 1.0 + 0.24 * llMud.x ) : 0.0;
    m = max( m, speck * 0.9 );
    diffuseColor.rgb = mix( diffuseColor.rgb, llMudCol * ( 0.7 + 0.6 * mn ), m );
    #ifdef STANDARD
    roughnessFactor = mix( roughnessFactor, 0.88 - 0.35 * llWet, m ); metalnessFactor *= 1.0 - m;
    #endif
  }
#endif
#ifdef STANDARD
  { float w = clamp( llWet + llWetL, 0.0, 1.0 ); diffuseColor.rgb *= 1.0 - 0.45 * w; roughnessFactor = mix( roughnessFactor, 0.16, w * 0.85 ); }
#endif
`;

const FRAG_SPECAA = `
  { vec3 dx = dFdx( normal ), dy = dFdy( normal ); float k = min( 0.35 * ( dot( dx, dx ) + dot( dy, dy ) ), 0.18 );
    float a = material.roughness * material.roughness; material.roughness = sqrt( sqrt( clamp( a * a + k, 0.0, 1.0 ) ) ); }
`;

const FRAG_SUN = `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
{
  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  vec3 llNg = inverseTransformDirection( nonPerturbedNormal, viewMatrix );
  float llNL = dot( geometryNormal, directLight.direction );
  float llS = 0.0;
  #if defined(LL_SSS) || defined(LL_SKIN)
    llS = llShadow( llWP, llNg, llN, LL_PUSH );
  #else
    if ( dot( nonPerturbedNormal, directLight.direction ) > -0.05 ) llS = llShadow( llWP, llNg, llN, LL_PUSH );
  #endif
  llS *= llSunVis; llLit = llS;
  vec3 llSun = directLight.color;
  directLight.color = llSun * llS;
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  if ( llDbg > 2.5 ) llTrans = vec3( llS );
  #ifdef LL_SKIN
  {
    // Pre-integrated-style diffusion: red travels furthest, more so where the surface curves tightly.
    float curv = clamp( length( fwidth( nonPerturbedNormal ) ) / max( length( fwidth( vViewPosition ) ), 1e-5 ) * 0.02, 0.0, 1.0 );
    vec3 w = llSSS * llSSSp.x * llSSSk * ( 0.45 + 0.75 * curv );
    vec3 wd = clamp( ( llNL + w ) / ( ( 1.0 + w ) * ( 1.0 + w ) ), 0.0, 1.0 );
    vec3 soft = pow( vec3( llS ), 1.0 / ( 1.0 + 2.5 * w ) );
    vec3 add = max( wd * soft - clamp( llNL, 0.0, 1.0 ) * llS, 0.0 ) * llSun * BRDF_Lambert( diffuseColor.rgb );
    reflectedLight.directDiffuse += add; if ( llDbg > 0.5 && llDbg < 1.5 ) llTrans += add;
  }
  #endif
  #ifdef LL_SSS
  {
    // Light that enters the far side and leaves toward the eye: a broad lobe plus a view-dependent glow around the sun.
    vec3 H = normalize( directLight.direction + geometryNormal * llSSSp.z );
    float glow = pow( clamp( dot( geometryViewDir, - H ), 0.0, 1.0 ), llSSSp.y );
    float broad = clamp( - llNL * 0.6 + 0.4, 0.0, 1.0 );
    vec3 add = llSun * llS * ( broad * 0.55 + glow * 1.5 ) * llSSSp.x * llSSS * llSSSk * sqrt( diffuseColor.rgb ) * RECIPROCAL_PI * ( 1.0 - llSSSp.w );
    reflectedLight.directDiffuse += add; if ( llDbg > 0.5 && llDbg < 1.5 ) llTrans += add;
  }
  #endif
  #if NUM_DIR_LIGHTS > 1
  for ( int i = 1; i < NUM_DIR_LIGHTS; i ++ ) {
    getDirectionalLightInfo( directionalLights[ i ], directLight );
    RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  }
  #endif
}
#endif
`;

const FRAG_AMBIENT = `
  // One-bounce stand-in: a forest in low sun is filled by warm light off the ground and trunks, which a sky probe cannot know about.
  { float up = dot( inverseTransformDirection( normal, viewMatrix ), vec3( 0.0, 1.0, 0.0 ) );
    reflectedLight.indirectDiffuse += llFill * ( 0.85 - 0.15 * up ) * mix( 1.0, 0.3, llLit ) * diffuseColor.rgb * RECIPROCAL_PI; }
  reflectedLight.indirectDiffuse *= mix( 0.25, 1.0, llAmb );
  reflectedLight.indirectSpecular *= llAmb * clamp( 1.0 + dot( reflect( - geometryViewDir, normal ), nonPerturbedNormal ) * 2.0, 0.0, 1.0 );
`;

const FRAG_OUT = `
  gl_FragColor.rgb = min( gl_FragColor.rgb, vec3( 40.0 ) );
  #ifdef OPAQUE
  { const vec3 lw = vec3( 0.2126, 0.7152, 0.0722 );
    float dl = dot( reflectedLight.directDiffuse + reflectedLight.directSpecular + totalEmissiveRadiance, lw ), il = dot( reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular, lw );
    gl_FragColor.a = clamp( dl / max( dl + il, 1e-4 ), 0.0, 1.0 ); }
  #endif
  if ( llDbg > 0.5 ) {
    if ( llDbg > 1.5 && llDbg < 2.5 ) { vec3 lc = vec3( 0.0 ); int ci = llPick( llLR * llWP, 0.0, lc );
      gl_FragColor.rgb = mix( gl_FragColor.rgb, ci == 0 ? vec3( 1.0, 0.2, 0.1 ) : ci == 1 ? vec3( 0.1, 0.9, 0.2 ) : ci == 2 ? vec3( 0.1, 0.3, 1.0 ) : vec3( 0.4 ), 0.45 ); }
    else gl_FragColor.rgb = llTrans;
  }
  if ( llFogP.w > 0.5 ) { vec3 fd = llWP - cameraPosition; float fl = length( fd ); gl_FragColor.rgb = llApplyFog( gl_FragColor.rgb, cameraPosition, fd / fl, fl ); }
`;

// Swap three's directional-light block for ours, leave point/spot/rect lights alone.
function buildLights() {
  const src = THREE.ShaderChunk.lights_fragment_begin;
  const a = src.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )'), b = src.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  if (a < 0 || b < 0) throw new Error('three light chunk changed: update materials.js');
  return src.slice(0, a) + FRAG_SUN + src.slice(b);
}
const LIGHTS = buildLights();

/** Sway in world space, expressed back in object space so instance rotation/scale does not matter. Roots stay put. */
const WIND_PARS = `
uniform float llTime; uniform vec4 llWind; uniform vec4 llPush; uniform vec4 llWindP;
`;
const WIND_BODY = `
{
  mat4 llM = modelMatrix;
  #ifdef USE_INSTANCING
    llM = modelMatrix * instanceMatrix;
  #endif
  vec3 wo = llM[ 3 ].xyz; vec3 wq = ( llM * vec4( transformed, 1.0 ) ).xyz;
  float hh = clamp( transformed.y / llWindP.y, 0.0, 1.5 ); float bend = hh * hh;
  float ph = dot( wo.xz, vec2( 0.083, 0.057 ) );
  float gust = 0.55 + 0.45 * sin( llTime * 0.55 - dot( wo.xz, llWind.xy ) * 0.03 );
  float sway = sin( llTime * 1.35 + ph * 6.0 ) * 0.5 + sin( llTime * 2.3 + ph * 11.0 ) * 0.25 + 0.35;
  vec3 wd = vec3( llWind.x, 0.0, llWind.y ) * sway * gust * bend * llWindP.x * llWind.z;
  float fl = sin( llTime * 7.3 + dot( wq, vec3( 3.1, 2.3, 2.7 ) ) ) * sin( llTime * 4.1 + dot( wq, vec3( 1.7, 1.1, 2.9 ) ) );
  wd += vec3( 0.7, 0.5, -0.6 ) * fl * llWindP.z * gust * llWind.z * min( hh * 3.0, 1.0 );
  #ifdef LL_PUSHABLE
    vec3 pd = wq - llPush.xyz; float pr = length( pd.xz ); float pk = clamp( 1.0 - pr / llPush.w, 0.0, 1.0 ) * step( abs( pd.y ), 2.0 );
    wd += vec3( pd.x, -0.6 * pr, pd.z ) / max( pr, 0.05 ) * pk * 0.45 * min( hh * 2.0, 1.0 );
  #endif
  transformed += ( vec4( wd, 0.0 ) * llM ).xyz / max( dot( llM[ 0 ].xyz, llM[ 0 ].xyz ), 1e-6 );
}
`;

function normaliseOpts(o) {
  const n = { ...o };
  for (const k of ['sssColor', 'mudColor']) if (n[k] !== undefined) n[k] = col(n[k]).toArray();
  if (n.sss && typeof n.sss === 'object') {
    const s = n.sss;
    if (s.color !== undefined) n.sssColor = col(s.color).toArray();
    n.sssStrength = s.strength ?? s.translucency ?? 1; n.thickness = s.thickness ?? n.thickness; n.sssPower = s.power; n.sssDistortion = s.distortion; n.sss = true;
  }
  return n;
}

/**
 * opts: { sss: bool|{color,strength,thickness,power,distortion}, skin: bool, wetness: 0..1, mud: 0..1 (or true for live control),
 *         mudHeight, mudBase (object space: more mud below base+height), mudColor, wind:{strength,height,flutter}, pushable, shadowPush (m) }
 */
export function patchStandard(mat, opts = {}) {
  if (!mat || mat.llPatched) return mat;
  if (!(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial || mat.isMeshPhongMaterial)) return mat;
  const o = normaliseOpts(opts);
  mat.userData.ll = o;                       // plain JSON: survives material.clone(), the renderer re-patches clones with it
  const hasMud = o.mud !== undefined && o.mud !== false;
  const U = mat.llUniforms = {
    llWet: { value: o.wetness ?? 0 },
    llMud: { value: new THREE.Vector4(hasMud && o.mud !== true ? o.mud : 0, o.mudHeight ?? 0, o.mudBase ?? 0, 0) },
    llMudCol: { value: new THREE.Color(...(o.mudColor ?? [0.050, 0.030, 0.018])) },
    llSSS: { value: new THREE.Color(...(o.sssColor ?? (o.skin ? [1.0, 0.32, 0.18] : [0.62, 0.66, 0.24]))) },
    llSSSp: { value: new THREE.Vector4(o.sssStrength ?? 1, o.sssPower ?? 4, o.sssDistortion ?? 0.25, o.thickness ?? 0) },
    llWindP: { value: new THREE.Vector4(o.wind?.strength ?? 0, o.wind?.height ?? 1, o.wind?.flutter ?? 0, 0) },
  };
  const defs = [`#define LL_PUSH ${(o.shadowPush ?? 0).toFixed(3)}`];
  if (o.skin) defs.push('#define LL_SKIN'); if (o.sss) defs.push('#define LL_SSS');
  if (hasMud) defs.push('#define LL_MUD'); if (o.pushable) defs.push('#define LL_PUSHABLE');
  const head = defs.join('\n') + '\n', key = 'll1|' + defs.join('|') + (o.wind ? '|w' : '') + (o.normalUp ? '|n' + o.normalUp : '') + (o.softAlpha ? '|a' : '');

  function ours(shader) {
    Object.assign(shader.uniforms, LL, U);
    let v = shader.vertexShader, f = shader.fragmentShader;
    if (hasMud) v = v.replace('#include <common>', '#include <common>\nvarying vec3 vLLP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLLP = position;');
    if (o.wind) v = v.replace('#include <common>', '#include <common>\n' + WIND_PARS).replace('#include <project_vertex>', WIND_BODY + '\n#include <project_vertex>');
    if (o.normalUp) {
      // Cards lit as if part of a soft volume instead of as flat planes.
      v = v.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\nobjectNormal = normalize( mix( objectNormal, vec3( 0.0, 1.0, 0.0 ), ${(+o.normalUp).toFixed(3)} ) );`);
      f = f.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
    }
    f = f.replace(/#include <lights_(physical|lambert|phong)_pars_fragment>/, m => m + '\n' + FRAG_PARS)
      .replace(/void main\(\)\s*\{/, 'void main() {\n' + FRAG_MAIN);
    if (o.softAlpha) f = f.replace('#include <alphatest_fragment>', `
      #ifdef USE_ALPHATEST
        { float aw = clamp( fwidth( diffuseColor.a ), 0.02, 0.6 ); if ( diffuseColor.a < alphaTest + ( llN - 0.5 ) * aw * step( 0.5, llFrame ) ) discard; }
      #endif`);
    if (f.includes('#include <metalnessmap_fragment>')) f = f.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + FRAG_SURFACE);
    else f = f.replace('#include <specularmap_fragment>', '#include <specularmap_fragment>\n' + FRAG_SURFACE);
    f = f.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n' + FRAG_SPECAA)
      .replace('#include <lights_fragment_begin>', LIGHTS)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n' + FRAG_AMBIENT)
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n' + FRAG_OUT);
    shader.vertexShader = head + v; shader.fragmentShader = head + f;
  }

  // Intercept later assignments so nobody can silently drop the patch.
  const proto = THREE.Material.prototype;
  let userHook = mat.onBeforeCompile !== proto.onBeforeCompile ? mat.onBeforeCompile : null;
  let userKey = mat.customProgramCacheKey !== proto.customProgramCacheKey ? mat.customProgramCacheKey : null;
  const combined = function (shader, renderer) { if (userHook) userHook.call(mat, shader, renderer); ours(shader); };
  const combinedKey = function () { return key + '~' + (userKey ? userKey.call(mat) : userHook ? userHook.toString() : ''); };
  Object.defineProperty(mat, 'onBeforeCompile', { configurable: true, get: () => combined, set: f => { userHook = f; mat.needsUpdate = true; } });
  Object.defineProperty(mat, 'customProgramCacheKey', { configurable: true, get: () => combinedKey, set: f => { userKey = f; mat.needsUpdate = true; } });
  mat.llPatched = true;
  mat.needsUpdate = true;
  return mat;
}

/** Depth material whose vertices sway exactly like the colour pass. */
export function windDepthMaterial(mat) {
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mat.map, alphaMap: mat.alphaMap, alphaTest: mat.alphaTest, side: THREE.DoubleSide });
  const U = mat.llUniforms, push = mat.userData.ll?.pushable;
  d.onBeforeCompile = s => {
    Object.assign(s.uniforms, { llTime: LL.llTime, llWind: LL.llWind, llPush: LL.llPush, llWindP: U.llWindP });
    s.vertexShader = (push ? '#define LL_PUSHABLE\n' : '') + s.vertexShader.replace('#include <common>', '#include <common>\n' + WIND_PARS)
      .replace('#include <project_vertex>', WIND_BODY + '\n#include <project_vertex>');
  };
  d.customProgramCacheKey = () => 'llwd' + (push ? 1 : 0);
  return d;
}

/**
 * Leaves, needles, grass, ferns. opts: map, normalMap, alphaTest=0.4, translucency=1, tint (transmitted colour), thickness 0..1,
 * wind: number or {strength (m at top), height (m, object space), flutter (m)}, normalUp 0..1, pushable (bends away from the bike), color, roughness, ...any MeshStandard param.
 */
export function foliageMaterial(opts = {}) {
  const { translucency = 1, tint = [0.62, 0.62, 0.20], thickness = 0.1, wind = 0, normalUp = 0, pushable = false, shadowPush = 0.12, sssPower = 5, ...std } = opts;
  const mat = new THREE.MeshStandardMaterial({ alphaTest: std.map ? 0.4 : 0, side: THREE.DoubleSide, roughness: 0.72, metalness: 0, envMapIntensity: 0.9, ...std });
  const w = wind ? (typeof wind === 'number' ? { strength: wind, height: 1, flutter: wind * 0.12 } : wind) : null;
  patchStandard(mat, { sss: true, sssColor: tint, sssStrength: translucency, thickness, sssPower, sssDistortion: 0.15, wind: w, normalUp, pushable, shadowPush, softAlpha: true });
  if (w) mat.llDepthMaterial = windDepthMaterial(mat);
  return mat;
}
/** Give a mesh with a foliage material its matching shadow caster. */
export function foliageMesh(mesh) { if (mesh.material?.llDepthMaterial) mesh.customDepthMaterial = mesh.material.llDepthMaterial; return mesh; }

/** kind 'skin': coloured diffusion + thin-part transmission. kind 'cloth': fuzzy sheen. Both accept mud/wetness. */
export function skinClothMaterial(opts = {}) {
  const { kind = 'cloth', scatter = 0.4, sheenTint, sheen = 0.5, mud, wetness, mudHeight, mudBase, thickness, ...std } = opts;
  if (kind === 'skin') {
    const m = new THREE.MeshStandardMaterial({ color: 0xc68a68, roughness: 0.48, ...std });
    return patchStandard(m, { skin: true, sss: true, sssColor: [1.0, 0.34, 0.20], sssStrength: scatter, sssPower: 6, sssDistortion: 0.3, thickness: thickness ?? 0.72, mud, wetness, mudHeight, mudBase });
  }
  const m = new THREE.MeshPhysicalMaterial({ roughness: 0.86, sheen, sheenRoughness: 0.55, ...std });
  m.sheenColor = col(sheenTint ?? m.color.clone().lerp(new THREE.Color(1, 0.95, 0.88), 0.35)).multiplyScalar(0.55);
  return patchStandard(m, { mud, wetness, mudHeight, mudBase });
}

/** Ground: standard PBR joined to shadows/wetness. World adds its own layer blending through onBeforeCompile and can set llAmb / llWetL. */
export function terrainMaterial(opts = {}) {
  const { wetness = 0, ...std } = opts;
  return patchStandard(new THREE.MeshStandardMaterial({ roughness: 0.93, metalness: 0, envMapIntensity: 1, ...std }), { wetness });
}

/** Called by the renderer now and then: patch what was added since, including clones. */
export function adoptScene(root) {
  root.traverse(ob => {
    if (!ob.isMesh || ob.llSeen === ob.material) return;
    const ms = Array.isArray(ob.material) ? ob.material : [ob.material];
    for (const m of ms) { if (m && !m.llPatched) patchStandard(m, m.userData?.ll ?? {}); if (m?.llDepthMaterial && !ob.customDepthMaterial) ob.customDepthMaterial = m.llDepthMaterial; }
    ob.llSeen = ob.material;
  });
}
export { waterMaterial } from './water.js';
