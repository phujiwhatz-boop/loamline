# Loamline

Open-world downhill mountain bike game that runs in the browser (three.js, WebGL2, no build step).

Play locally: `npx serve .` and open the printed address. Host: serve this folder as it is (GitHub Pages works).

## Controls
W pedal, S brake, A / D steer, Shift rear brake, hold and release Space to pop.
In the air: S / W back and front flip, Space + A / D spin (A / D alone lines up the landing), Q / E whip, F grab.
C camera, M map, R reset, P photo, Esc menu, ` frame rate.

## Layout
- `src/physics` bike simulation, tricks, cameras, autopilot
- `src/world` mountain and trails, `src/env` forest, `src/render` lighting and effects
- `src/bike`, `src/rider` rigs and animation, `src/ui`, `src/audio`, `src/game` the game itself
- `tools` Blender (bpy) model builders, texture generators, trail baking
- `test` node tests: `node test/physics_test.mjs`, `node test/world_test.mjs`, `node test/bot_all.mjs`
