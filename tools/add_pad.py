#!/usr/bin/env python3
"""python3 tools/add_pad.py <map> <name> <x> <z> [r]: levels a pad for a new hub in mountain.bin and adds it to the plan's hubs (run once, before build_trails.py)."""
import sys,struct,json,re,os,numpy as np
R=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); M,name,X,Z=sys.argv[1],sys.argv[2],float(sys.argv[3]),float(sys.argv[4]); r0=float(sys.argv[5]) if len(sys.argv)>5 else 24
B=f'{R}/assets/world/{M}/mountain.bin'; b=bytearray(open(B,'rb').read()); N,lo,hi=struct.unpack('<Iff',b[4:16]); H=lo+np.frombuffer(bytes(b),'<u2',N*N,16).reshape(N,N).astype(float)*(hi-lo)/65535
ax=(np.arange(N)-(N-1)/2)*4; d=np.hypot(ax[None]-X,ax[:,None]-Z); y=float(H[d<r0].mean()); t=np.clip((d-r0*.7)/(r0*2.6),0,1); w=1-t*t*(3-2*t); H=H*(1-w)+(y-.05*(ax[:,None]-Z))*w
b[16:16+2*N*N]=np.round((H-lo)/(hi-lo)*65535).astype('<u2').tobytes(); open(B,'wb').write(b)
P=f'{R}/src/maps/{M}_plan.js'; s=open(P).read(); h=json.loads(re.search(r'HUBS = (\{.*?\});',s).group(1)); v=h.pop('village'); h[name]=[X,Z,y]; h['village']=v; s=re.sub(r'HUBS = \{.*?\};',lambda m:'HUBS = '+json.dumps(h)+';',s); open(P,'w').write(s); json.dump(h,open(f'/tmp/{M}_hubs.json','w')); print(name,round(y,1))
