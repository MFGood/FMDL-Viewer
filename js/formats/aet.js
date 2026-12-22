// aet.js — aesthetics export (AET) structure, player discovery and texture path resolution.
// Pure logic: works on a list of file paths, no DOM or three.js. Paths use "/" and keep their case;
// all comparisons are case-insensitive.

export const normPath = (p) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.?\//, '').replace(/\/$/, '');
export const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
export const fileOf = (p) => p.slice(p.lastIndexOf('/') + 1);
export const stem = (p) => fileOf(normPath(p)).replace(/\.[^.]*$/, '').toLowerCase();
const join = (a, b) => (a ? `${a}/${b}` : b);
const TEXTURE_EXTS = ['dds', 'ftex', 'png', 'jpg', 'jpeg', 'avif']; // .dds first; images are accepted too

/** Index of a set of file paths: folder listings and texture lookup by folder + stem. */
export class FileIndex {
  constructor(paths = []) { this.files = new Map(); this.dirs = new Map(); for (const p of paths) this.add(p); }
  add(path) {
    path = normPath(path);
    this.files.set(path.toLowerCase(), path);
    let d = dirOf(path), child = fileOf(path), isFile = true;
    for (;;) {
      const key = d.toLowerCase();
      if (!this.dirs.has(key)) this.dirs.set(key, { path: d, files: [], subdirs: new Map() });
      const entry = this.dirs.get(key);
      if (isFile) entry.files.push(path);
      else if (!entry.subdirs.has(child.toLowerCase())) entry.subdirs.set(child.toLowerCase(), join(d, child));
      if (d === '') break;
      child = fileOf(d); d = dirOf(d); isFile = false;
    }
    return path;
  }
  has(path) { return this.files.has(normPath(path).toLowerCase()); }
  real(path) { return this.files.get(normPath(path).toLowerCase()) || null; }
  dir(path) { return this.dirs.get(normPath(path).toLowerCase()) || null; }
  filesIn(dir) { return this.dir(dir)?.files || []; }
  subdirs(dir) { return [...(this.dir(dir)?.subdirs.values() || [])]; }
  subdir(dir, name) { return this.dir(dir)?.subdirs.get(name.toLowerCase()) || null; }
  filesUnder(dir) {
    const out = [], stack = [dir];
    while (stack.length) { const d = stack.pop(); out.push(...this.filesIn(d)); stack.push(...this.subdirs(d)); }
    return out;
  }
  /** A texture in `dir` whose name (without extension) is `name`; .dds preferred over .ftex. */
  texture(dir, name) {
    if (dir == null) return null;
    for (const ext of TEXTURE_EXTS) { const p = this.real(join(dir, `${name}.${ext}`)); if (p) return p; }
    return null;
  }
  textureStems(dir) {
    if (dir == null) return [];
    return this.filesIn(dir).filter((p) => /\.(dds|ftex|png|jpe?g|avif)$/i.test(p)).map((p) => ({ path: p, stem: stem(p) }));
  }
}

/* ---------- export layout ---------- */

// The .fmdl names the game loads from a Fox face, boots or gloves folder, each optionally after a prefix and an
// underscore ("lia_face_high.fmdl"), as the 4cc AET compiler allows them.
const FOX_MODEL_NAMES = { face: ['face_high', 'hair_high', 'oral', 'fcl_hair'], boots: ['boots'], gloves: ['glove_l', 'glove_r'] };

/**
 * The models of a face, boots or gloves folder the game loads: every .model (an .xml or the folder's rules
 * decide those), and the .fmdl files named as FOX_MODEL_NAMES has it, the first of each name; a face folder
 * without fcl_hair also loads one .fmdl of any other name, which the compiler renames fcl_hair.
 */
function gameModels(paths, kind) {
  const names = FOX_MODEL_NAMES[kind], seen = new Set(), odd = [], out = [];
  for (const path of [...paths].sort()) {
    if (!/\.fmdl$/i.test(path)) { out.push(path); continue; }
    const s = stem(path), name = names.find((n) => s === n || s.endsWith(`_${n}`));
    if (!name) odd.push(path);
    else if (!seen.has(name)) { seen.add(name); out.push(path); }
  }
  if (kind === 'face' && !seen.has('fcl_hair') && odd.length === 1) out.push(odd[0]);
  return out.sort();
}

