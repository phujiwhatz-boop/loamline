#!/usr/bin/env python3
"""Sculpts the Loamline mountain offline -> assets/world/mountain.bin (+ /tmp/lw_h.npy for the router).

The macro shape is authored (summit crest, hub benches, flanking ridges, lake basin); rivers and hillslope
creep then carve it, which is what makes spurs and valleys line up the way real ones do.
Layout of mountain.bin (little endian): 'LMTN', u32 n, f32 hmin, f32 hmax, u16[n*n] height, u8[m*m] flow, m=(n-1)/2+1
"""
import numpy as np, struct, sys, os
from numba import njit
from scipy.ndimage import gaussian_filter, zoom
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S=4096.; LAKE_Y=18.
NF=1025; N=513; C=S/(N-1)       # sculpt coarse, refine later
ax=np.linspace(-S/2,S/2,N); X,Z=np.meshgrid(ax,ax)          # H[iz,ix]
rng=np.random.default_rng(1093)
ss=lambda a,b,x:(lambda t:t*t*(3-2*t))(np.clip((x-a)/(b-a),0,1))

def gnoise(X,Z,wl,seed):
    """Quintic gradient noise, roughly -1..1."""
    r=np.random.default_rng(seed); G=r.uniform(0,2*np.pi,(256,256)); gx,gz=np.cos(G),np.sin(G)
    x=X/wl+97.3; z=Z/wl+53.7; i=np.floor(x).astype(int); j=np.floor(z).astype(int); u=x-i; v=z-j
    f=lambda t:t*t*t*(t*(t*6-15)+10)
    def d(a,b): I=(i+a)&255; J=(j+b)&255; return gx[J,I]*(u-a)+gz[J,I]*(v-b)
    U,V=f(u),f(v); a=d(0,0)+(d(1,0)-d(0,0))*U; b=d(0,1)+(d(1,1)-d(0,1))*U
    return (a+(b-a)*V)*1.5
def fbm(X,Z,wl,seed,o=4,g=.5): return sum(gnoise(X,Z,wl/2**k,seed+k)*g**k for k in range(o))
def ridged(X,Z,wl,seed,o=4): return sum((1-2*np.abs(gnoise(X,Z,wl/2**k,seed+k)))*.5**k for k in range(o))

wx=X+130*fbm(X,Z,900,11,3); wz=Z+110*fbm(X,Z,1000,21,3)
# --- south face: pchip-like monotone profile with gentle benches where the hubs sit
from scipy.interpolate import PchipInterpolator
P=PchipInterpolator([-2300,-1900,-1640,-1500,-1395,-1150,-700,-520,-100,330,520,900,1140,1290,1600,1850,2400],
                    [ 560,  760,  845,  880,  845,  752,  634, 604, 462,335,303, 188,122, 100, 30, 25, 30])
crestz=-60*np.sin(X/520)-70*(X/1000)**2*np.sign(1)            # crest bows back at the sides
H=P(wz-crestz*ss(200,-1500,Z))
# spurs radiating off the summit: valleys get lower, spurs higher, strongest mid-slope
ang=np.arctan2(wx,(wz+2350)); lobe=np.cos(ang*13.2+.5)+.4*np.cos(ang*23+1.9)
mid=ss(-1520,-950,Z)*(1-ss(900,1500,Z))
H+=lobe*52*mid*(.75+.5*gnoise(X,Z,800,77))
# crest: saddles and subsidiary summits
H+=-38*(1-np.cos(X/330*1.0))*.5*np.exp(-((Z+1500)/260)**2)*ss(60,350,np.abs(X))
H+=26*np.exp(-np.hypot(X,Z+1500)/150.)
# two bold aretes drop off the summit and frame the upper bowl
def arete(x0,z0,x1,z1,h,w):
    dx,dz=x1-x0,z1-z0; t=np.clip(((wx-x0)*dx+(wz-z0)*dz)/(dx*dx+dz*dz),0,1)
    return h*np.exp(-(np.hypot(wx-x0-t*dx,wz-z0-t*dz)/w)**1.35)*(1-ss(.55,1,t))
H+=arete(-40,-1500,-560,-650,62,130)+arete(60,-1490,640,-640,60,135)+arete(-700,-1560,-1150,-500,95,150)+arete(760,-1560,1180,-380,95,150)
# flanking ranges rise toward both edges and enclose the basin; they run down-valley like real spurs
fl=ss(1150,2050,np.abs(X)+90*gnoise(X,Z,700,5)); H+=fl*(210+150*ridged(X,Z,900,31,3))*(1-.75*ss(700,1900,Z))
H+=fbm(X,Z,620,41,5,.48)*34*(1-.72*ss(1250,1600,Z))+ridged(X,Z,300,61,4)*13*(1-ss(900,1500,Z))
H=np.maximum(H,8)

HUBS={'summit':(0,-1500,0),'upper':(-120,-545,0),'mid':(130,500,0),'yard':(-420,1165,0),'village':(0,1650,0)}
LAKE=dict(x=560.,z=1745.,rx=330.,rz=185.)

@njit(cache=True)
def spl(H,K,m,dt,C,base):
    """One implicit stream-power step (Braun & Willett) with cheap carve-through routing. Returns drainage area."""
    n=H.shape[0]; NN=n*n; h=H.ravel(); rec=np.arange(NN); L=np.ones(NN)
    for j in range(1,n-1):
        for i in range(1,n-1):
            k=j*n+i
            if h[k]<=base: continue
            best=0.; 
            for dj in (-1,0,1):
                for di in (-1,0,1):
                    if di==0 and dj==0: continue
                    q=k+dj*n+di; l=C*(1.41421356 if di*dj!=0 else 1.); s=(h[k]-h[q])/l
                    if s>best: best=s; rec[k]=q; L[k]=l
    o=np.argsort(h); A=np.full(NN,C*C)
    for t in range(NN-1,-1,-1):
        k=o[t]
        if rec[k]!=k: A[rec[k]]+=A[k]
    for t in range(NN):
        k=o[t]; r=rec[k]
        if r==k: continue
        f=K*dt*A[k]**m/L[k]; h[k]=(h[k]+f*h[r])/(1+f)
    return A

