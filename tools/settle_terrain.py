#!/usr/bin/env python3
"""Gives trails ground to stand on: where the routed line would need a tall embankment to reach its hub, raise a broad
natural-looking spur underneath instead. Edits /tmp/lw_h.npy and assets/world/mountain.bin in place.
Pipeline: build_mountain.py -> build_trails.py -> settle_terrain.py -> build_trails.py -> bake_trails.mjs"""
import numpy as np, re, json, struct, os
from scipy.ndimage import gaussian_filter, map_coordinates
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); H=np.load('/tmp/lw_h.npy').astype(float); N=H.shape[0]; C=4096/(N-1)
ax=np.linspace(-2048,2048,N); src=open(os.environ.get('PLAN',ROOT+'/src/world/trailPlan.js')).read(); U=np.zeros_like(H)
for nm,p in re.findall(r"'([\w-]+)': \{.*?p: \[([^\]]*)\]",src):
    P=np.array([float(v) for v in p.split(',')]).reshape(-1,2); h=map_coordinates(H,[(P[:,1]+2048)/C,(P[:,0]+2048)/C],order=1); y=h.copy(); d=np.hypot(*np.diff(P,axis=0).T)
    for i in range(len(y)-2,-1,-1): y[i]=max(y[i],y[i+1]+.035*d[i])
    f=y-h; n=0
    for i in np.where(f>1.5)[0]:
        x0,z0=P[i]; R=190; a=slice(max(0,int((z0-R+2048)/C)),int((z0+R+2048)/C)); b=slice(max(0,int((x0-R+2048)/C)),int((x0+R+2048)/C)); r=np.hypot(ax[b][None,:]-x0,ax[a][:,None]-z0)
        t=np.clip((R-r)/110,0,1); U[a,b]=np.maximum(U[a,b],(y[i]-np.maximum(0,r-14)*.42-H[a,b])*t*t*(3-2*t)); n+=1
    print(nm,'raised points',n,'max',round(float(f.max()),1))
D=U; D=gaussian_filter(D,5)*.35+gaussian_filter(D,2)*.65; H=H+D; np.save('/tmp/lw_h.npy',H.astype(np.float32))
b=bytearray(open(ROOT+'/assets/world/mountain.bin','rb').read()); lo,hi=float(H.min()),float(H.max()); b[8:16]=struct.pack('<ff',lo,hi); b[16:16+2*N*N]=np.round((H-lo)/(hi-lo)*65535).astype('<u2').tobytes(); open(ROOT+'/assets/world/mountain.bin','wb').write(b)
h=json.load(open('/tmp/lw_hubs.json'))
for k,v in h.items(): v[2]=float(map_coordinates(H,[[(v[1]+2048)/C],[(v[0]+2048)/C]],order=1)[0])
json.dump(h,open('/tmp/lw_hubs.json','w'))