/** The folder that holds "Kit Textures" (shallowest wins); falls back to one holding other AET folders. */
export function findRoot(index) {
  const known = ['kit textures', 'faces', 'boots', 'gloves', 'logo', 'portraits', 'kit configs', 'common', 'collars'];
  let best = null, fallback = null;
  for (const entry of index.dirs.values()) {
    const depth = entry.path ? entry.path.split('/').length : 0;
    if (entry.subdirs.has('kit textures') && (!best || depth < best.depth)) best = { path: entry.path, depth };
    const hits = known.filter((k) => entry.subdirs.has(k)).length;
    if (hits >= 2 && (!fallback || hits > fallback.hits || (hits === fallback.hits && depth < fallback.depth))) fallback = { path: entry.path, depth, hits };
  }
  return best ? best.path : fallback ? fallback.path : null;
}

/**
 * Every export in the files: the folders holding "Kit Textures", leaving out any inside another one; failing
 * that, findRoot's folder.
 */
export function findRoots(index) {
  const roots = [];
  const withKits = [...index.dirs.values()].filter((e) => e.subdirs.has('kit textures')).map((e) => e.path).sort((a, b) => a.length - b.length);
  for (const dir of withKits) {
    if (!roots.some((root) => root === '' || dir.toLowerCase().startsWith(`${root.toLowerCase()}/`))) roots.push(dir);
  }
  if (roots.length) return roots;
  const root = findRoot(index);
  return root === null ? [] : [root];
}

const cleanName =(s) => s.replace(/\s+/g, ' ').trim();

/** Roster slot (1–24) for a 4-digit boots/gloves ID, or null if it isn't in a player block. */
export function gearSlot(id) {
  if (!/^\d{4}$/.test(id)) return null;
  const d = (+id % 100) || 100;
  const slot = ((d - 1) % 25) + 1;
  return slot <= 24 ? slot : null;
}

/**
 * The team colors a note lists under "Team Colours:", one per "- 1st: …" line, as "#rrggbb": the first two given
 * as hex ("#ff2f92") or as red, green and blue ("123 222 162"). [] if there's no such list.
 */
export function noteColors(text) {
  const block = /^\s*team colou?rs?\s*:?[^\n]*\n((?:[ \t]*-[^\n]*(?:\n|$))+)/im.exec(text);
  const colors = [];
  for (const line of block ? block[1].split('\n') : []) {
    const value = line.slice(line.indexOf(':') + 1);
    const hex = /#([0-9a-f]{6})\b/i.exec(value), rgb = /\b(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\b/.exec(value);
    if (hex) colors.push(`#${hex[1].toLowerCase()}`);
    else if (rgb && rgb.slice(1).every((n) => +n <= 255)) colors.push(`#${rgb.slice(1).map((n) => (+n).toString(16).padStart(2, '0')).join('')}`);
  }
  return colors.slice(0, 2);
}

/**
 * Read an export's structure. `readText(path)` returns a file's text (async); `isModel(path)` says which
 * files are models to show (.fmdl, and Pre-Fox .model files their .xml lists); `listedFor(dir)` gives the
 * models a folder's list has elsewhere (Common ones). The players' `fmdls` lists hold both kinds.
 * Returns { root, teamName, teamId, teamColors, notePath, logoPath, kitConfigDir, kitDir, commonDir, players, collars }.
 */
