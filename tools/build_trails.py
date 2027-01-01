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
H=np.load('/tmp/lw_h.npy').astype(float); HUB=json.load(open('/tmp/lw_hubs.json')); N=H.shape[0]; C=4096/(N-1)
Hs=gaussian_filter(H,7); Hm=gaussian_filter(H,2.5); GZ,GX=np.gradient(Hs,C)
ST=2.0
@njit(cache=True)
def bil(A,x,z):
    n=A.shape[0]; u=(x+2048)/4096*(n-1); v=(z+2048)/4096*(n-1); u=min(max(u,0),n-1.001); v=min(max(v,0),n-1.001)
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
        gx,gz=bil(GX,x,z),bil(GZ,x,z); sl=math.hypot(gx,gz)+1e-6; fall=math.atan2(-gx,-gz)
        s=s0+n*ST; rem=max(Ltar-s,d*1.05); y=bil(Hm,x,z); gd=(y-ey)/rem; gd=min(max(gd,.03),.30)
        cc=min(max(gd/sl,.10),.90); off=math.acos(cc)
        i=0
        while i<lane.shape[0]-2 and z>lane[i+1,1]: i+=1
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
        if abs(x)>1900 or z>1980 or z<-1700: return n+1,1e6,False
        # grade line versus ground: wants little cut and fill, never uphill
        h1=bil(Hm,x,z); gt=(h1-yl)/18+.6*(gx*math.sin(th)+gz*math.cos(th)); gm=gmax+(.17 if abs(k)>1/40 else .02); c+=1.2*max(0,gt+.01)+.12*min(max(0,ey+.03*d-h1-2.5),25.)+.4*max(0,-gt-gm)   # turns through the fall line drop faster
        gt=min(max(gt,-gm),-.015); g+=min(max(gt-g,-.035),.035); yl+=g*ST; e=abs(yl-h1); c+=min(max(0,e-1.5),4.)*.08
        if n%2==0:
            m=1.
            for q in range(pads.shape[0]):
                r=math.hypot(x-pads[q,0],z-pads[q,1])/pads[q,2]
                if r<1: m=0.
            o=occ[int((z+2048)/4),int((x+2048)/4)]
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
T=[  # lanes fan out so every trail has its own face of the mountain
 ('long-division','summit','upper', -60,  -25, [(-60,-1480),(-360,-1350),(-540,-1180),(-470,-1000),(-260,-850),(-170,-650)],110,1800,(12,17),(50,105),(0,0),80,.24),
 ('fine-print','summit','upper',      0,   0, [(0,-1480),(-70,-1250),(-90,-950),(-100,-700),(-120,-600)],130,1900,(9,14),(45,120),(.5,.6),52,.26),
 ('easement','summit','upper',       60, 30, [(40,-1480),(440,-1340),(680,-1160),(640,-960),(300,-830),(-20,-740),(-100,-610)],150,3100,(10.5,15),(50,160),(.5,.7),76,.13),
 ('load-bearing','upper','mid',       5,   0, [(-110,-520),(-70,-280),(20,0),(60,250),(110,450)],105,2050,(17,23),(110,210),(.0,0),90,.24),
 ('night-shift','upper','mid',      -95, -70, [(-200,-500),(-560,-330),(-740,-80),(-620,140),(-280,300),(80,450)],170,3300,(10.5,15),(50,170),(.5,.7),78,.13),
 ('carry-the-one','upper','mid',     70,  70, [(0,-480),(440,-330),(720,-60),(640,160),(380,320),(170,450)],170,2900,(13,18),(115,200),(.3,.25),90,.17),
 ('tailings','mid','yard',          -70, -40, [(60,550),(-280,700),(-600,850),(-650,1000),(-540,1090),(-430,1150)],130,1700,(13,20),(75,160),(.4,.4),70,.22),
 ('surplus','mid','village',         65,  40, [(200,520),(560,720),(700,960),(520,1220),(140,1480),(20,1620)],180,2900,(12,18),(70,170),(.45,.5),80,.16),
 ('short-notice','yard','village',   35, -40, [(-400,1180),(-330,1300),(-220,1420),(-130,1540),(-60,1620)],110,1150,(12,17),(110,190),(0,0),80,.14),
]
only=sys.argv[1:] if len(sys.argv)>1 and sys.argv[1]!='-v' else None
occ=np.zeros((1024,1024),np.float32); plan={}; fail=False
pads=np.array([[v[0],v[1],{'summit':40,'upper':30,'mid':44,'yard':40,'village':50}[k]] for k,v in HUB.items()],float)
import itertools
# Trails that share a hub fight for the ground below it, so each leg tries every placement order and keeps the cheapest.
def route(order,occ,plan):
    total=0.
    for nm,a,b,sd,ed,lane,half,L,R,Tr,wig,wl,gmax in sorted([t for t in T if t[0] in order],key=lambda t:order.index(t[0])):
        ax,az,ay=HUB[a]; bx,bz,by=HUB[b]; r0=16; sx,sz=ax+math.sin(D(sd))*r0,az+math.cos(D(sd))*r0
        ex,ez=bx+math.sin(D(ed))*20,bz-math.cos(D(ed))*20
        shs=np.array([D(sd),D(sd+20),D(sd-20)]); lane=np.array(lane,float)
        ey=float(bil(Hm,ex,ez)); c=1e9
        for sd2 in range(8):
            c2,P2=beam(100+sd2,Hs,Hm,GX,GZ,sx,sz,shs,ex,ez,ey,lane,float(half),float(L),float(R[0]),float(R[1]),float(Tr[0]),float(Tr[1]),np.array(wig,float),float(wl),gmax,ST,occ,pads,19.,60,50)
            if c2<c: c,P=c2,P2
            if c<1e8 and sd2+1>=int(os.environ.get('SEEDS','4')): break
        if c>1e8: (print(nm+': no line found',flush=True))
        total+=min(c,1e5)
        if c>1e8: continue
        P=np.vstack([P,[ex,ez]]) if len(P) else P
        print(f'{nm:14s} cost {c:7.2f} len {len(P)*ST:6.0f} drop {bil(Hm,sx,sz)-ey:6.1f} grade {(bil(Hm,sx,sz)-ey)/max(1,len(P)*ST)*100:.1f}%',flush=True)
        for x,z in P:                                   # keep-out corridor for the trails that follow
            u,v=int((x+2048)/4),int((z+2048)/4)
            for dv in range(-6,7):
                for du in range(-6,7):
                    r=math.hypot(du,dv)*4
                    if r<24: occ[v+dv,u+du]=max(occ[v+dv,u+du],1. if r<20 else .4)
        plan[nm]=dict(a=a,b=b,p=[[round(float(x),2),round(float(z),2)] for x,z in P[::3]]+[[round(ex,2),round(ez,2)]])
    return total
