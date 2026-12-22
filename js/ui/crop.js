// crop.js — the crop over the viewport that the Capture panel's Player tab saves: everything outside it is darkened.
// Drag it (by its label, or anywhere in it when the left button doesn't turn the view) to move it, a corner to resize
// it, or an edge to change its shape. The saved size is the crop's size on screen times a scale, or else one typed in,
// which then stays as it is while a corner is dragged. The page draws the crop but never gets the pointer through it:
// presses are picked off the stage first, and the rest go to the view as ever.

import { $ } from '../core/dom.js';
import { stage } from '../scene/stage.js';
import { navigationScheme } from '../scene/navigation.js';

const MIN_SIDE = 64;         // the crop's shortest side on screen, in pixels
const GRAB = 9, GRAB_TOUCH = 20; // how near an edge or corner a press takes hold of it
const MIN_SIZE = 64, MAX_SIZE = 4096; // the saved size, in pixels

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
/** A side of the saved size: even, as MP4s need. */
const evenSize = (v) => clamp(2 * Math.round((+v || 0) / 2), MIN_SIZE, MAX_SIZE);

// Where the crop is, in viewport heights, so it keeps to the same part of the view when the window changes size:
// its middle from the viewport's middle, its height, and its shape (width / height). Then the saved size: `scale`
// times the crop's size in screen pixels, unless one was typed in (`size`).
const DEFAULT_CROP = { x: 0, y: 0, height: 0.9, aspect: 2 / 3, scale: 1, size: null };
let crop = { ...DEFAULT_CROP }, shown = false, drag = null, onChange = () => {};

/** The crop on screen, kept inside the viewport: { x, y, width, height } in CSS pixels from the stage's top left. */
export function cropRect() {
  const W = stage.clientWidth, H = Math.max(1, stage.clientHeight);
  const height = Math.min(crop.height * H, H, W / crop.aspect), width = height * crop.aspect;
  return {
    x: clamp(W / 2 + crop.x * H - width / 2, 0, W - width), y: clamp(H / 2 + crop.y * H - height / 2, 0, H - height), width, height,
  };
}

/** The size the crop is saved at: [width, height] in pixels. */
export function cropSize() {
  if (crop.size) return crop.size;
  const { width, height } = cropRect(), scale = Math.min(crop.scale * devicePixelRatio, MAX_SIZE / Math.max(width, height));
  return [evenSize(width * scale), evenSize(height * scale)];
}

/** The scale the size goes by, or null when it was typed in. */
export const cropScale = () => (crop.size ? null : crop.scale);

function place({ x, y, width, height }) {
  const W = stage.clientWidth, H = Math.max(1, stage.clientHeight);
  crop = { ...crop, x: (x + width / 2 - W / 2) / H, y: (y + height / 2 - H / 2) / H, height: height / H, aspect: width / height };
}

/** Save at `scale` times the crop's size on screen. */
export function setCropScale(scale) {
  crop = { ...crop, scale, size: null };
  onChange(crop);
}

/** Save at this size, giving the crop its shape. */
export function setCropSize(width, height) {
  const size = [evenSize(width), evenSize(height)];
  crop = { ...crop, size, aspect: size[0] / size[1] };
  onChange(crop);
}

/** Put the crop round a part of the stage ({ x, y, width, height }); with a typed size it keeps that size's shape. */
export function fitCrop(part) {
  let { width, height } = part;
  if (crop.size) {
    width = Math.max(width, height * crop.aspect);
    height = width / crop.aspect;
  }
  place({ x: part.x + (part.width - width) / 2, y: part.y + (part.height - height) / 2, width, height });
  onChange(crop);
}

export function resetCrop() {
  crop = { ...DEFAULT_CROP };
  onChange(crop);
}

/** Show or hide the crop, and draw it where it is now. Runs every frame. */
export function updateCrop(on) {
  if (on !== shown) {
    shown = on;
    $('crop').hidden = !on;
    if (!on) { drag = null; stage.style.removeProperty('--crop-cursor'); }
  }
  if (!on) return;
  const r = cropRect(), style = $('cropBox').style;
  style.left = `${r.x}px`; style.top = `${r.y}px`; style.width = `${r.width}px`; style.height = `${r.height}px`;
  const label = `✥ ${cropSize().join(' × ')}`;
  if ($('cropLabel').textContent !== label) $('cropLabel').textContent = label;
}

// ---------------------------------------------------------------- dragging

