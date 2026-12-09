/**
 * The page: sizing, the loop, and what a finger means.
 *
 * Three gestures, chosen so each one changes something the film answers to. Dragging the
 * background walks the camera round the apparatus. Dragging the top ring pulls the two
 * wires apart, one world centimetre per centimetre of screen at the depth of the frame, so
 * the ring is under your finger rather than following a slider that happens to be linked.
 * Tapping the film breaks it, because tapping a film is what you want to do.
 */
import { Scene, hoopRadius, CATENOID_LIMIT } from './scene.js';
import { Painter } from './render.js';

const canvas = document.getElementById('view');
const painter = new Painter(canvas);
const scene = new Scene('twin');

const view = { yaw: -Math.PI / 2, pitch: 0.14, dist: 22, target: [0, 0, 0], fov: 0.62 };
const ui = {
  card: document.getElementById('card'),
  start: document.getElementById('start'),
  note: document.getElementById('note'),
  wands: document.getElementById('wands'),
  gap: document.getElementById('gap'),
  gapValue: document.getElementById('gap-value'),
  gapGroup: document.getElementById('gapgrp'),
  tilt: document.getElementById('tilt'),
  tiltValue: document.getElementById('tilt-value'),
  tiltGroup: document.getElementById('tiltgrp'),
  dip: document.getElementById('dip'),
  pop: document.getElementById('pop'),
  chips: {
    area: document.getElementById('chip-area'),
    waist: document.getElementById('chip-waist'),
    thin: document.getElementById('chip-thin'),
  },
};

/** Height of the brand block, which floats over the canvas: one title line and one line. */
const BRAND_H = 84;
const railEl = document.getElementById('rail');

/** The vertical space the apparatus may occupy: the viewport minus the brand and the rail. */
function availableHeight() {
  const rail = railEl.getBoundingClientRect().height;
  return Math.max(120, window.innerHeight - rail - BRAND_H);
}

/**
 * Frame the whole object, whichever way the viewport is pointing. A phone held upright has
 * room to spare vertically and none horizontally, so the binding constraint flips with the
 * aspect ratio and one fixed camera distance would clip one of them.
 */
function fitDistance() {
  const r = hoopRadius();
  const size = scene.kind === 'twin' ? 2 * r + scene.gap : 2.15 * r;
  const scale = (window.innerHeight * 0.5) / Math.tan(view.fov * 0.5);
  const byHeight = (size * scale) / availableHeight();
  const byWidth = ((2 * r) * scale) / (window.innerWidth * 0.88);
  return Math.max(byHeight, byWidth);
}

let needFit = true;
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = window.innerWidth;
  const h = window.innerHeight;
  painter.resize(w, h, dpr);
  if (needFit) view.dist = fitDistance();
}
window.addEventListener('resize', () => {
  needFit = true;
  resize();
});
resize();

const WANDS = [
  ['twin', 'two rings'],
  ['hoop', 'hoop'],
  ['kink', 'bent wire'],
];
for (const [kind, label] of WANDS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.dataset.kind = kind;
  b.setAttribute('aria-pressed', String(kind === scene.kind));
  b.addEventListener('click', () => {
    scene.setPreset(kind);
    for (const o of ui.wands.children) o.setAttribute('aria-pressed', String(o.dataset.kind === kind));
    syncControls();
    needFit = true;
    resize();
    say(wandLine(kind));
  });
  ui.wands.appendChild(b);
}

function wandLine(kind) {
  if (kind === 'hoop') {
    return 'A single hoop has one answer, and it is a flat disc: no shape spanning one circle has less area. The colours are the film draining downwards.';
  }
  if (kind === 'kink') {
    return 'This wire is not flat, so its film cannot be flat either. It still has zero mean curvature everywhere -- that is what minimal means -- and you can see it in the flat shading reads as a saddle.';
  }
  return 'Two rings and a catenoid. Pull the top ring away and watch the gauge: the surface survives to 1.33 radii, and no further.';
}

function syncControls() {
  const twin = scene.kind === 'twin';
  ui.gapGroup.hidden = !twin;
  ui.tiltGroup.hidden = !twin;
  if (twin) {
    ui.gap.value = String(scene.gap / hoopRadius());
    ui.tilt.value = String(Math.round((scene.tilt * 180) / Math.PI));
  }
  readout();
}

