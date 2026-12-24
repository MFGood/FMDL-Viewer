// capture.js — the Capture panel (the camera button in the header): save a PNG of the player shown, a GIF or MP4
// of the animation they're playing, a turntable GIF of them, or a PNG grid of the whole team with a first tile for
// the team and the cup. The player and their animation are saved as the crop over the viewport (crop.js) shows them;
// the others take the view's angle and are framed to fit. The settings are remembered in the browser.

import { $, buttonRow, el } from '../core/dom.js';
import { state } from '../core/state.js';
import { showError } from '../core/notices.js';
import { cropPicture, shownPart, turntableFrames, animationFrames, animationPart, animationFrameCount, encodeGif, encodeMp4 } from '../scene/capture.js';
import { stage } from '../scene/stage.js';
import { teamGrid, gridPlayers } from './team-grid.js';
import { addPanel } from './panels.js';
import { initCrop, updateCrop, resetCrop, fitCrop, setCropSize, setCropScale, cropRect, cropSize, cropScale } from './crop.js';
import { running, animationSeconds, introSeconds, currentAnimation } from '../animation/rig.js';

const MODES = {
  player: { label: 'Player', backgrounds: ['transparent', 'viewport', 'custom'], save: 'Save PNG',
    note: 'What the crop over the view shows, without the grid. Drag the crop to move it, a corner to resize it or an edge to change its shape.' },
  turntable: { label: 'Turntable', size: [480, 720], backgrounds: ['viewport', 'transparent', 'custom'], save: 'Save GIF',
    note: 'One turn around what\'s shown, starting from the view\'s angle. GIFs have no soft edges over a transparent background, so those come out hard.' },
  grid: { label: 'Team grid', size: [400, 600], backgrounds: ['team', 'transparent', 'custom'], save: 'Save grid',
    note: 'Every player with models, in the kit shown now and from the view\'s angle, after a tile with the cup name and the team\'s logo, name and colors.' },
};
const BACKGROUNDS = { transparent: 'Transparent', viewport: 'Viewport', custom: 'Custom', team: 'Team colors' };

// ---------------------------------------------------------------- remembered settings

const STORAGE_KEY = 'capture', COLORS_KEY = 'teamColors';
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };

const settings = {
  mode: 'player', sizes: {}, backgrounds: {}, seconds: 3, fps: 20, color: '#202624', cup: '', columns: null,
  animationFps: 30, skipIntro: false, crop: null,
  ...read(STORAGE_KEY, {}),
};
const remember = () => write(STORAGE_KEY, settings);
const sizeOf = (mode) => settings.sizes[mode] || MODES[mode].size;
const backgroundOf = (mode) => (MODES[mode].backgrounds.includes(settings.backgrounds[mode]) ? settings.backgrounds[mode] : MODES[mode].backgrounds[0]);

// ---------------------------------------------------------------- team colors

/** A 6-bit save color channel as 0–255. */
const channel = (v) => Math.round((v ?? 0) * 255 / 63);

/**
 * The team's two colors: as last set here for this team, else its note's "Team Colours:", else its team's in the
 * linked save (PES 17 on), else the viewer's green and white.
 */
function teamColors() {
  const name = state.aet?.teamName || '', kept = read(COLORS_KEY, {})[name];
  if (kept) return { colors: kept, from: 'as you set them' };
  const note = state.aet?.teamColors || [];
  if (note.length) return { colors: [note[0], note[1] || note[0]], from: 'from the team note' };
  const team = state.saveLink?.team;
  if (team && team.color1_red != null) {
    const hex = (n) => `#${['red', 'green', 'blue'].map((c) => channel(team[`color${n}_${c}`]).toString(16).padStart(2, '0')).join('')}`;
    return { colors: [hex(1), hex(2)], from: 'from the save' };
  }
  return { colors: ['#1f8a4c', '#ffffff'], from: 'not given, so these are placeholders' };
}

