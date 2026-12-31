# LOAMLINE — engineering contract
Open-world downhill MTB game. Browser, WebGL2, three.js r180 (vendored in /vendor), plain ES modules, NO bundler, no external network.
Import as `import * as THREE from 'three'` and `'three/addons/...'` (importmap; node tests use node_modules).

## Taste bar (read this first)
The owner has shipped browser ski games and dislikes: anything that looks AI-made, rough invented terrain, runs that don't chain,
little vertical, floaty physics. Likes: weighty physics, flow, huge vertical, easy pick-up-and-play, tricks (backflip, front flip, whip, 360, tabletop).
Art direction: Pacific-Northwest / BC bike-park mountain, late-afternoon golden sun raking through conifers, hazy blue valleys,
dark chocolate loam trails with tacky sculpted berms. Photoreal-leaning, restrained grade. No neon, no low-poly look.

## Conventions
Metres, seconds, kg, radians. Y up. Vehicle/rider local frame: forward +Z, up +Y, LEFT = +X (right = -X).
Blender: forward -Y, up +Z, left +X; export GLB with export_yup=True. World is 4096 x 4096 m, x,z in [-2048,2048].
Summit near (0,-1500), base village near (0,1650): mountain falls toward +Z. Vertical ~900 m. Lake near base, level = LAKE_Y exported by world.
Sun: direction constant from src/core/config.js. Seeded RNG only (src/core/rng.js) — world is deterministic.

## Shared core (lead owns): src/core/config.js, rng.js, input.js, assets.js, src/main.js, index.html

## World — src/world/ (agent WORLD)
`export async function createWorld({scene, quality, onProgress}) -> world`; must also be usable HEADLESS in node: `createWorldData()` in src/world/data.js has no DOM/GL.
world (== WorldData plus meshes):
- `heightAt(x,z) -> y`  final ground incl. trails, berms, jumps. Cheap (< 2 µs target, < 4 µs max). C0 continuous. The rendered ground must match within 3 cm near trails.
- `sample(x,z,out) -> out` out = {y, nx,ny,nz, surface, trailId(-1 off trail), s, d, grip, rough}. surface: 0 forest floor,1 loam trail,2 rock,3 grass,4 wood,5 gravel,6 water/mud.
- `trails[]`: {id,name,grade:'green'|'blue'|'black'|'doubleblack', color, length, drop, blurb, points: Float32Array xyz every 1 m (centreline), widths, features:[{type:'berm'|'tabletop'|'gap'|'stepdown'|'stepup'|'roller'|'drop'|'rockgarden'|'bridge'|'wallride', s0,s1, dir, size, label}], start:{x,y,z,heading}, connects:[ids]}
- `trailPoint(id,s,out)` -> {x,y,z,tx,ty,tz,width}; `nearestTrail(x,z)` -> {id,s,d}|null
- `spawns[]`: {name,x,z,heading,trailId}; `LAKE_Y`, `lake:{x,z,rx,rz}`; `puddles[]` {x,y,z,r}
- `density(x,z,out)` -> {conifer,broadleaf,fern,grass,rock,bush} 0..1, zero on trail corridor and landings/run-outs
- `structures[]`: {type, x,y,z,heading,scale, ...} (start gates, signs, bridges, lift towers/stations, cabins) for ENV to place models
- `update(camPos, dt)` streams chunks/LOD
heading h: forward = (sin h, 0, cos h).

## Physics — src/physics/ (agent PHYSICS), no DOM, no THREE dependency beyond three math classes
`createBike(world, spec) -> sim`; `sim.reset(spawn)`, `sim.step(dt, input)` (internally fixed 240 Hz substeps + interpolation), `sim.state`:
{ pos:Vector3 (bike origin = ground-level midpoint between axles, unsagged), quat, vel, angVel, speed, grounded, airTime, wheels:[front,rear]{contact,compression(0..1 of travel, 1=bottomed),spin(angle rad),omega,slipLong,slipLat,load,surface,point,normal},
 steer (rad,+left), lean (rad,+left), crank (angle), pedaling, brakeF, brakeR, rider:{fore(-1..1), side(-1..1), crouch(0..1), load(g), look(yaw)}, trick:{active,name,flip,spin,whip,table}, crashed, crashInfo, trailId, trailS, checkpoint }
`sim.on(evt, cb)`: 'takeoff','land'{airTime,height,impact,clean,tricks[],score},'trick','crash','skid','bottomout','pump','checkpoint','reset'.
input: {steer -1..1 (+ = RIGHT, as player presses), throttle 0..1 (pedal), brakeF, brakeR 0..1, lean -1..1 (rider fore/aft: + = forward), preload bool (hold to crouch, release to pop), whip -1..1, spin -1..1, flip -1..1 (+ = back flip), grab, reset}

