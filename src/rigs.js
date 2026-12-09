/**
 * Wire frames, and the film lattice each one carries.
 *
 * A wire is a closed space curve sampled analytically: the contact line of a real film is
 * the wire itself, so the boundary vertices of a film are pinned exactly onto it and a
 * frame that moves takes its film with it. Two families cover the toys in this project:
 *
 *   circle  a rigid hoop, leaned by whoever holds it. There is deliberately no roll: two
 *           equal coaxial hoops are a boundary set that rotation about their axis cannot
 *           disturb, so a real film cannot feel one -- but this lattice pins its contact
 *           points by index, and a pinned lattice does remember a twist. A knob the model
 *           would answer dishonestly is a knob that does not exist.
 *   kink    a hoop pulled out of its plane by `a sin(k theta)`, which is the classroom
 *           demonstration that a minimal surface on a non-planar wire cannot be flat.
 *
 * Films are one of two topologies: a `disc` (one apex, rings out to a single wire) or an
 * `annulus` (rings between two wires). Fixed topology is what makes the solver cheap: the
 * edge list and its sparsity never change while a film exists, so a step is a sweep over
 * precomputed neighbour lists rather than a rebuild.
 */

/** Sample count around a hoop. Angular resolution, not bitmap resolution: a film is a
 *  field over the surface, and its on-screen crispness comes from this number. */
export const SEGMENTS = 48;

/** A hoop of radius `r` centred on `center`, spanning the plane of `u`,`v`. */
export function circle({ r, center, u, v }) {
  // `u` and `v` are the hoop's own frame, written by whoever leans it: `pointAt` reads the
  // frame rather than reconstructing it, so tilting is two assignments and a re-pin.
  const wire = {
    kind: 'circle',
    r,
    center: center.slice(),
    u: u.slice(),
    v: v.slice(),
    pointAt(t, out) {
      const ca = Math.cos(t);
      const sa = Math.sin(t);
      for (let k = 0; k < 3; k += 1) out[k] = wire.center[k] + wire.r * (ca * wire.u[k] + sa * wire.v[k]);
      return out;
    },
  };
  return wire;
}

/** A hoop whose own plane waves by `a sin(k theta)` along the axis perpendicular to it. */
export function kink({ r, a, k, center, u, v }) {
  const wire = {
    kind: 'kink',
    r,
    a,
    lobes: k,
    center: center.slice(),
    u: u.slice(),
    v: v.slice(),
    pointAt(t, out) {
      const h = wire.a * Math.sin(wire.lobes * t);
      const ca = wire.r * Math.cos(t);
      const sa = wire.r * Math.sin(t);
      // `r` belongs to the in-plane terms and not to `h`: this wire used to draw a unit circle
      // however big the caller asked for, which made the bent wand a third of the size of every
      // other apparatus on the page while its own readout still quoted centimetres.
      for (let d = 0; d < 3; d += 1) {
        out[d] = wire.center[d] + ca * wire.u[d] + sa * wire.v[d] + h * axisOf(wire)[d];
      }
      return out;
    },
  };
  return wire;
}

/** The kink hoop's own axis, derived once rather than stored, so u/v/axis cannot disagree. */
const axisCache = new WeakMap();
function axisOf(wire) {
  let a = axisCache.get(wire);
  if (a === undefined) {
    a = [
      wire.u[1] * wire.v[2] - wire.u[2] * wire.v[1],
      wire.u[2] * wire.v[0] - wire.u[0] * wire.v[2],
      wire.u[0] * wire.v[1] - wire.u[1] * wire.v[0],
    ];
    axisCache.set(wire, a);
  }
  return a;
}

/**
 * Topology for a film spanning one wire: an apex at the wire's centroid-ish centre with
 * `rings - 1` rings of `segments` vertices out to the boundary. The apex is a vertex, not
 * a hole; mean curvature flow handles it through its neighbour weights.
 */
export function discTopology({ rings, segments }) {
  const positions = [];
  const pins = [];
  positions.push({ s: 0, t: 0 }); // apex: free, and the seed decides where it starts
  pins.push(-1);
  for (let i = 1; i < rings; i += 1) {
    const s = i / (rings - 1);
    for (let j = 0; j < segments; j += 1) {
      positions.push({ s, t: (j / segments) * Math.PI * 2 });
      pins.push(i === rings - 1 ? 0 : -1);
    }
  }
  const tris = [];
  for (let j = 0; j < segments; j += 1) {
    tris.push([0, 1 + j, 1 + ((j + 1) % segments)]);
  }
  for (let i = 1; i < rings - 1; i += 1) {
    for (let j = 0; j < segments; j += 1) {
      const a = 1 + (i - 1) * segments + j;
      const b = 1 + (i - 1) * segments + ((j + 1) % segments);
      const c = 1 + i * segments + j;
      const d = 1 + i * segments + ((j + 1) % segments);
      // Alternate which diagonal splits each quad. One family everywhere gives the upwind
      // drainage a preferred direction -- liquid is carried along the split rather than down --
      // and the film answers with a standing checkerboard two cells wide, which reads on screen
      // as stained glass and is not a prediction of anything. See drain.test.mjs, which grades
      // how far one cell's thickness is allowed to sit from its neighbour's.
      if ((i + j) % 2 === 0) tris.push([a, c, d], [a, d, b]);
      else tris.push([a, c, b], [b, c, d]);
    }
  }
  return { positions, pins, tris };
}

/**
 * Topology for a film stretched between two wires: `rings` rings from one to the other,
 * first pinned to wire 0 and last to wire 1. `u` runs along the span, so the initial
 * state is a cylinder and the solver is never asked to guess the profile.
 */
