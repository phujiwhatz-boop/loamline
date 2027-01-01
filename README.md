# Loamline

Open-world downhill mountain bike game that runs in the browser (three.js, WebGL2, no build step).

Play locally: `npx serve .` and open the printed address. Host: serve this folder as it is (GitHub Pages works).

## Mountains
Northfork (home hill, fir and loam), Redshelf (desert slickrock), Kettle Pass (6 km alpine, a mile of vertical) Grandstand, a race park with five courses, and Poplar Row, a dirt-jump park with eight lines and a pump track. Only the mountain you pick is downloaded.
`?map=redshelf` opens one directly.

## Multiplayer
Peer to peer through PeerJS: one player makes a lobby, up to seven friends join with its five-letter code or the invite link. Ride anywhere together or race, with computer riders if you like. The host's browser is the hub, so its tab has to stay open.
For local testing run a PeerJS server and add `?peerhost=127.0.0.1&peerport=9000`. What each trail promises and where it is built: `docs/TRAILS.md`.

## Controls
W pedal and pump, S brake, A / D steer, Shift rear brake, hold and release Space to pop. Hold Space through rollers and berms to pump harder.
In the air: S / W back and front flip, hold A / D spin (tap lines up the landing), Q / E whip, F grab, Shift no-hander, G superman, V no-footer.
R back to the top of the trail, X reset in place, C camera, M map, P photo, Esc menu, ` frame rate.
The bar under the speed is flow: pump, carve and land clean to fill it and points multiply. A crash empties it.

## Layout
- `src/physics` bike simulation, tricks, cameras, autopilot
- `src/world` mountain and trails, `src/env` forest, `src/render` lighting and effects
- `src/bike`, `src/rider` rigs and animation, `src/ui`, `src/audio`, `src/game` the game itself
- `tools` Blender (bpy) model builders, texture generators, trail baking
- `test` node tests: `node test/physics_test.mjs`, `node test/world_test.mjs`, `node test/bot_all.mjs`, `node test/human_test.mjs`; set `LOAM_MAP=redshelf` or `kettle` for the other hills
- New hill: `tools/build_map.py`, then `build_trails.py`, `settle_terrain.py`, `build_trails.py`, `bake_trails.mjs`. Recorded sounds are credited in `CREDITS.md`
