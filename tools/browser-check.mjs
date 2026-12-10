/*
 * Drive the built page in a real browser and assert what a visitor would notice.
 *
 * The claims on the screen are the test list: that a film paints at all from a file:// URL
 * with no origin; that the card explains itself and fits on a phone held upright; that the
 * rail is reachable and nothing lands on top of anything else; that dragging the top ring
 * pulls the surface and the waist answer to it; that pulling past 1.33 radii breaks the
 * film and the page says why; that a quarter turn of the top ring breaks it sooner; that
 * tapping the film breaks it; that dipping puts it back; and that the number in the readout
 * is the number the model measured rather than the one the dial was set to.
 *
 * Exact colours are the goldens' business. What is measured here is gross on purpose.
 *
 * UPDATE_GOLDEN=1 records frames instead of comparing them; look at every one before
 * accepting it. BROWSER=firefox|chromium picks the engine and the engine is named in every
 * failure, because a frame painted by one engine is not a baseline for the other.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { comparePng, goldenDir, listGoldens, shouldUpdate, writeBaseline } from './golden.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(root, process.argv[2] ?? '.tmp/shots');
const pagePath = path.resolve(root, process.env.HTML_OUT ?? 'index.html');
const pageUrl = pathToFileURL(pagePath).href;
const engineName = process.env.BROWSER ?? 'chromium';
mkdirSync(outDir, { recursive: true });
const goldens = goldenDir(root);

const entry = process.env.PLAYWRIGHT_ENTRY;
const specifier = entry ? (entry.startsWith('/') ? pathToFileURL(entry).href : entry) : 'playwright';
const pkg = await import(specifier);
const engine = pkg[engineName] ?? pkg.default?.[engineName];
if (engine === undefined) throw new Error(`${specifier} exposes no ${engineName}`);

/**
 * The wand has to be *in* the frame: not cut by an edge, not under the wordmark or the rail, and
 * not so small that the picture is mostly empty space. Measured from the painted projection, which
 * is the only framing claim a visitor can check -- the closed-form estimate that came before it was
 * wrong about perspective in both directions, first too far then too close.
 */
async function framedWithin(page, label, vw) {
  const band = await page.evaluate(() => {
    const b = document.getElementById('brand').getBoundingClientRect();
    const r = document.getElementById('rail').getBoundingClientRect();
    return { top: b.bottom, bottom: r.top };
  });
  const box = await page.evaluate('window.soap.box()');
  const cut = [];
  if (box.minX < 4) cut.push(`left by ${(4 - box.minX).toFixed(0)} px`);
  if (box.maxX > vw - 4) cut.push(`right by ${(box.maxX - vw + 4).toFixed(0)} px`);
  if (box.minY < band.top - 2) cut.push(`the wordmark by ${(band.top - box.minY).toFixed(0)} px`);
  if (box.maxY > band.bottom - 2) cut.push(`the rail by ${(box.maxY - band.bottom + 2).toFixed(0)} px`);
  check(`the wand is not cut on ${label}`, cut.length === 0, cut.join(', '));
  // One axis or the other has to be nearly full: on a phone held upright the width binds and the
  // film is free to be short, and a claim about filling the frame means the binding one.
  const tall = (box.maxY - box.minY) / (band.bottom - band.top);
  const wide = (box.maxX - box.minX) / vw;
  check(`and it fills ${label}`, Math.max(tall, wide) > 0.7,
    `${(tall * 100).toFixed(0)}% of the band, ${(wide * 100).toFixed(0)}% across`);
}

/**
 * The share of a frame allowed to disagree with its baseline.
 *
 * Small on purpose: hinting and antialiasing are the only things that should ever move between
 * two runs of one build. `desktop-retracting` is the one exception, and the number is measured:
 * a pop mid-flight is a boundary a few pixels wide sitting on the brightest, thickest liquid on
 * the sheet, so three captures of one recorded pose disagreed with the recording by 0.24% of
 * pixels and a fourth by 0.47%, while every other frame reproduced bit for bit. What that frame
 * stands for is asserted as behaviour elsewhere -- a tap takes the film, on both phone shapes --
 * so the frame is left to pin what a collapsing film looks like.
 */
const DIFF_FRACTION = 0.004;
const TOLERANCE = { 'desktop-retracting': 0.008 };

const failures = [];
function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures.push(name);
}

let executablePath;
try {
  executablePath = engine.executablePath();
} catch {
  executablePath = process.env.BROWSER_PATH;
}
if (!executablePath) {
  throw new Error(`no ${engineName} binary: Playwright cannot resolve one and BROWSER_PATH is unset`);
}

