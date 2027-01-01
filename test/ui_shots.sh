#!/bin/bash
# Every screen of the UI bench in one browser session. usage: test/ui_shots.sh [WxH] [prefix] [extra query]
cd "$(dirname "$0")/.."; S=${1:-1280x720}; P=${2:-ui}; Q=${3:-}
B='const B=t=>[...document.querySelectorAll("button")].find(b=>b.offsetParent&&b.textContent.includes(t)).click();const F=(n,d=1/30)=>{for(let i=0;i<n;i++)frame(d)};'
timeout 900 python3 tools/shot.py "test/ui.html?manual&$Q" /tmp/$P.png --size $S --timeout 300 --shots \
 "(async()=>{$B F(3);await wait(900);F(2)})();;${P}_title" \
 "(async()=>{$B B('Trail map');F(2);await wait(1800)})();;${P}_map0" \
 "(async()=>{$B B('Fine Print');await wait(2500)})();;${P}_map1" \
 "(async()=>{$B B('Close');B('Bike and rider');F(6);await wait(400);F(1)})();;${P}_garage" \
 "(async()=>{$B B('Back');Object.assign(game.save.data.stats,{pumps:31,whipM:18.4,topSpeed:17.2,dist:18400,drop:4120,airS:96,tricks:41,crashes:7});game.save.data.done={first:1,back:1,spin:1};B('Goals');F(2);await wait(300)})();;${P}_goals" \
 "(async()=>{$B B('Back');B('Settings');F(2);await wait(300)})();;${P}_settings" \
 "(async()=>{$B document.querySelector('.settings .sheet-body').scrollTop=1e5;await wait(200)})();;${P}_settings2" \
 "(async()=>{$B B('Back');B('Ride');await wait(700);F(12);await wait(500);F(1)})();;${P}_ride0" \
 "(async()=>{$B dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW'}));F(110);await wait(500);F(1)})();;${P}_ride1" \
 "(async()=>{$B game.runs.active.best={time:200,splits:[1,2]};sim.seek(0,game.runs.active.trail.length/3+4,12);game.runs.active.s=game.runs.active.trail.length/3;game.runs.active.time=61.2;game.runs.active.best.splits=[62.04,120];sim.emit('land',{airTime:1.6,impact:5,clean:true,score:620,tricks:[{name:'Backflip'},{name:'45° Whip'}]});sim.emit('land',{airTime:1.3,impact:4,clean:true,score:420,tricks:[{name:'360'}]});for(let i=0;i<9;i++)sim.emit('pump',{quality:1});F(5);await wait(500);F(1)})();;${P}_trick" \
 "(async()=>{$B F(100);await wait(400);F(1)})();;${P}_bank" \
 "(async()=>{$B const r=game.runs.active;r.s=r.trail.length-22;r.next=3;r.time=284.3;sim.seek(0,r.s,13);F(45);game.hud.toast('The Pulpit','Viewpoint, 612 m up. 4 of 24 found','<svg viewBox=\"0 0 24 24\" fill=\"#16241d\"><path d=\"M12 1 6 9h3l-5 7h7v7h2v-7h7l-5-7h3Z\"/></svg>');await wait(700);F(1)})();;${P}_finish" \
 "(async()=>{$B dispatchEvent(new KeyboardEvent('keydown',{code:'Escape'}));F(2);await wait(500)})();;${P}_pause" \
 "(async()=>{$B B('Photo');F(2);await wait(500);F(1)})();;${P}_photo" 2>&1 | grep -v "GL Driver\|GPU stall"
