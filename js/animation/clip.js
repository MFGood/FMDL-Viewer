// clip.js — keyframed animation clips on the PES skeleton: .anim text clips, PES's own .gani motions and
// .emote clips (Fortnite's emotes, already turned onto PES's skeleton by research/fortnite-emotes).
// A clip is { frames, fps, parents, rotations, hip, rest, ground }: rotations (Map bone -> keys,
// [[frame, quaternion], …]) relative to the bone's parent in the clip's own rig (`parents`), and the hip's
// offset from rest (keys of [x, y, z] in PES axes and meters). Both rigs hold the arms out at rest (a
// T-pose) and the legs straight down (`rest`), where PES's rest pose is an A-pose with the legs leaning
// out, all with identity rotations; so each limb is first turned from PES's rest direction to the rig's,
// then by the clip. Clips play in place, looping (from frame `loop`, if
// it has an intro). A clip may also carry hand poses
// (hands: { l, r }, see withHands), which the fingers blend between as it plays.

import { qMul, qInv, qRotate, qSlerp, qFromTo, qAxis, norm, sub, forwardKinematics } from './quat.js';
import { parseGani } from '../formats/gani.js';

// ---------------------------------------------------------------- .anim

// An .anim file is text: one line per bone, "name,frame,values,frame,values,…", then a few <tag>s.
// `player` keys are a position (x, y, z), every other bone's a rotation quaternion (x, y, z, w).
// Axes: +X = the player's left, -Y = forward, +Z = up. Rotations are relative to a T-pose rig
// (<tpose_rig> 1) and to the bone's parent, as below.
const ANIM_FPS = 30; // not in the files; strides come out about right at 30

// .anim bone -> [PES bone, parent .anim bone]. `hip` is the legs' pelvis under `body`; PES has one bone
// (dsk_hip) for both, so the legs get body × hip and the spine just body.
const ANIM_BONES = {
  body: ['dsk_hip', null], hip: ['(hip)', 'body'],
  middle: ['sk_belly', 'body'], chest: ['sk_chest', 'middle'], neck: ['sk_neck', 'chest'], head: ['sk_head', 'neck'],
};
for (const [side, s] of [['left', 'l'], ['right', 'r']]) Object.assign(ANIM_BONES, {
  [`${side}_shoulder`]: [`sk_upperarm_${s}`, 'chest'], [`${side}_elbow`]: [`sk_forearm_${s}`, `${side}_shoulder`],
  [`${side}_hand`]: [`sk_hand_${s}`, `${side}_elbow`],
  [`${side}_thigh`]: [`sk_thigh_${s}`, 'hip'], [`${side}_knee`]: [`sk_leg_${s}`, `${side}_thigh`],
  [`${side}_ankle`]: [`sk_foot_${s}`, `${side}_knee`],
});
const ANIM_PARENTS = Object.fromEntries(Object.values(ANIM_BONES).map(([bone, parent]) => [bone, parent && ANIM_BONES[parent][0]]));

// Where the .anim rig points each limb at rest, left side (the right mirrors x): arms level, legs straight down.
const ANIM_REST = { sk_upperarm: [1, 0, 0], sk_forearm: [1, 0, 0], sk_thigh: [0, -1, 0], sk_leg: [0, -1, 0] };

/** .anim axes -> PES axes: (x, y, z) -> (x, z, -y). It's a proper rotation, so quaternions map the same way. */
const toPes = (v) => [v[0], v[2], -v[1]];

/** Parse an .anim file into a clip. */
export function parseAnim(text) {
  const rotations = new Map();
  let frames = 0, player = null;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(',');
    if (parts.length < 4 || parts[0].startsWith('<')) continue;
    const name = parts[0], size = name === 'player' ? 3 : 4, keys = [];
    if (name !== 'player' && !ANIM_BONES[name]) continue;
    for (let i = 1; i + size < parts.length + 1; i += size + 1) {
      if (parts[i] === '') break;
      const values = parts.slice(i + 1, i + 1 + size).map(Number);
      if (values.length < size || values.some(Number.isNaN)) break;
      keys.push([Number(parts[i]), name === 'player' ? toPes(values) : [...toPes(values), values[3]]]);
    }
    if (!keys.length) continue;
    keys.sort((a, b) => a[0] - b[0]);
    if (name === 'player') player = keys; else rotations.set(ANIM_BONES[name][0], keys);
    frames = Math.max(frames, keys[keys.length - 1][0]);
  }
  if (!rotations.size) throw new Error('No bone keys in this .anim file');
  // The player position is the hip's, travel and all; its height comes from a rig that isn't PES's, so
  // the clip is grounded instead (see placement) and only the height's changes are kept.
  return { frames, fps: ANIM_FPS, parents: ANIM_PARENTS, rotations, hip: player && withoutTravel(player), rest: ANIM_REST, ground: 'clip' };
}