const browser = await engine.launch({
  executablePath,
  env: { ...process.env },
  args: ['--allow-file-access-from-files'],
});

/** Open the shipped file the way a visitor does, and wait for a painted frame. */
async function open({ width, height, dpr = 1, mobile = false }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dpr,
    isMobile: mobile,
    hasTouch: mobile,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
  await page.goto(pageUrl);
  await page.waitForFunction('window.soap !== undefined');
  await page.evaluate('window.soap.pause()');
  return { context, page };
}

/** A rectangle in CSS pixels, for the fold and overlap assertions. */
const rect = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, hidden: el.hidden || getComputedStyle(el).display === 'none' };
}, sel);

function inside(r, vw, vh, pad = 4) {
  return r !== null && r.x >= pad - 1 && r.y >= pad - 1 && r.right <= vw - pad + 1 && r.bottom <= vh - pad + 1;
}
function overlaps(a, b) {
  return a !== null && b !== null && a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom;
}

console.log('\n== it paints, from a file, with no origin ==');
{
  const { context, page } = await open({ width: 1280, height: 800 });
  const stats = await page.evaluate(() => {
    const c = document.getElementById('view');
    const g = document.createElement('canvas');
    g.width = c.width;
    g.height = c.height;
    const x = g.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, g.width, g.height).data;
    let min = 255;
    let max = 0;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(d[i], d[i + 1], d[i + 2]);
      if (v < min) min = v;
      if (v > max) max = v;
      if (v > 150) lit += 1;
    }
    return { min, max, lit, pixels: d.length / 4, source: document.location.protocol };
  });
  check('the canvas is not one flat colour', stats.max - stats.min > 60, `range ${stats.min}..${stats.max}`);
  check('and it has bright film in it', stats.lit > stats.pixels * 0.002, `${stats.lit} bright pixels of ${stats.pixels}`);
  check('opened from a file URL', stats.source === 'file:', stats.source);

  console.log('\n== the card explains, and fits ==');
  const card = await rect(page, '#card');
  check('the card is on screen', inside(card, 1280, 800), card === null ? 'no card' : `${card.w.toFixed(0)}x${card.h.toFixed(0)} at ${card.x.toFixed(0)},${card.y.toFixed(0)}`);
  const words = await page.evaluate(() => document.getElementById('card').innerText.toLowerCase());
  for (const [claim, needle] of [['thickness', 'thickness'], ['the pull gesture', 'drag the top ring'], ['the classical limit', '1.33']]) {
    check(`the card says something about ${claim}`, words.includes(needle));
  }

  await page.click('#start');
  const hidden = await rect(page, '#card');
  check('Start puts the card away', hidden === null || hidden.hidden);

  console.log('\n== the rail is reachable and nothing sits on anything ==');
  const boxes = {};
  for (const sel of ['#wands', '#gapgrp', '#tiltgrp', '.act', '#chips']) boxes[sel] = await rect(page, sel);
  for (const [sel, r] of Object.entries(boxes)) {
    check(`${sel} is inside the viewport`, inside(r, 1280, 800, 0), r === null ? 'missing' : `${r.x.toFixed(0)},${r.y.toFixed(0)} ${r.w.toFixed(0)}x${r.h.toFixed(0)}`);
  }
  const ids = Object.keys(boxes);
  let clash = '';
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) if (overlaps(boxes[ids[i]], boxes[ids[j]])) clash += ` ${ids[i]}+${ids[j]}`;
  }
  check('no control overlaps another', clash === '', clash.trim());
  const target = await page.evaluate(() => Math.min(...['#dip', '#pop', '#gap']
    .map((s) => document.querySelector(s).getBoundingClientRect().height)));
  check('the touch targets are at least 40 px tall', target >= 40, `smallest ${target.toFixed(1)} px`);
  await framedWithin(page, 'a desktop', 1280);

  console.log('\n== pulling the top ring ==');
  await page.evaluate('window.soap.pose({kind: "twin", gap: 1.0, seconds: 4})');
  const before = await page.evaluate('window.soap.scene.metrics()');
  check('a settled film reads as a catenoid', before.alive && before.area > 40, `area ${before.area.toFixed(2)} cm^2`);
  const grab = await page.evaluate(() => {
    const path = window.soap.painter.wirePaths[1];
    let x = -1;
    let y = 0;
    for (let i = 0; i < path.length; i += 3) {
      if (path[i] > x) {
        x = path[i];
        y = path[i + 1];
      }
    }
    return { x, y };
  });
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  const during = [];
  for (let step = 1; step <= 8; step += 1) {
    await page.mouse.move(grab.x, grab.y - step * 14);
    await page.evaluate('window.soap.scene.step(1/60)');
    during.push(await page.evaluate('window.soap.scene.metrics()'));
  }
  await page.mouse.up();
  const after = during[during.length - 1];
  check('the drag opens the gap', after.gapRatio > before.gapRatio + 0.05, `${before.gapRatio.toFixed(3)} -> ${after.gapRatio.toFixed(3)}`);
  check('and the waist tightens as it goes', after.waist < before.waist, 'see neckRadius');

  console.log('\n== the readout is the measurement ==');
  // The drag stepped the model directly, so the chips have to be written from it before they can
  // be compared with it; asking for zero seconds is the same paint the page's own loop would do.
  await page.evaluate('window.soap.advance(0)');
  const chipArea = await page.evaluate(() => document.querySelector('#chip-area').innerText);
  const shown = Number(chipArea.replace(/[^0-9.]/g, ''));
  check('the area chip quotes the model', Math.abs(shown - after.area) < 0.15, `chip ${shown} against ${after.area.toFixed(2)}`);
  const waistChip = await page.evaluate(() => document.querySelector('#chip-waist').innerText);
  check('the gap chip carries the limit', waistChip.includes('1.33'), waistChip.replace(/\s+/g, ' '));

  console.log('\n== past 1.33 there is nothing left to hold ==');
  await page.evaluate('window.soap.pose({kind: "twin", gap: 1.15, seconds: 5})');
  const held = await page.evaluate('window.soap.scene.metrics()');
  check('1.15 radii holds', held.alive);
  await page.evaluate('document.querySelector("#gap").value = "1.50"; document.querySelector("#gap").dispatchEvent(new Event("input"))');
  const gone = await page.evaluate('(() => { for (let i = 0; i < 360 && window.soap.scene.film.alive; i += 1) window.soap.scene.step(1/60); return window.soap.scene.metrics(); })()');
  check('1.50 radii does not', !gone.alive);
  await page.evaluate('window.soap.advance(0.6)');
  const note = await page.evaluate(() => document.querySelector('#note').innerText);
  check('and the page says the reason', note.includes('1.33'), note.slice(0, 96).replace(/\s+/g, ' '));

  console.log('\n== leaning the top hoop changes the surface ==');
  await page.evaluate('window.soap.pose({kind: "twin", gap: 1.1, seconds: 6})');
  const upright = await page.evaluate('window.soap.scene.metrics()');
  check('at 1.1 radii it holds upright', upright.alive);
  await page.evaluate('document.querySelector("#tilt").value = "10"; document.querySelector("#tilt").dispatchEvent(new Event("input"));');
  const leaned = await page.evaluate('(() => { for (let i = 0; i < 600; i += 1) window.soap.scene.step(1/60); return window.soap.scene.metrics(); })()');
  // Measured on the shipped lattice: a 10 degree lean barely moves the area -- a slightly leaned
  // catenoid is nearly the same surface -- but it tightens the neck by five percent, which is the
  // boundary change the eye actually reads. The area only moves much past the angle the film lives at.
  check('a 10 degree lean tightens the waist', leaned.waist < upright.waist * 0.97,
    `${upright.waist.toFixed(3)} -> ${leaned.waist.toFixed(3)} cm`);
  check('and the film survives it', leaned.alive, `thinnest ${leaned.thin.toFixed(2)} um`);
  await page.evaluate('document.querySelector("#tilt").value = "45"; document.querySelector("#tilt").dispatchEvent(new Event("input"));');
  const hard = await page.evaluate('(() => { for (let i = 0; i < 600; i += 1) window.soap.scene.step(1/60); return { alive: window.soap.scene.film.alive, why: window.soap.scene.pop?.why ?? null }; })()');
  // Ramped at 0.5 deg/frame and snapped in one frame starve at the same angles, so this is the
  // film's own limit and not the speed of the control: liquid runs down, not sideways, and the
  // ground a lean creates is the ground that goes black.
  check('a hard lean starves it, and says which one it is', !hard.alive && hard.why === 'drained',
    `alive ${hard.alive} why ${hard.why}`);

  console.log('\n== and what it leaves behind is a hole ==');
  await page.evaluate('window.soap.pause(); window.soap.pose({kind: "twin", gap: 1.0, seconds: 2});');
  // The hit test answers in viewport pixels from the triangles that were actually painted, so this
  // asks the question a finger asks: is there film where I am tapping? A mesh that shrank instead
  // of opening a hole would answer "yes" in the middle, which is the whole difference.
  const hole = await page.evaluate(`(() => {
    const s = window.soap.scene;
    const f = s.film;
    s.rupture('you');
    window.soap.advance(0.5 * s.pop.whole);
    const pop = s.pop;
    const popAt = window.soap.project(pop.at);
    let far = null;
    let farD = -1;
    for (let t = 0; t < f.triCount; t += 1) {
      if (pop.arrival[t] <= pop.t) continue;
      const c = [0, 1, 2].map((k) => (f.pos[3 * f.tris[3 * t] + k]
        + f.pos[3 * f.tris[3 * t + 1] + k] + f.pos[3 * f.tris[3 * t + 2] + k]) / 3);
      const d = Math.hypot(c[0] - pop.at[0], c[1] - pop.at[1], c[2] - pop.at[2]);
      if (d > farD) { farD = d; far = window.soap.project(c); }
    }
    const onGone = window.soap.painter.hitFilm(popAt[0], popAt[1]);
    const onAlive = far === null ? null : window.soap.painter.hitFilm(far[0], far[1]);
    window.soap.advance(pop.whole);
    const afterGone = far === null ? null : window.soap.painter.hitFilm(far[0], far[1]);
    return { onGone, onAlive, afterGone, speed: pop.speed, whole: pop.whole, at: popAt };
  })()`);
  check('there is nothing to tap where the film was tapped', hole.onGone === false,
    `hit test at the pop answers ${hole.onGone}`);
  check('and the film the rim has not reached still answers a tap', hole.onAlive === true,
    `the farthest surviving facet answers ${hole.onAlive}`);
  check('once the rim has crossed it all, nothing answers', hole.afterGone === false,
    `the same point answers ${hole.afterGone} after ${hole.whole.toFixed(2)} s`);
  check('the speed the page will print is a measured one',
    Number.isFinite(hole.speed) && hole.speed > 1 && hole.speed < 30,
    `${hole.speed.toFixed(2)} m/s over ${hole.whole.toFixed(2)} s of playback`);
  await page.evaluate('window.soap.resume()');
  await page.waitForTimeout(1400);
  const said = await page.evaluate('document.querySelector("#note").innerText');
  check('and the page says what a hole is, in the same breath as the number',
    /Taylor/.test(said) && /\bm\/s\b/.test(said), said.replace(/\s+/g, ' ').slice(0, 78));
  await page.evaluate('window.soap.pause()');

  console.log('\n== dipping puts it back ==');
  await page.click('#dip');
  const wet = await page.evaluate('window.soap.scene.metrics()');
  check('there is a film again', wet.alive);
  const dip = await page.evaluate('window.soap.dipThickness');
  check(`and a dip fills it back to the ${dip} um a fresh film starts at`,
    Math.abs(wet.thin - dip) < 0.01, `thinnest ${wet.thin.toFixed(2)} um`);

  console.log('\n== goldens ==');
  const shots = [
    ['desktop-twin-held', { width: 1280, height: 800 }, { kind: 'twin', gap: 1.0, seconds: 4 }],
    ['desktop-twin-taut', { width: 1280, height: 800 }, { kind: 'twin', gap: 1.26, seconds: 5 }],
    ['desktop-hoop', { width: 1280, height: 800 }, { kind: 'hoop', seconds: 5 }],
    // One second, not five: the kink's lattice pinches and the film is gone by 3.4 s, so five
    // seconds of a preset records its death rather than the saddle the preset is for.
    ['desktop-saddle', { width: 1280, height: 800 }, { kind: 'kink', seconds: 1 }],
    ['desktop-drained', { width: 1280, height: 800 }, { kind: 'twin', gap: 0.9, seconds: 26 }],
  ];
  for (const [name, viewport, pose] of shots) {
    await page.evaluate(`window.soap.pose(${JSON.stringify(pose)})`);
    await page.evaluate('window.soap.dismiss()');
    await shoot(page, name, viewport);
  }
  // One second of drainage, not four: by four seconds the liquid has run down into a bright
  // saturated pool, and the collapse boundary being recorded then lands on top of it.
  // Halfway through *this* pop, whichever preset is on the stand: the field's own length is what
  // makes the frame show a hole rather than the moment before one or the emptiness after it.
  await page.evaluate('window.soap.pose({kind: "twin", gap: 1.0, seconds: 1}); window.soap.scene.rupture("you"); window.soap.advance(0.55 * window.soap.scene.pop.whole);');
  await shoot(page, 'desktop-retracting', { width: 1280, height: 800 });
  // An override that names nothing is a licence waiting to cover the next frame's surprise.
  for (const named of Object.keys(TOLERANCE)) {
    check(`a raised tolerance names a frame that exists`, [...shots.map(([n]) => n), 'desktop-retracting'].includes(named), named);
  }
  await context.close();
}

