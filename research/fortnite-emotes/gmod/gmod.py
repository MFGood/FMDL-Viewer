"""Converts the Fortnite emotes in "[wOS] The Ultimate Animation Pack" (Garry's Mod, Workshop item 3539161114) to .emote.

  python gmod.py <gmpublisher.gma> <output folder> [names, as in the pack: orange_justice zany ...]

For emotes that extractor can't read from the game. The pack plays them at 60 fps on Valve's biped, starting a frame
late. fit.json turns its bones into PES's; it was fitted on 110 emotes both sources have. On ones left out of the
fit, bones land about 5 degrees from the game's own (fingers 5-15) and the hips within 1 cm. The pack's upper arms and
thighs are rolled differently, so their roll comes from the way the elbow or knee bends instead.
"""
import json,os,re,struct,sys,numpy as np
HERE=os.path.dirname(os.path.abspath(__file__)); SK=json.load(open(os.path.join(HERE,'../../../assets/pes-skeleton.json'))); FIT=json.load(open(os.path.join(HERE,'fit.json')))
def cstr(b,o): return b[o:b.index(0,o)].decode('latin1')
class Mdl:
    def __init__(s,b):
        s.b=b; assert b[:4]==b'IDST'; s.version,=struct.unpack_from('<i',b,4)
        I=lambda o:struct.unpack_from('<i',b,o)[0]
        s.name=cstr(b,12); s.nb,s.bi=I(156),I(160); s.na,s.ai=I(180),I(184); s.ns,s.si=I(188),I(192)
        s.bones=[]
        for i in range(s.nb):
            o=s.bi+216*i; f=struct.unpack_from('<3f4f3f3f3f',b,o+32) # pos quat rot posscale rotscale
            s.bones.append(dict(name=cstr(b,o+I(o)),parent=I(o+4),pos=f[0:3],quat=f[3:7],rot=f[7:10],ps=f[10:13],rs=f[13:16]))
        s.anims=[]
        for i in range(s.na):
            o=s.ai+100*i
            s.anims.append(dict(o=o,name=cstr(b,o+I(o+4)),fps=struct.unpack_from('<f',b,o+8)[0],flags=I(o+12),frames=I(o+16),block=I(o+52),idx=I(o+56),secidx=I(o+80),secframes=I(o+84)))
        s.seqs=[]
        for i in range(s.ns):
            o=s.si+212*i; g=(I(o+68),I(o+72)); a=struct.unpack_from('<h',b,o+I(o+60))[0]
            s.seqs.append(dict(label=cstr(b,o+I(o+4)),flags=I(o+12),grid=g,anim=a))
    def value(s,o,frame):
        b=s.b; k=frame
        while True:
            valid,total=b[o],b[o+1]
            if total==0: return 0
            if k<total: break
            k-=total; o+=2+2*valid
        return struct.unpack_from('<h',b,o+2+2*min(k,valid-1))[0]
    def data(s,a,frame):
        "start of the bone list and the frame in it"
        b=s.b; I=lambda o:struct.unpack_from('<i',b,o)[0]
        if a['secframes']==0: assert a['block']==0,'external'; return a['o']+a['idx'],frame
        n=a['secframes']
        if a['frames']>n and frame==a['frames']-1: sec=a['frames']//n+1; fr=0
        else: sec=frame//n; fr=frame-sec*n
        o=a['o']+a['secidx']+8*sec; assert I(o)==0,'external'; return a['o']+I(o+4),fr
    def pose(s,a,frame):
        "local quaternions (x,y,z,w) and positions of every bone"
        b=s.b; Q=np.array([x['quat'] for x in s.bones]); P=np.array([x['pos'] for x in s.bones]); delta=a['flags']&4
        if delta: Q[:]=(0,0,0,1); P[:]=0
        o,fr=s.data(a,frame)
        while True:
            bone,fl,nx=struct.unpack_from('<BBh',b,o)
            if bone==255: break
            p=o+4; B=s.bones[bone]
            if fl&2:
                x,y,z=struct.unpack_from('<3H',b,p); neg=z>>15; z&=0x7fff; x=(x-32768)/32768; y=(y-32768)/32768; z=(z-16384)/16384
                w=max(0,1-x*x-y*y-z*z)**.5; Q[bone]=(x,y,z,-w if neg else w); p+=6
            elif fl&32:
                v,=struct.unpack_from('<Q',b,p); m=0x1fffff; x,y,z=[((v>>k&m)-1048576)/1048576.5 for k in(0,21,42)]; w=max(0,1-x*x-y*y-z*z)**.5; Q[bone]=(x,y,z,-w if v>>63 else w); p+=8
            elif fl&8:
                off=struct.unpack_from('<3h',b,p); e=[(s.value(p+off[i],fr)*B['rs'][i] if off[i] else 0)+(0 if fl&16 else B['rot'][i]) for i in range(3)]; p+=6
                (sr,sp,sy),(cr,cp,cy)=np.sin(np.array(e)/2),np.cos(np.array(e)/2)
                Q[bone]=(sr*cp*cy-cr*sp*sy,cr*sp*cy+sr*cp*sy,cr*cp*sy-sr*sp*cy,cr*cp*cy+sr*sp*sy)
            if fl&1:
                h=np.frombuffer(b[p:p+6],'<u2'); r=[]
                for v in h:  # valve float16
                    v=int(v); e=v>>10&31; m=v&1023; r.append((-1 if v>>15 else 1)*((1+m/1024)*2.0**(e-15) if e else m/1024*2.0**-14))
                P[bone]=r
            elif fl&4:
                off=struct.unpack_from('<3h',b,p); P[bone]=[(s.value(p+off[i],fr)*B['ps'][i] if off[i] else 0)+(0 if fl&16 else B['pos'][i]) for i in range(3)]
            if nx==0: break
            o+=nx
        return Q,P