/** Explain things in the language of what just happened, quoting the measured numbers. */
let noteTimer = 0;
function say(html, hold = 9) {
  ui.note.innerHTML = html;
  ui.note.classList.add('show');
  noteTimer = hold;
}

let shownGap = 1;
let hintRing = true;
function popped(why) {
  const m = scene.metrics();
  if (why === 'you') {
    say('Poked. A film does not tear, it <b>retracts</b>: the hole widens at about eight metres a second, so a sheet this size is gone in roughly four milliseconds. This playback is slowed a hundred times.');
    return;
  }
  if (why === 'drained') {
    say(`The film ran thin and let go. The thinnest patch was <b>${m.thin.toFixed(2)} &micro;m</b>, and a film below about 0.03 &micro;m cannot hold itself together. <b>Dip</b> puts the water back.`);
    return;
  }
  say(`Gone at <b>${shownGap.toFixed(2)} radii</b> apart. Past 1.33 there is no minimal surface spanning two equal rings, so there was nothing for the film to relax into &mdash; the neck is not torn, it is un-solvable. <b>Dip</b> to start again.`);
}

function dipped() {
  const m = scene.metrics();
  say(`Re-wetted to <b>${m.thin.toFixed(1)} &micro;m</b>. The colours came back with the water, because they were never paint: they are what that thickness does to light.`);
}

ui.gap.addEventListener('input', () => {
  hintRing = false;
  shownGap = Number(ui.gap.value);
  scene.setGapRatio(shownGap);
  readout();
});
ui.tilt.addEventListener('input', () => {
  hintRing = false;
  scene.setTilt((Number(ui.tilt.value) * Math.PI) / 180);
  readout();
});
ui.dip.addEventListener('click', () => {
  scene.dip();
  dipped();
});
ui.pop.addEventListener('click', () => {
  if (scene.film.alive) scene.rupture('you');
});
ui.start.addEventListener('click', () => {
  ui.card.style.display = 'none';
  say(wandLine(scene.kind));
});

let last = performance.now();
let chipClock = 0;
let running = true;
function tick(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  // `running` is off while a check poses the world: a film that keeps draining between the
  // pose and the screenshot is a baseline of whatever the clock did, not of the state under
  // test, and it would drift on a loaded runner.
  if (running) scene.step(dt);
  if (scene.pop !== null && !scene.pop.reported && scene.pop.t > 0.55) {
    scene.pop.reported = true;
    popped(scene.pop.why);
  }
  painter.frame(scene, view, { hint: hintRing && scene.kind === 'twin' ? 1 : null });
  if (running) {
    chipClock += dt;
    if (chipClock > 0.16) {
      chipClock = 0;
      readout();
    }
    if (noteTimer > 0) {
      noteTimer -= dt;
      if (noteTimer <= 0) ui.note.classList.remove('show');
    }
  }
  requestAnimationFrame(tick);
}

function readout() {
  const m = scene.metrics();
  ui.chips.area.innerHTML = m.alive ? `area <b>${m.area.toFixed(1)} cm&sup2;</b>` : 'area <b>no film</b>';
  const waist = m.alive ? m.waist : null;
  ui.chips.waist.hidden = waist === null;
  if (waist !== null) {
    ui.chips.waist.innerHTML = `waist <b>${waist.toFixed(2)} cm</b> &middot; gap ${(m.gapRatio ?? 0).toFixed(2)} of ${m.limit}`;
    ui.chips.waist.classList.toggle('alert', m.gapRatio > CATENOID_LIMIT);
  }
  ui.chips.thin.innerHTML = m.alive
    ? `thinnest <b>${m.thin.toFixed(2)} &micro;m</b>`
    : 'thinnest <b>&mdash;</b>';
  if (scene.kind === 'twin') {
    ui.gapValue.textContent = `${(scene.gap / hoopRadius()).toFixed(2)} \u00d7`;
    ui.tiltValue.textContent = `${Math.round((scene.tilt * 180) / Math.PI)}\u00b0`;
  }
}

