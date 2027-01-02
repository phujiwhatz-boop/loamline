#!/usr/bin/env python3
"""python3 tools/build_map.py redshelf|kettle|grandstand [-v] — sculpts one of the newer mountains -> assets/world/<map>/mountain.bin and its hub heights.
Same recipe as Northfork (authored shape, then rivers and creep), different geology."""
import numpy as np, struct, sys, os, json
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from terrain_lib import *
from scipy.ndimage import gaussian_filter, zoom
from scipy.interpolate import PchipInterpolator
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); MAP=sys.argv[1]
S=dict(redshelf=4096.,kettle=6144.,grandstand=2048.,poplar=2048.,bluecow=2048.)[MAP]; NF=int(S/4)+1; N=int(S/8)+1; C=S/(N-1)
ax=np.linspace(-S/2,S/2,N); X,Z=np.meshgrid(ax,ax)
def carve(H,K,base,creep,its,keep,dt=1.6):
    H0=H.copy()
    for it in range(its):
        if it%8==0: H=fill(H,N,.01)
        A=spl(H,K,.42,dt,C,base).reshape(N,N); H=H+keep*(H0-H); H=(1-creep)*H+creep*gaussian_filter(H,1.0)
    return H,np.log2(A/(C*C))
def refine(H,flow):
    return zoom(H,NF/N,order=3,grid_mode=False,mode='nearest'),zoom(flow,NF/N,order=1)
def pads(H,X,Z,HUBS,R,fixed):
    out={}
    for k,(hx,hz) in HUBS.items():
        r=np.hypot(X-hx,Z-hz); y=fixed.get(k,float(np.mean(H[r<(R[k]*1.6 if k=='summit' else 140)]))); w=1-ss(R[k]*.55,R[k]*3.6,r); H=H*(1-w)+(y-.05*(Z-hz))*w; out[k]=y
    return H,out
if MAP=='redshelf':
    BASE=-30.; LAKE=None; HUBS=dict(summit=(0,-1480),shelf=(-120,-430),wash=(160,610),village=(0,1650)); RAD=dict(summit=46,shelf=44,wash=42,village=90)
    wx=X+190*fbm(X,Z,1100,311,3); wz=Z+170*fbm(X,Z,1000,321,3)
    P=PchipInterpolator([-2400,-1900,-1620,-1480,-1380,-1050,-640,-430,-300,80,420,610,760,1150,1480,1700,2400],[770,758,738,718,686,590,466,438,408,322,232,212,184,100,48,40,34])
    H=P(wz*.55+Z*.45)
    # long fins and side canyons running down the hill; the middle of the face stays broad enough to ride
    g=gnoise(wx*1.0,wz*.42,300,331)+.45*gnoise(wx,wz*.5,140,332); H+=(1-2.6*np.abs(g))*(11+25*ss(620,1050,np.abs(X)))*ss(-1560,-1000,Z)*(1-ss(900,1450,Z))
    H+=fbm(X,Z,700,341,4)*26*(1-.6*ss(1200,1600,Z))
    fl=ss(1050,1750,np.abs(X)+150*gnoise(X,Z,800,351)); H+=fl*(150+110*ss(-.1,.5,gnoise(X,Z,620,361)))*(1-.35*ss(600,1900,Z))
    H,flow=carve(H,.010,BASE,.16,46,.03)
    # bedding: hard layers stand as cliffs, soft ones slump into ramps. Noise decides where the cliffs are broken down.
    step=46.; q=(H+14*gnoise(X,Z,1500,371))/step; f=q-np.floor(q); hard=.22; terr=(np.floor(q)+np.where(f<1-hard,f*.38/(1-hard),.38+(f-(1-hard))*.62/hard))*step-14*gnoise(X,Z,1500,371)
    cl=ss(.02,.42,gnoise(X,Z,540,381)+.25*gnoise(X,Z,210,382)+.35*ss(700,1300,np.abs(X))); cl*=.16+.74*ss(560,980,np.abs(X)+90*gnoise(X,Z,400,383)); H=H*(1-cl)+terr*cl
    # lone buttes out on the flats and the flanks
    rng=np.random.default_rng(9); n=0
    while n<26:
        x,z=rng.uniform(-1900,1900),rng.uniform(-900,1900); r=rng.uniform(40,120)
        if abs(x)<880 or abs(z-1650)<0: continue
        d=np.hypot(X-x,(Z-z)*rng.uniform(.7,1.4))+18*gnoise(X,Z,130,400+n); top=rng.uniform(45,130); H=np.maximum(H,H+top*(1-ss(r*.75,r*1.05,d))+top*.35*(1-ss(r*.9,r*2.1,d))); n+=1
    H=gaussian_filter(H,.55); H,flow=refine(H,flow); ax=np.linspace(-S/2,S/2,NF); X,Z=np.meshgrid(ax,ax)
    H,hub=pads(H,X,Z,HUBS,RAD,dict(village=42.)); H=gaussian_filter(H,.6)