@njit(cache=True)
def fill(H,n,eps):
    """Priority-flood-ish depression fill by repeated sweeps."""
    W=np.full_like(H,1e9); W[0,:]=H[0,:];W[-1,:]=H[-1,:];W[:,0]=H[:,0];W[:,-1]=H[:,-1]
    for it in range(400):
        ch=False
        for sw in range(4):
            js=range(1,n-1) if sw&1 else range(n-2,0,-1)
            for j in js:
                for ii in range(1,n-1):
                    i=ii if sw&2 else n-1-ii
                    if W[j,i]<=H[j,i]: continue
                    m=min(W[j-1,i],W[j+1,i],W[j,i-1],W[j,i+1],W[j-1,i-1],W[j+1,i+1],W[j-1,i+1],W[j+1,i-1])+eps
                    v=max(H[j,i],m)
                    if v<W[j,i]-1e-9: W[j,i]=v; ch=True
        if not ch: break
    return W

H0=H.copy(); A=None
for it in range(60):
    if it%8==0: H=fill(H,N,.01)
    A=spl(H,.016,.42,1.6,C,LAKE_Y).reshape(N,N)
    H=H+.018*(H0-H); k=.34; H=(1-k)*H+k*gaussian_filter(H,1.0)     # creep keeps valley walls broad, not slotted
print('carve',np.percentile(H0-H,[1,50,90,99]))
flow=np.log2(A/(C*C))
H=gaussian_filter(H,.9)
# refine to the shipping grid
H=zoom(H,(NF)/N,order=3,grid_mode=False,mode='nearest'); flow=zoom(flow,NF/N,order=1)
N=NF; C=S/(N-1); ax=np.linspace(-S/2,S/2,N); X,Z=np.meshgrid(ax,ax)
# bring back crag relief only up high where the crest should be rocky
rock=ss(770,880,H)
H+=rock*(ridged(X,Z,95,71,3)*5.5)
# open the summit bowl: trails need a broad shoulder to leave the top on, the crags stay to the sides and north
r=np.hypot(X*.62,Z+1400); w=(1-ss(230,470,r))*ss(-1600,-1520,Z); H=H*(1-w)+gaussian_filter(H,13)*w
# hub pads: broad natural benches, not discs stamped into the hill
hub_y={}
for k,(hx,hz,_) in HUBS.items():
    r=np.hypot(X-hx,Z-hz); R={'summit':34,'upper':46,'mid':50,'yard':42,'village':90}[k]
    core=r<R*.7; y=float(np.mean(H[core])) if k!='summit' else float(np.mean(H[core]))-2
    if k=='village': y=28.
    elif k!='summit': y=float(np.mean(H[r<140]))               # sit in the hill, not on a knob
    w=1-ss(R*.55,R*3.6,r); H=H*(1-w)+(y+(-.05*(Z-hz)))*w; hub_y[k]=y
# lake basin with a shelving beach
q=np.hypot((X-LAKE['x'])/LAKE['rx'],(Z-LAKE['z'])/LAKE['rz'])*(1+.10*gnoise(X,Z,230,81)+.05*gnoise(X,Z,90,82))
bed=LAKE_Y-9*(1-np.clip(q,0,1)**2.4)
shore=LAKE_Y+ (q-1)*24
H=np.where(q<1,np.minimum(H,bed),H); w=ss(1.55,1.0,q); H=np.where(q>=1,H*(1-w)+np.maximum(np.minimum(H,shore),LAKE_Y+.02)*w,H)
far=q>1.0; H=np.where(far,np.maximum(H,LAKE_Y+.4*np.clip((q-1)*8,0,1)),H)
H=gaussian_filter(H,.7)
print('hubs',hub_y,'range',H.min(),H.max())
np.save('/tmp/lw_h.npy',H.astype(np.float32)); np.save('/tmp/lw_flow.npy',flow)
lo,hi=float(H.min()),float(H.max()); q16=np.round((H-lo)/(hi-lo)*65535).astype('<u2')
f8=np.clip((gaussian_filter(flow,.8)[::2,::2])/18*255,0,255).astype('u1')
with open(ROOT+'/assets/world/mountain.bin','wb') as f: f.write(b'LMTN'+struct.pack('<Iff',N,lo,hi)+q16.tobytes()+f8.tobytes())
import json; json.dump({k:[HUBS[k][0],HUBS[k][1],hub_y[k]] for k in HUBS},open('/tmp/lw_hubs.json','w'))
if '-v' in sys.argv:
    from PIL import Image
    gz,gx=np.gradient(H,C); n=np.stack([-gx,np.ones_like(H),-gz],-1); n/=np.linalg.norm(n,axis=-1,keepdims=True)
    s=np.array([-.55,.55,-.45]); s/=np.linalg.norm(s); L=np.clip(n@s,0,1)
    slope=np.hypot(gx,gz); base=np.stack([.35+.25*rock,.42+.12*rock,.28+.3*rock],-1); im=base*(.25+1.2*L[...,None])
    im[H<=LAKE_Y]=(.15,.3,.45); cont=(np.floor(H/50)!=np.floor(np.roll(H,1,0)/50)); im[cont]*=.6
    Image.fromarray((np.clip(im,0,1)*255).astype('u1')).save('/tmp/hill.png')
    print('slope pct',np.percentile(slope,[10,50,90,99]))