export function annulusTopology({ rings, segments }) {
  const positions = [];
  const pins = [];
  for (let i = 0; i < rings; i += 1) {
    const s = i / (rings - 1);
    for (let j = 0; j < segments; j += 1) {
      positions.push({ s, t: (j / segments) * Math.PI * 2 });
      pins.push(i === 0 ? 0 : i === rings - 1 ? 1 : -1);
    }
  }
  const tris = [];
  for (let i = 0; i < rings - 1; i += 1) {
    for (let j = 0; j < segments; j += 1) {
      const a = i * segments + j;
      const b = i * segments + ((j + 1) % segments);
      const c = (i + 1) * segments + j;
      const d = (i + 1) * segments + ((j + 1) % segments);
      // Alternate which diagonal splits each quad. One family everywhere gives the upwind
      // drainage a preferred direction -- liquid is carried along the split rather than down --
      // and the film answers with a standing checkerboard two cells wide, which reads on screen
      // as stained glass and is not a prediction of anything. See drain.test.mjs, which grades
      // how far one cell's thickness is allowed to sit from its neighbour's.
      if ((i + j) % 2 === 0) tris.push([a, c, d], [a, d, b]);
      else tris.push([a, c, b], [b, c, d]);
    }
  }
  return { positions, pins, tris };
}

/**
 * The three frames this project ships with. Each factory returns the wires, the topology,
 * and the seed the solver relaxes from -- all three in one place, because the seed is not
 * cosmetic: mean curvature flow finds the equilibrium nearest its start, so a project that
 * seeded a catenoid rig from a random blob would quietly measure a different question.
 */

/**
 * A single hoop: the film is a disc, and the answer is a flat one. The plane is vertical --
 * x and z -- because a wand is held up, and a film lying flat has no downhill for its liquid
 * to run in. It is also the plane the default camera meets face on.
 */
/**
 * One vertical hoop, spanned by a flat disc.
 *
 * The lattice here is honest about its own limitation, which `ship.mjs` measured rather than
 * guessed: a polar mesh has no edge that runs vertically along the disc's left and right
 * flanks, so gravity has nothing to carry liquid down *through* there, and the film's profile
 * across the hoop measures 0.93 bottom-to-top instead of the greater than one the twin gets.
 * It is a mesh problem and not a physics problem -- the shape solver is exact on this lattice,
 * and the drainage law agrees with itself on any mesh whose edges point where the flow does.
 * A disc clipped from a square grid would fix it and does not come cheap: the circle's crown
 * needs a fan, and a fan is the same singularity one ring in. Left as it is, and the wand's
 * own readout quotes area and curvature, neither of which the lattice lies about.
 */
export function hoopRig({ r = 3, rings = 18, segments = SEGMENTS, center = [0, 0, 0] }) {
  const wire = circle({ r, center, u: [1, 0, 0], v: [0, 0, 1] });
  const topology = discTopology({ rings, segments });
  return {
    kind: 'hoop',
    label: 'hoop',
    wires: [wire],
    topology,
    axis: [0, 1, 0],
    seed: (() => {
      const edge = [0, 0, 0];
      return (p, out) => {
        // Straight out along the wire's own radius, so the starting surface already lies in
        // the wire's plane. A seed across a different plane has to be dragged there by the
        // flow, and while it is being dragged the triangles are degenerate enough to make the
        // drainage sweep hand liquid to the wrong cells.
        wire.pointAt(p.t, edge);
        for (let d = 0; d < 3; d += 1) out[d] = center[d] + (edge[d] - center[d]) * p.s;
        return out;
      };
    })(),
  };
}

/**
 * Two coaxial hoops: the catenoid. `gap` is the separation, which is the dial with a famous
 * number on it, and `tilt` leans the top hoop over, which is the dial that changes the
 * boundary rather than the label on it.
 */
export function twinRingsRig({
  r = 3,
  gap = 2.4,
  tilt = 0,
  rings = 24,
  segments = SEGMENTS,
  center = [0, 0, 0],
}) {
  const w0 = circle({ r, center: [center[0], center[1], center[2] - gap / 2], u: [1, 0, 0], v: [0, 1, 0] });
  const w1 = circle({
    r,
    center: [center[0], center[1], center[2] + gap / 2],
    u: [1, 0, 0],
    v: [0, Math.cos(tilt), Math.sin(tilt)],
  });
  const topology = annulusTopology({ rings, segments });
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  return {
    kind: 'twin',
    label: 'two rings',
    wires: [w0, w1],
    topology,
    axis: [0, 0, 1],
    seed: (p, out) => {
      w0.pointAt(p.t, a);
      w1.pointAt(p.t, b);
      for (let d = 0; d < 3; d += 1) out[d] = a[d] + (b[d] - a[d]) * p.s;
      return out;
    },
  };
}

/**
 * A hoop whose plane undulates: the minimal surface over a wire that is not planar cannot be
 * flat, which is the classroom demonstration. Vertical, like the hoop, so the kink throws the
 * wire sideways out of the plane rather than up and down.
 */
export function kinkRig({ r = 3, a = 0.9, lobes = 2, rings = 18, segments = SEGMENTS, center = [0, 0, 0] }) {
  const wire = kink({ r, a, k: lobes, center, u: [1, 0, 0], v: [0, 0, 1] });
  const topology = discTopology({ rings, segments });
  const edge = [0, 0, 0];
  return {
    kind: 'kink',
    label: 'bent wire',
    wires: [wire],
    topology,
    axis: [0, 1, 0],
    seed: (p, out) => {
      wire.pointAt(p.t, edge);
      for (let d = 0; d < 3; d += 1) out[d] = center[d] + (edge[d] - center[d]) * p.s;
      return out;
    },
  };
}