elif MAP=='poplar':
    # A flat valley floor beside a river road, and a field of clay somebody has been shovelling for thirty years.
    LAKE=None; HUBS=dict(summit=(0,-146),village=(0,168)); ax=np.linspace(-S/2,S/2,NF); X,Z=np.meshgrid(ax,ax)
    P=PchipInterpolator([-1100,-700,-420,-240,-170,-140,-131,-108,-60,0,60,112,150,200,420,1100],[120,78,62,55.5,54,53.2,52.4,48.9,46.9,44.3,41.7,39.5,38.3,37.8,35,24]); H=P(Z)
    w=ss(95,230,np.abs(X+8)); H=H*(1-w)+w*(46-.014*Z)                                            # off to the sides the valley keeps its own gentle fall
    east=ss(95,420,X+45*gnoise(X,Z,260,812)); H+=east*(150+90*gnoise(X,Z,420,813))+ss(420,950,X)*260*(1+.3*gnoise(X,Z,600,814))        # the big hillside over the road
    H+=ss(300,900,-X+60*gnoise(X,Z,380,815))*(140+60*gnoise(X,Z,500,816))+ss(480,1000,-Z)*150+ss(520,1000,Z)*70
    H+=fbm(X,Z,300,817,4)*20*ss(140,300,np.maximum(np.abs(X),np.abs(Z)-60))+ridged(X,Z,240,818,3)*26*east
    H=gaussian_filter(H,1.2); flow=np.full_like(H,4.); hub={}
    def flat(H,cx,cz,rx,rz,y,tilt=0.,soft=1.35):
        q=np.maximum(np.abs(X-cx)/rx,np.abs(Z-cz)/rz); k=1-ss(1.,soft,q); return H*(1-k)+(y+tilt*(Z-cz))*k
    H=flat(H,2,-150,58,12,53.2); hub['summit']=53.2; H=flat(H,0,168,70,34,38.,-.004); hub['village']=38.
    PX,PZ=-97.,-32.; PY=44.6; H=flat(H,PX+18,PZ+22,31,35,PY)                                          # the pump track stands on its own level pad
    F=[(PX+26,PZ),(PX,PZ),(PX,PZ+44),(PX+12,PZ+44),(PX+12,PZ+12),(PX+24,PZ+12),(PX+24,PZ+44),(PX+36,PZ+44),(PX+36,PZ),(PX+12,PZ)]
    def rounded(F,R,st):
        F=np.array(F,float); out=[F[0]]
        for a,b,c in zip(F,F[1:],F[2:]):
            u,v=(a-b)/np.linalg.norm(a-b),(c-b)/np.linalg.norm(c-b); t=np.arccos(np.clip(u@v,-1,1)); d=min(R/np.tan(t/2),.5*np.linalg.norm(a-b) if np.linalg.norm(a-b)<20 else 99); r=d*np.tan(t/2)
            m=(u+v)/max(1e-6,np.linalg.norm(u+v)); o=b+m*r/np.sin(t/2); p,q=b+u*d-o,b+v*d-o; a0=np.arctan2(p[1],p[0]); da=(np.arctan2(q[1],q[0])-a0+np.pi)%(2*np.pi)-np.pi
            out+=[o+r*np.array([np.cos(a0+da*k),np.sin(a0+da*k)]) for k in np.linspace(0,1,9)]
        D=np.vstack(out+[F[-1]]); s=np.r_[0,np.cumsum(np.hypot(*np.diff(D,axis=0).T))]; n=int(round(s[-1]/st)); k=np.linspace(0,s[-1],n+1); return np.c_[np.interp(k,s,D[:,0]),np.interp(k,s,D[:,1])],s[-1]
    LINES=[('first-hits',-35.,-116,116),('baby-teeth',-26.5,-118,116),('allowance',-18.,-122,116),('growth-spurt',-9.5,-124,116),('back-to-back',-1.,-129,116),('big-talk',7.5,-133,118),('deep-end',17.5,-145,122)]
    PL={nm:(np.c_[np.full(int((z1-z0)/6)+1,x),np.linspace(z0,z1,int((z1-z0)/6)+1)],z1-z0) for nm,x,z0,z1 in LINES}
    PL['side-door']=rounded([(29,-128),(29,-92),(43,-62),(29,-28),(43,8),(29,44),(40,76),(40,118)],20,5)
    PL['round-trip']=rounded(F,6,2.)
    js='// GENERATED by tools/build_map.py poplar.\nexport const HUBS = '+json.dumps({k:[*HUBS[k],hub[k]] for k in HUBS})+';\nexport const PLAN = {\n'
    for nm,(p,L) in PL.items(): print(f'{nm:14s} {L:6.0f} m'); js+=f"  '{nm}': {{ from: 'summit', to: 'village', p: ["+','.join(f'{x:.2f},{z:.2f}' for x,z in p)+'] },\n'
    open(ROOT+'/src/maps/poplar_plan.js','w').write(js+'};\n')
