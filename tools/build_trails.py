#!/usr/bin/env python3
"""Routes the trails over the sculpted mountain -> src/world/trailPlan.js (run after build_mountain.py).

Each candidate line is walked downhill the way a trail builder flags one: hold a target grade across the slope,
turn through the fall line with a radius suited to the speed, stay in your own part of the hill, finish at the hub.
A beam search over seeded walks keeps the best partial lines that also respect their neighbours.
"""
import numpy as np, json, os, sys, math
from numba import njit
from scipy.ndimage import gaussian_filter
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import struct,re; from routes import ROUTES
MAPID=os.environ.get('LOAM_MAP','northfork'); CFG=ROUTES[MAPID]; SZ=float(CFG['size']); HS=SZ/2; NO=int(SZ/4); PLANF=f'{ROOT}/src/maps/{MAPID}_plan.js'
b=open(f'{ROOT}/assets/world/{MAPID}/mountain.bin','rb').read(); N,lo,hi=struct.unpack('<Iff',b[4:16]); H=lo+np.frombuffer(b,'<u2',N*N,16).reshape(N,N).astype(float)*(hi-lo)/65535; C=SZ/(N-1)
OLD=open(PLANF).read() if CFG.get('keep') else ''      # keep: trails already on this hill stay where they are, new ones fit in between
HUB=json.loads(re.search(r'HUBS = (\{.*?\});',OLD).group(1)) if OLD else json.load(open(f'/tmp/{MAPID}_hubs.json'))
Hs=gaussian_filter(H,7); Hm=gaussian_filter(H,2.5); GZ,GX=np.gradient(Hs,C)
ST=2.0; DBG=os.environ.get('DBG')=='1'; PULL=.07      # on near-flat ground the line still leans toward where it is going
@njit(cache=True)
def bil(A,x,z):
    n=A.shape[0]; u=(x+HS)/SZ*(n-1); v=(z+HS)/SZ*(n-1); u=min(max(u,0),n-1.001); v=min(max(v,0),n-1.001)
    i=int(u); j=int(v); a=u-i; b=v-j
    return (A[j,i]*(1-a)+A[j,i+1]*a)*(1-b)+(A[j+1,i]*(1-a)+A[j+1,i+1]*a)*b
