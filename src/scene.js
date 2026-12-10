/**
 * The bench: one wire frame, the film spanning it, and the dials the page turns.
 *
 * The solver in `film.js` knows nothing about what it is solving. This file decides what
 * exists: which frame is clipped in the stand, how far apart its rings are, how fast the
 * film drains, and when the surface has stopped existing.
 *
 * Units: centimetres for the apparatus, micrometres for the film's thickness. A wand hoop
 * is 3 cm across and a drained film is about a micrometre thick, which is the same ratio
 * the objects have, so the numbers in the readout are the numbers a physicist would write.
 */
import { Film } from './film.js';
import { hoopRig, twinRingsRig, kinkRig, SEGMENTS } from './rigs.js';
import { arrivalTimes, nearestTriangle, rimSpeed, vertexArrivals } from './rupture.js';

/**
 * Two equal rings lose the catenoid at a separation of 1.3254 radii -- the classical
 * number, quoted here only so the page can show where the cliff is. Nothing in the solver
 * reads it: the film falls because the relaxation cannot find a surface, and the test for
 * `catenoid.test.mjs` measures where that actually happens.
 */
export const CATENOID_LIMIT = 1.3254;

/** Film thickness a real soap film thins to before it lets go, in micrometres. */
export const BLACK_FILM = 0.03;

/**
 * Fraction of the frame that has to be at or below the black-film thickness before the film
 * goes. A smaller thinning is a common black film, and those are metastable: they sit on the
 * wire visibly dark and do not break. A patch has to grow -- a few millimetres across on a
 * frame a few centimetres wide -- before a crack can run outward from it.
 */
export const BLACK_PATCH = 0.005;

/**
 * Drainage constant, in 1/(um^2 s): the lumped gravity and viscosity of a hanging film.
 *
 * Chosen by measurement. Faster and the top of a hoop dries out in seconds; slower and the
 * profile stops separating from bottom to top at all. At 8e-4 a twin film five minutes in
 * measures 4.9 um at the collecting border against 1.2 um at the top, which is the gradient
 * the colour is read from.
 */
const DRAIN_RATE = 0.004;

/**
 * Um/s of film the air takes. This is the clock: drainage arrests itself as the film thins,
 * so on drainage alone a film never reaches the black-film limit and never breaks. See
 * `evaporate` in `film.js` for the measurement that says so.
 */
const EVAP_RATE = 0.01;

/** Thickness of a film straight out of the dish, in micrometres. */
export const DIP_THICKNESS = 0.75;

/** Flow substeps per simulated frame. More substeps reach equilibrium sooner per second. */
/**
 * Relaxation rounds per step, and the measured residual that decides between them.
 *
 * Mean curvature flow costs 0.1 ms a round on this lattice, so the number is not a frame-rate
 * compromise -- it is how hard the surface is being asked to find itself. A settled film sits at
 * an rms curvature of 3.8e-5 /cm, which is discretisation noise, and a film whose wire has just
 * moved sits at 8.0e-3, two hundred times further from equilibrium. Spending 48 rounds while the
 * surface is moving and 6 once it has arrived costs 4.7 ms during a change and 0.6 ms standing
 * still. It is also what makes the headline claim answer: at 6 rounds a pair pulled to 1.55 radii
 * takes 11.5 s of relaxation to close its neck, which reads as a film hanging on past a limit the
 * page just said it was past. At 48 it takes 1.4 s.
 */
const FLOW_SETTLED = 1e-4;
const FLOW_IDLE = 6;
const FLOW_WORK = 48;

/**
 * Rounds a freshly clipped mesh may relax before it is handed liquid, and the curvature
 * residual that stops it early -- both measured, on the shipped lattice, for the dip the page
 * actually performs.
 *
 * A dip lays 0.75 um of film on a mesh that is still a cylinder or a cone. Booked against that
 * transient, the kinematic correction in `film.#stretch` reads the seed-to-surface area change
 * as liquid stretched over new ground, and an even dip comes out of its own first frame
 * mottled: 0.023 um of rms thickness left across a film spanning 0.17 um, and nothing smooths
 * it afterwards. Relaxing dry first leaves 0.007 um -- 3.3 times cleaner, 3% of one fringe.
 *
 * The ceiling is a frame-time budget, not physics: 48 rounds cost 6 ms and 480 cost 50 ms, and
 * 240 buys 7.4e-3 of the 6.8e-3 the whole run reaches. A preset switch may take a quarter of
 * that; it may not take a frame the player is watching.
 */