elif MAP=='bluecow':
    # A cattle ranch on the shoulder of a big range. Somebody brought excavators: a start hill you fall off, then one long even slope of enormous jumps.
    LAKE=None; HUBS=dict(summit=(0,-338),village=(0,372)); ax=np.linspace(-S/2,S/2,NF); X,Z=np.meshgrid(ax,ax)
    P=PchipInterpolator([-1100,-760,-520,-400,-352,-322,-312,-262,-235,-200,0,150,290,330,420,620,1100],[470,352,272,243,238,237,234,203,194,186.5,146.5,116.5,89,84,80,68,40]); H=P(Z+16*fbm(X,Z,520,911,3)*ss(150,330,np.abs(X)))
    w=ss(150,420,np.abs(X)+40*gnoise(X,Z,320,912)); H+=w*(26+20*gnoise(X,Z,380,913))+ss(380,950,-X)*300*(1+.3*gnoise(X,Z,560,914))+ss(560,1000,X)*120*(1+.4*gnoise(X,Z,500,915))
    H+=fbm(X,Z,360,916,4)*30*ss(150,340,np.maximum(np.abs(X),np.abs(Z)-250))+ridged(X,Z,300,917,4)*70*ss(420,800,np.maximum(-X,-Z-60)); H=gaussian_filter(H,1.4); flow=np.full_like(H,4.); hub={}
    for k,(cx,cz,rx,rz) in dict(summit=(0,-338,96,17),village=(0,372,120,42)).items():
        y=237. if k=='summit' else 81.; q=np.maximum(np.abs(X-cx)/rx,np.abs(Z-cz)/rz); m=1-ss(1.,1.5,q); H=H*(1-m)+y*m; hub[k]=y
    LINES=[('calf-crossing',-62.),('milk-run',-31.),('holy-cow',0.),('udder-chaos',32.),('over-the-moon',68.)]
    js='// GENERATED by tools/build_map.py bluecow.\nexport const HUBS = '+json.dumps({k:[*HUBS[k],hub[k]] for k in HUBS})+';\nexport const PLAN = {\n'
    for nm,x in LINES: js+=f"  '{nm}': {{ from: 'summit', to: 'village', p: ["+','.join(f'{x:.2f},{z:.2f}' for z in np.arange(-330,338,6.))+'] },\n'
    open(ROOT+'/src/maps/bluecow_plan.js','w').write(js+'};\n')