console.log('\n== a phone, both ways up ==');
for (const [label, viewport] of [['portrait', { width: 390, height: 844, dpr: 2 }], ['landscape', { width: 844, height: 390, dpr: 2 }]]) {
  const { context, page } = await open({ ...viewport, mobile: true });
  const vw = viewport.width;
  const vh = viewport.height;
  const card = await rect(page, '#card');
  check(`card fits a ${label} phone`, inside(card, vw, vh, 2), card === null ? 'no card' : `${card.w.toFixed(0)}x${card.h.toFixed(0)} at y=${card.y.toFixed(0)}`);
  await shoot(page, `phone-${label}-onboarding`, viewport);
  await page.evaluate('window.soap.dismiss()');
  await page.evaluate('window.soap.pose({kind: "twin", gap: 1.12, seconds: 4})');
  const rail = await rect(page, '#rail');
  check(`rail is inside a ${label} phone`, inside(rail, vw, vh, 0), rail === null ? 'missing' : `bottom ${rail.bottom.toFixed(0)} of ${vh}`);
  const boxes = {};
  for (const sel of ['#wands', '#gapgrp', '#tiltgrp', '.act', '#chips']) boxes[sel] = await rect(page, sel);
  const ids = Object.keys(boxes);
  let clash = '';
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) if (overlaps(boxes[ids[i]], boxes[ids[j]])) clash += ` ${ids[i]}+${ids[j]}`;
  }
  check(`no control overlaps another on a ${label} phone`, clash === '', clash.trim());
  await framedWithin(page, `a ${label} phone`, vw);
  await shoot(page, `phone-${label}-play`, viewport);

  console.log(`  tapping the film on a ${label} phone`);
  const before = await page.evaluate('window.soap.scene.metrics()');
  const point = await page.evaluate(() => {
    const c = document.getElementById('view').getBoundingClientRect();
    return { x: c.width / 2, y: c.height * 0.42 };
  });
  await page.touchscreen.tap(point.x, point.y);
  const after = await page.evaluate('window.soap.scene.metrics()');
  check(`a tap takes the film on a ${label} phone`, before.alive && !after.alive, `alive ${before.alive} -> ${after.alive}`);
  await context.close();
}