def gma(path):
    "the .mdl files in a .gma: header, strings, a list of names and sizes, then the files' bytes"
    b=open(path,'rb').read(); assert b[:4]==b'GMAD'; o=21
    def text():
        nonlocal o; e=b.index(0,o); r=b[o:e].decode('utf8','replace'); o=e+1; return r
    while text(): pass # required content
    text(); text(); text(); o+=4; files=[]
    while struct.unpack_from('<I',b,o)[0]:
        o+=4; n=text(); files.append((n,struct.unpack_from('<q',b,o)[0])); o+=12
    o+=4
    for n,z in files:
        if n.endswith('.mdl'): yield n,b[o:o+z]
        o+=z

def qm(a,b):
    a,b=np.broadcast_arrays(a,b); x,y,z,w=np.moveaxis(a,-1,0); X,Y,Z,W=np.moveaxis(b,-1,0)
    return np.stack([w*X+x*W+y*Z-z*Y,w*Y-x*Z+y*W+z*X,w*Z+x*Y-y*X+z*W,w*W-x*X-y*Y-z*Z],-1)
qi=lambda q:q*np.array([-1,-1,-1,1])
def rot(q,v): return qm(qm(q,np.concatenate([v,np.zeros(v.shape[:-1]+(1,))],-1)),qi(q))[...,:3]
ang=lambda a,b:np.degrees(2*np.arccos(np.clip(np.abs((a*b).sum(-1)),0,1)))
F=['thumb_mata','thumb_mcp','thumb_pip']+[f'{f}_{j}' for f in('index','middle','ring','pinky') for j in('mata','mcp','pip','dip')]
ORDER=['dsk_hip','sk_belly','sk_chest','sk_neck','sk_head']; PAR={'dsk_hip':None,'sk_belly':'dsk_hip','sk_chest':'sk_belly','sk_neck':'sk_chest','sk_head':'sk_neck'}
for s in 'lr':
    for a,p in(('shoulder','sk_chest'),('upperarm',f'sk_shoulder_{s}'),('forearm',f'sk_upperarm_{s}'),('hand',f'sk_forearm_{s}'),('thigh','dsk_hip'),('leg',f'sk_thigh_{s}'),('foot',f'sk_leg_{s}')): ORDER.append(f'sk_{a}_{s}'); PAR[f'sk_{a}_{s}']=p
    for i,j in enumerate(F): ORDER.append(f'skh_{j}_{s}'); PAR[f'skh_{j}_{s}']=f'sk_hand_{s}' if j.endswith('mata') else f'skh_{F[i-1]}_{s}'
def world(m,a,frames):
    Q,P=map(np.array,zip(*[m.pose(a,f) for f in frames])); W=np.empty_like(Q); X=np.empty_like(P)
    for i,x in enumerate(m.bones):
        p=x['parent']
        if p<0: W[:,i],X[:,i]=Q[:,i],P[:,i]
        else: W[:,i]=qm(W[:,p],Q[:,i]); X[:,i]=X[:,p]+rot(W[:,p],P[:,i])
    return W,X
def child(b): return {'sk_upperarm':'sk_forearm','sk_thigh':'sk_leg'}[b[:-2]]+b[-2:]
gc={'sk_forearm':'sk_hand','sk_leg':'sk_foot'}
unit=lambda v:v/np.linalg.norm(v,axis=-1,keepdims=True)
off=lambda c,p:unit(np.array(SK[c]['pos'])-np.array(SK[p]['pos']))
def between(a,b): # shortest turn a->b
    q=np.concatenate([np.cross(a,b),1+(a*b).sum(-1,keepdims=True)],-1); return unit(q)
def hinge(b,W,Wk): # frame from the limb's direction and the child's, returns rotation world
    c=child(b); u=rot(W,np.broadcast_to(off(c,b),W.shape[:-1]+(3,))); g=gc[c[:-2]]+c[-2:]; v=rot(Wk,np.broadcast_to(off(g,c),Wk.shape[:-1]+(3,))); n=np.cross(u,v); return u,v,n