const SETTLE_ROUNDS = 240;

/** Neck radius, as a fraction of the ring radius, at which the surface is declared gone. */
const NECK_FRACTURE = 0.08;

/** How many lattice cells across the widest dimension. Angular crispness is a cell count,
 *  not a bitmap size, so this is the dial that decides how sharp a film looks. */
const RING_CELLS = 72;

export class Scene {
  constructor(kind = 'twin') {
    this.kind = 'none';
    this.time = 0;
    this.pop = null;
    this.setPreset(kind);
  }

  /** Rings along the span, matched to the hoop's own cell size so triangles stay close to
   *  equilateral. An 8:1 lattice does not solve mean curvature flow: each column of
   *  vertices then barely talks to its neighbours, and the answer stops being a surface. */
  static lattice(gap, r = hoopRadius()) {
    const cell = (2 * Math.PI * r) / RING_CELLS;
    return { segments: RING_CELLS, rings: Math.max(4, Math.round(gap / cell) + 1), cell };
  }

  setPreset(kind) {
    this.kind = kind;
    this.gap = 2.9;
    this.tilt = 0;
    this.rebuild();
  }

  /** Rebuild the wires and re-clip a fresh film: what dipping a wand into the dish does. */
  /** @param wet thickness in micrometres after dipping: a wand comes out silvery-blue.
   *  @param settle rounds the mesh relaxes before the liquid is laid; 0 keeps the liquid on
   *  the seed, which is the order that mottles the film -- `film.settle` quotes the numbers. */
  rebuild({ wet = DIP_THICKNESS, settle = SETTLE_ROUNDS } = {}) {
    const r = hoopRadius();
    const { segments, rings } = Scene.lattice(this.gap, r);
    const rig = this.kind === 'hoop'
      ? hoopRig({ r, rings: Math.max(6, Math.round(r / ((2 * Math.PI * r) / segments))), segments })
      : this.kind === 'kink'
        ? kinkRig({ r, a: 0.85, lobes: 2, rings, segments })
        : twinRingsRig({ r, gap: this.gap, tilt: this.tilt, rings, segments });
    this.rig = rig;
    this.film = new Film({ topology: rig.topology, wires: rig.wires, seed: rig.seed, thickness: wet });
    // Settle dry, in batches, so the surface is asked whether it has arrived rather than being
    // handed a fixed number of rounds: a hoop is flat on its own by 120, a pulled pair is
    // still moving at 240 and always will be, and paying for the difference is the point.
    for (let done = 0; done < settle; done += FLOW_WORK) {
      this.film.settle(FLOW_WORK);
      if (this.film.curvatureRms() <= FLOW_SETTLED) break;
    }
    this.pop = null;
  }

  /** @param ratio separation over ring radius, clamped to where the toy is worth playing. */
  setGapRatio(ratio) {
    const r = hoopRadius();
    this.gap = Math.min(1.55, Math.max(0.55, ratio)) * r;
    if (this.rig.wires.length > 1) {
      const [a, b] = this.rig.wires;
      a.center[2] = -this.gap / 2;
      b.center[2] = +this.gap / 2;
    }
    this.film.attachPins();
  }

  /**
   * Lean the top hoop over, about the axis through its centre that is parallel to the world
   * x. This is the control that has an effect: two equal coaxial hoops are a boundary set
   * that rotation cannot change -- `catenoid.test.mjs` asserts that the roll leaves the area
   * untouched to the last bit -- whereas leaning one of them gives the film a genuinely
   * different boundary to span, and it answers with a different surface.
   */
  setTilt(rad) {
    this.tilt = rad;
    const top = this.rig.wires[1];
    if (top === undefined) return;
    top.u = [1, 0, 0];
    top.v = [0, Math.cos(rad), Math.sin(rad)];
    this.film.attachPins();
  }