export async function scanExport(index, readText, isModel = (p) => /\.fmdl$/i.test(p), listedFor = () => []) {
  const root = findRoot(index);
  if (root === null) return null;
  const folder = (name) => index.subdir(root, name);
  const out = { root, teamName: null, teamId: null, teamColors: [], notePath: null, logoPath: null, kitDir: folder('Kit Textures'), kitConfigDir: folder('Kit Configs'), commonDir: folder('Common'), players: [], collars: [] };

  // Team note: a .txt at the top level, preferring one with "note" in its name. First "Team:" line, and the
  // "ID:" line under it if there is one.
  const txts = index.filesIn(root).filter((p) => /\.txt$/i.test(p)).sort((a, b) => /note/i.test(fileOf(b)) - /note/i.test(fileOf(a)));
  for (const p of txts) {
    const text = await readText(p);
    const m = /^\s*team\s*:\s*(.*?)\s*$/im.exec(text);
    if (m && m[1]) {
      Object.assign(out, { teamName: m[1], notePath: p, teamId: /^\s*id\s*:\s*(\d+)\s*$/im.exec(text)?.[1] ?? null });
      out.teamColors = noteColors(text);
      break;
    }
    if (!out.notePath) out.notePath = p;
  }

  // Logo: Logo/emblem_0XXX_r.png, else the smallest-looking emblem, else any png in Logo.
  const logoDir = folder('Logo');
  if (logoDir) {
    const pngs = index.filesIn(logoDir).filter((p) => /\.png$/i.test(p));
    out.logoPath = pngs.find((p) => /^emblem_0.{3}_r\.png$/i.test(fileOf(p))) || pngs.find((p) => /_r\.png$/i.test(p)) || pngs[0] || null;
  }

  // Portraits folder: player_….dds, the last two digits the team number (01–23), as the 4cc AET compiler reads them.
  const portraitsByNumber = new Map();
  const portraitsDir = folder('Portraits');
  if (portraitsDir) for (const p of index.filesIn(portraitsDir)) {
    const m = /^player_.*?(\d{2})\.dds$/i.exec(fileOf(p));
    if (m && +m[1] >= 1 && +m[1] <= 23) portraitsByNumber.set(+m[1], p);
  }

  // A folder's models, and those its list has elsewhere (Common models through .common links).
  const fmdlsUnder = (dir, kind) => gameModels([...new Set([...index.filesUnder(dir).filter(isModel), ...listedFor(dir)])], kind);
  const players = [];

  // Faces: "XXXnn - Player Name".
  const facesDir = folder('Faces');
  if (facesDir) for (const dir of index.subdirs(facesDir)) {
    const m = /^(.{3})(\d{2})(?:\s*-\s*(.*))?$/.exec(fileOf(dir));
    const files = index.filesUnder(dir);
    players.push({
      number: m ? +m[2] : null,
      name: cleanName(m ? m[3] || '' : fileOf(dir)) || null,
      face: { dir, fmdls: fmdlsUnder(dir, 'face') },
      portrait: files.find((p) => /portrait\.dds$/i.test(p)) || null,
    });
  }
  for (const p of players) if (!p.portrait && p.number != null) p.portrait = portraitsByNumber.get(p.number) || null;

  // Boots "k#### - name" and Gloves "g#### - name", paired by their 4-digit ID.
  const gear = new Map();
  for (const [folderName, kind, letter] of [['Boots', 'boots', 'k'], ['Gloves', 'gloves', 'g']]) {
    const base = folder(folderName);
    if (!base) continue;
    for (const dir of index.subdirs(base)) {
      // The 4cc AET compiler pads a 3-digit gloves ID (g567 → g0567).
      const m = new RegExp(`^${letter}(\\d{${letter === 'g' ? '3,4' : '4'}})(?!\\d)(?:\\s*-\\s*(.*))?`, 'i').exec(fileOf(dir));
      const id = m ? m[1].padStart(4, '0') : fileOf(dir);
      if (!gear.has(id)) gear.set(id, { id, name: null, boots: null, gloves: null });
      const g = gear.get(id);
      g[kind] = { dir, fmdls: fmdlsUnder(dir, kind) };
      const nm = cleanName(m ? m[2] || '' : '');
      if (nm && (!g.name || kind === 'boots')) g.name = nm;
    }
  }
  // Attach boots/gloves to roster slots. Gear IDs run in blocks starting at NN01, NN26, NN51 or NN76,
  // so the last two digits give the slot: 01/26/51/76 -> 1, 02/27/52/77 -> 2, ... A face folder
  // XXXnn is slot nn. Gear whose ID fits no slot is listed on its own.
  const sortedGear = [...gear.values()].sort((a, b) => a.id.localeCompare(b.id));
  for (const g of sortedGear) {
    const slot = gearSlot(g.id);
    let owner = slot != null && players.find((p) => p.number === slot);
    if (owner && owner.gearId) owner = null; // slot already has gear (a second ID block): keep this one separate
    if (!owner && slot != null && !players.some((p) => p.number === slot)) {
      owner = { number: slot, name: null, face: null, portrait: portraitsByNumber.get(slot) || null };
      players.push(owner);
    }
    if (owner) {
      Object.assign(owner, { gearId: g.id, boots: g.boots, gloves: g.gloves });
      // Name priority: Faces folder, then Boots, then Gloves (g.name already prefers the Boots name).
      if (!owner.name) owner.name = g.name;
    } else players.push({ number: null, name: g.name, gearId: g.id, boots: g.boots, gloves: g.gloves, face: null, portrait: null });
  }
  // Portraits with no face or gear folder.
  for (const [n, p] of portraitsByNumber) if (!players.some((pl) => pl.number === n)) players.push({ number: n, name: null, face: null, portrait: p });

  for (const p of players) {
    p.boots ||= null; p.gloves ||= null; p.gearId ||= null;
    p.fmdls = [...(p.face?.fmdls || []), ...(p.boots?.fmdls || []), ...(p.gloves?.fmdls || [])];
  }
  players.sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || (a.gearId || '').localeCompare(b.gearId || '') || (a.name || '').localeCompare(b.name || ''));
  out.players = players;

  const collarsDir = folder('Collars');
  if (collarsDir) out.collars = index.filesIn(collarsDir).filter(isModel);
  return out;
}