def basis(u,n):
    n=unit(n-(n*u).sum(-1,keepdims=True)*u); R=np.stack([u,n,np.cross(u,n)],-1); K=np.zeros(R.shape[:-2]+(4,4)); m=R
    K[...,0,0]=m[...,0,0]-m[...,1,1]-m[...,2,2];K[...,1,1]=m[...,1,1]-m[...,0,0]-m[...,2,2];K[...,2,2]=m[...,2,2]-m[...,0,0]-m[...,1,1];K[...,3,3]=m[...,0,0]+m[...,1,1]+m[...,2,2]
    for i,j,x in((0,1,m[...,0,1]+m[...,1,0]),(0,2,m[...,0,2]+m[...,2,0]),(1,2,m[...,1,2]+m[...,2,1]),(0,3,m[...,2,1]-m[...,1,2]),(1,3,m[...,0,2]-m[...,2,0]),(2,3,m[...,1,0]-m[...,0,1])): K[...,i,j]=K[...,j,i]=x
    return np.linalg.eigh(K)[1][...,-1]
A=np.array(FIT['axes']); O=ORDER.index; body=[b for b in ORDER if not b.startswith('skh')]; H={b:np.array(x['hinge']) for b,x in FIT['bones'].items() if 'hinge' in x}
def body_pose(W,names):
    "the pack's world rotations -> ours, [frame, bone]"
    q=np.stack([qm(qm(A,W[:,names.index(FIT['bones'][b]['source'])]),np.array(FIT['bones'][b]['turn'])) for b in ORDER],1)
    for b in H:
        c=child(b); u,v,n=hinge(b,q[:,O(b)],q[:,O(c)]); w=np.linalg.norm(n,axis=1)[:,None]; w=np.clip((w-.1)/.3,0,1); h=qm(basis(u,n+1e-9),H[b]); p=q[:,O(b)]; h=h*np.where((h*p).sum(1,keepdims=True)<0,-1,1); q[:,O(b)]=unit(p*(1-w)+h*w)
    return q
def loopat(q,h):
    "frame whose pose the last one returns to, if any"
    n=len(q)-1; bi=[O(b) for b in body]; e=np.array([ang(q[f,bi],q[n,bi]).mean()+100*abs(h[f,1]-h[n,1]) for f in range(max(1,n-20))]); f=int(e.argmin()); return (0 if e[0]<e[f]+15 else f),float(e[0]),float(e[f]),f
def last(g): return g//2-2 if g%2==0 else (g-1)//2
def convert(m,a):
    g=a['frames']; n=last(g); W,X=world(m,a,np.minimum(2*np.arange(n+1)+1,g-1))
    return body_pose(W,[b['name'] for b in m.bones]),rot(A,X[:,0])*FIT['scale']+np.array(FIT['offset'])
def write(path,q,h,loop):
    L=q.copy()
    for i,b in enumerate(ORDER):
        if PAR[b]: L[:,i]=qm(qi(q[:,O(PAR[b])]),q[:,i])
        s=np.sign((L[1:,i]*L[:-1,i]).sum(1)); L[1:,i]*=np.cumprod(np.where(s<0,-1,1))[:,None]
    n=len(q)-1; o=struct.pack('<4s5H',b'EMOT',1,30,n,loop,len(ORDER))
    def keys(t,near):
        ks=[0]; a=0
        while a<n:
            b=a+1
            while b+1<=n and b-a<60:
                i=np.arange(a+1,b+1); w=((i-a)/(b+1-a))[:,None]
                if not near(t[a]*(1-w)+t[b+1]*w,t[i]).all(): break
                b+=1
            ks.append(b); a=b
        return [0] if len(ks)==2 and near(t[ks[:1]],t[ks[1:]]).all() else ks
    ks=keys(h,lambda a,b:np.linalg.norm(a-b,axis=1)<.001); o+=struct.pack('<H',len(ks))+b''.join(struct.pack('<H3h',k,*np.clip(np.round(h[k]*4000),-32767,32767).astype(int)) for k in ks)
    for i,b in enumerate(ORDER):
        lim=1. if b.startswith('skh') else .3; ks=keys(L[:,i],lambda a,b:ang(unit(a),b)<lim); o+=struct.pack('<H',len(ks))+b''.join(struct.pack('<H4h',k,*np.round(unit(L[k,i])*32767).astype(int)) for k in ks)
    open(path,'wb').write(o)
if __name__=='__main__':
    path,folder,want=sys.argv[1],sys.argv[2],sys.argv[3:]; os.makedirs(folder,exist_ok=True)
    for file,b in gma(path):
        if 'fortnite' not in file: continue
        m=Mdl(b)
        for s in m.seqs:
            name=s['label'].replace('wOS_UAP_Fortnite_','')
            if want and name not in want: continue
            q,h=convert(m,m.anims[s['anim']]); l=loopat(q,h)[0]; write(os.path.join(folder,name+'.emote'),q,h,l); print(name,len(q)-1,'frames, loops to',l)