/** Position keys with the travel from the first to the last key taken out, so it plays in place but keeps its sway. */
function withoutTravel(keys) {
  const [f0, a] = keys[0], [f1, b] = keys[keys.length - 1], span = f1 - f0;
  return keys.map(([f, p]) => {
    const u = span > 0 ? (f - f0) / span : 0;
    return [f, [p[0] - (a[0] + (b[0] - a[0]) * u), p[1], p[2] - (a[2] + (b[2] - a[2]) * u)]];
  });
}

// ---------------------------------------------------------------- .gani

// Where the game's animation skeleton (body_anim_skel.ask) points each limb at rest, left side (the right
// mirrors x): T-pose arms, which aren't quite level in depth, and legs straight down, where PES's lean out.
const GANI_REST = {
  sk_upperarm: [0.9954, 0, -0.0958], sk_forearm: [0.9863, 0, 0.165],
  sk_thigh: [-0.0002, -0.9965, 0.0834], sk_leg: [-0.0002, -0.9944, -0.1056],
};

// The animation skeleton's parents (PES's player_skeletons.hkx); ROOT is the player's place and facing.
const GANI_PARENTS = { ROOT: null, sk_root_hip: 'ROOT', dsk_hip: 'sk_root_hip', sk_belly: 'sk_root_hip', sk_chest: 'sk_belly', sk_neck: 'sk_chest', sk_head: 'sk_neck' };
for (const s of ['l', 'r']) Object.assign(GANI_PARENTS, {
  [`sk_shoulder_${s}`]: 'sk_chest', [`sk_upperarm_${s}`]: `sk_shoulder_${s}`, [`sk_forearm_${s}`]: `sk_upperarm_${s}`,
  [`sk_hand_${s}`]: `sk_forearm_${s}`, [`sk_thigh_${s}`]: 'dsk_hip', [`sk_leg_${s}`]: `sk_thigh_${s}`, [`sk_foot_${s}`]: `sk_leg_${s}`,
});

/** Parse a PES 2018–2021 body .gani into a clip. Its hip moves in centimeters from rest, under ROOT's facing. */
export function ganiClip(buffer) {
  const { frames, fps, tracks } = parseGani(buffer);
  const rotations = new Map();
  for (const bone of Object.keys(GANI_PARENTS)) if (tracks.has(`${bone}:rotation`)) rotations.set(bone, tracks.get(`${bone}:rotation`));
  const hip = tracks.get('sk_root_hip:position')?.map(([f, p]) => [f, p.map((x) => x / 100)]);
  // ROOT's own travel (the player running across the pitch) is left out, so the clip plays in place.
  // The game's rig and foot IK don't quite match this skeleton, so a planted foot can sink a few
  // centimeters; each frame is lifted just enough to keep the feet out of the floor.
  // Its running speed, from how far ROOT travels across the ground (centimeters) over the clip.
  const travel = tracks.get('ROOT:position'), [first, last] = [travel?.[0], travel?.at(-1)];
  const kmh = last && last[0] > first[0] ? Math.hypot(last[1][0] - first[1][0], last[1][2] - first[1][2]) / 100 / ((last[0] - first[0]) / fps) * 3.6 : 0;
  return { frames, fps, parents: GANI_PARENTS, rotations, hip, hipFrame: 'ROOT', rest: GANI_REST, ground: 'frame', kmh };
}

// ---------------------------------------------------------------- .emote

/**
 * Parse an .emote into a clip: "EMOT", then u16s (version, fps, last frame, loop frame, bone count), then the
 * hip's keys and each bone's in EMOTE_BONES's order: u16 count, [u16 frame, i16 values…]. Rotations are
 * already relative to PES's rest pose and bones, fingers included, so nothing is turned at rest.
 */