/** Nearest wire to a screen point, in CSS pixels, using last frame's projected polylines. */
function wireAt(x, y) {
  let best = -1;
  let bestD = 30;
  for (let w = 0; w < painter.wirePaths.length; w += 1) {
    const path = painter.wirePaths[w];
    for (let i = 0; i + 5 < path.length; i += 3) {
      const ax = path[i];
      const ay = path[i + 1];
      const bx = path[i + 3];
      const by = path[i + 4];
      const vx = bx - ax;
      const vy = by - ay;
      const len2 = vx * vx + vy * vy || 1;
      let t = ((x - ax) * vx + (y - ay) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x - (ax + t * vx), y - (ay + t * vy));
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
  }
  return best;
}

const pointers = new Map();
let drag = null;
let pinch = null;

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), x0: e.clientX, y0: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: view.dist };
    drag = null;
    return;
  }
  const hit = scene.kind === 'twin' ? wireAt(e.clientX, e.clientY) : -1;
  drag = hit === 1 ? { mode: 'gap', y: e.clientY } : { mode: 'orbit', x: e.clientX, y: e.clientY };
});

canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (p !== undefined) {
    p.x = e.clientX;
    p.y = e.clientY;
  }
  if (pinch !== null && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d > 4) view.dist = Math.max(9, Math.min(60, (pinch.dist * pinch.d) / d));
    return;
  }
  if (drag === null || p === undefined) return;
  if (drag.mode === 'orbit') {
    view.yaw -= (e.clientX - drag.x) * 0.0072;
    view.pitch = Math.max(-1.15, Math.min(1.15, view.pitch + (e.clientY - drag.y) * 0.006));
    drag.x = e.clientX;
    drag.y = e.clientY;
    return;
  }
  // Pulling the ring tracks the finger: screen pixels are converted to world centimetres at
  // the depth of the frame, so the wire is where you put it at any zoom level.
  const scale = (window.innerHeight * 0.5) / Math.tan(view.fov * 0.5);
  const perPx = view.dist / scale;
  hintRing = false;
  shownGap = Math.max(0.55, Math.min(1.55, shownGap - ((e.clientY - drag.y) * perPx * 2) / hoopRadius()));
  scene.setGapRatio(shownGap);
  drag.y = e.clientY;
  readout();
});

function endPointer(e) {
  const p = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (p === undefined || drag === null) return;
  const moved = Math.hypot(p.x - p.x0, p.y - p.y0);
  const quick = performance.now() - p.t < 450;
  if (moved < 9 && quick && scene.film.alive && painter.hitFilm(e.clientX, e.clientY)) {
    scene.rupture('you');
  }
  drag = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  view.dist = Math.max(9, Math.min(60, view.dist * Math.exp(e.deltaY * 0.0012)));
}, { passive: false });

window.addEventListener('keydown', (e) => {
  const k = e.key;
  if (k === 'd' || k === 'D') {
    scene.dip();
    dipped();
  } else if (k === 'p' || k === 'P') {
    if (scene.film.alive) scene.rupture('you');
  } else if (k >= '1' && k <= '3') {
    const kind = WANDS[Number(k) - 1][0];
    scene.setPreset(kind);
    for (const o of ui.wands.children) o.setAttribute('aria-pressed', String(o.dataset.kind === kind));
    syncControls();
    needFit = true;
    resize();
    say(wandLine(kind));
  } else if (k === 'Escape') {
    ui.card.style.display = 'none';
  }
});

document.addEventListener('visibilitychange', () => {
  last = performance.now();
});

syncControls();
requestAnimationFrame(tick);

/**
 * The seam the browser checks drive. Golden frames must be reachable without waiting, so a
 * test rebuilds the world and advances it a stated number of simulated seconds, and gets the
 * same film every time: the flow is deterministic and no wall clock enters it.
 */
window.soap = {
  scene,
  view,
  painter,
  pause() {
    running = false;
  },
  resume() {
    running = true;
    last = performance.now();
  },
  pose({ kind = 'twin', gap = 1.0, tiltDeg = 0, seconds = 3, thickness = 2.2 }) {
    running = false;
    scene.setPreset(kind);
    shownGap = gap;
    scene.setTilt((tiltDeg * Math.PI) / 180);
    scene.setGapRatio(gap);
    scene.film.thickness.fill(thickness);
    needFit = true;
    resize();
    advance(seconds);
    syncControls();
    readout();
    return scene.metrics();
  },
  advance(seconds) {
    for (let i = 0; i < Math.round(seconds / (1 / 60)); i += 1) scene.step(1 / 60);
    painter.frame(scene, view, {});
    return scene.metrics();
  },
  dismiss() {
    ui.card.style.display = 'none';
    ui.note.classList.remove('show');
  },
};