/**
 * Capture one frame and hold it to its baseline. The browser is asked for a screenshot of
 * the whole page, because the thing under test includes where the rail and the chips sit
 * over the picture, not only the picture.
 */
async function shoot(page, name, viewport) {
  const file = path.join(outDir, `${name}.png`);
  // Two frames, so the capture is the settled paint. The pose paints once on its own task and
  // the loop paints again; screenshotting in between records whichever of the two got there
  // first, which is why a frame can disagree with the baseline it was just recorded against.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.screenshot({ path: file });
  const baseline = path.join(goldens, `${name}.png`);
  if (shouldUpdate()) {
    writeBaseline(goldens, `${name}.png`, readFileSync(file));
    console.log(`  recorded ${name}.png`);
    return;
  }
  if (!existsSync(baseline)) {
    check(`${name} has a committed baseline`, false, `none in ${path.relative(root, goldens)}`);
    return;
  }
  const diff = await comparePng(page, file, baseline, { maxDiffFraction: TOLERANCE[name] ?? DIFF_FRACTION });
  check(`${name} matches its baseline`, diff === null, diff ?? '');
}

const committed = listGoldens(goldens);
if (!shouldUpdate() && committed.length === 0) {
  check('goldens are committed', false, `${path.relative(root, goldens)} holds no PNGs, so nothing here proves what the page should look like`);
}

await browser.close();
console.log('');
if (failures.length > 0) {
  console.log(`FAILED (${failures.length}) in ${engineName}:`);
  for (const f of failures) console.log(`  - ${f}`);
} else {
  console.log(`all browser checks passed in ${engineName}`);
}
// `exitCode`, not `process.exit()`: the hard exit was measured parking node 24 with the
// verdict already printed. See knowledge/nix-bash.md.
process.exitCode = failures.length === 0 ? 0 : 1;