function keepTeamColors() {
  const name = state.aet?.teamName || '';
  write(COLORS_KEY, { ...read(COLORS_KEY, {}), [name]: [$('captureColor1').value, $('captureColor2').value] });
  $('captureColorsNote').textContent = 'Team colors, as you set them';
}

// ---------------------------------------------------------------- the panel

function render() {
  const mode = settings.mode, spec = MODES[mode];
  buttonRow($('captureModes'), Object.entries(MODES).map(([id, m]) => ({
    label: m.label, on: id === mode, onClick: () => { settings.mode = id; remember(); render(); if (id === 'grid' && !settings.cup) $('captureCup').focus(); },
  })));
  $('captureModeNote').textContent = spec.note;
  if (mode === 'player') renderCropSize();
  else [$('captureWidth').value, $('captureHeight').value] = sizeOf(mode);
  $('captureCrop').hidden = mode !== 'player';
  $('captureSizeLabel').textContent = mode === 'grid' ? 'Tile size' : 'Size';
  $('captureMotion').hidden = mode !== 'turntable';
  $('captureSeconds').value = settings.seconds;
  $('captureFps').value = settings.fps;

  const background = backgroundOf(mode);
  buttonRow($('captureBackgrounds'), spec.backgrounds.map((id) => ({
    label: BACKGROUNDS[id], on: id === background, onClick: () => { settings.backgrounds[mode] = id; remember(); render(); },
  })));
  $('captureCustomRow').hidden = background !== 'custom';
  $('captureColor').value = settings.color;

  $('captureGrid').hidden = mode !== 'grid';
  if (mode === 'grid') {
    $('captureCup').value = settings.cup;
    $('captureColumns').value = settings.columns ?? '';
    const { colors, from } = teamColors();
    $('captureColor1').value = colors[0];
    $('captureColor2').value = colors[1];
    $('captureColorsNote').textContent = `Team colors, ${from}`;
  }
  $('captureSave').textContent = spec.save;
  $('captureAnimation').hidden = mode !== 'player';
  $('captureAnimFps').value = settings.animationFps;
  $('captureSkipIntro').checked = settings.skipIntro;
  renderAnimationNote();
  $('captureAnimProgress').textContent = '';
  renderAvailability();
}

// ---------------------------------------------------------------- the crop's size

const SCALES = [1, 2, 3];
let notedSize = ''; // what the size was last written for

function renderCropSize() {
  const size = cropSize(), scale = cropScale();
  notedSize = `${size} ${scale}`;
  [$('captureWidth').value, $('captureHeight').value] = size;
  buttonRow($('captureScales'), SCALES.map((n) => ({
    label: `${n}×`, title: n === 1 ? 'The crop\'s size on screen' : `${n} times the crop's size on screen`, on: scale === n, onClick: () => setCropScale(n),
  })));
}

function fitToPlayer() {
  const part = shownPart();
  if (part) fitCrop(part);
}

// ---------------------------------------------------------------- the animation

function readAnimationSettings() {
  settings.animationFps = Math.min(60, Math.max(5, Math.round(+$('captureAnimFps').value || 30)));
  settings.skipIntro = $('captureSkipIntro').checked;
  remember();
  $('captureAnimFps').value = settings.animationFps;
  renderAnimationNote();
}

/** Whether there's an animation to save now. */
const animated = () => running() && state.meshObjects.some((m) => m.shown);

let notedAnimation = ''; // what the note was last written for
const animationNow = () => `${animated()} ${currentAnimation()} ${animationSeconds()} ${introSeconds()}`;

