"""Converts Fortnite emotes in "All Fortnite emotes in one model" parts 1 and 2 (Source Filmmaker, Workshop) to .emote.

  python sfm.py <folder with fortnite_emotes.mdl and fortnite_emotes_2.mdl> <output folder> [file names in names.txt]

names.txt lists the emotes that extractor can't read from the game, each with its animations in the .mdl files, played one
after the other (the last one loops). They're on Fortnite's own skeleton, so they come out like the game's.

In the older animations, the three lowest spine bones don't move: the addon lost their motion, leaving everything above
them wrong by 12 degrees or so. The ik_hand bones still say how the hands are really turned, though, and everything from
the chest to the hands is right, so the chest is turned until the hands agree.
"""
import json,os,sys,numpy as np
HERE=os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0,os.path.join(HERE,'../gmod'))
from gmod import Mdl,ORDER,O,ang,loopat,qi,qm,rot,unit,world,write
FIT=json.load(open(os.path.join(HERE,'fit.json'))) if os.path.exists(os.path.join(HERE,'fit.json')) else None
AXES=np.array([-.5,-.5,-.5,.5]) # x forward, z up -> z forward, y up
BONE={'dsk_hip':'bip_pelvis','sk_belly':'bip_spine_2','sk_chest':'bip_spine_4','sk_neck':'bip_neck','sk_head':'bip_head'}
for s in 'lr':
    U=s.upper()
    for a,b in(('shoulder','collar'),('upperarm','UpperArm'),('forearm','lowerArm'),('hand','hand'),('thigh','hip'),('leg','knee'),('foot','foot')): BONE[f'sk_{a}_{s}']=f'bip_{b}_{U}'
    for i,n in enumerate(('thumb_mata','thumb_mcp','thumb_pip')): BONE[f'skh_{n}_{s}']=f'bip_Thumb_{i}_{U}'
    for f in('index','middle','ring','pinky'):
        BONE[f'skh_{f}_mata_{s}']=f'{f}_metacarpal_{s}'
        for i,j in enumerate(('mcp','pip','dip')): BONE[f'skh_{f}_{j}_{s}']=f'bip_{f}_{i}_{U}'
UPPER=[i for i,b in enumerate(ORDER) if b!='dsk_hip' and not b.startswith(('sk_thigh','sk_leg','sk_foot'))]

def load(folder): return {s['label'].lower():(m,m.anims[s['anim']]) for f in('fortnite_emotes_2.mdl','fortnite_emotes.mdl') for m in [Mdl(open(os.path.join(folder,f),'rb').read())] for s in m.seqs}
def mended(m,a,frames):
    "world rotations of the bones in ORDER, the pelvis's place, and how far apart the two hands put the chest (None if nothing was lost)"
    W,X=world(m,a,frames); at={b['name']:i for i,b in enumerate(m.bones)}; low=[at[f'bip_spine_{i}'] for i in range(3)]
    p=X[:,at['bip_pelvis']].copy(); p[:,:2]-=X[:,at['root'],:2] # the player's travel stays out, so it plays in place
    G=W[:,[at[BONE[b]] for b in ORDER]]; L=qm(qi(W[:,[at['bip_pelvis'],low[0],low[1]]]),W[:,low]); gap=None
    if ang(L,L[:1]).max()<.05:
        turn=[unit(qm(W[:,at[f'ik_hand_{s}']],qi(W[:,at[f'bip_hand_{s.upper()}']]))) for s in 'rl']; gap=ang(*turn)
        t=unit(turn[0]+turn[1]*np.where((turn[0]*turn[1]).sum(1,keepdims=True)<0,-1,1)); G[:,UPPER]=qm(t[:,None],G[:,UPPER])
    return G,p,gap
def pose(m,a,frames):
    G,p,gap=mended(m,a,frames); return unit(qm(qm(AXES,G),np.array(FIT['turns']))),rot(AXES,p)*FIT['scale']+np.array(FIT['offset']),gap
def convert(anims):
    q,h,start=[],[],0
    for i,(m,a) in enumerate(anims):
        n=max(1,round((a['frames']-1)*30/a['fps'])); f=np.minimum(np.round(np.arange(n+1)*a['fps']/30).astype(int),a['frames']-1)
        if i<len(anims)-1: f=f[:-1]
        else: start=len(np.concatenate(q)) if q else 0
        r=pose(m,a,f); q.append(r[0]); h.append(r[1]); gap=r[2]
    q,h=np.concatenate(q),np.concatenate(h); return q,h,start if len(anims)>1 else loopat(q,h)[0],gap

if __name__=='__main__':
    P=load(sys.argv[1]); os.makedirs(sys.argv[2],exist_ok=True)
    for line in open(os.path.join(HERE,'names.txt'),encoding='utf8'):
        name,anims=line.split()
        if sys.argv[3:] and name not in sys.argv[3:]: continue
        q,h,loop,gap=convert([P[x.lower()] for x in anims.split('+')]); write(os.path.join(sys.argv[2],name+'.emote'),q,h,loop)
        print(name,len(q)-1,'frames, loops to',loop,'' if gap is None else f', hands disagree by {np.median(gap):.1f} (up to {gap.max():.1f}) degrees')
