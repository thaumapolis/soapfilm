/*
 * Golden screenshot comparison with nothing beyond Node to install.
 *
 * Decoding a PNG by hand is not worth it, so the comparison runs in the browser:
 * both PNGs are drawn to a canvas and read back with getImageData. That makes the
 * measurement the same operation locally and on a runner, on the same
 * rasteriser, rather than two implementations that agree by luck.
 *
 * A failure reports *where* the frames disagree, not only that they do. "4.1% of
 * pixels differ" cannot tell a shifted label from a blank panel; a bounding box
 * can.
 *
 * UPDATE_GOLDEN=1 records the current frames instead of comparing them. Look at
 * every new or changed baseline before accepting it: a golden that recorded a
 * regression has only made the regression official.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const GOLDEN_DIR_DEFAULT = 'tests/golden';

export function goldenDir(root) {
  return path.resolve(root, process.env.GOLDEN_DIR ?? GOLDEN_DIR_DEFAULT);
}

export function shouldUpdate() {
  return process.env.UPDATE_GOLDEN === '1';
}

/** Every baseline that exists, for the "no goldens committed" guard. */
export function listGoldens(dir) {
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : [];
}

/**
 * Compare one PNG against its baseline through the page's own canvas.
 *
 * Returns null when they agree within tolerance, otherwise a description of the
 * mismatch. `maxDiffFraction` is not a licence to accept a big change: font
 * hinting and antialiasing are not bit-identical between runs of the same build
 * on the same machine, so the tolerance is small and the region report says
 * where to look.
 */
export async function comparePng(page, currentPath, baselinePath, { maxDiffFraction = 0.002 } = {}) {
  const current = readFileSync(currentPath).toString('base64');
  const baseline = readFileSync(baselinePath).toString('base64');
  const result = await page.evaluate(async ([a, b]) => {
    const load = (data) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('could not decode a PNG'));
      img.src = `data:image/png;base64,${data}`;
    });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) {
      return { sizeMismatch: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
    }
    const grab = (img) => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height).data;
    };
    const da = grab(ia);
    const db = grab(ib);
    // Two levels per channel is invisible and covers subpixel text hinting;
    // anything larger is a change in what was drawn.
    const threshold = 2;
    let differing = 0;
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    for (let i = 0, p = 0; i < da.length; i += 4, p += 1) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]));
      if (d <= threshold) continue;
      differing += 1;
      const x = p % ia.width;
      const y = Math.floor(p / ia.width);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return { differing, total: da.length / 4, box: differing > 0 ? [minX, minY, maxX, maxY] : null };
  }, [current, baseline]);

  if (result.sizeMismatch) return `size differs: ${result.sizeMismatch}`;
  const fraction = result.differing / result.total;
  if (fraction <= maxDiffFraction) return null;
  const [x0, y0, x1, y1] = result.box ?? [];
  return (
    `${result.differing}/${result.total} pixels differ (${(fraction * 100).toFixed(2)}%, ` +
    `tolerance ${(maxDiffFraction * 100).toFixed(2)}%)` +
    (result.box ? `; changed region x:${x0}-${x1} y:${y0}-${y1}` : '')
  );
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function readBaseline(dir, name) {
  const file = path.join(dir, name);
  return existsSync(file) ? readFileSync(file) : null;
}

export function writeBaseline(dir, name, bytes) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), bytes);
}