function renderAnimationNote() {
  const on = animated(), fps = settings.animationFps, intro = introSeconds() > 0, skip = settings.skipIntro;
  notedAnimation = animationNow();
  $('captureAnimNote').textContent = !on ? 'Turn on an animation in the Animation tab to save it.'
    : `${intro && skip ? 'The part of the animation that loops' : 'The animation from start to finish'} (${animationPart(skip).length.toFixed(1)} s, ${animationFrameCount(fps, skip)} frames), inside the crop.`
      + (intro && !skip ? ` It starts with a ${introSeconds().toFixed(1)} s intro; skip that for a seamless loop.` : '')
      + (backgroundOf('player') === 'transparent' ? ' Over a transparent background GIFs have hard edges, and MP4s, which can\'t be see-through, get the viewport\'s color.' : '');
  $('captureAnimSettings').hidden = !on;
  $('captureSkipIntro').disabled = !intro;
  $('captureSkipIntro').parentElement.title = intro ? 'Save only the part that repeats' : 'This animation has no intro';
  for (const id of ['captureGif', 'captureMp4']) $(id).disabled = busy || !on;
}

/** Keep the crop over the viewport, and the note, in step with the panel, the window and the animation. Runs every frame. */
export function updateCapture() {
  const open = !$('capture').hidden && settings.mode === 'player';
  if (open && notedAnimation !== animationNow()) renderAnimationNote();
  updateCrop(open);
  const typing = [$('captureWidth'), $('captureHeight')].includes(document.activeElement);
  if (open && !typing && notedSize !== `${cropSize()} ${cropScale()}`) renderCropSize();
}

async function saveAnimation(type) {
  if (busy || !animated()) return;
  readAnimationSettings();
  const [width, height] = cropSize(), crop = cropRect();
  const fps = type === 'gif' ? Math.min(50, settings.animationFps) : settings.animationFps; // browsers slow GIFs down past 50
  const total = animationFrameCount(fps, settings.skipIntro), note = $('captureAnimProgress');
  const progress = (n) => { note.textContent = `Frame ${n} of ${total}…`; };
  const background = backgroundColor() || (type === 'gif' ? null : getComputedStyle(stage).backgroundColor), name = fileName('animation', type);
  busy = true;
  renderAvailability();
  renderAnimationNote();
  note.textContent = 'Working…';
  try {
    const frames = animationFrames({ width, height, background, fps, crop, skipIntro: settings.skipIntro });
    download(await (type === 'gif' ? encodeGif(frames, fps, progress, !background) : encodeMp4(frames, { width, height, fps }, progress)), name);
    note.textContent = 'Saved.';
  } catch (e) {
    note.textContent = '';
    showError(`Couldn't capture: ${e.message}`);
  }
  busy = false;
  renderAvailability();
  renderAnimationNote();
}

// ---------------------------------------------------------------- saving

/** Why there's nothing to capture in this mode now, or null. */
function unavailable() {
  if (settings.mode !== 'grid') return state.meshObjects.some((m) => m.shown) ? null : 'Nothing is shown to capture.';
  return !state.aet ? 'Open an export for a team grid.' : !gridPlayers().length ? 'No players in this export have models.' : null;
}

let busy = false;

function renderAvailability(note = '') {
  $('captureSave').disabled = busy;
  $('captureNote').textContent = note;
}

const clampSize = (v) => Math.min(4096, Math.max(64, Math.round(+v || 0)));

function readSize() {
  if (settings.mode === 'player') return cropSize(); // the crop keeps its own
  const size = [clampSize($('captureWidth').value), clampSize($('captureHeight').value)];
  settings.sizes[settings.mode] = size;
  remember();
  return size;
}

/** The background as a CSS color, 'team', or null for transparent. */
function backgroundColor() {
  const id = backgroundOf(settings.mode);
  if (id === 'viewport') return getComputedStyle(stage).backgroundColor;
  if (id === 'custom') return settings.color;
  return id === 'team' ? 'team' : null;
}

