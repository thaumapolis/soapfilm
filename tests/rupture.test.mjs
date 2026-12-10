/**
 * How the film dies, checked as a hole rather than as an animation.
 *
 * A bursting film is the loudest moment in the piece, so it is the moment a player is most easily
 * shown a fake of: a mesh that shrinks and dims reads as "something went wrong" and needs no
 * physics at all. Every claim below is one a shrinking mesh fails. They drive `Scene` and read what
 * the renderer consumes -- the gone set, the trimmed outlines, the rim, the speed the
 * page prints -- and two of them hold the hole to the law the page quotes, so the words cannot
 * drift away from the simulation without a red line here.
 *
 * Measurement note, because it changed what these tests ask. Locating the rim is hopeless at this
 * resolution: the lattice cell is 0.26 cm, so a front one facet past its target is 30% out on a run
 * of eight tenths -- the same size as the effect being asked about. What the lattice does resolve is
 * *when* each facet goes. Arrival is in playback seconds and distance in centimetres, and the two
 * factors of 100 cancel, so the slope of arrival against distance is already a speed in m/s.
 */
import { Scene } from '../src/scene.js';
import {
  arrivalTimes, nearestTriangle, holeRegion, vertexArrivals, rimSpeed,
  SURFACE_TENSION, LIQUID_DENSITY, PLAYBACK_SLOWDOWN,
} from '../src/rupture.js';