@njit(cache=True)
def wrap(a): return (a+math.pi)%(2*math.pi)-math.pi
# walker state: x z heading curvature side run seg R wiggle_phase turning wiggle_gate y(grade line) g(grade)
@njit(cache=True)
def walk(st,Hs,Hm,GX,GZ,ex,ez,ey,s0,nst,lane,half,Ltar,R1,R2,T1,T2,wig,wl,gmax,ST,occ,pads,path,n0,gap,out):
    """Advance one candidate by nst steps, writing points to out. Returns (steps taken, cost, finished)."""
    x,z,th,k,side,run,seg,R,ph,turning,W,yl,g=st; c=0.
    for n in range(nst):
        out[n,0]=x; out[n,1]=z
        d=math.hypot(ex-x,ez-z)
        if d<5.: return n+1,c+abs(yl-ey)*.5,True
        i=0
        while i<lane.shape[0]-2 and z>lane[i+1,1]: i+=1
        ax,az=(lane[i+1,0],lane[i+1,1]) if i<lane.shape[0]-2 else (ex,ez)
        da=math.hypot(ax-x,az-z)+1.; gx,gz=bil(GX,x,z)-PULL*(ax-x)/da,bil(GZ,x,z)-PULL*(az-z)/da; sl=math.hypot(gx,gz)+1e-6; fall=math.atan2(-gx,-gz)
        s=s0+n*ST; rem=max(Ltar-s,d*1.05); y=bil(Hm,x,z); gd=(y-ey)/rem; gd=min(max(gd,.03),.30)
        cc=min(max(gd/sl,.10),.90); off=math.acos(cc)
        t=min(max((z-lane[i,1])/(lane[i+1,1]-lane[i,1]),0.),1.); cx=lane[i,0]+(lane[i+1,0]-lane[i,0])*t
        run+=ST; hx=math.sin(th); over=abs(x-cx)-half
        if run>seg and (cx-x)*hx>0 and abs(x-cx)>half*.45 and run<seg*3.5: pass     # still making ground toward our own lane
        elif run>seg or (over>0 and (x-cx)*hx>0 and run>T1*.45):
            side=-side; run=0.; seg=np.random.uniform(T1,T2); R=np.random.uniform(R1,R2); turning=1.; W=np.random.random()
        if over>40: c+=.02*(over-40)/40
        if z<lane[0,1]-70: c+=2.                       # never wander back uphill of the start
        des=fall+side*off
        if turning>0 and abs(wrap(des-th))<.12: turning=0.
        w=0. if turning>0 or W>wig[1] else wig[0]
        des+=w*math.sin(s/wl*6.2832+ph)
        head=math.atan2(ex-x,ez-z); near=min(max((170-d)/90,0),1)
        if near>0: des=th+wrap(des-th)*(1-near)+near*wrap(head-th)
        if d<60: R=min(R,max(d*.4,8.))
        kt=wrap(des-th)/(10. if turning<=0 else 5.); lim=1/R; kt=min(max(kt,-lim),lim)
        dk=1/(R*11)*ST*1.6; k+=min(max(kt-k,-dk),dk)
        th=wrap(th+k*ST); x+=math.sin(th)*ST; z+=math.cos(th)*ST
        if abs(x)>HS-150 or z>HS-70 or z<350-HS: return n+1,1e6,False
        # grade line versus ground: wants little cut and fill, never uphill
        h1=bil(Hm,x,z); gt=(h1-yl)/18+.6*(gx*math.sin(th)+gz*math.cos(th)); gm=gmax+(.17 if abs(k)>1/40 else .02); c+=1.2*max(0,gt+.01)+.12*min(max(0,ey+.03*d-h1-2.5),25.)+.4*max(0,-gt-gm)   # turns through the fall line drop faster
        gt=min(max(gt,-gm),-.015); g+=min(max(gt-g,-.035),.035); yl+=g*ST; e=abs(yl-h1); c+=min(max(0,e-1.5),4.)*.08
        if n%2==0:
            m=1.
            for q in range(pads.shape[0]):
                r=math.hypot(x-pads[q,0],z-pads[q,1])/pads[q,2]
                if r<1: m=0.
            o=occ[int((z+HS)/4),int((x+HS)/4)]
            if m>0 and o>0: c+=6*o
            for j in range(0,n0-16,3):
                d2=(x-path[j,0])**2+(z-path[j,1])**2
                if d2<gap*gap and (n0+n-j)*ST>55: c+=2.5
            for j in range(0,n-28,3):
                d2=(x-out[j,0])**2+(z-out[j,1])**2
                if d2<gap*gap: c+=2.5
    st[:]=np.array([x,z,th,k,side,run,seg,R,ph,turning,W,yl,g])
    return nst,c,False