elif MAP=='grandstand':
    # A bowl somebody mowed: start decks along the top, one even slope, an arena at the bottom with banks for people to sit on.
    from routes import ROUTES
    LAKE=None; HUBS=dict(summit=(0,-350),village=(0,372)); ax=np.linspace(-S/2,S/2,NF); X,Z=np.meshgrid(ax,ax)
    wz=Z+22*fbm(X,Z,520,711,3)*ss(0,120,np.minimum(Z+270,260-Z))
    P=PchipInterpolator([-1100,-760,-560,-400,-330,-285,-200,0,150,245,300,440,560,1100],[300,262,214,172,166,163,146,98,60,38,32,30,36,58]); H=P(wz)
    H+=26*np.exp(-((X+205)/85)**2-((Z+392)/62)**2)                                             # the downhill starts a little higher than the rest
    H+=ss(360,900,np.abs(X)+50*gnoise(X,Z,420,712))*(95+45*gnoise(X,Z,600,713))+fbm(X,Z,420,714,4)*16*ss(330,520,np.abs(X))+fbm(X,Z,500,715,4)*40*ss(-430,-760,Z)
    q=np.hypot(X/150,(Z-362)/78); H+=7*ss(1.15,1.6,q)*(1-ss(1.9,2.6,q))*ss(330,400,Z)            # crowd banks round the arena
    H=gaussian_filter(H,3); flow=np.full_like(H,4.); hub={}
    for k,(hx,hz),rx,rz in [('summit',HUBS['summit'],175,34),('village',HUBS['village'],140,62)]:
        y=float(H[(np.hypot(X-hx,Z-hz)<30)].mean()); w=1-ss(.8,1.45,np.hypot((X-hx)/rx,(Z-hz)/rz)); H=H*(1-w)+(y-.03*(Z-hz))*w; hub[k]=y
    def course(R,F):                                    # flags -> round corners -> a point every 6 m
        F=np.array(F,float); out=[F[0]]
        for a,b,c in zip(F,F[1:],F[2:]):
            u,v=(a-b)/np.linalg.norm(a-b),(c-b)/np.linalg.norm(c-b); t=np.arccos(np.clip(u@v,-1,1)); d=min(R/np.tan(t/2),.49*np.linalg.norm(a-b),.49*np.linalg.norm(c-b)); r=d*np.tan(t/2)
            m=(u+v)/max(1e-6,np.linalg.norm(u+v)); o=b+m*r/np.sin(t/2); p,q=b+u*d-o,b+v*d-o; a0=np.arctan2(p[1],p[0]); da=(np.arctan2(q[1],q[0])-a0+np.pi)%(2*np.pi)-np.pi
            out+=[o+r*np.array([np.cos(a0+da*k),np.sin(a0+da*k)]) for k in np.linspace(0,1,9)]
        D=np.vstack(out+[F[-1]]); s=np.r_[0,np.cumsum(np.hypot(*np.diff(D,axis=0).T))]; n=int(round(s[-1]/6)); k=np.linspace(0,s[-1],n+1); return np.c_[np.interp(k,s,D[:,0]),np.interp(k,s,D[:,1])],s[-1]
    js='// GENERATED by tools/build_map.py grandstand from the flags in tools/routes.py.\nexport const HUBS = '+json.dumps({k:[*HUBS[k],hub[k]] for k in HUBS})+';\nexport const PLAN = {\n'
    for nm,a,b_,R,F in ROUTES['grandstand']['courses']:
        p,L=course(R,F); print(f'{nm:14s} {L:6.0f} m'); js+=f"  '{nm}': {{ from: '{a}', to: '{b_}', p: ["+','.join(f'{x:.2f},{z:.2f}' for x,z in p)+'] },\n'
    open(ROOT+'/src/maps/grandstand_plan.js','w').write(js+'};\n')
