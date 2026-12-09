/*
 * tools/capture-card.mjs -- paint the front page's card image for this project.
 *
 * The wall cuts every card at 2:1 (thaumapolis.github.io's tools/make_thumbs.py,
 * THUMB_ASPECT). The previous source was docs/desktop.png, which is 16:10 and full
 * of interface, so a 2:1 centre crop of it kept 34% of the pixels: the waist of the
 * catenoid, blown up 1.4x, with both rings cut off. A card that shows a smear of
 * one thing is a card that does not say what the project is.
 *
 * So this captures the film itself, at 2:1, with the narration hidden:
 *
 *   CARD_MODE=tight  clip to the wand's own painted box, padded, and render that at
 *                    1400 px wide. The subject fills the frame because the frame is
 *                    built around the subject.
 *   CARD_MODE=full   the whole 1600x800 window, chrome hidden. Kept because it is
 *                    what the app looks like, and because `tight` cannot show a
 *                    state whose story is partly the empty space around it.
 *
 * `visibility: hidden`, not `display: none`: fitDistance reads the wordmark's bottom
 * and the rail's top to choose the camera distance, and a hidden-by-display element
 * reports a zero-height rect, which would pose the film at 120 px tall. This way the
 * card shows the framing a visitor gets, without the text.
 *
 * The pose is reached through window.soap.pose, the same seam the golden checks use,
 * so every frame here is a state the shipped page can be in -- nothing is composited
 * for the sake of the picture.
 *
 * Re-run after anything that changes the look, or the card quietly keeps an old one:
 *
 *   CARD_MODE=tight CARD_POSE=catenoid node tools/capture-card.mjs
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pageUrl = pathToFileURL(path.resolve(root, process.env.HTML_OUT ?? 'index.html')).href;
const engineName = process.env.BROWSER ?? 'chromium';
const poseName = process.env.CARD_POSE ?? 'catenoid';
const mode = process.env.CARD_MODE ?? 'tight';
const outPath = path.resolve(root, process.env.CARD_OUT ?? 'docs/card.png');

const entry = process.env.PLAYWRIGHT_ENTRY;
const specifier = entry ? (entry.startsWith('/') ? pathToFileURL(entry).href : entry) : 'playwright';
const pkg = await import(specifier);
const engine = pkg[engineName] ?? pkg.default?.[engineName];
if (engine === undefined) throw new Error(`${specifier} exposes no ${engineName}`);

/**
 * Poses a card could legitimately show. Each is one call to the page's own pose seam.
 *
 * `seconds` is simulated time after a fresh dip, so the drainage bands are where the
 * model puts them rather than wherever a wall clock happened to land.
 */
const POSES = {
  catenoid: { kind: 'twin', gap: 1.0, seconds: 4 },
  fresh: { kind: 'twin', gap: 1.0, seconds: 1 },
  hoop: { kind: 'hoop', seconds: 3 },
  kink: { kind: 'kink', seconds: 1 },
};
// Two other poses were tried and are not in the list because they have no film to
// photograph: the twin at gap 0.8 is gone by 6 s, and at 25 degrees of tilt the
// catenoid is gone by 4 s. Both are measurements about the model, not about this
// tool, and are recorded in the knowledge base rather than papered over here.
if (!(poseName in POSES)) {
  throw new Error(`unknown CARD_POSE ${poseName}; known: ${Object.keys(POSES).join(', ')}`);
}
if (mode !== 'tight' && mode !== 'full') throw new Error(`unknown CARD_MODE ${mode}`);

const CHROME = '#brand, #rail, #note, #card';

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
try {
  // One viewport, one scale, for both modes: `window.soap.box()` is in CSS px and the
  // camera refits when the window changes size, so a clip can only be trusted in the
  // viewport it was measured in. Two device pixels per CSS px put the tight card above
  // the 1162 px the wall's widest panel asks for, so the card is always a downscale.
  const VIEWPORT = { width: 1600, height: 800 };
  const DPR = 2;
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pageUrl);
  await page.waitForFunction('window.soap !== undefined');
  await page.evaluate('window.soap.pause()');
  const metrics = await page.evaluate(`window.soap.pose(${JSON.stringify(POSES[poseName])})`);
  if (!metrics.alive) throw new Error(`pose ${poseName} has no film at ${POSES[poseName].seconds}s`);
  await page.evaluate(`document.querySelectorAll('${CHROME}').forEach((el) => { el.style.visibility = 'hidden'; })`);

  let clip;
  if (mode === 'full') {
    clip = { x: 0, y: 0, width: VIEWPORT.width, height: VIEWPORT.height };
  } else {
    const box = await page.evaluate('window.soap.box()');
    const pad = 26;
    // The wand, square-ish, then widened to the card aspect: whichever axis is short
    // gains empty space rather than losing film.
    let w = box.maxX - box.minX + 2 * pad;
    let h = box.maxY - box.minY + 2 * pad;
    if (w / h < 2) w = h * 2;
    else h = w / 2;
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    clip = { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
    if (clip.x < 0 || clip.y < 0 || clip.x + clip.width > VIEWPORT.width
      || clip.y + clip.height > VIEWPORT.height) {
      throw new Error(`tight clip ${JSON.stringify(clip)} leaves the ${VIEWPORT.width}x${VIEWPORT.height} viewport`);
    }
    if (clip.width * DPR < 1162) {
      throw new Error(`tight clip is ${(clip.width * DPR).toFixed(0)} device px wide, under the 1162 px the wall's widest panel needs`);
    }
  }
  await page.evaluate('window.soap.advance(0)');
  await page.screenshot({ path: outPath, ...(mode === 'full' ? {} : { clip }) });
  if (errors.length > 0) throw new Error(`page errors: ${errors.join('; ')}`);
  const { readFileSync } = await import('node:fs');
  const png = readFileSync(outPath);
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  console.log(`${path.relative(root, outPath)}: ${poseName} ${mode} ${w}x${h} (${(w / h).toFixed(3)}), ${(png.length / 1024).toFixed(0)} KB`);
  if (Math.abs(w / h - 2) > 0.005) throw new Error(`${w}x${h} is not the 2:1 the wall crops to`);
} finally {
  await browser.close();
}