let checks = 0;
let failures = 0;
function ok(claim, pass, detail) {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${claim}${detail === undefined ? '' : ': ' + detail}`);
}

function centroid(f, t) {
  const a = 3 * f.tris[3 * t];
  const b = 3 * f.tris[3 * t + 1];
  const c = 3 * f.tris[3 * t + 2];
  return [
    (f.pos[a] + f.pos[b] + f.pos[c]) / 3,
    (f.pos[a + 1] + f.pos[b + 1] + f.pos[c + 1]) / 3,
    (f.pos[a + 2] + f.pos[b + 2] + f.pos[c + 2]) / 3,
  ];
}

/** World centimetres, rounded to 1e-6 cm. */
function spot(x, y, z) {
  return `${Math.round(x * 1e6)},${Math.round(y * 1e6)},${Math.round(z * 1e6)}`;
}

/**
 * How many chord ends meet at each rim point, which is what says whether the rim is one curve.
 *
 * Crossings are keyed by position rather than by vertex because a rim point is not a vertex: it is
 * wherever the level set happens to cut an edge. A facet's own corner can also be a rim point, when
 * the gone part of that facet is a single corner.
 */
function rimDegrees(region) {
  const deg = new Map();
  for (let k = 0; k < region.rim.length; k += 6) {
    for (const o of [0, 3]) {
      const s = spot(region.rim[k + o], region.rim[k + o + 1], region.rim[k + o + 2]);
      deg.set(s, (deg.get(s) ?? 0) + 1);
    }
  }
  return deg;
}

/**
 * The rim's reach in twelve directions out of the point the film was poked at.
 *
 * The centre has to be the poke and not the hole's own centroid. On a film with a step in it the
 * hole lops off towards the thin side and its centroid walks that way with it, which flattens the
 * very asymmetry this measures: on the step below, radii from the centroid spread 2.2 to 2.6 cm and
 * radii from the poke spread 1.4 to 2.9. Deviation is reported in lattice cells because that is the
 * only ruler the mesh has.
 */
function reaches(film, region, from, sectors = 12) {
  const bins = new Array(sectors).fill(0);
  for (let k = 0; k < region.rim.length; k += 3) {
    const dx = region.rim[k] - from[0];
    const dy = region.rim[k + 1] - from[1];
    const dz = region.rim[k + 2] - from[2];
    let s = Math.floor(((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI)) * sectors) % sectors;
    if (s < 0) s += sectors;
    bins[s] = Math.max(bins[s], Math.hypot(dx, dy, dz));
  }
  const used = bins.filter((r) => r > 0);
  return {
    min: Math.min(...used),
    max: Math.max(...used),
    cells: (Math.max(...used) - Math.min(...used)) / film.cell,
  };
}

/** Area of a flat polygon the rim has trimmed down, in square centimetres. */
function polygonArea(xyz) {
  let sum = 0;
  for (let k = 3; k + 5 < xyz.length; k += 3) {
    const ax = xyz[k] - xyz[0];
    const ay = xyz[k + 1] - xyz[1];
    const az = xyz[k + 2] - xyz[2];
    const bx = xyz[k + 3] - xyz[0];
    const by = xyz[k + 4] - xyz[1];
    const bz = xyz[k + 5] - xyz[2];
    sum += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  }
  return sum / 2;
}

/**
 * How much sheet the rim has taken, in square centimetres: whole facets, plus the part of each
 * facet it is standing in. That second term is the whole point of `keep` -- the difference between
 * the facet and its outline is the area the rim has eaten since the field crossed it.
 */
function holeArea(film, region) {
  let area = 0;
  for (let q = 0; q < film.triCount; q += 1) if (region.gone[q]) area += film.triArea(q);
  for (const [q, outline] of region.keep) area += film.triArea(q) - polygonArea(outline);
  return area;
}

/**
 * Rim ends hanging in mid-air, where none is allowed. A rim that stops inside the sheet is an edge
 * that goes nowhere; the only place it may end is the frame, where the retracted liquid has
 * somewhere to go. So this counts the degree-1 chord ends further from a welded vertex than one cell
 * -- one cell because the rim runs along facet edges, so the nearest pin to a rim end on the wire is
 * a step away rather than coincident.
 */
function looseEnds(film, region) {
  const deg = rimDegrees(region);
  let ends = 0;
  for (const [s, d] of deg) {
    if (d !== 1) continue;
    const [x, y, z] = s.split(',').map((v) => Number(v) / 1e6);
    let near = Infinity;
    for (let v = 0; v < film.n; v += 1) {
      if (film.pins[v] < 0) continue;
      const d2 = (film.pos[3 * v] - x) ** 2 + (film.pos[3 * v + 1] - y) ** 2 + (film.pos[3 * v + 2] - z) ** 2;
      if (d2 < near) near = d2;
    }
    if (near > film.cell * film.cell) ends += 1;
  }
  return ends;
}

console.log('== the law itself ==');
// Published Taylor-Culick speeds for a soap film run from about 5 to 10 m/s at a micron or so of
// thickness. The constants come from the literature, so this holds the page to them rather than to
// itself.
const v075 = rimSpeed(0.75);
ok('a micrometre sheet lets go at a published speed', v075 > 5 && v075 < 10,
  `${v075.toFixed(2)} m/s at 0.75 um`);
ok('and it is a square root, not a dial',
  Math.abs(rimSpeed(0.4) / rimSpeed(0.8) - Math.SQRT2) < 1e-9,
  `half the liquid, x${(rimSpeed(0.4) / rimSpeed(0.8)).toFixed(4)}`);
ok('written out, not paraphrased',
  Math.abs(v075 - Math.sqrt(SURFACE_TENSION / (LIQUID_DENSITY * 0.75e-6))) < 1e-12,
  `gamma ${SURFACE_TENSION} N/m, rho ${LIQUID_DENSITY} kg/m3`);

console.log('\n== every frame on the stand ==');
for (const kind of ['twin', 'hoop', 'kink']) {
  const scene = new Scene(kind);
  for (let i = 0; i < 20; i += 1) scene.step(1 / 60);
  scene.rupture('you');
  const f = scene.film;
  const pop = scene.pop;
  const reached = Array.from(pop.arrival).filter((v) => Number.isFinite(v)).length;
  ok(`${kind}: every facet is reachable along the surface`, reached === f.triCount,
    `${reached}/${f.triCount}`);
  ok(`${kind}: and all of it is gone by the length the page plays back`,
    holeRegion(f, pop.vertexArrival, pop.whole).gone.every((v) => v === 1),
    `${pop.whole.toFixed(3)} s of playback`);
  ok(`${kind}: the speed on screen is a real speed at the hole`,
    pop.speed > 1 && pop.speed < 30, `${pop.speed.toFixed(2)} m/s`);
}

console.log('\n== a hole, not a shrink ==');
{
  const scene = new Scene('twin');
  for (let i = 0; i < 20; i += 1) scene.step(1 / 60);
  scene.rupture('you');
  const f = scene.film;
  const held = Float64Array.from(f.pos);
  let total = 0;
  for (let q = 0; q < f.triCount; q += 1) total += f.triArea(q);
  const steps = Math.ceil((scene.pop.whole + 0.05) * 60);
  const growth = [];
  let before = 0;
  let samples = 0;
  let crossed = 0;
  let worstEnds = 0;
  for (let i = 0; i < steps; i += 1) {
    scene.step(1 / 60);
    const region = holeRegion(f, scene.pop.vertexArrival, scene.pop.t);
    const area = holeArea(f, region);
    growth.push(area - before);
    if (area !== before) samples += 1;
    if (!(area >= before - 1e-12 && !f.alive)) ok(`t=${scene.pop.t.toFixed(2)}s`, false, 'hole shrank');
    crossed += region.rim.length > 0 ? 1 : 0;
    worstEnds = Math.max(worstEnds, looseEnds(f, region));
    before = area;
  }
  const mean = growth.reduce((a, b) => a + b, 0) / growth.length;
  const worst = Math.max(...growth);
  ok('the sheet disappears by removal, and only forwards',
    samples > 40 && before > total * 0.99,
    `${before.toFixed(1)} of ${total.toFixed(1)} cm2 gone in ${samples} distinct steps`);
  // The reason this is asserted at all: the first version of the hole dropped whole facets as the
  // front crossed their centroid, so the edge advanced in steps of one cell and the area jumped by
  // forty-odd facets at a time. Cutting the level set instead makes the front sweep, and a jump
  // back to facet-sized steps is the regression this catches.
  ok('the front sweeps rather than hopping a facet at a time',
    worst < mean * 3, `worst step x${(worst / mean).toFixed(2)} the mean, ${worst.toFixed(3)} cm2`);
  ok('and the film that is left does not move while the hole crosses it',
    held.every((v, i) => v === f.pos[i]), `${f.n} vertices compared bit for bit`);
  const region = holeRegion(f, scene.pop.vertexArrival, scene.pop.whole * 0.5);
  const deg = rimDegrees(region);
  const wrong = [...deg.values()].filter((d) => d !== 1 && d !== 2).length;
  ok('the rim is a curve, never a scatter of loose segments',
    deg.size > 8 && wrong === 0,
    `${deg.size} rim points, ${wrong} used by neither one nor two chords, ${crossed} frames rimmed`);
  ok('and where the rim stops, it stops on the wire', worstEnds === 0,
    `${[...rimDegrees(region).values()].filter((d) => d === 1).length} open ends at half the pop, `
    + `${worstEnds} in mid-air across the run`);
}

console.log('\n== an even film opens a hole as round as the mesh can say ==');
{
  // The hoop's sheet drains along its own plane, so its thickness is nearly one number across the
  // disc and the law has nothing to work with except opening evenly. This is the control for the
  // block below it: same mesh, same measurement, one field even and one stepped. It says nothing on
  // its own -- a circle drawn by hand passes it -- and becomes a claim only next to the step.
  const scene = new Scene('hoop');
  for (let i = 0; i < 20; i += 1) scene.step(1 / 60);
  scene.rupture('you');
  const f = scene.film;
  const pop = scene.pop;
  const from = centroid(f, nearestTriangle(f, pop.at));
  let worst = 0;
  for (const frac of [0.4, 0.55, 0.7, 0.85]) {
    const reach = reaches(f, holeRegion(f, pop.vertexArrival, pop.whole * frac), from);
    worst = Math.max(worst, reach.cells);
    console.log(`    at ${frac} of the pop the rim sits ${reach.min.toFixed(2)} to `
      + `${reach.max.toFixed(2)} cm out: ${(reach.cells).toFixed(2)} cells from a circle`);
  }
  // Two cells because one cell is the width of the mesh itself, and the front cannot be rounder
  // than the triangles it is drawn across. The step in the next block puts it at six.
  ok('an even sheet opens within two cells of a circle', worst < 2.5,
    `worst ${worst.toFixed(2)} cells, a cell being ${f.cell.toFixed(2)} cm`);
}

console.log('\n== the hole is not round, because the film is not even ==');
{
  // A step in thickness across the middle of a flat film, and nothing else: any lopsidedness can
  // then only come from v = sqrt(gamma / rho h). No direction is named anywhere below.
  const scene = new Scene('hoop');
  for (let i = 0; i < 20; i += 1) scene.step(1 / 60);
  const f = scene.film;
  const THIN = 0.4;
  const THICK = 1.6;
  // The pop is put *on* the step. A hole whose centre sits a centimetre above the boundary spends
  // most of its run on one side anyway, and a ratio near one would then prove nothing.
  const seed = nearestTriangle(f, [0, 0, 0]);
  const from = centroid(f, seed);
  for (let t = 0; t < f.triCount; t += 1) {
    f.thickness[t] = centroid(f, t)[2] > from[2] ? THIN : THICK;
  }
  const arrival = arrivalTimes(f, from, seed);
  const CORRIDOR = 0.5;
  const REACH = 1.2;
  function fit(sign) {
    let num = 0;
    let den = 0;
    let n = 0;
    for (let t = 0; t < f.triCount; t += 1) {
      const c = centroid(f, t);
      const along = (c[2] - from[2]) * sign;
      if (!(Math.abs(c[0] - from[0]) < CORRIDOR) || !(along > 0.15) || !(along <= REACH)) continue;
      num += along * arrival[t];
      den += along * along;
      n += 1;
    }
    return { speed: n === 0 || num === 0 ? 0 : den / num, n };
  }
  function whole(arr) {
    let w = 0;
    for (const a of arr) if (a > w) w = a;
    return w;
  }
  const thin = fit(1);
  const thick = fit(-1);
  const ratio = thin.speed / thick.speed;
  const expected = Math.sqrt(THICK / THIN);
  ok('the rim outruns itself through the thinner half', thin.speed > thick.speed,
    `${thin.speed.toFixed(2)} m/s through ${THIN} um against ${thick.speed.toFixed(2)} m/s through ${THICK} um`);
  ok('by the square root the law says, not a factor an artist picked',
    Math.abs(ratio - expected) / expected < 0.15,
    `x${ratio.toFixed(2)} against sqrt(${THICK}/${THIN}) = x${expected.toFixed(2)}, `
    + `${thin.n} and ${thick.n} facets fitted`);
  // The absolute number reads low by about the amount a lattice path is longer than the geodesic
  // it stands in for -- 12% on this mesh, measured in the block below -- and that inflation cancels
  // in the ratio, which is why the line above lands within 4% and this one cannot. A quarter is the
  // budget: twice the known discretisation would be a bug rather than a rounding.
  const lawThin = rimSpeed(THIN);
  const lawThick = rimSpeed(THICK);
  const reach = reaches(f, holeRegion(f, vertexArrivals(f, arrival), whole(arrival) * 0.45), from);
  ok('so the hole that opens is lopsided rather than merely quick',
    reach.cells > 3 && reach.max / reach.min > 1.8,
    `${reach.min.toFixed(2)} cm against ${reach.max.toFixed(2)} cm out of the poke, `
    + `${reach.cells.toFixed(1)} cells out of round where the even sheet stays inside 2`);
  ok('and each half reads within the lattice error of its own thickness',
    Math.abs(thin.speed - lawThin) / lawThin < 0.25
      && Math.abs(thick.speed - lawThick) / lawThick < 0.25,
    `${thin.speed.toFixed(2)} against ${lawThin.toFixed(2)} and ${thick.speed.toFixed(2)} against `
    + `${lawThick.toFixed(2)} m/s: low by ${(100 * (1 - thin.speed / lawThin)).toFixed(0)}% and `
    + `${(100 * (1 - thick.speed / lawThick)).toFixed(0)}%`);
}

console.log('\n== what the lattice costs ==');
{
  // The arrival field is a lattice path, so it is longer than the geodesic it stands for. Printed
  // because it is the error budget of the whole effect, and bounded because a metric that started
  // inflating would make the death lie about its own speed.
  const scene = new Scene('hoop');
  for (let i = 0; i < 20; i += 1) scene.step(1 / 60);
  const f = scene.film;
  const at = f.thinnestCentroid([0, 0, 0]);
  const seed = nearestTriangle(f, at);
  const arrival = arrivalTimes(f, at, seed);
  const perSecond = rimSpeed(f.thickness[seed]) * PLAYBACK_SLOWDOWN;
  const from = centroid(f, seed);
  const ratios = [];
  for (let t = 0; t < f.triCount; t += 1) {
    const c = centroid(f, t);
    const straight = Math.hypot(c[0] - from[0], c[1] - from[1], c[2] - from[2]);
    if (!(straight > 3)) continue;
    ratios.push(((arrival[t] / 100) * perSecond) / straight);
  }
  ratios.sort((a, b) => a - b);
  const median = ratios[ratios.length >> 1];
  console.log(`    path over straight, 3 cm and further out: median ${median.toFixed(3)}, worst `
    + `${ratios[ratios.length - 1].toFixed(3)}, of ${ratios.length} facets, cell ${f.cell.toFixed(3)} cm`);
  ok('the lattice path stays within a quarter of the straight line',
    median !== undefined && median < 1.25, `median ${median.toFixed(3)}`);
}

console.log(`\n${checks - failures}/${checks} rupture checks passed`);
if (failures > 0) process.exitCode = 1;