@njit(cache=True)
def beam(seed,Hs,Hm,GX,GZ,sx,sz,shs,ex,ez,ey,lane,half,Ltar,R1,R2,T1,T2,wig,wl,gmax,ST,occ,pads,gap,B,K):
    """Beam search: every 140 m keep the best partial lines and try many continuations of each."""
    np.random.seed(seed); MAXN=int(Ltar*1.5/ST)+200; CH=70
    P=np.zeros((B,MAXN,2)); S=np.zeros((B,13)); C=np.zeros(B); nb=0
    y0=bil(Hm,sx,sz)
    for i in range(min(B,shs.shape[0]*2)):
        S[i]=np.array([sx,sz,shs[i%shs.shape[0]],0.,1. if i%2 else -1.,0.,np.random.uniform(T1,T2)*.7,np.random.uniform(R1,R2),0.,0.,np.random.random(),y0,-.05]); nb+=1
    bestc=1e9; bestP=np.zeros((0,2)); n=0
    seg=np.zeros((B*K,CH,2)); ns=np.zeros((B*K,13)); nc=np.zeros(B*K); hq=np.zeros(B*K); par=np.zeros(B*K,np.int64)
    while n<MAXN-CH-1 and nb>0:
        cnt=0
        for b in range(nb):
            for q in range(K):
                st=S[b].copy()
                if q>0:
                    st[8]=np.random.random()*6.28; st[10]=np.random.random()
                    if st[9]<=0: st[6]=max(st[5]+6,np.random.uniform(T1*.7,T2)); st[7]=np.random.uniform(R1,R2)
                m,c,fin=walk(st,Hs,Hm,GX,GZ,ex,ez,ey,n*ST,CH,lane,half,Ltar*(.92+.16*np.random.random()),R1,R2,T1,T2,wig,wl,gmax,ST,occ,pads,P[b],n,gap,seg[cnt])
                c+=C[b]
                if fin:
                    L=(n+m)*ST; cc=c+abs(L/Ltar-1)*(40 if L<Ltar else 25)
                    if cc<bestc: bestc=cc; bestP=np.vstack((P[b,:n].copy(),seg[cnt,:m].copy()))
                elif c<1e5 and c<bestc: ns[cnt]=st; nc[cnt]=c; hq[cnt]=c+.8*max(0,ey+max(0,1-(n+CH)*ST/Ltar)*(y0-ey)*.94-st[11])+.7*max(0,ey+.055*math.hypot(ex-st[0],ez-st[1])-st[11])+.25*max(0,st[1]-ez+30)+.12*max(0,math.hypot(ex-st[0],ez-st[1])*1.15-(Ltar*1.08-(n+CH)*ST)); par[cnt]=b; cnt+=1
        if cnt==0: break
        if DBG and n%420==0:
            j=np.argmin(hq[:cnt]); print(n*ST,cnt,ns[j,0],ns[j,1],ns[j,11],nc[j],hq[j])
        n+=CH; o=np.argsort(hq[:cnt]); P2=np.zeros((B,MAXN,2)); S2=np.zeros((B,13)); C2=np.zeros(B); nb=0
        for r in range(cnt):
            i=o[r]; dup=0
            for u in range(nb):
                if math.hypot(S2[u,0]-ns[i,0],S2[u,1]-ns[i,1])<9: dup+=1
            if dup>=2: continue                      # keep the beam spread over the hill
            P2[nb,:n-CH]=P[par[i],:n-CH]; P2[nb,n-CH:n]=seg[i]; S2[nb]=ns[i]; C2[nb]=nc[i]; nb+=1
            if nb==B: break
        P,S,C=P2,S2,C2
    return bestc,bestP

D=math.radians
# name: from,to, start dir (deg from +Z, + = east), end offset dir, lane [(x,z)...], half width, len, R, traverse, wiggle(amp rad,prob), wavelength, gmax
T=CFG['trails']
only=sys.argv[1:] if len(sys.argv)>1 and sys.argv[1]!='-v' else None
occ=np.zeros((NO,NO),np.float32); plan={}; fail=False
pads=np.array([[v[0],v[1],CFG['pads'][k]] for k,v in HUB.items()],float)
import itertools
# Trails that share a hub fight for the ground below it, so each leg tries every placement order and keeps the cheapest.
def route(order,occ,plan):
    total=0.
    for nm,a,b,sd,ed,lane,half,L,R,Tr,wig,wl,gmax in sorted([t for t in T if t[0] in order],key=lambda t:order.index(t[0])):
        ax,az,ay=HUB[a]; bx,bz,by=HUB[b]; r0=16; sx,sz=ax+math.sin(D(sd))*r0,az+math.cos(D(sd))*r0
        ex,ez=bx+math.sin(D(ed))*20,bz-math.cos(D(ed))*20
        shs=np.array([D(sd),D(sd+20),D(sd-20)]); lane=np.array(lane,float)
        ey=float(bil(Hm,ex,ez)); c=1e9
        for sd2 in range(3 if os.environ.get('FAST') else 8):
            c2,P2=beam(100+sd2,Hs,Hm,GX,GZ,sx,sz,shs,ex,ez,ey,lane,float(half),float(L),float(R[0]),float(R[1]),float(Tr[0]),float(Tr[1]),np.array(wig,float),float(wl),gmax,ST,occ,pads,19.,60,50)
            if c2<c: c,P=c2,P2
            if c<1e8 and sd2+1>=int(os.environ.get('SEEDS','4')): break
        if c>1e8: (print(nm+': no line found',flush=True))
        total+=min(c,1e5)
        if c>1e8: continue
        P=np.vstack([P,[ex,ez]]) if len(P) else P
        print(f'{nm:14s} cost {c:7.2f} len {len(P)*ST:6.0f} drop {bil(Hm,sx,sz)-ey:6.1f} grade {(bil(Hm,sx,sz)-ey)/max(1,len(P)*ST)*100:.1f}%',flush=True)
        for x,z in P:                                   # keep-out corridor for the trails that follow
            u,v=int((x+HS)/4),int((z+HS)/4)
            for dv in range(-6,7):
                for du in range(-6,7):
                    r=math.hypot(du,dv)*4
                    if r<24: occ[v+dv,u+du]=max(occ[v+dv,u+du],1. if r<20 else .4)
        plan[nm]=dict(a=a,b=b,p=[[round(float(x),2),round(float(z),2)] for x,z in P[::3]]+[[round(ex,2),round(ez,2)]])
    return total