export function parseEmote(buffer) {
  const view = new DataView(buffer), magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  const [version, fps, frames, loop, count] = [0, 1, 2, 3, 4].map((i) => view.getUint16(4 + 2 * i, true));
  const bones = Object.keys(EMOTE_PARENTS);
  if (magic !== 'EMOT' || version !== 1 || count !== bones.length) throw new Error('Not an .emote file this viewer reads');
  let at = 14;
  const keys = (size, unit) => Array.from({ length: view.getUint16((at += 2) - 2, true) }, () => {
    const key = [view.getUint16(at, true), Array.from({ length: size }, (_, i) => view.getInt16(at + 2 + 2 * i, true) / unit)];
    at += 2 + 2 * size;
    return key;
  });
  const hip = keys(3, 4000);
  return { frames, fps, loop, parents: EMOTE_PARENTS, rotations: new Map(bones.map((bone) => [bone, keys(4, 32767)])), hip, rest: {}, ground: 'frame', ownHands: true };
}

// ---------------------------------------------------------------- hands

// The finger joints, parents before children (the game's hand rig and PES's skeleton agree on the parents).
const FINGERS = ['thumb_mata', 'thumb_mcp', 'thumb_pip', ...['index', 'middle', 'ring', 'pinky'].flatMap((f) => ['mata', 'mcp', 'pip', 'dip'].map((j) => `${f}_${j}`))];

// The bones of an .emote and their parents, in the file's order (`map` in research/fortnite-emotes/Program.cs).
const EMOTE_PARENTS = { dsk_hip: null, sk_belly: 'dsk_hip', sk_chest: 'sk_belly', sk_neck: 'sk_chest', sk_head: 'sk_neck' };
for (const s of ['l', 'r']) {
  Object.assign(EMOTE_PARENTS, {
    [`sk_shoulder_${s}`]: 'sk_chest', [`sk_upperarm_${s}`]: `sk_shoulder_${s}`, [`sk_forearm_${s}`]: `sk_upperarm_${s}`, [`sk_hand_${s}`]: `sk_forearm_${s}`,
    [`sk_thigh_${s}`]: 'dsk_hip', [`sk_leg_${s}`]: `sk_thigh_${s}`, [`sk_foot_${s}`]: `sk_leg_${s}`,
  });
  FINGERS.forEach((joint, i) => { EMOTE_PARENTS[`skh_${joint}_${s}`] = joint.endsWith('_mata') ? `sk_hand_${s}` : `skh_${FINGERS[i - 1]}_${s}`; });
}

// The game's hand rig (hand_anim_skel) lies turned from PES's hand: this rotation takes its rest positions
// onto PES's left-hand bones exactly (a fit of all 19 joints, research/hand-animations). A finger's rotation
// in the game's rig is HAND_RIG · q · HAND_RIG⁻¹ in PES's; the right hand's rig is its mirror.
const HAND_RIG = { l: [0.62851, -0.26665, -0.27235, 0.67802], r: [0.62851, 0.26665, 0.27235, 0.67802] };

/** A left-hand pose ({ skh_…_l: quaternion }) for the right hand: mirrored across the body's middle. */
const mirrorPose = (pose) => Object.fromEntries(Object.entries(pose).map(([bone, q]) => [bone.replace(/_l$/, '_r'), [q[0], -q[1], -q[2], q[3]]]));

// The pose for clips the game gives no hand poses (its runs, and the .anim clips): a guess, as where the game
// picks one for those isn't known. move_nigiri is the loose running grip most free kicks and penalties use.
export const DEFAULT_HAND_POSE = 'move_nigiri';

/** Hands choices besides a pose's name: the clip's own (the game's timing, or else DEFAULT_HAND_POSE) and open. */
export const CLIP_HANDS = '', OPEN_HANDS = 'open';

/**
 * The clip with hand poses from hands.json ({ poses: { name: left-hand pose }, clips: { path: { l, r } } }), where
 * each hand's records are [start frame, end frame, pose name]: the hand holds each pose over its frames, blending
 * to the next across the gap between them (or while their frames overlap), and holds the last. `choice` is CLIP_HANDS (the game's
 * records for the clip, or DEFAULT_HAND_POSE without any), OPEN_HANDS (none) or a pose held throughout. A clip
 * that moves the fingers itself (ownHands) keeps them for CLIP_HANDS, and stops for the others.
 */
export function withHands(clip, hands, path, choice = CLIP_HANDS) {
  if (clip.ownHands && choice === CLIP_HANDS) return clip;
  if (clip.ownHands) clip = { ...clip, rotations: new Map([...clip.rotations].filter(([bone]) => !bone.startsWith('skh_'))) };
  if (!hands || choice === OPEN_HANDS) return { ...clip, hands: null };
  const hold = (name) => ({ l: [[0, 0, name]], r: [[0, 0, name]] });
  const records = choice !== CLIP_HANDS ? hold(choice) : hands.clips[path] || hold(DEFAULT_HAND_POSE);
  const side = (s) => records[s].map(([start, end, name]) => [start, end, s === 'l' ? hands.poses[name] : mirrorPose(hands.poses[name])]).filter((r) => r[2]);
  return { ...clip, hands: { l: side('l'), r: side('r') } };
}