## Bikes — assets/bikes.glb-like files assets/bike_<id>.glb, built by tools/build_bikes.py (bpy) (agent BIKES)
Specs are in src/bike/specs.js (lead; numbers are authoritative; BIKES may add fields). Node names in every GLB:
root `bike`; `frame`; `swingarm` (origin at main pivot; missing on hardtail → rear wheel under frame); `wheel_r` (origin axle); `rocker`,`shock_body`,`shock_shaft`;
`steer` (origin on steering axis, local +Y = steering axis up, local X = +X); children `bars`,`fork_upper`,`fork_lower` (slides on local Y), `wheel_f` (child of fork_lower, origin axle);
`crank` (origin BB) with children `pedal_l`,`pedal_r`; `chain`; empties `grip_l`,`grip_r` (under steer), `saddle`, `bb`. Bike origin = ground, midpoint of axles, unsagged.
`src/bike/bikeRig.js`: `async loadBike(id) -> rig`; rig.object (Object3D), `rig.pose({steer, forkComp, rearComp, wheelF, wheelR, crank})` compressions 0..1, `rig.anchor(name, outMatrixWorld)`, `rig.setColor(i)`, rig.dynamicMeshes[].

## Rider — assets/rider.glb via tools/build_rider.py, src/rider/rider.js (agent RIDER)
`async createRider(rig, spec) -> rider`; rider.object; `rider.update(dt, state, rig)` full body IK: hands to grips, feet to pedals, hips/chest dynamics from state.rider + accelerations; `rider.startRagdoll(vel, angVel, world)`, `rider.updateRagdoll(dt)`, `rider.endRagdoll()`; `rider.setOutfit(i)`; rider.dynamicMeshes[]. First-person: `rider.headMatrix(out)`, `rider.setHeadVisible(bool)`.

## Environment — src/env/ (agent ENV), assets/*.glb via tools/build_env.py
`async createEnvironment({scene, world, quality, onProgress}) -> env`; `env.update(camera, dt, time)`: GPU instanced trees/rocks/ferns/grass/logs, cell streaming + frustum culling + LOD + octahedral or cross billboards; structures from world.structures.
`env.collidersNear(x,z,r,out[]) -> n` {x,z,r,y0,y1,type:'tree'|'rock'|'post'} — deterministic from world.density, works headless too (src/env/scatter.js no DOM).

## Render — src/render/ (agent RENDER)
`createRenderer({canvas, scene, camera, world, quality}) -> R`; `R.render(dt, time)`, `R.resize()`, `R.setQuality(q)`, `R.addDynamic(mesh)` (object motion-blur velocity), `R.stats`, `R.params`.
`src/render/materials.js`: `foliageMaterial(opts)`, `terrainMaterial(opts)`, `skinClothMaterial(opts)`, `patchStandard(mat, opts)`: every scene material goes through patchStandard so shadows cascade & clustered features apply. Layers: 0 = everything; 1 = NOT in planar reflection (grass, ferns, particles).
`src/render/particles.js`: `createParticles({scene, world, quality})` -> `.emit(kind,{pos,vel,n,...})`, `.update(dt,state,camera)`; kinds dirt, dust, leaves, splash, pollen/insects ambient.
Pipeline: HDR → shadows(cascades) → opaque → planar reflection lake/puddles → GTAO → volumetric sun shafts (raymarched vs shadow map) + aerial perspective → TAA → per-object motion blur → bloom → ACES grade → UI.

## UI/audio/game — src/ui/, src/audio/, src/game.js (agent GAME)
`createGame({world, sim, R, env, input, ...})`: see brief.

## Budgets (target: 60 fps at 1080p on an Apple-silicon Mac; "low" must run on a school laptop)
<= 300 draw calls, <= 1.8 M tris at high incl. shadow passes, <= 350 MB GPU textures. Dynamic resolution. Total download <= 45 MB, no single file > 12 MB. JPEG/WebP/PNG textures; GLB with embedded textures ok; WAV/MP3 only if needed (prefer synthesised audio).
No per-frame allocations in hot paths.

## Rules for agents
- Edit only files you own. Need a change elsewhere? Put it in your final report. Do NOT git commit; lead does.
- Machine has only 2 cores and software GL. Run Chrome ONLY through `tools/shot.py` (it takes a lock); keep renders small (<= 960x540). Blender Cycles: <= 640 px, <= 48 samples, CPU, wrapped in `flock /tmp/heavy.lock`.
- LOOK at your output (Read the PNG) and iterate until it is good, not merely present. Be a harsh art director / playtester.
- Write real, readable modules. Comment the why. No TODO stubs.
- Final report <= 250 words: what exists, API deviations, known weaknesses. No marketing.
