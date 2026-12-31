#!/usr/bin/env python3
"""Locked headless-Chrome screenshotter over a local static server rooted at the project.
usage: tools/shot.py <page.html[?query]> <out.png> [--size 960x540] [--wait 'JS expr truthy'] [--eval 'JS'] [--timeout 180] [--shots 'JS;;name' ...]
Waits for window.__ready by default. Console errors are printed. --shots runs JS (may return a promise) then saves shots/<name>.png."""
import sys, fcntl, threading, http.server, functools, os, argparse
from playwright.sync_api import sync_playwright
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
a=argparse.ArgumentParser();a.add_argument('page');a.add_argument('out');a.add_argument('--size',default='960x540');a.add_argument('--wait',default='window.__ready');a.add_argument('--eval');a.add_argument('--timeout',type=int,default=180);a.add_argument('--shots',nargs='*',default=[]);o=a.parse_args()
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(s,*x): pass
    extensions_map={**http.server.SimpleHTTPRequestHandler.extensions_map,'.js':'text/javascript','.glb':'model/gltf-binary'}
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(H,directory=ROOT));threading.Thread(target=srv.serve_forever,daemon=True).start()
lock=open('/tmp/heavy.lock','w');fcntl.flock(lock,fcntl.LOCK_EX)
w,h=map(int,o.size.split('x'))
with sync_playwright() as p:
    b=p.chromium.launch(args=["--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--autoplay-policy=no-user-gesture-required"])
    g=b.new_page(viewport={'width':w,'height':h});g.set_default_timeout(o.timeout*1000)
    g.on('console',lambda m:print(f'[{m.type}]',m.text[:1500]) if m.type in('error','warning','log') else None);g.on('pageerror',lambda e:print('[pageerror]',str(e)[:1500]))
    try:
        g.goto(f'http://127.0.0.1:{srv.server_port}/{o.page}');g.wait_for_function(o.wait)
        if o.eval: print('eval:',g.evaluate(o.eval))
        for s in o.shots:
            js,n=s.rsplit(';;',1);r=g.evaluate(js);g.screenshot(path=f'{ROOT}/shots/{n}.png');print(n,r)
    except Exception as e: print('FAILED',str(e)[:600])
    g.screenshot(path=o.out);b.close()