/**
 * The clip with the game's personalized turns (personalTurns: [{ bone, axis in its bind frame, degrees }])
 * held on top of it. `bindFrames` ({ bone: quaternion }, from PES's body.skl) bring each axis into rest space.
 */
export function withTurns(clip, turns, bindFrames) {
  const list = turns.filter((t) => bindFrames?.[t.bone])
    .map(({ bone, axis, degrees }) => ({ bone, axis: qRotate(bindFrames[bone], axis), angle: degrees * Math.PI / 180 }));
  return { ...clip, turns: list.length ? list : null };
}

// Whether `bone` is `top` or hangs below it in skeleton `sk`.
function under(sk, bone, top) {
  for (let b = bone; b; b = sk[b]?.parent) if (b === top) return true;
  return false;
}

/** A hand's pose (Map bone -> local rotation) at frame f, or null if it has none. */
function handPose(records, f) {
  if (!records.length) return null;
  const pose = new Map(Object.entries(records[0][2]));
  let end = records[0][1]; // of the record before
  for (const [start, stop, next] of records.slice(1)) {
    // From one pose's end to the next one's start, or the frames they share (within the next one's own).
    const from = Math.min(start, end), to = Math.max(start, Math.min(end, stop));
    if (from > f) break;
    const k = to > from ? Math.min(1, (f - from) / (to - from)) : 1;
    for (const [bone, q] of Object.entries(next)) pose.set(bone, pose.has(bone) ? qSlerp(pose.get(bone), q, k) : q);
    end = stop;
  }
  return pose;
}

// ---------------------------------------------------------------- posing

/** A track's value at frame f: rotations slerped, positions lerped, held before the first and after the last key. */
function sample(keys, f, slerp) {
  if (f <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (f > keys[i][0]) continue;
    const [f0, a] = keys[i - 1], [f1, b] = keys[i], u = (f - f0) / (f1 - f0 || 1);
    return slerp ? qSlerp(a, b, u) : a.map((x, k) => x + (b[k] - x) * u);
  }
  return keys[keys.length - 1][1];
}

/** Clip length in seconds (at least one frame). */
export const clipDuration = (clip) => Math.max(1, clip.frames) / clip.fps;

// Turn from each limb bone's PES rest direction to the rig's (`rest`), in rest space. The hand follows its
// forearm; the foot keeps PES's rest, flat on the ground in both.
const CHILD = { sk_upperarm: 'sk_forearm', sk_forearm: 'sk_hand', sk_thigh: 'sk_leg', sk_leg: 'sk_foot' };
const turnCache = new WeakMap();
function restTurns(sk, rest) {
  let cached = turnCache.get(sk);
  if (!cached) turnCache.set(sk, (cached = new Map()));
  if (cached.has(rest)) return cached.get(rest);
  const turns = new Map(), dir = (a, b) => (sk[a] && sk[b] ? norm(sub(sk[b].pos, sk[a].pos)) : null);
  for (const [s, mirror] of [['l', 1], ['r', -1]]) {
    for (const [limb, [x, y, z]] of Object.entries(rest)) {
      const d = dir(`${limb}_${s}`, `${CHILD[limb]}_${s}`);
      if (d) turns.set(`${limb}_${s}`, qFromTo(d, [x * mirror, y, z]));
    }
    if (turns.has(`sk_forearm_${s}`)) turns.set(`sk_hand_${s}`, turns.get(`sk_forearm_${s}`));
  }
  cached.set(rest, turns);
  return turns;
}