LEGS=CFG['legs']
for nm,fr,to,p in re.findall(r"'([\w-]+)': \{ from: '(\w+)', to: '(\w+)', p: \[([^\]]*)\]",OLD):
    if nm in [t[0] for t in T]: continue
    P=np.array([float(v) for v in p.split(',')]).reshape(-1,2); plan[nm]=dict(a=fr,b=to,p=P.tolist(),old=1)
    for x,z in P[::1]:
        u,v=int((x+HS)/4),int((z+HS)/4)
        for dv in range(-6,7):
            for du in range(-6,7):
                r=math.hypot(du,dv)*4
                if r<24: occ[v+dv,u+du]=max(occ[v+dv,u+du],1. if r<20 else .4)
for leg in LEGS:
    best=None
    for order in ([leg] if os.environ.get('FAST') else itertools.permutations(leg)):
        o2,p2=occ.copy(),dict(plan); tot=route(order,o2,p2); print('--',order,round(tot,1),flush=True)
        if best is None or tot<best[0]: best=(tot,o2,p2)
    occ,plan=best[1],best[2]
fail=any(t[0] not in plan for t in T)
js='// GENERATED by tools/build_trails.py — flagged centrelines (x,z every 6 m), hubs [x,z,y].\n'
js+='export const HUBS = '+json.dumps(HUB)+';\nexport const PLAN = {\n'
if fail: print('network incomplete, plan not written')
plan={**{k:v for k,v in plan.items() if v.get('old')},**{t[0]:plan[t[0]] for t in T if t[0] in plan}}
for k,v in plan.items(): js+=f"  '{k}': {{ from: '{v['a']}', to: '{v['b']}', p: ["+','.join(f'{a:g},{b:g}' for a,b in v['p'])+'] },\n'
if not fail: open(PLANF,'w').write(js+'};\n')
from PIL import Image,ImageDraw
gz,gx=np.gradient(H,C); L=np.clip((.55*gx+.55+.45*gz)/np.sqrt(gx*gx+gz*gz+1)/.9,0,1.2); im=Image.fromarray((np.clip(L[...,None]*np.array([.8,.75,.6]),0,1)*255).astype('u1')).resize((1200,1200)); d=ImageDraw.Draw(im); pal=['#111','#06c','#c00','#080','#808','#f80','#0aa','#a50','#f0f','#00f','#4a0','#900','#333']
for i,(k,v) in enumerate(plan.items()):
    q=[((x+HS)/SZ*1200,(z+HS)/SZ*1200) for x,z in v['p']]; d.line(q,fill=pal[i%13],width=3); d.text(q[len(q)//2],k,fill='#fff')
im.save(f'/tmp/plan_{MAPID}.png')
