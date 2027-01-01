#!/usr/bin/env python3
"""Gives trails ground to stand on: where the routed line would need a tall embankment to reach its hub, raise a broad
natural-looking spur underneath instead. Edits /tmp/lw_h.npy and assets/world/mountain.bin in place.
Pipeline: build_mountain.py -> build_trails.py -> settle_terrain.py -> build_trails.py -> bake_trails.mjs"""
import numpy as np, re, json, struct, os
from scipy.ndimage import gaussian_filter, map_coordinates
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); M=os.environ['LOAM_MAP']; B=ROOT+f'/assets/world/{M}/mountain.bin'; b0=open(B,'rb').read(); N,lo,hi=struct.unpack('<Iff',b0[4:16]); SZ=(N-1)*4.; HS=SZ/2; H=lo+np.frombuffer(b0,'<u2',N*N,16).reshape(N,N).astype(float)*(hi-lo)/65535; C=4.
ax=np.linspace(-HS,HS,N); src=open(ROOT+f'/src/maps/{M}_plan.js').read(); U=np.zeros_like(H)
for nm,p in re.findall(r"'([\w-]+)': \{.*?p: \[([^\]]*)\]",src):
    if os.environ.get('ONLY') and nm not in os.environ['ONLY'].split(','): continue
    P=np.array([float(v) for v in p.split(',')]).reshape(-1,2); h=map_coordinates(H,[(P[:,1]+HS)/C,(P[:,0]+HS)/C],order=1); y=h.copy(); d=np.hypot(*np.diff(P,axis=0).T)
    for i in range(len(y)-2,-1,-1): y[i]=max(y[i],y[i+1]+.035*d[i])
    f=y-h; n=0
    for i in np.where(f>1.5)[0]:
        x0,z0=P[i]; R=190; a=slice(max(0,int((z0-R+HS)/C)),int((z0+R+HS)/C)); b=slice(max(0,int((x0-R+HS)/C)),int((x0+R+HS)/C)); r=np.hypot(ax[b][None,:]-x0,ax[a][:,None]-z0)
        t=np.clip((R-r)/110,0,1); U[a,b]=np.maximum(U[a,b],(y[i]-np.maximum(0,r-14)*.42-H[a,b])*t*t*(3-2*t)); n+=1
    print(nm,'raised points',n,'max',round(float(f.max()),1))
D=U; D=gaussian_filter(D,5)*.35+gaussian_filter(D,2)*.65; H=H+D; pass
b=bytearray(open(B,'rb').read()); lo,hi=float(H.min()),float(H.max()); b[8:16]=struct.pack('<ff',lo,hi); b[16:16+2*N*N]=np.round((H-lo)/(hi-lo)*65535).astype('<u2').tobytes(); open(B,'wb').write(b)
h=json.load(open('/tmp/'+M+'_hubs.json'))
for k,v in h.items(): v[2]=float(map_coordinates(H,[[(v[1]+HS)/C],[(v[0]+HS)/C]],order=1)[0])
json.dump(h,open('/tmp/'+M+'_hubs.json','w'))
