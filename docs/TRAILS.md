# What each trail promises, and where it is built

Counts come from the baked trails. Feature recipes are in `src/maps/<map>.js`; extra corners were bent into the plans with `tools/weave.mjs`.

## Northfork
- **Long Division** "one stacked berm into the next, always another wall": straights bent into S-turns, 33 berms (were 19) plus 4 wooden wallrides, tallest berms on the hill.
- **Fine Print** "rock, ledges and ladder drops": rock gardens, slabs, ledges, 6 ladder drops, a step-up box, log rides, roots, an A-frame.
- **Easement** "rollers, round berms, no surprises": 26 roller sets, 37 berms (5 boarded), one low boardwalk.
- **Load Bearing** "doubles the size of buses, no time to think": 14 doubles up to 19 m, much closer together.
- **Night Shift** "pump it": 21 roller sets, 3 boardwalk coasters, low planks with dirt beside them.
- **Carry the One** "tabletops end to end, every one rolls": 74 tabletops and nothing else on the straights.
- **Tailings** "hips, wallrides and doubles cut into the bank": 6 hips, 2 wooden wallrides, 8 rock-faced berms, 8 doubles.
- **Surplus** "more berms than anyone asked for": 58 berms and walls (were 33), 10 of them boarded.
- **Short Notice** "slopestyle, steep lips, close landings": 21 wooden kickers, 3 step-up boxes.
- **Hearsay** "slabs, stepped rock and sly drops, it rolls": 27 slabs, 19 ledge sets, 16 drops, logs, roots.
- **Outlier** "a bit of everything": every feature type there is, except fins and whale-tails.
- **Overtime** "steep lips, big hang time": 17 jumps, 6 off wooden kickers, 3 whale-tails.
- **Piecework** "smaller dirt jumps with full tables": 12 tabletops, no gaps.

## Redshelf
- **Right of Way** "benches cut into the red wall": 13 corners ride up bare red rock, boardwalk coasters between them.
- **Soft Opening** "slickrock rolls and stacked ledges straight off the front": 15 slabs, 13 ledge sets, first slab right off the start.
- **Dead Reckoning** "down the fins and off the ends": 5 raised rock fins that end in drops, 24 doubles.
- **Loose Change** "berm, table, berm, table, until you run out of mesa": 41 berms, 44 tables in turn, a last big step-down off the edge.
- **Hard Copy** "rock on rock, every step the same height": only slabs, ledges and rock gardens; every ledge is 0.36 m.
- **Heat Tax** "hips and doubles, natural walls": 34 rock-walled corners, 19 doubles, 4 hips.
- **Dry Goods** "pump the wash": 29 roller sets, 2 coasters.
- **Small Claims** "red clay dirt jumps to the first porch": 23 jumps; the porch stands at the finish.
- **Over Budget** (new) "each bigger than the last": 10 jumps from 9 m to 32 m, about 2.7 s in the air at the bottom.

## Kettle Pass
- **Cold Open** "wide berms, snow on the shoulders": widest tread and berms on the mountain, top half above the snow line.
- **Short Straw** "every slab on the face": 23 slabs, more than any other feature.
- **Last Light** "four kilometres of easy bench": 4.7 km, rollers, boardwalks.
- **Gold Standard** "berms through the larches, tables between them": 42 berms (7 boarded), 29 tables.
- **Undertow** "roots of the mountain showing through": 20 stretches of real roots, slabs, drops.
- **Plain Sight** "old pack road, rebuilt for pumping": 28 roller sets, coasters, log rides.
- **Big Ask** "each jump a little further than is polite": 34 jumps to 18 m, sizes climbing through each run of straights.
- **Side Hustle** "rock, air, rock, air": the builder alternates strictly where the ground allows.
- **Final Notice** "nowhere flat to catch your breath": 43 jumps, packed closer than before.
- **Slow Leak** "whatever pace you have left": rollers, low logs, one of the gentlest grades.

## Wooden features
Kicker (wood lip, dirt landing), box (up, deck, drop), whale-tail (hump into a lip), coaster (humped boardwalk), A-frame, skinny and log ride (always dirt either side), wallride, boarded berm. Edges are lower on green and blue.

## Poplar Row
Eight straight lines of sculpted clay side by side, small to large, plus a pump track. `park: 1` in a spec uses the dirt-jump generator (`parkProfile` in `trailBuild.js`): trough, steep lip, flight, matching landing, next trough. Holding W pumps you to the speed the next lip was cut for; a crash sends you back to the roll-in.
- **First Hits** knee-high rollers and tables. **Baby Teeth** first proper lips, all tables. **Allowance** 19 identical shoulder-high tables.
- **Growth Spurt** tables that turn into doubles half way. **Back to Back** 17 doubles with no flat between them. **Big Talk** the steepest lips. **Deep End** the big doubles. **Side Door** berm, hit, berm, hit.
- **Round Trip** the pump track, a closed loop where every lap is timed.

## Bluecow

The contest hill: five straight lines off one start hill, built by the dirt-jump generator (`parkProfile`) with `reach`, `lead` and `contest` set. Gaps are lip to landing.

- **Calf Crossing** (blue): 16 tables, 12 m.
- **Milk Run** (black): 10 jumps, 20 m, two seconds each.
- **Holy Cow** (black): 8 steep lips, 24 m out and 7 m up, three seconds.
- **Udder Chaos** (double black): 7 doubles, 32 m.
- **Over the Moon** (double black): 5 doubles, 42 m out and 10 m up, over three seconds.

Runs here get a judges score out of 100 (`JUDGE` in `src/game.js`).