/* ---------- referees ---------- */

/**
 * The referees in a refs_to_add folder, as the 4cc refs compiler takes them: each of its subfolders is one referee,
 * with face, boots, gloves and common folders holding their files directly. The folder can also be the compiler's
 * own, with refs_to_add in it. `index` is of that folder's files alone. Returns { root, referees: [{ name, face, boots, gloves, common }] }, a folder that
 * isn't there being null.
 */
export function findReferees(index) {
  const top = index.subdirs('')[0] ?? '';
  const root = index.subdir(top, 'refs_to_add') || top;
  const referees = index.subdirs(root).map((dir) => ({
    name: fileOf(dir), face: index.subdir(dir, 'face'), boots: index.subdir(dir, 'boots'), gloves: index.subdir(dir, 'gloves'), common: index.subdir(dir, 'common'),
  })).filter((r) => r.face || r.boots || r.gloves);
  referees.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { root, referees };
}

/**
 * The referees (findReferees) as a team, in the shape scanExport returns (with kind: 'referees'): each is a player without a
 * number, named after their folder, with a Common folder of their own (commonDir).
 */
export function scanReferees({ root, referees }, index, isModel, listedFor) {
  const part = (dir, kind) => dir && { dir, fmdls: gameModels([...new Set([...index.filesUnder(dir).filter(isModel), ...listedFor(dir)])], kind) };
  const players = referees.map((r) => {
    const face = part(r.face, 'face'), boots = part(r.boots, 'boots'), gloves = part(r.gloves, 'gloves');
    return {
      number: null, name: r.name, gearId: null, face, boots, gloves, commonDir: r.common,
      portrait: (r.face && index.filesIn(r.face).find((p) => /portrait\.dds$/i.test(p))) || null,
      fmdls: [face, boots, gloves].flatMap((p) => p?.fmdls || []),
    };
  });
  return pinnedTeam('referees', 'Referees', root, players);
}

/** A team that isn't an export, in the shape scanExport returns; `kind` tells it from one. */
const pinnedTeam = (kind, teamName, root, players) => ({
  kind, root, teamName, teamId: null, teamColors: [], notePath: null, logoPath: null,
  kitDir: null, kitConfigDir: null, commonDir: null, players, collars: [],
});

/* ---------- balls ---------- */

const textLines = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());

