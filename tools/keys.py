"""Boot dist/ as a player would: click Ride, hold W, steer, pop; report state. Uses manual stepping because software GL is slow."""
import fcntl, threading, http.server, functools
from playwright.sync_api import sync_playwright
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(s,*x): pass
    extensions_map={**http.server.SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript'}
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(H,directory='dist'));threading.Thread(target=srv.serve_forever,daemon=True).start()
lock=open('/tmp/heavy.lock','w');fcntl.flock(lock,fcntl.LOCK_EX)
with sync_playwright() as p:
    b=p.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"]);g=b.new_page(viewport={'width':960,'height':540});g.set_default_timeout(200000)
    g.on('console',lambda m:print('[%s]'%m.type,m.text[:300]) if m.type in('error','warning') and 'ReadPixels' not in m.text else None);g.on('pageerror',lambda e:print('[pageerror]',str(e)[:400]));g.on('requestfailed',lambda r:print('[fail]',r.url));g.on('response',lambda r:print('[http]',r.status,r.url) if r.status>=400 else None)
    g.goto(f'http://127.0.0.1:{srv.server_port}/index.html?manual&q=low');g.wait_for_function('window.__ready');g.wait_for_timeout(1500)
    step="""(n)=>{const L=LOAM,r=L.R.render;L.R.render=()=>{};for(let i=0;i<n;i++)L.frame(1/60,10+i/60);L.R.render=r;L.frame(1/60,20);const s=L.player.sim.state;return [L.game.state,s.speed.toFixed(2),s.pos.toArray().map(v=>v.toFixed(1)).join(','),'lean '+s.lean.toFixed(2),s.grounded,s.crashed]}"""
    g.evaluate(step,5);g.get_by_role('button',name='Ride',exact=True).first.click();
    for i in range(6): g.evaluate(step,15);g.wait_for_timeout(250)
    print('start',g.evaluate(step,5));g.keyboard.down('w');print('pedal 4s',g.evaluate(step,240));g.keyboard.down('d');print('right',g.evaluate(step,40));g.keyboard.up('d');g.screenshot(path='shots/k.png')
    g.keyboard.down(' ');print('crouch',g.evaluate(step,20));g.keyboard.up(' ');print('pop',g.evaluate(step,8));g.keyboard.press('m');g.wait_for_timeout(400);g.evaluate(step,300);g.wait_for_timeout(500);print('map',g.evaluate(step,2));g.screenshot(path='shots/k2.png');b.close()