LEGS=[('easement','long-division','fine-print'),('load-bearing','night-shift','carry-the-one'),('tailings','surplus'),('short-notice',)]
for leg in LEGS:
    best=None
    for order in itertools.permutations(leg):
        o2,p2=occ.copy(),dict(plan); tot=route(order,o2,p2); print('--',order,round(tot,1),flush=True)
        if best is None or tot<best[0]: best=(tot,o2,p2)
    occ,plan=best[1],best[2]
fail=len(plan)<len(T)
js='// GENERATED by tools/build_trails.py — flagged centrelines (x,z every 6 m), hubs [x,z,y].\n'
js+='export const HUBS = '+json.dumps(HUB)+';\nexport const PLAN = {\n'
if fail: print('network incomplete, plan not written')
plan={t[0]:plan[t[0]] for t in T if t[0] in plan}
for k,v in plan.items(): js+=f"  '{k}': {{ from: '{v['a']}', to: '{v['b']}', p: ["+','.join(f'{a:g},{b:g}' for a,b in v['p'])+'] },\n'
if not fail: open(ROOT+'/src/world/trailPlan.js','w').write(js+'};\n')
if '-v' in sys.argv:
    from PIL import Image,ImageDraw
    im=Image.open('/tmp/hill.png').convert('RGB').resize((1536,1536)); d=ImageDraw.Draw(im)
    col=dict(zip([t[0] for t in T],['#111','#222','#4d4','#c22','#6f6','#48f','#000','#6af','#fa3']))
    for k,v in plan.items(): d.line([((x+2048)/4096*1536,(z+2048)/4096*1536) for x,z in v['p']],fill=col[k],width=3)
    im.crop((400,180,1136,1460)).save('/tmp/plan.png')