/** A file name from the label of what's shown ("Team · Player"), without characters file systems refuse. */
function fileName(suffix, ext) {
  const label = settings.mode === 'grid' ? (state.aet?.teamName || 'team') : $('fileName').textContent;
  const clean = label.replace(/\s*·\s*/g, ' - ').replace(/\.(fmdl|model)$/i, '').replace(/[\\/:*?"<>|]+/g, '').trim() || 'capture';
  return `${clean}${suffix ? ` ${suffix}` : ''}.${ext}`;
}

function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

const pngOf = (canvas) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('the picture is too big'))), 'image/png'));

async function save() {
  if (busy) return;
  const why = unavailable();
  if (why) { renderAvailability(why); return; }
  const mode = settings.mode, [width, height] = readSize();
  if (mode === 'grid') {
    settings.cup = $('captureCup').value.trim();
    remember();
    const missing = !settings.cup;
    $('captureCupNote').hidden = !missing;
    $('captureCup').setAttribute('aria-invalid', String(missing));
    if (missing) { $('captureCup').focus(); return; }
  }
  busy = true;
  renderAvailability('Working…');
  renderAnimationNote();
  const progress = (message) => { $('captureNote').textContent = message; };
  try {
    if (mode === 'player') {
      download(await pngOf(cropPicture({ width, height, background: backgroundColor(), crop: cropRect() })), fileName('', 'png'));
    } else if (mode === 'turntable') {
      const seconds = Math.min(20, Math.max(1, +$('captureSeconds').value || 3)), fps = Math.min(50, Math.max(5, Math.round(+$('captureFps').value || 20)));
      Object.assign(settings, { seconds, fps });
      remember();
      const total = Math.max(2, Math.round(seconds * fps));
      const background = backgroundColor(), frames = turntableFrames({ width, height, background, seconds, fps });
      download(await encodeGif(frames, fps, (n) => progress(`Frame ${n} of ${total}…`), !background), fileName('turntable', 'gif'));
    } else {
      const columns = Math.round(+$('captureColumns').value) || null;
      settings.columns = columns;
      remember();
      const canvas = await teamGrid({
        tileWidth: width, tileHeight: height, columns, cup: settings.cup,
        colors: [$('captureColor1').value, $('captureColor2').value], background: backgroundColor(), progress,
      });
      download(await pngOf(canvas), fileName('grid', 'png'));
    }
    busy = false;
    renderAvailability('Saved.');
  } catch (e) {
    busy = false;
    renderAvailability();
    showError(`Couldn't capture: ${e.message}`);
  }
  renderAnimationNote();
}

export function initCapture() {
  addPanel({ panel: $('capture'), button: $('captureButton'), close: $('captureClose'), onOpen: () => { render(); $('main').scrollTop = 0; } }); // it's under the viewport on phones
  $('captureSave').addEventListener('click', save);
  $('captureGif').addEventListener('click', () => saveAnimation('gif'));
  $('captureMp4').addEventListener('click', () => saveAnimation('mp4'));
  $('captureCropReset').addEventListener('click', resetCrop);
  $('captureCropFit').addEventListener('click', fitToPlayer);
  $('captureAnimFps').addEventListener('change', readAnimationSettings);
  $('captureSkipIntro').addEventListener('change', readAnimationSettings);
  initCrop({
    start: settings.crop,
    changed: (crop) => { settings.crop = crop; remember(); },
  });
  for (const id of ['captureWidth', 'captureHeight']) $(id).addEventListener('change', () => {
    if (settings.mode !== 'player') { readSize(); return; }
    setCropSize($('captureWidth').value, $('captureHeight').value);
    renderCropSize();
  });
  $('captureColor').addEventListener('input', () => { settings.color = $('captureColor').value; remember(); });
  for (const id of ['captureColor1', 'captureColor2']) $(id).addEventListener('input', keepTeamColors);
  $('captureCup').addEventListener('input', () => {
    settings.cup = $('captureCup').value.trim();
    remember();
    if (settings.cup) { $('captureCupNote').hidden = true; $('captureCup').setAttribute('aria-invalid', 'false'); }
  });
}
