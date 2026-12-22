// opening.js — opening exports, archives, folders and loose files, and reloading them.
//
// Opening a model, folder or archive replaces what's open; textures opened on their own are added on
// top. Reload (and opening the same thing again) reopens everything while keeping the player, kit and
// camera.

import { $, el } from '../core/dom.js';
import {
  LOOSE, index, addSource, removeSources, clearSources, rebuildIndex, allPaths, readText, isGone, fetchAsset,
  readModelLists, isModelPath, modelsListedFor,
} from '../core/files.js';
import { setStatus, flashStatus, showError, hideError, forgetDismissedErrors } from '../core/notices.js';
import { state } from '../core/state.js';
import { database } from '../core/db.js';
import { FileIndex, normPath, fileOf, scanExport, findRoots, findReferees, scanReferees } from '../formats/aet.js';
import { linkSaveTeam } from '../export/save-team.js';
import { readKitConfigs } from '../export/in-game.js';
import { DEFAULTS, DEFAULT_FILES, DEFAULT_LISTINGS, playerSettings } from '../export/players.js';
import { forgetTextures } from '../scene/textures.js';
import { cameraView } from '../scene/framing.js';
import { clearModels, loadModels, refreshMaterials, showNoModels } from '../viewer.js';
import { renderTeam, markActive, openPlayer, forgetPortraits } from '../ui/team.js';
import { readZip, readWith7zip } from './archives.js';
import { batchFiles, batchKey, isArchive, hasFolder, folderBatch, folderHandle } from './gather.js';

// ---------------------------------------------------------------- the viewer's own files

/** Register the default models (fetched from assets/defaults/ when first read). */
function addDefaultSources() {
  for (const name of DEFAULT_FILES) addSource(`${DEFAULTS}/${name}`, () => fetchAsset(`assets/defaults/${name}`));
}

/** Start with the bundled example, so the viewer opens in a working state. */
export async function openSample() {
  addDefaultSources();
  for (const name of ['sample.fmdl', 'u0101p1.ftex', 'u0101p2.ftex', 'u0101p3.ftex']) {
    addSource(`${LOOSE}/${name}`, () => fetchAsset(`assets/sample/${name}`));
  }
  rebuildIndex();
  await loadModels([`${LOOSE}/sample.fmdl`], 'sample.fmdl (example)');
}

// ---------------------------------------------------------------- replacing what's open

function resetAll() {
  $('playerSection').hidden = true;
  clearModels();
  forgetTextures();
  forgetPortraits();
  clearSources();
  addDefaultSources();
  rebuildIndex();
  Object.assign(state, { aet: null, activePlayer: null, currentKit: null, chosenKit: null });
}

/** The player to show after (re)opening an export: the one viewed before a reload, or the first with models. */
function playerToOpen() {
  const { aet } = state, want = state.pendingRestore?.player;
  const same = want && (want.collars
    ? aet.collarsEntry
    : aet.players.find((p) => p.fmdls.length && p.number === want.number && p.gearId === want.gearId && (p.number != null || p.gearId || p.name === want.name)));
  return same || aet.players.find((p) => p.fmdls.length);
}

/** Open what's registered in the file system as an aesthetics export. */
async function openExport(label) {
  rebuildIndex();
  setStatus('Reading export…');
  const listProblems = await readModelLists(DEFAULT_LISTINGS);
  state.aet = await scanExport(index, readText, isModelPath, modelsListedFor);
  if (state.aet) state.aet.kitConfigs = await readKitConfigs(state.aet);
  linkSaveTeam();
  if (!state.aet) {
    setStatus(null);
    // Not an export: show any models it contains as loose files.
    const models = allPaths().filter((p) => isModelPath(p) && !p.startsWith(`${DEFAULTS}/`));
    if (!models.length) {
      showError(`${label} doesn't look like an aesthetics export: no "Kit Textures" folder and no .fmdl files${unlistedNote(allPaths())}.`);
      return;
    }
    await renderTeam();
    await loadModels(models, label, null, [
      `${label} has no "Kit Textures" folder, so it isn't treated as an aesthetics export. Showing its models.`, ...listProblems,
    ]);
    return;
  }
  await showExport(label);
}

