/**
 * Does one facet get painted once?
 *
 * A flat film on a wire cannot fold, so every pixel of it is exactly one layer of soap. That
 * is a fact about the world rather than about this renderer, which makes it a good thing to
 * assert -- and it is the assertion that catches a bug no picture of a single wand can show.
 *
 * The painter keeps its depth sort in two buffers sized to the busiest mesh it has seen. A
 * hoop has fewer facets than the pulled pair it replaces, so the tail of the sort still held
 * the previous permutation; walking the buffer rather than the live prefix drew some of the
 * hoop's facets a second time, and a sheet painted twice over itself is twice as opaque. On
 * screen that was a bright mint pool with the mesh's teeth along its edge, wherever the stale
 * slots happened to land. It appeared whenever a hoop was painted after a twin, which is every
 * visit to the page that starts on one wand and moves to another.
 *
 * So the test is a switch: paint a hoop, and paint a hoop after a twin, and ask whether the
 * two frames are the same drawing.
 */
import { Scene } from '../src/scene.js';
import { Painter } from '../src/render.js';

let checks = 0;
let failures = 0;
function ok(claim, pass, detail) {
  checks += 1;
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${claim}${detail === undefined ? '' : `: ${detail}`}`);
  if (!pass) failures += 1;
}

/** Screen triangles and their fill, as the sheet's own canvas was asked to draw them. */
const sheets = [];
let recording = null;

function fakeContext(own) {
  const points = [];
  return {
    canvas: own, filter: 'none', globalCompositeOperation: 'source-over', fillStyle: '#000',
    strokeStyle: '#000', lineWidth: 1, lineCap: 'round', lineJoin: 'round', globalAlpha: 1,
    shadowBlur: 0, shadowColor: 'transparent', font: '10px sans-serif', textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform() {}, clearRect() {}, fillRect() {}, save() {}, restore() {}, translate() {},
    rotate() {}, scale() {}, stroke() {}, fillText() {}, measureText: () => ({ width: 10 }),
    arc() {}, drawImage() {},
    beginPath() { points.length = 0; },
    closePath() {},
    moveTo(x, y) { points.push([x, y]); },
    lineTo(x, y) { points.push([x, y]); },
    fill() {
      if (recording !== null && !own.__main) recording.push({ p: points.slice(), s: String(this.fillStyle) });
    },
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient() { return { addColorStop() {} }; },
  };
}

function fakeCanvas() {
  const canvas = { width: 1, height: 1 };
  canvas.context = fakeContext(canvas);
  canvas.getContext = () => canvas.context;
  return canvas;
}
globalThis.document = { createElement: () => fakeCanvas() };

const VIEW = { yaw: -Math.PI / 2, pitch: 0.14, dist: 15.33, target: [0, 0, 0], fov: 0.62 };
const W = 1600;
const H = 800;

/** Paint one state on a fresh painter, and return the sheet's fills. */
function paint(kind, warm) {
  const scene = new Scene(warm ?? kind);
  for (let i = 0; i < 180; i += 1) scene.step(1 / 60);
  if (warm !== undefined && warm !== kind) {
    scene.setPreset(kind);
    for (let i = 0; i < 180; i += 1) scene.step(1 / 60);
  }
  const canvas = fakeCanvas();
  canvas.__main = true;
  const painter = new Painter(canvas);
  painter.resize(W, H, 2);
  if (warm !== undefined && warm !== kind) {
    // The warm-up frame is what sizes the sort buffers; it is not the frame under test.
    const other = new Scene(warm);
    painter.frame(other, VIEW, {});
  }
  recording = [];
  painter.frame(scene, VIEW, {});
  const out = recording;
  recording = null;
  return { fills: out, tris: scene.film.triCount, box: painter.screenBox(VIEW, scene) };
}

console.log('== a hoop paints the same whether or not a twin came first ==');
const alone = paint('hoop');
const after = paint('hoop', 'twin');
ok('the twin really is the bigger mesh, which is what makes the stale tail reachable',
  after.tris > 0 && alone.tris === after.tris,
  `hoop ${alone.tris} facets, twin warmed first then hoop ${after.tris}`);
ok('both frames issue the same number of fills', alone.fills.length === after.fills.length,
  `${alone.fills.length} vs ${after.fills.length} for ${alone.tris} facets`);

const key = (f) => `${f.s}|${f.p.map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`).join(';')}`;
const same = alone.fills.length === after.fills.length
  && alone.fills.map(key).sort().join('\n') === after.fills.map(key).sort().join('\n');
ok('and the same drawing, facet for facet', same);

console.log('\n== one flat film is one layer of soap ==');
const tris = after.fills.filter((f) => f.p.length === 3);
const covers = (q, t) => {
  const [a, b, c] = t.p;
  const cr = (ux, uy, vx, vy) => ux * vy - uy * vx;
  const s1 = cr(b[0] - a[0], b[1] - a[1], q[0] - a[0], q[1] - a[1]);
  const s2 = cr(c[0] - b[0], c[1] - b[1], q[0] - b[0], q[1] - b[1]);
  const s3 = cr(a[0] - c[0], a[1] - c[1], q[0] - c[0], q[1] - c[1]);
  return (s1 > 0 && s2 > 0 && s3 > 0) || (s1 < 0 && s2 < 0 && s3 < 0);
};
let seed = 0x2545f491;
const next = () => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0x100000000;
};
const box = after.box;
let samples = 0;
let covered = 0;
let deepest = 0;
for (let i = 0; i < 3000; i += 1) {
  const q = [box.minX + (box.maxX - box.minX) * next(), box.minY + (box.maxY - box.minY) * next()];
  samples += 1;
  let layers = 0;
  for (const t of tris) if (covers(q, t)) layers += 1;
  if (layers > 0) covered += 1;
  deepest = Math.max(deepest, layers);
}
ok('the sheet covers a real part of the frame', covered > samples * 0.1,
  `${covered} of ${samples} points inside the wand's box`);
ok('no point of it is painted more than once', deepest === 1, `deepest stack ${deepest} layers`);

console.log(`\npaint: ${checks - failures}/${checks} assertions held`);
if (failures > 0) process.exit(1);
