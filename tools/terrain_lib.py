"""Noise, river carving and depression filling shared by the mountain sculptors."""
import numpy as np
from numba import njit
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