/** Show the export just read into state.aet, with the player and kit to put back, or its first player with models. */
async function showExport(label) {
  await renderTeam();
  if (state.pendingRestore?.kit) state.chosenKit = state.pendingRestore.kit; // shown again if the files still have it
  const player = playerToOpen();
  if (player) await openPlayer(player);
  else { showNoModels(); $('fileName').textContent = state.aet.teamName || label; }
  setStatus(null);
}

async function openZip(file) {
  setStatus(`Unzipping ${file.name}…`);
  const files = await readZip(file);
  if (!files) return openWith7zip(file); // 7-Zip reads more zip variants
  resetAll();
  for (const { path, read } of files) addSource(path, read);
  await openExport(file.name);
}

async function openWith7zip(file) {
  setStatus(`Extracting ${file.name}…`);
  let result;
  try { result = await readWith7zip(file, (n) => setStatus(`Extracting ${file.name}… ${n} files`)); }
  catch (e) { setStatus(null); showError(`Couldn't open ${file.name}: ${e.message}`); return; }
  resetAll();
  for (const { path, read } of result.files) addSource(path, read);
  await openExport(file.name);
  if (result.warning) showError(`${file.name} opened with problems: ${result.warning}`);
}

async function openFolder(items, label) {
  resetAll();
  for (const { path, file } of items) addSource(path, () => file.arrayBuffer());
  await openExport(label);
}

/** " (… .model files, which no .xml lists)", for messages about what wasn't found, or ''. */
function unlistedNote(paths) {
  const unlisted = paths.filter((p) => /\.model$/i.test(p) && !isModelPath(p));
  if (!unlisted.length) return '';
  const names = unlisted.slice(0, 3).map(fileOf).join(', ') + (unlisted.length > 3 ? '…' : '');
  return ` (${names}: .model files are only loaded when an .xml next to them lists them, with their .mtl)`;
}

/**
 * Loose .fmdl / .dds / .ftex files, or Pre-Fox .model files with the .xml that lists them and their .mtl.
 * They're looked up next to each other, and an open export's Kit Textures and Common folders still apply.
 * Returns false if they were only textures or materials (added, not replacing).
 */
async function openLoose(files) {
  const models = files.filter((f) => /\.(fmdl|model)$/i.test(f.name));
  const support = files.filter((f) => /\.(dds|ftex|png|jpe?g|xml|mtl)$/i.test(f.name));
  if (!models.length && !support.length) {
    showError('Open an aesthetics export (.zip, .7z, .rar or folder), .fmdl files with their .dds / .ftex textures, or .model files with their .xml, .mtl and textures.');
    return true;
  }
  if (models.length) removeSources((key) => key.startsWith(`${LOOSE}/`));
  for (const file of [...models, ...support]) {
    const path = `${LOOSE}/${file.name}`;
    addSource(path, () => file.arrayBuffer());
    forgetTextures(path); // a newer copy of a texture already shown
  }
  rebuildIndex();
  const listProblems = await readModelLists(DEFAULT_LISTINGS);
  if (!models.length) { await refreshMaterials(); return false; }
  const paths = models.map((f) => `${LOOSE}/${f.name}`), shown = paths.filter(isModelPath);
  markActive(null);
  if (!shown.length) {
    showNoModels();
    showError(`Nothing to show${unlistedNote(paths)}.`);
    return true;
  }
  const unlisted = unlistedNote(paths).replace(/^ \((.*)\)$/, 'Not shown: $1');
  await loadModels(shown, shown.map(fileOf).join(', '), null, [...listProblems, unlisted].filter(Boolean));
  return true;
}