/**
 * The balls in the 4cc balls compiler's folder, as it takes them: a folder per ball in Balls_fmdl (fox_mode=1 in
 * settings.txt) or Balls_mtl (anything else), in the order of balls_list.txt, where each line starts with a folder's
 * name. Balls the list leaves out, which the compiler does too, come last, without a number. Without settings.txt
 * it's Balls_fmdl if there is one; one of the two folders can also be given on its own, for its balls by name.
 * `index` is of that folder's files alone and `readText(path)` reads one (async). Returns { root, folder: the name of
 * the balls' folder, balls: [{ dir, id, name, named: whether name.txt gives the name, number or null }], missing:
 * listed names without a folder, listed: whether there's a list }.
 */
export async function findBalls(index, readText) {
  const top = index.subdirs('')[0] ?? '';
  const inTop = async (name) => { const path = index.real(join(top, name)); return path ? readText(path) : null; };
  const mode = /^\s*set\s+"?fox_mode=\s*(\d+)/im.exec(await inTop('settings.txt') ?? '')?.[1];
  const fox = mode == null ? !!index.subdir(top, 'Balls_fmdl') : +mode === 1;
  const either = index.subdir(top, 'Balls_fmdl') || index.subdir(top, 'Balls_mtl');
  const root = either ? index.subdir(top, fox ? 'Balls_fmdl' : 'Balls_mtl') : top;
  const out = { root: root ?? top, folder: root ? fileOf(root) : fox ? 'Balls_fmdl' : 'Balls_mtl', balls: [], missing: [], listed: false };
  if (!root) return out;

  const add = async (dir, number, listName = '') => {
    const note = index.real(`${dir}/name.txt`);
    const name = note ? textLines(await readText(note)).at(-1)?.trim() : null; // the compiler takes the last line
    out.balls.push({ dir, id: fileOf(dir), name: name || listName || fileOf(dir), named: !!name, number });
  };
  const list = await inTop('balls_list.txt'), taken = new Set();
  out.listed = list != null;
  let number = 0;
  for (const line of textLines(list ?? '')) {
    const [id, , ...rest] = line.trim().split(/\s+/), dir = index.subdir(root, id);
    if (!dir) { out.missing.push(id); continue; }
    number++; // as the compiler numbers them: ball001, ball002…
    if (taken.has(dir)) continue;
    taken.add(dir);
    await add(dir, number, rest.join(' '));
  }
  const others = index.subdirs(root).filter((dir) => !taken.has(dir) && index.filesIn(dir).some((p) => /^ball\.(fmdl|model)$/i.test(fileOf(p))));
  others.sort((a, b) => fileOf(a).localeCompare(fileOf(b), undefined, { numeric: true, sensitivity: 'base' }));
  for (const dir of others) await add(dir, null);
  return out;
}

/**
 * The balls (findBalls) as a team, in the shape scanExport returns (with kind: 'balls'): each is a player with no
 * number of a roster's, but its own in the game's list (badge), its folder (ball: { dir, fmdls, listed, named }), with
 * the folder's name as gearId to know it by, and its thumbnail as portrait.
 */
export function scanBalls(found, index, isModel) {
  const players = found.balls.map(({ dir, id, name, named, number }) => {
    const fmdls = index.filesIn(dir).filter((p) => /^ball\.(fmdl|model)$/i.test(fileOf(p)) && isModel(p));
    const thumbnails = index.filesIn(index.subdir(dir, 'thumbnail') ?? `${dir}/thumbnail`).filter((p) => /\.dds$/i.test(p)).sort();
    return {
      number: null, badge: number, name, gearId: id, face: null, boots: null, gloves: null, fmdls,
      ball: { dir, fmdls, listed: number != null || !found.listed, named }, portrait: thumbnails.at(-1) || null,
    };
  });
  return { ...pinnedTeam('balls', 'Balls', found.root, players), missingBalls: found.missing };
}

/* ---------- kits ---------- */
// <prefix>u0XXX<p|g><N><suffix>: the three characters after "u0" (team ID or XXX) are ignored.
// p = outfield kit N, g = goalkeeper kit N. dummy_kit is the main kit texture (empty prefix/suffix).
const KIT_RE = /^(.*?)u0([0-9a-z]{3})([pg])(\d+)(.*)$/i;
export function parseKitName(name) {
  const s = stem(name);
  if (s === 'dummy_kit') return { prefix: '', suffix: '', type: 'p', num: null, id: null, dummy: true };
  const m = KIT_RE.exec(s);
  return m ? { prefix: m[1], suffix: m[5], type: m[3].toLowerCase(), num: +m[4], id: `${m[3].toLowerCase()}${+m[4]}` } : null;
}
const sameSlot = (a, b) => a.prefix === b.prefix && a.suffix === b.suffix;
export const kitLabel = (id) => (id[0] === 'g' ? `GK ${id.slice(1)}` : `Kit ${id.slice(1)}`);
export const kitSort = (a, b) => (a[0] === b[0] ? +a.slice(1) - +b.slice(1) : a[0] === 'p' ? -1 : 1);