/** What a pointer is over: { dx, dy } with −1 / 1 for the edges held (both 0 = the whole crop), or null for the view. */
function grabbedAt(e) {
  const box = stage.getBoundingClientRect(), r = cropRect(), near = e.pointerType === 'touch' ? GRAB_TOUCH : GRAB;
  const x = e.clientX - box.left - r.x, y = e.clientY - box.top - r.y;
  if (x < -near || y < -near || x > r.width + near || y > r.height + near) return null;
  // The nearer edge of each pair, so a small crop can still be held by either.
  const side = (at, length) => (Math.min(Math.abs(at), Math.abs(at - length)) > near ? 0 : at < length / 2 ? -1 : 1);
  const dx = side(x, r.width), dy = side(y, r.height);
  if (dx || dy) return { dx, dy };
  const label = $('cropLabel').getBoundingClientRect();
  const onLabel = e.clientX >= label.left && e.clientX <= label.right && e.clientY >= label.top && e.clientY <= label.bottom;
  // Left-drag (classic) and one finger turn the view, so in those only the label moves the crop.
  return onLabel || (e.pointerType !== 'touch' && navigationScheme() === 'blender') ? { dx: 0, dy: 0 } : null;
}

function cursorFor(grab) {
  if (!grab) return '';
  if (!grab.dx && !grab.dy) return 'move';
  return !grab.dy ? 'ew-resize' : !grab.dx ? 'ns-resize' : grab.dx === grab.dy ? 'nwse-resize' : 'nesw-resize';
}

function dragTo(e) {
  const { dx, dy, from, fromSize } = drag, W = stage.clientWidth, H = stage.clientHeight;
  const mx = e.clientX - drag.x, my = e.clientY - drag.y;
  if (!dx && !dy) {
    place({ ...from, x: clamp(from.x + mx, 0, W - from.width), y: clamp(from.y + my, 0, H - from.height) });
    return;
  }
  // The room there is up to the viewport's edge from the side that stays put.
  const roomX = dx < 0 ? from.x + from.width : W - from.x, roomY = dy < 0 ? from.y + from.height : H - from.y;
  let { width, height } = from;
  if (dx && dy) {
    const least = MIN_SIDE / Math.min(width, height), most = Math.min(roomX / width, roomY / height);
    const scale = clamp(Math.max((width + dx * mx) / width, (height + dy * my) / height), Math.min(least, most), most);
    width *= scale; height *= scale;
  } else {
    if (dx) width = clamp(width + dx * mx, Math.min(MIN_SIDE, roomX), roomX);
    else height = clamp(height + dy * my, Math.min(MIN_SIDE, roomY), roomY);
    // A typed size changes along with the shape, on the side dragged.
    if (fromSize) {
      crop.size = dx ? [evenSize(fromSize[1] * width / height), fromSize[1]] : [fromSize[0], evenSize(fromSize[0] * height / width)];
      if (dx) width = height * crop.size[0] / crop.size[1];
      else height = width * crop.size[1] / crop.size[0];
    }
  }
  place({ x: dx < 0 ? from.x + from.width - width : from.x, y: dy < 0 ? from.y + from.height - height : from.y, width, height });
}

/** Hook up dragging, starting from `start` (as given to `changed`, which runs when the crop has changed). */
export function initCrop({ start, changed }) {
  if (start && [start.x, start.y].every(Number.isFinite) && start.height > 0 && start.aspect > 0 && start.scale > 0) crop = { ...DEFAULT_CROP, ...start };
  onChange = changed;
  const canvas = stage.querySelector('canvas');
  stage.addEventListener('pointerdown', (e) => {
    if (!shown || drag || e.button !== 0 || e.target !== canvas) return;
    const grab = grabbedAt(e);
    if (!grab) return;
    e.stopPropagation(); // before the canvas gets it, so the view stays put
    e.preventDefault();
    document.activeElement?.blur?.(); // a size being typed counts first
    drag = { ...grab, id: e.pointerId, x: e.clientX, y: e.clientY, from: cropRect(), fromSize: crop.size };
    stage.setPointerCapture(e.pointerId);
  }, true);
  stage.addEventListener('pointermove', (e) => {
    if (drag) { if (e.pointerId === drag.id) dragTo(e); return; }
    if (shown && !e.buttons) stage.style.setProperty('--crop-cursor', e.target === canvas ? cursorFor(grabbedAt(e)) : '');
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    onChange(crop);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
}