/** Local rotations (Map PES bone -> quaternion relative to its PES parent) at frame f, and the hip's offset. */
function framePose(clip, f, sk) {
  const turns = restTurns(sk, clip.rest), clipWorld = new Map();
  const worldOf = (bone) => {
    if (clipWorld.has(bone)) return clipWorld.get(bone);
    const parent = clip.parents[bone], keys = clip.rotations.get(bone);
    const own = keys ? sample(keys, f, true) : [0, 0, 0, 1];
    const w = parent ? qMul(worldOf(parent), own) : own;
    clipWorld.set(bone, w);
    return w;
  };
  // PES world rotations of the bones the clip drives; the rest keep their parent's.
  const world = new Map();
  for (const bone of Object.keys(clip.parents)) if (sk[bone]) world.set(bone, qMul(worldOf(bone), turns.get(bone) || [0, 0, 0, 1]));
  // The personalized turns, as the game does them: each bone turns about its axis where the pose has
  // carried it, taking the bones below with it.
  for (const { bone, axis, angle } of clip.turns || []) {
    if (!world.has(bone)) continue;
    const turn = qAxis(qRotate(world.get(bone), axis), angle);
    for (const [b, q] of world) if (under(sk, b, bone)) world.set(b, qMul(turn, q));
  }
  // The fingers, under PES's hand, with their rotations brought over from the game's hand rig.
  for (const s of clip.hands ? ['l', 'r'] : []) {
    const pose = handPose(clip.hands[s], f), hand = `sk_hand_${s}`;
    if (!pose || !world.has(hand)) continue;
    const rig = HAND_RIG[s], rigInverse = qInv(rig);
    for (const joint of FINGERS) {
      const bone = `skh_${joint}_${s}`, parent = sk[bone]?.parent;
      if (!parent || !world.has(parent)) continue;
      world.set(bone, qMul(world.get(parent), qMul(qMul(rig, pose.get(bone) || [0, 0, 0, 1]), rigInverse)));
    }
  }
  const local = new Map(), worldAll = new Map();
  const visit = (n) => {
    if (worldAll.has(n)) return worldAll.get(n);
    const parent = sk[n].parent, pw = parent ? visit(parent) : [0, 0, 0, 1];
    const w = world.get(n) || pw;
    worldAll.set(n, w);
    local.set(n, qMul(qInv(pw), w));
    return w;
  };
  for (const n of Object.keys(sk)) visit(n);
  let hip = clip.hip ? sample(clip.hip, f, false) : [0, 0, 0];
  if (clip.hipFrame) hip = qRotate(worldOf(clip.hipFrame), hip);
  return { local, hip };
}

// Points on the sole, in rest space (as in run-cycle.js): the heel and the toe tip.
const HEEL = (s) => [s === 'l' ? 0.19 : -0.19, 0.0, -0.03], TOE_TIP = (s) => [s === 'l' ? 0.205 : -0.205, 0.0, 0.2];

/** Lowest sole point of pose `local` with the hip at its rest height plus `hip`. */
function lowestSole(local, hip, sk) {
  const pose = forwardKinematics(sk, local);
  const height = (bone, point) => { const b = pose(bone); return b.p[1] + qRotate(b.q, sub(point, sk[bone].pos))[1]; };
  let low = Infinity;
  for (const s of ['l', 'r']) {
    if (!sk[`sk_foot_${s}`]) continue;
    const toe = sk[`dsk_toe_${s}`] ? `dsk_toe_${s}` : `sk_foot_${s}`;
    low = Math.min(low, height(`sk_foot_${s}`, HEEL(s)), height(toe, TOE_TIP(s)));
  }
  return low + hip[1];
}

// How far to lift a clip grounded as a whole (ground 'clip'), worked out once per clip and skeleton: so the
// lowest sole point over the clip touches the floor.
const liftCache = new WeakMap();
function clipLift(clip, sk) {
  let bySkeleton = liftCache.get(clip);
  if (!bySkeleton) liftCache.set(clip, (bySkeleton = new WeakMap()));
  if (!bySkeleton.has(sk)) {
    let low = Infinity;
    for (let f = 0; f <= clip.frames; f += 0.5) { const { local, hip } = framePose(clip, f, sk); low = Math.min(low, lowestSole(local, hip, sk)); }
    bySkeleton.set(sk, Number.isFinite(low) ? -low : 0);
  }
  return bySkeleton.get(sk);
}

/**
 * Pose at time t (seconds, looping; an intro before clip.loop plays once) for skeleton `sk` = { name: { parent, pos } }, as runPose does:
 * { local: Map(name -> quaternion relative to parent), hipOffset: [x, y, z] from the hip's rest position }.
 */
export function clipPose(clip, t, sk) {
  const length = clipDuration(clip), intro = (clip.loop || 0) / clip.fps, round = length - intro;
  const at = t < length && t >= 0 ? t : intro + (((t - intro) % round) + round) % round;
  const f = Math.min(at * clip.fps, clip.frames);
  const { local, hip } = framePose(clip, f, sk);
  const lift = clip.ground === 'clip' ? clipLift(clip, sk) : clip.ground === 'frame' ? Math.max(0, -lowestSole(local, hip, sk)) : 0;
  return { local, hipOffset: [hip[0], hip[1] + lift, hip[2]] };
}