const openArchive = (file) => (/\.zip$/i.test(file.name) ? openZip(file) : openWith7zip(file));

// ---------------------------------------------------------------- several teams at once

let teams = [];       // the exports of what's open: [{ key, label, archive | items }]
let teamKey = null;   // the one shown, or REFEREES
const teamSettings = new Map(); // team key -> its players' settings, kept while another team is shown

/**
 * The exports in a batch's files, by name: every archive (opened on its own or in a folder), and each folder
 * holding a Kit Textures folder (findRoots). Failing those, everything in its folders counts as one.
 */
function teamsIn(items) {
  const inFolder = items.filter((i) => i.path && !isArchive(i.file));
  const found = items.filter((i) => isArchive(i.file))
    .map((i) => ({ key: `archive:${(i.path || i.file.name).toLowerCase()}`, label: i.file.name, archive: i.file }));
  for (const root of findRoots(new FileIndex(inFolder.map((i) => i.path)))) {
    const under = inFolder.filter((i) => !root || normPath(i.path).toLowerCase().startsWith(`${root.toLowerCase()}/`));
    found.push({ key: `folder:${root.toLowerCase()}`, label: fileOf(root) || under[0].path.split('/')[0], items: under });
  }
  if (!found.length && inFolder.length) found.push({ key: 'folder', label: inFolder[0].path.split('/')[0], items: inFolder });
  return found.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * The team selector in the header, shown while there's more than one export, or the referees, to pick from. Until
 * one is picked it can list the teams of the folder remembered from the last visit.
 */
function renderTeamSelect() {
  const select = $('teamSelect');
  select.hidden = teams.length < 2 && !referees;
  select.textContent = '';
  if (teamKey === null) select.append(el('option', { value: '', disabled: '' }, remembered ? `${remembered.name}: pick a team` : 'Pick a team'));
  if (referees) select.append(el('option', { value: REFEREES }, 'Referees'));
  for (const team of teams) select.append(el('option', { value: team.key }, team.label));
  select.value = teamKey ?? '';
}

/** Note which team is shown, keeping the settings of the last one's players and bringing back this one's. */
function setTeam(key) {
  if (key === teamKey) return;
  teamSettings.set(teamKey, new Map(playerSettings));
  playerSettings.clear();
  for (const [player, settings] of teamSettings.get(key) || []) playerSettings.set(player, settings);
  teamKey = key;
}

function clearTeams() {
  teams = [];
  setTeam(null);
  remembered = null;
  renderTeamSelect();
}

async function openTeam(team) {
  setTeam(team.key);
  remembered = null;
  renderTeamSelect();
  $('teamSelect').disabled = true;
  try { await (team.archive ? openArchive(team.archive) : openFolder(team.items, team.label)); }
  finally { $('teamSelect').disabled = false; }
}

/** Show another of the open exports, each keeping its players' settings. */
async function switchTeam(key) {
  if (key === REFEREES) {
    if (key !== teamKey) await openReferees();
    return;
  }
  const team = teams.find((t) => t.key === key);
  if (!team || key === teamKey) return;
  if (remembered) return openRemembered(key);
  forgetDismissedErrors();
  hideError();
  await openTeam(team);
}

$('teamSelect').addEventListener('change', (e) => switchTeam(e.target.value));

/**
 * Open a batch's files. Returns false if they were textures on their own (added, not replacing).
 * With more than one export among them, the one keyed `keepTeam` is shown if it's there, else the first.
 */
async function openItems(items, label, keepTeam = null) {
  const found = teamsIn(items);
  const inFolder = items.filter((i) => i.path && !isArchive(i.file));
  if (found.length) {
    // The only export in a folder is opened with everything around it.
    if (found.length === 1 && found[0].items) Object.assign(found[0], { items: inFolder, label: label || found[0].label });
    teams = found;
    await openTeam(found.find((t) => t.key === keepTeam) || found[0]);
    return true;
  }
  const replaced = await openLoose(items.map((i) => i.file));
  if (replaced) clearTeams();
  return replaced;
}

// ---------------------------------------------------------------- the folder remembered for the next visit

// The last folder opened with a handle (Open export folder… where the browser has showDirectoryPicker, or a
// dropped folder), kept in IndexedDB with its teams, so the next visit's team selector lists them. Reading it
// again needs the user's permission, asked for when a team is picked.
const FOLDERS = 'folders', LAST_FOLDER = 'last'; // { handle, teams: [{ key, label }] }
let remembered = null; // its handle, while the team selector lists its teams and none is open yet

async function rememberFolder(handle) {
  const kept = { handle, teams: teams.map(({ key, label }) => ({ key, label })) };
  try { await (await database()).put(FOLDERS, kept, LAST_FOLDER); }
  catch (e) { console.warn("Couldn't remember the folder in the browser:", e); }
}

/**
 * List the teams of the folder remembered from the last visit in the team selector (which shows if there's more
 * than one, or referees).
 * Where the browser still allows reading the folder (Chrome's "allow on every visit"), it's looked through
 * again first, so the list is what's in it now.
 */
export async function restoreFolder() {
  let kept;
  try { kept = await (await database()).get(FOLDERS, LAST_FOLDER); } catch { return; }
  if (!kept || openKey || teams.length) return; // or something was opened meanwhile
  const { handle } = kept;
  let current = null;
  try {
    if (await handle.queryPermission({ mode: 'read' }) === 'granted') {
      current = teamsIn(await batchFiles(folderBatch(handle))).map(({ key, label }) => ({ key, label }));
    }
  } catch { /* gone or unreadable: list what was there */ }
  if (openKey || teams.length) return;
  const list = current || kept.teams;
  if (!list.length) return;
  teams = list;
  remembered = handle;
  renderTeamSelect();
  if (current) rememberFolder(handle);
}

/** Open a team of the remembered folder, once the browser allows reading it again. */
async function openRemembered(key) {
  const handle = remembered;
  let allowed = false;
  try { allowed = await handle.requestPermission({ mode: 'read' }) === 'granted'; } catch { /* no longer there */ }
  if (!allowed) {
    renderTeamSelect();
    showError(`The browser didn't allow reading ${handle.name} again. Open it with Open export folder… or drop it here.`);
    return;
  }
  await openBatch(folderBatch(handle), key);
}

// ---------------------------------------------------------------- the referees

// The 4cc refs compiler's refs_to_add folder, picked in the settings and listed as a team of its own above the
// others, whatever else is open. Its handle is kept like the last folder's; from a browser that gives none, it's
// the picked files, for this visit.
const REFEREES = 'referees'; // its team key, and its key in FOLDERS: { handle }
let referees = null;         // { name, handle } or { name, picked: a batch }

/** The Referees section of the settings: which folder is open, or what to open. */
function renderReferees() {
  $('refereesForget').hidden = !referees;
  $('refereesInfo').textContent = !referees
    ? "The 4cc refs compiler's refs_to_add folder, with a folder per referee. They're listed as a team, Referees, at the top of the team list."
    : `${referees.name} is in the team list as Referees${referees.handle ? ', and stays there between visits' : ". This browser can't remember it for the next visit"}.`;
}

/** List the referees' folder remembered from an earlier visit in the team selector. */
export async function restoreReferees() {
  renderReferees();
  let kept;
  try { kept = await (await database()).get(FOLDERS, REFEREES); } catch { return; }
  if (!kept || referees) return; // or one was opened meanwhile
  referees = { name: kept.handle.name, handle: kept.handle };
  renderReferees();
  renderTeamSelect();
}

/** Open a refs_to_add folder picked in the settings, and remember it if it has referees. */
export async function openRefereesFolder(folder) {
  if (!await openReferees(folder) || !folder.handle) return;
  try { await (await database()).put(FOLDERS, { handle: folder.handle }, REFEREES); }
  catch (e) { console.warn("Couldn't remember the referees' folder in the browser:", e); }
}

/** Take the referees off the team list, and forget their folder. */
export async function forgetReferees() {
  referees = null;
  if (teamKey === REFEREES) setTeam(null); // they stay in view until something else is opened
  teamSettings.delete(REFEREES);
  $('reload').disabled = !canReload();
  renderReferees();
  renderTeamSelect();
  try { await (await database()).delete(FOLDERS, REFEREES); }
  catch (e) { console.warn("Couldn't forget the referees' folder:", e); }
}

/**
 * Show the referees of a folder: the one in the team selector, or one to put there. What's open stays in the
 * selector too. Resolves to whether it opened; if not, what's shown stays as it was.
 */
async function openReferees(folder = referees) {
  const fail = (message) => { setStatus(null); renderTeamSelect(); showError(message); return false; };
  if (!state.pendingRestore) forgetDismissedErrors(); // a reload does this itself
  hideError();
  if (folder.handle) {
    let allowed = false;
    try { allowed = await folder.handle.requestPermission({ mode: 'read' }) === 'granted'; } catch { /* no longer there */ }
    if (!allowed) return fail(`The browser didn't allow reading ${folder.name} again. Open it with Open refs_to_add folder… in the settings.`);
  }
  setStatus('Reading folder…');
  let items;
  try { items = await batchFiles(folder.handle ? folderBatch(folder.handle) : folder.picked); }
  catch (e) { return fail(`Couldn't read ${folder.name}: ${e.message}`); }
  const found = findReferees(new FileIndex(items.map((i) => i.path)));
  if (!found.referees.length) return fail(`${folder.name} has no referees: it should have a folder for each, with face, boots or gloves folders in it.`);

  referees = folder;
  setTeam(REFEREES);
  renderReferees();
  renderTeamSelect();
  $('teamSelect').disabled = true;
  try {
    resetAll();
    for (const { path, file } of items) addSource(path, () => file.arrayBuffer());
    rebuildIndex();
    await readModelLists(DEFAULT_LISTINGS, found.referees);
    state.aet = scanReferees(found, index, isModelPath, modelsListedFor);
    linkSaveTeam();
    await showExport(folder.name);
  } finally { $('teamSelect').disabled = false; }
  $('reload').disabled = false;
  return true;
}

// ---------------------------------------------------------------- batches and reloading

let openBatches = []; // what's open now, oldest first (see gather.js)
let openKey = null;   // batchKey of what's open now

/** The player, kit and camera to put back after reopening the same thing. */
export function captureView() {
  const p = state.activePlayer;
  return {
    player: p ? { number: p.number, gearId: p.gearId, name: p.name, collars: !!p.collars } : null,
    kit: state.chosenKit,
    camera: state.models.length ? cameraView() : null,
  };
}

/** Open a dropped or picked batch; with more than one export in it, the one keyed `team` if it's there. */
export async function openBatch(batch, team = null) {
  if (!batch) return;
  if (!state.pendingRestore) forgetDismissedErrors(); // a reload does this itself
  if (hasFolder(batch)) setStatus('Reading folder…');
  let items;
  try { items = await batchFiles(batch); }
  catch (e) { setStatus(null); showError(`Couldn't read ${batch.label}: ${e.message}`); return; }
  if (!items.length) { setStatus(null); return; }

  // Opening the same export, archive or model again counts as a reload: keep the view.
  const key = batchKey(items);
  const reopening = !state.pendingRestore && key && key === openKey && teamKey !== REFEREES && state.models.length > 0;
  if (reopening) state.pendingRestore = captureView();
  let replaced;
  try { replaced = await openItems(items, batch.label, team ?? (key && key === openKey ? teamKey : null)); }
  finally { if (reopening) state.pendingRestore = null; }

  if (replaced) {
    if (key !== openKey) { // a different export
      playerSettings.clear();
      for (const team of [...teamSettings.keys()]) if (team !== REFEREES) teamSettings.delete(team);
    }
    openBatches = [batch];
    openKey = key;
    const folder = folderHandle(batch);
    if (folder) rememberFolder(folder);
  } else openBatches.push(batch);
  $('reload').disabled = false;
  if (reopening) flashStatus('Same files as before: kept your player, kit and view');
  if (batch.drop?.snapshot) showError(SNAPSHOT_NOTE);
}

// Where the browser won't let the viewer read dropped files again (the Claude app's browser pane), it keeps the
// copies the drop handed over.
const SNAPSHOT_NOTE = "The browser didn't let the viewer keep access to the dropped files, so Reload (R) won't pick up changes to them. Drop them again after changing them.";

/** Picked files that changed on disk can't be re-read in Chrome: check before tearing anything down. */
async function checkReadable(batch) {
  const gone = [];
  if (!batch.picked) return { problem: null, gone };
  for (const item of batch.picked) {
    try { await item.file.slice(0, 1).arrayBuffer(); }
    catch (e) {
      if (isGone(e)) { gone.push(item); continue; } // deleted: just leave it out
      return {
        gone,
        problem: `${item.file.name} changed on disk, and the browser won't re-read files chosen with the Open buttons once they change. Open or drop it again: the viewer will see it's the same one and keep your player, kit and view.`,
      };
    }
  }
  return { problem: null, gone };
}

/** Read the referees' folder again, keeping the referee and camera. */
async function reloadReferees() {
  forgetDismissedErrors();
  const { picked } = referees;
  if (picked) {
    const { problem, gone } = await checkReadable(picked);
    if (problem) { showError(problem); return; }
    picked.picked = picked.picked.filter((i) => !gone.includes(i));
  }
  state.pendingRestore = captureView();
  try { await openReferees(); } finally { state.pendingRestore = null; }
}

/** Reopen everything that's open, keeping the player, kit and camera. With the referees shown, only them. */
export async function reload() {
  if (teamKey === REFEREES) return reloadReferees();
  if (!openBatches.length) return;
  const batches = [...openBatches];
  const goneNames = [];
  forgetDismissedErrors();
  for (const batch of batches) {
    const { problem, gone } = await checkReadable(batch);
    if (problem) { showError(problem); return; }
    if (gone.length) {
      batch.picked = batch.picked.filter((i) => !gone.includes(i));
      goneNames.push(...gone.map((i) => i.file.name));
    }
  }
  state.pendingRestore = captureView();
  hideError();
  setStatus('Reloading…');
  try {
    openBatches = [];
    for (const batch of batches) await openBatch(batch);
  } finally {
    state.pendingRestore = null;
    setStatus(null);
  }
  if (goneNames.length) showError(`No longer on disk, so left out: ${goneNames.join(', ')}`);
}

export const canReload = () => openBatches.length > 0 || teamKey === REFEREES;

/** Drop files that no longer exist: from the file system, the batches to reload and the export's player lists. */
export async function forgetFiles(paths) {
  const drop = new Set(paths.map((p) => normPath(p).toLowerCase()));
  removeSources((key) => drop.has(key));
  rebuildIndex();
  for (const batch of openBatches) {
    if (batch.picked) batch.picked = batch.picked.filter((i) => !drop.has(normPath(i.path || `${LOOSE}/${i.file.name}`).toLowerCase()));
  }
  const { aet } = state;
  if (!aet) return;
  const keep = (list) => list.filter((p) => !drop.has(normPath(p).toLowerCase()));
  for (const player of aet.players) {
    player.fmdls = keep(player.fmdls);
    for (const part of [player.face, player.boots, player.gloves]) if (part) part.fmdls = keep(part.fmdls);
  }
  aet.collars = keep(aet.collars);
  if (aet.collarsEntry) aet.collarsEntry.fmdls = aet.collars;
  await renderTeam();
  if (state.activePlayer?.row) markActive(state.activePlayer);
}
