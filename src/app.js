/**
 * The page: sizing, the loop, and what a finger means.
 *
 * Three gestures, chosen so each one changes something the film answers to. Dragging the
 * background walks the camera round the apparatus. Dragging the top ring pulls the two
 * wires apart, one world centimetre per centimetre of screen at the depth of the frame, so
 * the ring is under your finger rather than following a slider that happens to be linked.
 * Tapping the film breaks it, because tapping a film is what you want to do.
 */
import { Scene, hoopRadius, CATENOID_LIMIT, DIP_THICKNESS } from './scene.js';
import { Painter } from './render.js';
import { PLAYBACK_SLOWDOWN } from './rupture.js';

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

const railEl = document.getElementById('rail');
const brandEl = document.getElementById('brand');

/**
 * The band the apparatus is allowed to occupy, in the same CSS pixels a visitor measures: between
 * the wordmark that floats over the canvas and the rail at the bottom. Both are measured, not
 * modelled -- the first fit used the brand's design height and the rail's height, and on a phone
 * held sideways the difference was nine pixels of hoop behind the buttons.
 */
function band() {
  const top = brandEl.getBoundingClientRect().bottom;
  const bottom = railEl.getBoundingClientRect().top;
  return { top, bottom, height: Math.max(120, bottom - top) };
}

/** The vertical space the apparatus may occupy. */
function availableHeight() {
  return band().height;
}

/**
 * Frame the whole object, whichever way the viewport is pointing. A phone held upright has
 * room to spare vertically and none horizontally, so the binding constraint flips with the
 * aspect ratio and one fixed camera distance would clip one of them.
 */
function fitDistance() {
  // Fill the band between the wordmark and the rail with the wand, whichever way the viewport is
  // pointing. The first version of this fitted a number built from the ring radius and the gap to
  // the height, which is not a height any object has -- a catenoid is one ring wide and the gap
  // tall -- so on a wide screen it sat at two fifths of the frame with the whole lower half empty.
  // Measuring the projection instead of guessing it costs a few iterations and cannot be wrong
  // about perspective, which a closed form at this distance was: the version after that one
  // overfilled and cut the top ring off at the edge of the window.
  const free = band();
  const centre = (free.top + free.bottom) / 2;
  for (let i = 0; i < 6; i += 1) {
    const b = painter.screenBox(view, scene);
    const need = Math.max(
      (b.maxX - b.minX) / (window.innerWidth * 0.86),
      (b.maxY - b.minY) / (free.height * 0.88),
    );
    // A screen point is the anchor minus height times scale, so the anchor moves the whole picture
    // by exactly as much as the box is off the middle of the band. Filling the band and centring in
    // it are two different adjustments, and only one of them is a camera distance.
    painter.focusY += centre - (b.minY + b.maxY) / 2;
    if (Math.abs(need - 1) < 0.004) break;
    view.dist = Math.max(9, Math.min(60, view.dist * need));
  }
  return view.dist;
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
    return 'A single hoop has one answer, and it is a flat disc: no shape spanning one circle has less area. It is nearly one colour, too -- on a flat film there is nowhere downhill for the liquid to run, so it drains evenly, and an even film reflects one hue.';
  }
  if (kind === 'kink') {
    return 'This wire is not flat, so its film cannot be flat either -- it spans the bend as a saddle. It still has zero mean curvature everywhere, which is what minimal means; the colour is where the saddle has left it thicker.';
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
    const p = scene.pop;
    say(`Poked &mdash; and the bright edge you can see is the water the sheet has pulled itself into. It runs at the Taylor&ndash;Culick speed, &radic;(&gamma;/&rho;h): <b>${p.speed.toFixed(1)} m/s</b> through this film, faster where the sheet is thinner, so the hole is never round. <b>${Math.round(p.whole * 1000 / PLAYBACK_SLOWDOWN)} ms</b> of real death, played a hundred times slower.`);
    return;
  }
  if (why === 'drained') {
    const lean = scene.tilt > 0.12
      ? ' Leaning the hoop asks the film to hold ground it never covered, and liquid runs down rather than sideways, so the new surface goes black before the rest of it does.'
      : '';
    say(`The film ran thin and let go. The thinnest patch was <b>${m.thin.toFixed(2)} &micro;m</b>, and a film below about 0.03 &micro;m cannot hold itself together.${lean} <b>Dip</b> puts the water back.`);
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
  paint();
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

/**
 * Paint one frame with whatever affordance the page currently owes the visitor.
 *
 * One function because `advance` and `tick` used to call `painter.frame` with different `fx`: the
 * loop passed the ring to mark as draggable and the pose pass passed nothing, so whether a golden
 * showed the pull hint was decided by whether an animation frame had landed between the pose and
 * the screenshot. A baseline may record a state; it may not record scheduling.
 */
function paint() {
  painter.frame(scene, view, { hint: hintRing && scene.kind === 'twin' ? 1 : null });
}

function readout() {
  const m = scene.metrics();
  ui.chips.area.innerHTML = m.alive ? `area <b>${m.area.toFixed(1)} cm&sup2;</b>` : 'area <b>no film</b>';
  const waist = m.alive ? m.waist : null;
  ui.chips.waist.hidden = waist === null;
  if (waist !== null) {
    ui.chips.waist.innerHTML = `waist <b>${waist.toFixed(2)} cm</b> &middot; gap ${(m.gapRatio ?? 0).toFixed(2)} of ${m.limit.toFixed(2)}`;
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
 * Advance the world a stated number of simulated seconds and paint exactly one frame.
 *
 * The seam the browser checks drive: golden frames have to be reachable without waiting, and a
 * stated number of seconds gets the same film every time, because the flow is deterministic and
 * no wall clock enters it. A module function rather than a method, because `pose` has to call it
 * as itself -- as an object property it was invisible to `pose`, and the first run of the checks
 * through this seam died on `ReferenceError: advance is not defined`, which `node --check` cannot
 * see because it parses a file and never resolves a name.
 */
function advance(seconds) {
  for (let i = 0; i < Math.round(seconds / (1 / 60)); i += 1) scene.step(1 / 60);
  paint();
  // The chips are part of what a check observes, so they are written from the same model in the
  // same call. Waiting for the next rAF left the chip one relaxation behind the number it quotes.
  readout();
  return scene.metrics();
}

window.soap = {
  scene,
  view,
  painter,
  // What a dip restores the film to, so a check can hold the dip to its own promise instead of
  // to a number copied out of the source and left there to drift.
  dipThickness: DIP_THICKNESS,
  /** The painted box of the wand, so a check can hold framing to what it can measure. */
  box: () => painter.screenBox(view, scene),
  /** A scene point in the viewport pixels a tap arrives in, for the same reason. */
  project: (at) => painter.project(view, at),
  pause() {
    running = false;
  },
  resume() {
    running = true;
    last = performance.now();
  },
  /** @param thickness micrometres to set the film to, or null to leave a fresh dip alone. */
  pose({ kind = 'twin', gap = 1.0, tiltDeg = 0, seconds = 3, thickness = null }) {
    running = false;
    scene.setPreset(kind);
    shownGap = gap;
    scene.setTilt((tiltDeg * Math.PI) / 180);
    scene.setGapRatio(gap);
    if (thickness !== null) scene.film.thickness.fill(thickness);
    needFit = true;
    resize();
    advance(seconds);
    syncControls();
    return scene.metrics();
  },
  advance,
  dismiss() {
    ui.card.style.display = 'none';
    ui.note.classList.remove('show');
  },
};
