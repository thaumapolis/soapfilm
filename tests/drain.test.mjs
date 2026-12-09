/**
 * The liquid inside the film: it runs down, it is not made or spent, and it ends the film.
 *
 * Thickness transport is where all the colour comes from, so it is checked as behaviour of the
 * page rather than as a function agreeing with itself. Every block here drives `Scene`, with
 * the rates the page uses, and asks what a player would see: a film whose bottom is thicker
 * than its top, a frame that drips instead of swelling forever, a ledger that closes to the
 * last bit, and an ending that goes dark at the top.
 *
 * One of these is a guard on the solver rather than on the physics. An explicit transport step
 * has to be cut small enough that no triangle gives away much more than a few percent of its
 * liquid at once; if that bound is what is setting the speed, the drainage law has become
 * decoration. `clampHits` measures it, so the suite can say the law is doing the work.
 */
import { Scene, BLACK_FILM } from '../src/scene.js';
import { DRIP } from '../src/film.js';

let checks = 0;
let failures = 0;
function ok(claim, pass, detail) {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${claim}${detail === undefined ? '' : `: ${detail}`}`);
}

/** Mean thickness in the lower and upper halves of the frame, over triangles. */
function halves(scene) {
  const f = scene.film;
  const p = f.pos;
  const tris = f.tris;
  let loSum = 0;
  let loN = 0;
  let hiSum = 0;
  let hiN = 0;
  let hiZ = -Infinity;
  let loZ = Infinity;
  for (let t = 0; t < f.triCount; t += 1) {
    const a = tris[3 * t] * 3;
    const z = (p[a + 2] + p[a + 3 + 2] + p[a + 6 + 2]) / 3;
    if (z > hiZ) hiZ = z;
    if (z < loZ) loZ = z;
  }
  const mid = (hiZ + loZ) / 2;
  for (let t = 0; t < f.triCount; t += 1) {
    const a = tris[3 * t] * 3;
    const z = (p[a + 2] + p[a + 3 + 2] + p[a + 6 + 2]) / 3;
    if (z >= mid) {
      hiSum += f.thickness[t];
      hiN += 1;
    } else {
      loSum += f.thickness[t];
      loN += 1;
    }
  }
  return { upper: hiSum / hiN, lower: loSum / loN };
}

/**
 * Run the page's own step for n simulated seconds, stopping at a break so that `scene.time`
 * is when the film went rather than when the run was scheduled to end: `step` keeps the clock
 * ticking over a frame that no longer has a film in it.
 */
function play(scene, seconds) {
  for (let f = 0; f < Math.round(seconds * 60); f += 1) {
    if (!scene.film.alive) return;
    scene.step(1 / 60);
  }
}

/** Cell-scale mottle: how far a triangle sits from the mean of the triangles meeting at its own
 *  corners. A smooth drainage profile scores nothing here; a mesh-patterned film scores loudly,
 *  and a viewer sees it as the lattice showing through the colour. */
function mottle(scene) {
  const f = scene.film;
  const sum = new Float64Array(f.n);
  const count = new Float64Array(f.n);
  for (let t = 0; t < f.triCount; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const i = f.tris[3 * t + k];
      sum[i] += f.thickness[t];
      count[i] += 1;
    }
  }
  let ss = 0;
  for (let t = 0; t < f.triCount; t += 1) {
    let mean = 0;
    for (let k = 0; k < 3; k += 1) mean += sum[f.tris[3 * t + k]] / count[f.tris[3 * t + k]];
    const d = f.thickness[t] - mean / 3;
    ss += d * d;
  }
  return Math.sqrt(ss / f.triCount);
}

console.log('a hanging film ends up thicker at the bottom than at the top');
{
  // The twin, not the hoop: `hoopRig`'s polar lattice cannot carry drainage down through the
  // disc's flanks -- see the note there -- so grading the hoop would be grading the mesh.
  const scene = new Scene('twin');
  // Two samples, not one. Measured on the shipped lattice a dipped twin lives about 88 s before
  // the top goes black, and an assertion taken at 90 s is a coin toss that any solver change
  // re-flips; at 60 s the film has two thirds of its life left and the grading is already there.
  play(scene, 30);
  const early = halves(scene);
  play(scene, 30);
  const late = halves(scene);
  const earlyRatio = early.lower / early.upper;
  const lateRatio = late.lower / late.upper;
  ok('gravity sorted the liquid by height', late.lower > late.upper * 1.1,
    `upper ${late.upper.toFixed(3)} um, lower ${late.lower.toFixed(3)} um, ratio ${lateRatio.toFixed(2)}`);
  ok('and the grading deepens while it drains', lateRatio > earlyRatio,
    `${earlyRatio.toFixed(2)} at 30 s -> ${lateRatio.toFixed(2)} at 60 s`);
  ok('and the film is still there to be looked at', scene.film.alive,
    `at ${scene.time.toFixed(0)} s`);
}

console.log('\na film comes out of the dish even, and not mottled by its own first frame');
{
  // One fringe of green light across a film of n = 1.33: 550 nm over 2n, so 0.207 um. A dip
  // lays 0.75 um, and the colour a player sees is that span read against this number -- mottle
  // at a few per cent of a fringe is a sheet, mottle at a quarter of one is a mosaic.
  const FRINGE = 0.207;
  const relaxed = new Scene('twin');
  const onSeed = new Scene('twin');
  onSeed.rebuild({ settle: 0 });
  play(relaxed, 1);
  play(onSeed, 1);
  const even = mottle(relaxed);
  const mottled = mottle(onSeed);
  ok('one second after the dip the film is even to a few per cent of a fringe',
    even < FRINGE * 0.03, `rms ${even.toExponential(2)} um against a ${FRINGE} um fringe`);
  ok('and the dry settle is what buys it, not the transport', even * 1.4 < mottled,
    `${even.toExponential(2)} relaxed against ${mottled.toExponential(2)} laid on the seed`);
  // What the settle must not do is spend liquid: relaxing to a smaller surface is not losing a
  // film. That is the ledger block's business, and it is the block that failed first -- it
  // quoted 40.98 against 39.32 um cm^2 until `settle` moved the ledger's starting point onto
  // the settled surface, where the dipped film actually is.
}

console.log('\nnothing is made, nothing is lost');
{
  const scene = new Scene('twin');
  const before = scene.film.volume();
  play(scene, 60);
  const f = scene.film;
  const sum = f.volume() + f.drained + f.evaporated;
  ok('film plus run-off plus what the air took equals what was dipped',
    Math.abs(sum / before - 1) < 1e-9, `${sum.toFixed(6)} against ${before.toFixed(6)} um cm^2`);
  ok('and both ways out carried something', f.drained > 0 && f.evaporated > 0,
    `${f.drained.toFixed(2)} shed, ${f.evaporated.toFixed(2)} evaporated`);
  ok('the border really did run liquid off the frame', f.drained > 0.5 * f.triCount * 1e-4,
    `${f.drained.toFixed(2)} um cm^2 off the bottom of the wire`);
  ok('no triangle is thinner than nothing', f.minThickness() >= 0,
    `thinnest ${f.minThickness().toFixed(4)} um`);
}

console.log('\nthe frame drips rather than swelling for ever');
{
  // A drainage rate far past the one the page ships, so the border is hammered: what is being
  // checked is that the answer stays bounded, which is what a frame that gives up a drop does.
  const scene = new Scene('twin');
  const f = scene.film;
  for (let s = 0; s < 4000; s += 1) f.drain(1 / 60, 0.02);
  let max = 0;
  for (const v of f.thickness) max = Math.max(max, v);
  ok('the pool at the bottom stops at the drip', max <= DRIP + 1e-9,
    `thickest ${max.toFixed(3)} um against the drip at ${DRIP} um`);
  ok('and the ledger still closes', Math.abs((f.volume() + f.drained) / f.volumeBefore - 1) < 1e-9,
    `${(f.volume() + f.drained).toFixed(4)} against ${f.volumeBefore.toFixed(4)} um cm^2`);
}

console.log('\nthe stability bound is not what moves the liquid');
{
  const scene = new Scene('twin');
  play(scene, 40);
  ok('at the shipped rate no edge is pushed up against its allowance',
    scene.film.clampHits < 1,
    `busiest edge took ${(100 * scene.film.clampHits).toFixed(0)}% of the allowance`);
  const fast = new Scene('hoop');
  for (let s = 0; s < 400; s += 1) fast.film.drain(1 / 60, 0.02);
  ok('and the instrument does notice when it is', fast.film.drainSubsteps > 1,
    `${fast.film.drainSubsteps} substeps when hammered`);
}

console.log('\na pinhole of black film is not yet a broken film');
{
  const scene = new Scene('hoop');
  const f = scene.film;
  f.thickness[0] = 0;
  scene.step(1 / 60);
  ok('one triangle at zero leaves the film standing', f.alive,
    `dry area ${(100 * f.dryArea(BLACK_FILM)).toFixed(2)}% of the frame`);
  f.thickness.fill(BLACK_FILM * 0.5);
  scene.step(1 / 60);
  ok('a patch that has grown across it does not', !f.alive,
    `dry area ${(100 * f.dryArea(BLACK_FILM)).toFixed(0)}%`);
}

console.log('\na film at the black-film limit lets go, and the scene says which one it is');
{
  const scene = new Scene('twin');
  scene.setGapRatio(0.9);
  scene.step(1 / 60);
  ok('a dipped film stands', scene.film.alive);
  scene.film.thickness.fill(BLACK_FILM * 0.9);
  scene.step(1 / 60);
  ok('the same film at 90% of the limit does not', !scene.film.alive,
    `thinnest ${scene.film.minThickness().toFixed(4)} um against the limit ${BLACK_FILM} um`);
  ok('and the scene records why', scene.pop !== null && scene.pop.why === 'drained',
    scene.pop === null ? 'no pop record' : scene.pop.why);
  scene.dip();
  scene.step(1 / 60);
  ok('dipping brings it back to the thickness a fresh film starts at',
    scene.film.alive && scene.film.minThickness() > new Scene('twin').film.minThickness() * 0.99,
    `thinnest back to ${scene.film.minThickness().toFixed(2)} um`);
}

console.log('\nthe air, not the drain, is what ends it');
{
  // Drainage moves liquid as d^3, so a thin film carries almost nothing and the thinning
  // arrests: this is the measurement behind `evaporate` in film.js. Left to drain with the air
  // switched off, the film is still standing and still pale after four simulated minutes.
  const scene = new Scene('twin');
  scene.setGapRatio(0.9);
  let thinAt240 = Infinity;
  for (let f = 0; f < 240 * 60; f += 1) {
    scene.film.step(6);
    scene.film.drain(1 / 60, 8e-4);
    scene.time += 1 / 60;
    thinAt240 = Math.min(thinAt240, scene.film.minThickness());
    if (scene.film.dryArea(BLACK_FILM) > 0.005) break;
  }
  ok('drainage alone leaves it standing after four minutes', scene.film.alive,
    `thinnest ${thinAt240.toFixed(3)} um at ${scene.time.toFixed(0)} s`);
  const played = new Scene('twin');
  play(played, 240);
  ok('with the air on, the same film has gone', !played.film.alive,
    `broke at ${played.time.toFixed(0)} s`);
  const at = played.pop.at[2];
  const span = (() => {
    const f = played.film;
    const p = f.pos;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < f.n; i += 1) {
      lo = Math.min(lo, p[3 * i + 2]);
      hi = Math.max(hi, p[3 * i + 2]);
    }
    return [lo, hi];
  })();
  ok('and it went dark in the top half, where films do', at > (span[0] + span[1]) / 2,
    `broke at z ${at.toFixed(2)} cm of ${span[0].toFixed(1)}..${span[1].toFixed(1)}`);
}

console.log('');
console.log(`${checks - failures}/${checks} checks passed`);
process.exitCode = failures === 0 ? 0 : 1;