  /** Shift the whole frame: the drag that moves the wand rather than the camera. */
  translate(dz) {
    for (const w of this.rig.wires) {
      if (w.center !== undefined) w.center[2] += dz;
    }
    this.film.attachPins();
  }

  step(dt) {
    this.time += dt;
    if (this.pop !== null) this.pop.t += dt;
    if (!this.film.alive) return;
    this.film.step(this.film.curvatureRms() > FLOW_SETTLED ? FLOW_WORK : FLOW_IDLE);
    this.film.drain(dt, DRAIN_RATE);
    this.film.evaporate(dt, EVAP_RATE);
    if (this.film.dryArea(BLACK_FILM) > BLACK_PATCH) {
      this.rupture('drained');
      return;
    }
    if (this.kind === 'twin' && this.film.neckRadius([0, 0]) < NECK_FRACTURE * hoopRadius()) {
      // The neck is the measurement. Once the relaxation drives it in towards the axis
      // there is no equilibrium surface left to relax *to*, which is the actual reason a
      // wide pair of rings holds nothing. Measured on the shipped lattice the break lands
      // at a separation of 1.35 radii against the classical 1.3254; the gap between those
      // is critical slowing down near the loss of existence, and `catenoid.test.mjs`
      // prints both numbers rather than hiding the difference.
      this.rupture('no surface');
    }
  }

  rupture(why) {
    this.film.alive = false;
    const at = [0, 0, 0];
    const spot = why === 'no surface'
      ? this.film.neckPoint(this.rig.axis, at)
      : this.film.thinnestCentroid(at);
    // Both helpers fill `at` and hand it back, and `neckPoint` answers null when the frame has no
    // axis to search along. Neither one names a triangle, which is why the seed is looked up here
    // rather than assumed to be what `spot` is.
    const point = spot === null ? [0, 0, 0] : spot;
    const seed = nearestTriangle(this.film, point);
    // The whole sheet's worth of arrival times is fixed the moment it goes -- thickness is frozen
    // from here -- so the field is built once and every frame afterwards only asks which
    // triangles it has passed.
    const arrival = arrivalTimes(this.film, point, seed);
    let whole = 0;
    for (let t = 0; t < arrival.length; t += 1) {
      if (arrival[t] > whole) whole = arrival[t];
    }
    this.pop = {
      why,
      t: 0,
      reported: false,
      at: point,
      arrival,
      // The facet field is constant per facet, and a threshold on it cuts the lattice rather than
      // the film; this is the same field read back onto the vertices, which is what makes the rim
      // sweep instead of hop. Fixed here because nothing moves after the pop.
      vertexArrival: vertexArrivals(this.film, arrival),
      whole,
      speed: rimSpeed(this.film.thickness[seed]),
    };
  }

  /** Re-wet: the film that is there gets its liquid back, the film that went comes back. */
  dip(wet = DIP_THICKNESS) {
    if (!this.film.alive) {
      this.rebuild({ wet });
      return;
    }
    this.film.thickness.fill(wet);
    this.film.drained = 0;
  }

  /** What the readout chips quote. Every entry is a measurement of the current surface. */
  metrics() {
    const f = this.film;
    const area = f.area();
    const r = hoopRadius();
    const ratio = this.kind === 'twin' ? this.gap / r : null;
    return {
      alive: f.alive,
      area,
      // A 3 cm hoop is 0.03 m; the numbers stay in the units the objects are sold in.
      thick: maxOf(f.thickness),
      thin: f.minThickness(),
      curvature: f.curvatureRms(),
      // The neck, or null where there is no neck to speak of: a disc has no waist.
      waist: ratio === null ? null : f.neckRadius(this.rig.axis),
      gapRatio: ratio,
      limit: ratio === null ? null : CATENOID_LIMIT,
      radius: r,
      drained: f.drained,
    };
  }
}

/** Largest value in a typed array, without spreading it across an argument list. */
function maxOf(a) {
  let m = -Infinity;
  for (let i = 0; i < a.length; i += 1) if (a[i] > m) m = a[i];
  return m;
}

/** The one apparatus dimension the whole scene is built around: a 3 cm hoop. */
export function hoopRadius() {
  return 3;
}