else:
    BASE=18.; LAKE=dict(x=-760.,z=2640.,rx=420.,rz=230.); HUBS=dict(summit=(0,-2420),upper=(160,-1330),mid=(-160,-90),yard=(520,1230),village=(0,2430)); RAD=dict(summit=40,upper=46,mid=50,yard=42,village=90)
    wx=X+190*fbm(X,Z,1300,511,3); wz=Z+150*fbm(X,Z,1400,521,3)
    P=PchipInterpolator([-3400,-2900,-2600,-2420,-2300,-1950,-1520,-1330,-1180,-700,-280,-90,80,560,1040,1230,1400,1900,2250,2500,3200],[960,1290,1450,1500,1462,1310,1120,1085,1050,860,670,640,604,455,300,268,236,104,38,25,30])
    H=P(wz-95*np.sin(X/700)*ss(0,-2400,Z))
    ang=np.arctan2(wx,(wz+3500)); H+=(np.cos(ang*14.5+.9)+.45*np.cos(ang*27+.4))*78*ss(-2450,-1600,Z)*(1-ss(1300,2200,Z))*(.75+.5*gnoise(X,Z,1000,577))
    H+=-70*(1-np.cos(X/430))*.5*np.exp(-((Z+2420)/340)**2)*ss(80,430,np.abs(X)); H+=45*np.exp(-np.hypot(X,Z+2450)/170.)
    def arete(x0,z0,x1,z1,h,w):
        dx,dz=x1-x0,z1-z0; t=np.clip(((wx-x0)*dx+(wz-z0)*dz)/(dx*dx+dz*dz),0,1); return h*np.exp(-(np.hypot(wx-x0-t*dx,wz-z0-t*dz)/w)**1.3)*(1-ss(.5,1,t))
    H+=arete(-60,-2420,-900,-1250,120,160)+arete(80,-2410,980,-1300,120,165)+arete(-900,-2560,-1700,-900,190,220)+arete(960,-2560,1780,-800,190,220)
    fl=ss(1700,2900,np.abs(X)+140*gnoise(X,Z,900,505)); H+=fl*(360+240*ridged(X,Z,1200,531,3))*(1-.7*ss(900,2700,Z))
    H+=fbm(X,Z,800,541,5,.48)*46*(1-.72*ss(1900,2400,Z))+ridged(X,Z,380,561,4)*19*(1-ss(1100,2100,Z)); H=np.maximum(H,8)
    H,flow=carve(H,.017,BASE,.34,60,.018); H=gaussian_filter(H,.9); H,flow=refine(H,flow); ax=np.linspace(-S/2,S/2,NF); X,Z=np.meshgrid(ax,ax)
    rock=ss(1100,1240,H); H+=rock*ridged(X,Z,120,571,3)*7.5
    r=np.hypot(X*.62,Z+2300); w=(1-ss(260,540,r))*ss(-2560,-2450,Z); H=H*(1-w)+gaussian_filter(H,14)*w
    H+=62*np.exp(-((X-340)/190)**2-((Z+1500)/230)**2)          # an old rock slide fills the head of the east gully, so lines can reach the upper hub from that side
    H,hub=pads(H,X,Z,HUBS,RAD,dict(village=28.))
    q=np.hypot((X-LAKE['x'])/LAKE['rx'],(Z-LAKE['z'])/LAKE['rz'])*(1+.10*gnoise(X,Z,230,581)+.05*gnoise(X,Z,90,582)); bed=BASE-9*(1-np.clip(q,0,1)**2.4); shore=BASE+(q-1)*24
    H=np.where(q<1,np.minimum(H,bed),H); w=ss(1.55,1.0,q); H=np.where(q>=1,H*(1-w)+np.maximum(np.minimum(H,shore),BASE+.02)*w,H); H=np.where(q>1,np.maximum(H,BASE+.4*np.clip((q-1)*8,0,1)),H); H=gaussian_filter(H,.7)
out=f'{ROOT}/assets/world/{MAP}'; os.makedirs(out,exist_ok=True); lo,hi=float(H.min()),float(H.max())
q16=np.round((H-lo)/(hi-lo)*65535).astype('<u2'); f8=np.clip((gaussian_filter(flow,.8)[::2,::2])/18*255,0,255).astype('u1')
open(out+'/mountain.bin','wb').write(b'LMTN'+struct.pack('<Iff',NF,lo,hi)+q16.tobytes()+f8.tobytes()); json.dump({k:[*HUBS[k],hub[k]] for k in HUBS},open(f'/tmp/{MAP}_hubs.json','w'))
CC=S/(NF-1); gz,gx=np.gradient(H,CC); sl=np.hypot(gx,gz); print(MAP,NF,'range',round(lo),round(hi),'hubs',{k:round(v) for k,v in hub.items()},'slope pct',np.percentile(sl,[10,50,90,99]).round(2))
from PIL import Image
n=np.stack([-gx,np.ones_like(H),-gz],-1); n/=np.linalg.norm(n,axis=-1,keepdims=True); L=np.clip(n@(np.array([-.55,.55,-.45])/np.linalg.norm([.55,.55,.45])),0,1)
base=np.array([.78,.45,.3]) if MAP=='redshelf' else np.where(H[...,None]>1180,np.array([.9,.92,.95]),np.array([.42,.47,.33])); im=base*(.2+1.1*L[...,None])
if LAKE: im[H<=BASE]=(.15,.3,.45)
Image.fromarray((np.clip(im,0,1)*255).astype('u1')).resize((1024,1024)).save(f'/tmp/{MAP}.png')