/* ---------- texture paths ---------- */
// Where a material's texture directory points, per the AET conventions:
//   /Assets/pesNN/model/character/uniform/texture/       -> Kit Textures
//   /Assets/pesNN/model/character/common/000/sourceimages/ (or uniform/common) -> Common
//   /Assets/pesNN/model/character/boots/kNNNN/ (glove/gNNNN/) -> the player's Boots (Gloves) folder,
//                                                         which is the .fmdl's own folder for boots models
//   anything else (face folders, ./)                    -> the folder the .fmdl was loaded from
export function searchOrder(directory, ctx) {
  const d = normPath(directory || '').toLowerCase();
  let order;
  if (/model\/character\/uniform\/texture(\/|$)/.test(d)) order = [ctx.kitDir, ctx.ownDir, ctx.commonDir];
  else if (/model\/character\/(uniform\/)?common(\/|$)/.test(d)) order = [ctx.commonDir, ctx.ownDir, ctx.kitDir];
  else if (/model\/character\/boots\//.test(d)) order = [ctx.bootsDir ?? ctx.ownDir, ctx.ownDir, ctx.commonDir, ctx.kitDir];
  else if (/model\/character\/gloves?\//.test(d)) order = [ctx.glovesDir ?? ctx.ownDir, ctx.ownDir, ctx.commonDir, ctx.kitDir];
  else order = [ctx.ownDir, ctx.commonDir, ctx.kitDir];
  return [...new Set(order.filter((x) => x != null))];
}

/**
 * Resolve a material texture reference {directory, filename} to a file path, or null.
 * ctx = { ownDir, kitDir, commonDir }; kit = selected kit id ("p1", "g1") or null.
 */
export function resolveTexture(index, ref, ctx, kit) {
  const dirs = searchOrder(ref.directory, ctx);
  const k = parseKitName(ref.filename);
  if (k) {
    const slot = kitSlotTextures(index, k, ref, ctx);
    if (slot) {
      const pick = (kit && slot.find((t) => t.kit.id === kit)) || (k.id && slot.find((t) => t.kit.id === k.id))
        || slot.find((t) => t.kit.type === k.type) || slot[0];
      return pick.path;
    }
  }
  const name = stem(ref.filename);
  for (const dir of dirs) { const p = index.texture(dir, name); if (p) return p; }
  return null;
}

/**
 * The kit textures a kit-style reference can use: those for its slot (same prefix and suffix) in the
 * FIRST folder of its search order that has any. resolveTexture picks from this list and
 * availableKits lists it, so the kit buttons only offer kits that actually change the texture.
 */
function kitSlotTextures(index, k, ref, ctx) {
  const dirs = searchOrder(ref.directory, ctx);
  // dummy_kit means the selected kit's main texture, which lives in Kit Textures.
  const order = k.dummy ? [...new Set([ctx.kitDir, ...dirs].filter((x) => x != null))] : dirs;
  for (const dir of order) {
    const slot = index.textureStems(dir).map((t) => ({ ...t, kit: parseKitName(t.stem) })).filter((t) => t.kit && !t.kit.dummy && sameSlot(t.kit, k));
    if (slot.length) return slot;
  }
  return null;
}

/** Kit ids available for a set of texture references (each with its ctx). */
export function availableKits(index, refs) {
  const kits = new Set();
  for (const { ref, ctx } of refs) {
    const k = parseKitName(ref.filename);
    if (!k) continue;
    for (const t of kitSlotTextures(index, k, ref, ctx) || []) kits.add(t.kit.id);
  }
  return [...kits].sort(kitSort);
}
