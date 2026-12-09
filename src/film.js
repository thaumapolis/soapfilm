/**
 * A soap film: a triangulated patch whose interior vertices obey mean curvature flow.
 *
 * Surface tension pulls a film towards the least area spanning its wire, and the flow that
 * descends area fastest is mean curvature flow -- each point moves along the surface normal
 * at a speed proportional to the mean curvature there. Discretised with cotangent weights
 * and normalised by the sum of those weights, one step becomes a weighted average of the
 * vertex and its neighbours:
 *
 *   x_i <- x_i + s * SUM_j w_ij (x_j - x_i) / SUM_j w_ij,   w_ij >= 0,  0 < s <= 1/2
 *
 * That form is chosen on purpose. With non-negative weights and s <= 1/2 every update is a
 * convex combination, so the discrete maximum principle holds: no vertex can leave the
 * convex hull of its neighbours, no new extremum can appear, and the mesh cannot invert
 * itself. A film between two rings therefore stays between the rings, and a film on a hoop
 * cannot bulge past the hoop, which are both things the real object does and neither of
 * which a hand-tuned spring mesh gets for free.
 *
 * Cotangent weights go negative on obtuse triangles. They are clamped to zero rather than
 * trusted: the clamp costs a little accuracy on a bad triangle and removes the only way
 * this scheme can become unstable.
 *
 * Units are centimetres and micrometres of film thickness, so a readout can quote a real
 * number rather than a dimensionless game value.
 */

/** Restitution of the flow. Half is the stability limit of the convex combination. */
export const FLOW_STEP = 0.4;

const EMPTY = [];
/**
 * 1/s per micrometre: how readily liquid evens out between two neighbouring patches of film.
 *
 * This is the capillary pressure of the lubrication equation, and it is deliberately small
 * compared with the gravity term. Measured at a micron thick on the shipped lattice, the two
 * carry liquid at about the same speed, which is what keeps the film from shredding into
 * single-cell spikes while still letting drainage win: at 0.12/s it wins everywhere, and the
 * film comes out the same thickness from top to bottom, which no film hanging from a wire is.
 */
const CAPILLARY = 0.02;

/** How many lattice cells of the frame the collecting border spans. */
const BORDER_CELLS = 3;
/**
 * Um: the most liquid the collecting border holds before it gives up a drop, and with it the
 * ceiling on the thickness of anything in this model. A film's own weight past this beats what
 * two surfaces can carry; optically it is already long past the point where any of it shows.
 */
export const DRIP = 14;
/**
 * The most of its own liquid one edge may take from a triangle in a single sweep. Three edges,
 * so a sweep can never empty a cell, and this is what the substep count is driven down to.
 */
const LIMIT = 0.08;

/** Scratch centroids for the drainage sweep. */
const CA = [0, 0, 0];
const CB = [0, 0, 0];

export class Film {
  /** Scratch for the drainage sweep, allocated once per film rather than once per frame. */
  #delta = null;
  #area = null;
  /** Areas as of the last relaxation, so a stretched triangle can be thinned by the ratio. */
  #lastArea = null;
  /** Which triangles are the collecting border, recomputed when the frame moves. */
  #border = null;
  #retract;
  /** How many facets each facet touches, for `averageFacets`. */
  #degree = null;
  /** Ping-pong partner for `averageFacets`. */
  #avgScratch = null;
  /** Facet pairs sharing an edge, built once: the topology never changes while a film exists. */
  #facetPairs = null;

  /**
   * @param topology  {positions, pins, tris} from rigs.js. pins[i] >= 0 pins vertex i onto
   *                  wires[pins[i]] at the vertex's own parameter; -1 leaves it free.
   * @param wires     the frame's wires, in the order the topology's pin indices expect.
   * @param seed      (p, out) -> starting position for a vertex at parameter p. The solver
   *                  is a relaxation, so the seed changes the branch it lands on; tests and
   *                  the shipped page both seed a cylinder or a cone, never a random state.
   */
  constructor({ topology, wires, seed, thickness = 0.8 }) {
    const { positions, pins, tris } = topology;
    this.topology = topology;
    this.wires = wires;
    this.n = positions.length;
    this.pos = new Float64Array(this.n * 3);
    this.pins = Int16Array.from(pins, (p) => (p === null ? -1 : p));
    this.param = positions;
    this.tris = Int32Array.from(tris.flat());
    this.triCount = tris.length;

    const scratch = [0, 0, 0];
    for (let i = 0; i < this.n; i += 1) {
      seed(positions[i], scratch);
      this.pos[3 * i] = scratch[0];
      this.pos[3 * i + 1] = scratch[1];
      this.pos[3 * i + 2] = scratch[2];
    }
    this.attachPins();

    this.#buildEdges();
    /** Mean edge length in centimetres: one lattice cell, which is how wide the band of
     *  wire that collects draining liquid is. Derived from the mesh, not passed in, so a
     *  finer or coarser lattice carries its own border width with it. */
    const seeded = this.pos;
    this.cell = this.edges.reduce((sum, e) => {
      const a = 3 * e.i;
      const b = 3 * e.j;
      return sum + Math.hypot(
        seeded[a] - seeded[b],
        seeded[a + 1] - seeded[b + 1],
        seeded[a + 2] - seeded[b + 2],
      );
    }, 0) / this.edges.length;

    /** Liquid per triangle, in micrometres of thickness. Uniform on a freshly dipped film. */
    this.thickness = new Float64Array(this.triCount).fill(thickness);
    this.drained = 0;
    this.evaporated = 0;
    /** Substeps the last drainage frame needed, and how close it came to the stability bound. */
    this.drainSubsteps = 1;
    this.clampHits = 0;
    this.#delta = new Float64Array(this.triCount);
    this.#border = new Array(this.triCount).fill(false);
    this.#area = new Float64Array(this.triCount);
    this.#lastArea = new Float64Array(this.triCount);
    this.alive = true;
    this.rupture = null;
    /** Liquid the film was dipped with: the reference the ledger closes against. */
    this.volumeBefore = this.volume();
    /** Rest areas, so a collapse can be read as a fraction of what the film started at. */
    this.restTriArea = new Float64Array(this.triCount);
    this.#measureRest();
  }

  /** Neighbour lists and opposite-vertex pairs, built once: topology never changes. */
  #buildEdges() {
    const { tris } = this.topology;
    const seen = new Map();
    const edges = [];
    const adj = Array.from({ length: this.n }, () => []);
    for (let t = 0; t < tris.length; t += 1) {
      const [a, b, c] = tris[t];
      for (const [i, j, opp] of [[a, b, c], [b, c, a], [c, a, b]]) {
        const key = i < j ? i * this.n + j : j * this.n + i;
        let e = seen.get(key);
        if (e === undefined) {
          e = { i: Math.min(i, j), j: Math.max(i, j), opp: [] };
          seen.set(key, e);
          edges.push(e);
          adj[e.i].push(edges.length - 1);
          adj[e.j].push(edges.length - 1);
        }
        e.opp.push(opp);
      }
    }
    this.edges = edges;
    this.adj = adj;
    // Which two triangles share each edge, resolved in the same pass that built them: the
    // drainage sweep asks for this once per edge per step.
    this.edgeTris = new Map();
    for (let t = 0; t < tris.length; t += 1) {
      const [a, b, c] = tris[t];
      for (const [i, j] of [[a, b], [b, c], [c, a]]) {
        const key = i < j ? i * this.n + j : j * this.n + i;
        const list = this.edgeTris.get(key);
        if (list === undefined) this.edgeTris.set(key, [t]);
        else list.push(t);
      }
    }
    this.w = new Float64Array(edges.length);
    this.acc = new Float64Array(this.n * 3);
    this.sum = new Float64Array(this.n);
  }

  #measureRest() {
    for (let t = 0; t < this.triCount; t += 1) {
      this.restTriArea[t] = this.triArea(t);
      this.#lastArea[t] = this.restTriArea[t];
    }
  }

  /** Snap every pinned vertex back onto its wire. Called after any frame motion. */
  attachPins() {
    const out = [0, 0, 0];
    for (let i = 0; i < this.n; i += 1) {
      const w = this.pins[i];
      if (w < 0) continue;
      this.wires[w].pointAt(this.param[i].t, out);
      this.pos[3 * i] = out[0];
      this.pos[3 * i + 1] = out[1];
      this.pos[3 * i + 2] = out[2];
    }
  }

  #weights() {
    const p = this.pos;
    const edges = this.edges;
    for (let e = 0; e < edges.length; e += 1) {
      const { i, j, opp } = edges[e];
      let sum = 0;
      for (const o of opp) {
        const ox = p[3 * o] - p[3 * i];
        const oy = p[3 * o + 1] - p[3 * i + 1];
        const oz = p[3 * o + 2] - p[3 * i + 2];
        const qx = p[3 * o] - p[3 * j];
        const qy = p[3 * o + 1] - p[3 * j + 1];
        const qz = p[3 * o + 2] - p[3 * j + 2];
        const dot = ox * qx + oy * qy + oz * qz;
        const cx = oy * qz - oz * qy;
        const cy = oz * qx - ox * qz;
        const cz = ox * qy - oy * qx;
        const cross = Math.hypot(cx, cy, cz);
        // cot(theta) = dot / |cross|; clamped at zero, which is the Delaunay condition
        // asked politely instead of as a precondition.
        if (cross > 1e-14) sum += Math.max(0, dot / cross);
      }
      this.w[e] = sum;
    }
  }

  /** The cotangent Laplacian of the current positions, in `acc`, weighted by `sum`. */
  #accumulate() {
    const p = this.pos;
    this.acc.fill(0);
    this.sum.fill(0);
    for (let e = 0; e < this.edges.length; e += 1) {
      const { i, j } = this.edges[e];
      const w = this.w[e];
      if (w === 0) continue;
      const dx = p[3 * j] - p[3 * i];
      const dy = p[3 * j + 1] - p[3 * i + 1];
      const dz = p[3 * j + 2] - p[3 * i + 2];
      this.acc[3 * i] += w * dx;
      this.acc[3 * i + 1] += w * dy;
      this.acc[3 * i + 2] += w * dz;
      this.acc[3 * j] -= w * dx;
      this.acc[3 * j + 1] -= w * dy;
      this.acc[3 * j + 2] -= w * dz;
      this.sum[i] += w;
      this.sum[j] += w;
    }
  }

  /** One relaxation step of mean curvature flow. Boundary vertices never move. */
  step(steps = 1) {
    for (let s = 0; s < steps; s += 1) {
      this.#weights();
      this.#accumulate();
      const p = this.pos;
      for (let i = 0; i < this.n; i += 1) {
        if (this.pins[i] >= 0 || this.sum[i] === 0) continue;
        const k = FLOW_STEP / this.sum[i];
        p[3 * i] += k * this.acc[3 * i];
        p[3 * i + 1] += k * this.acc[3 * i + 1];
        p[3 * i + 2] += k * this.acc[3 * i + 2];
      }
    }
    this.#stretch();
  }

  /**
   * Thin the film by exactly the ratio its own surface stretched by.
   *
   * Thickness is liquid per unit area, and the liquid does not multiply because the sheet got
   * bigger: relax the mesh and the same liquid has to cover more of it. This is a kinematic
   * correction rather than a process -- nothing crosses a boundary -- and it is what the
   * incompressible liquid inside a stretched film does, which is why pulling two rings apart
   * pales a film and shortens its life. Leaving it out also made the balance sheet disagree
   * with itself by 4.5% in a minute of play, because the run-off was booked against the areas
   * of a film that had already shrunk away.
   */
  #stretch() {
    for (let t = 0; t < this.triCount; t += 1) {
      const a = this.triArea(t);
      const was = this.#lastArea[t];
      if (was > 1e-12 && a > 1e-12 && a !== was) this.thickness[t] *= was / a;
      this.#lastArea[t] = a;
    }
  }

  triArea(t) {
    const p = this.pos;
    const a = this.tris[3 * t] * 3;
    const b = this.tris[3 * t + 1] * 3;
    const c = this.tris[3 * t + 2] * 3;
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }

  /** Total surface area in cm^2 -- the quantity surface tension is actually minimising. */
  area() {
    let s = 0;
    for (let t = 0; t < this.triCount; t += 1) s += this.triArea(t);
    return s;
  }

  /**
   * Root-mean-square mean curvature, in 1/cm. A minimal surface has zero mean curvature
   * everywhere, so this is the honest convergence readout: area alone can be low on a mesh
   * that has merely shrunk, and this cannot.
   */
  curvatureRms() {
    this.#weights();
    this.#accumulate();
    let sum = 0;
    let count = 0;
    for (let i = 0; i < this.n; i += 1) {
      if (this.pins[i] >= 0 || this.sum[i] === 0) continue;
      // |sum_j w_ij (x_j - x_i)| / (2 A_i) is the discrete mean-curvature normal magnitude.
      // Using the weight sum as the lumped mass keeps this consistent with the flow step.
      const m = Math.hypot(this.acc[3 * i], this.acc[3 * i + 1], this.acc[3 * i + 2]);
      sum += (m / this.sum[i]) ** 2 * this.sum[i];
      count += this.sum[i];
    }
    return count === 0 ? 0 : Math.sqrt(sum / count);
  }

  /**
   * Drainage: liquid runs down the inside of the film, and a thin film runs as d^3, so the
   * thick parts run and the thin parts hold.
   *
   * Two terms carry it. Gravity moves liquid downhill as d^3, which is the lubrication law
   * for a film between two free surfaces, and a capillary term carries it back out of wherever
   * it piles up. Upwind on the triangle adjacency, and conservative by construction: liquid
   * crosses an edge from one triangle to the other, so whatever leaves one arrives at the
   * other, and the only place liquid leaves the film is the collecting border below.
   *
   * The sweep is explicit, so a frame is cut into substeps until no triangle can give away
   * much more than a few percent of its liquid at once (`#clampHits` reports whether that
   * bound is what is setting the speed, which `drain.test.mjs` asserts it is not). The count
   * chases the previous frame rather than being derived, because the honest estimate needs a
   * mesh-dependent mobility factor that is easier to measure than to argue about.
   *
   * @param dt   simulated seconds
   * @param rate 1/(um^2 s): lumps gravity, viscosity and the film's channel geometry.
   */
  /**
   * Average a per-facet field over the facets that share an edge, `passes` times, into `out`.
   *
   * A facet is not a point: it is a patch of film, and what a patch returns to an eye is the sum
   * of what its parts return -- light adds incoherently. The renderer averages the reflected
   * bands, not the thickness, and that difference is the whole of the point: averaging thickness
   * across a fringe leaves a thickness in the middle of it, while averaging what comes back
   * broadens the fringe and washes a field of fine ones towards silver, which is exactly what a
   * film a few microns thick does to your eye. The drainage law is left alone.
   *
   * @param src     `channels` values per facet, flattened
   * @param channels 3 for the interference bands, 1 for a scalar field
   * @param passes  each pass reaches one more ring of touching facets
   * @param out     destination, the same shape as `src`
   */
  averageFacets(src, channels, passes, out) {
    const n = this.triCount;
    if (this.#degree === null || this.#degree.length < n) this.#degree = new Float64Array(n);
    const deg = this.#degree;
    if (this.#avgScratch === null || this.#avgScratch.length < n * channels) {
      this.#avgScratch = new Float64Array(n * channels);
    }
    const scratch = this.#avgScratch;
    const pairs = this.#facetNeighbours();
    for (let i = 0; i < n * channels; i += 1) out[i] = src[i];
    for (let pass = 0; pass < passes; pass += 1) {
      const first = pass === 0;
      if (first) deg.fill(0, 0, n);
      for (let i = 0; i < n * channels; i += 1) scratch[i] = out[i];
      for (let k = 0; k < pairs.length; k += 2) {
        const t0 = pairs[k] * channels;
        const t1 = pairs[k + 1] * channels;
        for (let ch = 0; ch < channels; ch += 1) {
          scratch[t0 + ch] += out[t1 + ch];
          scratch[t1 + ch] += out[t0 + ch];
        }
        if (first) {
          deg[pairs[k]] += 1;
          deg[pairs[k + 1]] += 1;
        }
      }
      for (let t = 0; t < n; t += 1) {
        const w = 1 + deg[t];
        for (let ch = 0; ch < channels; ch += 1) out[t * channels + ch] = scratch[t * channels + ch] / w;
      }
    }
  }

  /**
   * Pairs of facets sharing an edge, flat, built once.
   *
   * Looking every edge up in the triangle map once per frame found the same answer every frame:
   * the topology is fixed for as long as a film exists, so the pairs are worth an Int32Array.
   */
  #facetNeighbours() {
    if (this.#facetPairs !== null) return this.#facetPairs;
    const pairs = [];
    for (const e of this.edges) {
      const tris = this.edgeTris.get(e.i * this.n + e.j) ?? EMPTY;
      if (tris.length < 2) continue;
      pairs.push(tris[0], tris[1]);
    }
    this.#facetPairs = Int32Array.from(pairs);
    return this.#facetPairs;
  }

  drain(dt, rate) {
    if (rate <= 0) return;
    // Areas come first, because what is conserved is liquid and liquid is thickness times
    // area: moving a thickness rather than a volume made a film spanning a polar lattice gain
    // a third of its liquid out of nowhere, since a cell near the apex is a fraction of the
    // size of one at the rim. They do not change inside a drainage run -- the shape is parked.
    for (let t = 0; t < this.triCount; t += 1) this.#area[t] = this.triArea(t);
    this.#borderMask();
    let hit = 0;
    for (let s = 0; s < this.drainSubsteps; s += 1) {
      hit = Math.max(hit, this.#drainPass(dt / this.drainSubsteps, rate));
    }
    this.clampHits = hit === 0 ? 0 : hit / this.drainSubsteps;
    this.drainSubsteps = this.clampHits > LIMIT
      ? Math.min(32, this.drainSubsteps * 2)
      : this.clampHits < LIMIT / 4
        ? Math.max(1, this.drainSubsteps - 1)
        : this.drainSubsteps;
  }

  /**
   * One upwind sweep of the drainage law, applied in full.
   *
   * @returns the largest fraction of a donor's own liquid that one edge tried to take, which
   *          is the number the substep count is chosen against.
   */
  #drainPass(dt, rate) {
    const h = this.thickness;
    const dV = this.#delta;
    dV.fill(0);
    let worst = 0;
    for (const e of this.edges) {
      const tris = this.edgeTris.get(e.i * this.n + e.j) ?? EMPTY;
      if (tris.length < 2) continue;
      const [t0, t1] = tris;
      this.#centroid(t0, CA);
      this.#centroid(t1, CB);
      const dz = CA[2] - CB[2];
      const span = Math.hypot(CA[0] - CB[0], CA[1] - CB[1], dz);
      if (span < 1e-12) continue;
      const h0 = h[t0];
      const h1 = h[t1];
      // Signed in favour of t0 -> t1: gravity when t0 sits higher, capillary when t0 is the
      // thicker of the two. The mobility uses the mean thickness so the term changes sign
      // smoothly with the flow rather than switching with the donor.
      const mid = (h0 + h1) * 0.5;
      const want = (rate * mid * mid * mid * (dz / span) + CAPILLARY * (h0 - h1)) * dt;
      if (want === 0) continue;
      const from = want > 0 ? t0 : t1;
      const to = want > 0 ? t1 : t0;
      // Liquid crosses the edge the two triangles share, so that edge's length sets how much
      // can cross -- not the donor's area, which made a small cell drain faster than a big one
      // for no reason a film agrees with.
      const crossed = Math.abs(want) * this.edgeLength(e);
      const canGive = LIMIT * h[from] * this.#area[from];
      const ratio = crossed / canGive;
      if (ratio > worst) worst = ratio;
      const moved = Math.min(crossed, canGive);
      if (moved <= 0) continue;
      dV[from] -= moved;
      dV[to] += moved;
    }
    for (let t = 0; t < this.triCount; t += 1) {
      const next = h[t] + dV[t] / this.#area[t];
      if (next < 0) {
        // Rounding, at worst: it is run-off, and it is booked, so the balance still closes.
        this.drained += -next * this.#area[t];
        h[t] = 0;
      } else if (this.#border[t]) {
        // The collecting border is an outflow: whatever it is handed runs off the frame rather
        // than thickening it, which is what makes drainage a way out for the film at all and
        // not merely a way of rearranging it. Without this the ledger closed perfectly and the
        // film never lost a microlitre through the bottom of the wire, which no wand does.
        if (dV[t] > 0) this.drained += dV[t];
        else h[t] = next;
        if (h[t] > DRIP) {
          this.drained += (h[t] - DRIP) * this.#area[t];
          h[t] = DRIP;
        }
      } else {
        h[t] = next;
      }
    }
    return worst;
  }

  /** Which triangles touch the wire near the bottom of the frame: the collecting border. */
  #borderMask() {
    const p = this.pos;
    const tris = this.tris;
    let lowest = Infinity;
    for (let t = 0; t < this.triCount; t += 1) {
      if (!this.#touchesWire(t)) continue;
      const a = tris[3 * t] * 3;
      const z = (p[a + 2] + p[a + 3 + 2] + p[a + 6 + 2]) / 3;
      if (z < lowest) lowest = z;
    }
    this.#border.fill(false);
    if (lowest === Infinity) return;
    for (let t = 0; t < this.triCount; t += 1) {
      if (!this.#touchesWire(t)) continue;
      const a = tris[3 * t] * 3;
      const z = (p[a + 2] + p[a + 3 + 2] + p[a + 6 + 2]) / 3;
      if (z - lowest <= BORDER_CELLS * this.cell) this.#border[t] = true;
    }
  }

  /**
   * Evaporation: the air takes water out of both faces of the film at a rate set by the air,
   * not by how much film there is.
   *
   * This is the clock of the whole toy, and the measurement that says so is in the header of
   * `drain.test.mjs`: at the rate the page drains at, a twin film's thinnest point still
   * measures 1.2 um after five minutes and is losing nanometres a second. Drainage cannot
   * finish a film, because a film that has thinned carries almost nothing -- a law in d^3
   * arrests itself exactly where the ending is. Real films do end, and the reason is that the
   * air takes the water, which keeps going at the same rate however thin the film has become.
   */
  evaporate(dt, rate) {
    if (rate <= 0) return;
    const loss = rate * dt;
    let gone = 0;
    for (let t = 0; t < this.triCount; t += 1) {
      const gave = Math.min(this.thickness[t], loss);
      this.thickness[t] -= gave;
      gone += gave * this.triArea(t);
    }
    this.evaporated += gone;
  }

  /** Length of the edge as built, in centimetres. */
  edgeLength(e) {
    const p = this.pos;
    const a = 3 * e.i;
    const b = 3 * e.j;
    return Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  }

  #centroid(t, out) {
    const p = this.pos;
    const a = this.tris[3 * t] * 3;
    const b = this.tris[3 * t + 1] * 3;
    const c = this.tris[3 * t + 2] * 3;
    out[0] = (p[a] + p[b] + p[c]) / 3;
    out[1] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    out[2] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    return out;
  }

  /** Does this triangle hold a vertex that is welded to the frame? */
  #touchesWire(t) {
    const tris = this.tris;
    return (
      this.pins[tris[3 * t]] >= 0 ||
      this.pins[tris[3 * t + 1]] >= 0 ||
      this.pins[tris[3 * t + 2]] >= 0
    );
  }

  /** Total liquid in the film, counted as thickness times area, for the conservation test. */
  volume() {
    let s = 0;
    for (let t = 0; t < this.triCount; t += 1) s += this.thickness[t] * this.triArea(t);
    return s;
  }

  /**
   * Fraction of the film's area that has thinned below a given thickness.
   *
   * A film does not go the moment one point of it gets thin. A patch that has reached the
   * common-black-film thickness is metastable -- it sits there, dark and visible, for a long
   * time -- and what ends the film is a patch big enough for the crack to run across. So the
   * page asks for an area rather than for a minimum, and the number it compares against is a
   * patch a few millimetres across on a frame a few centimetres wide.
   */
  dryArea(limit) {
    let dry = 0;
    let total = 0;
    for (let t = 0; t < this.triCount; t += 1) {
      const a = this.triArea(t);
      total += a;
      if (this.thickness[t] < limit) dry += a;
    }
    return total === 0 ? 0 : dry / total;
  }

  /** Where the film is thinnest: the spot a drained film lets go from. */
  thinnestCentroid(out) {
    let best = 0;
    let low = Infinity;
    for (let t = 0; t < this.triCount; t += 1) {
      if (this.thickness[t] < low) {
        low = this.thickness[t];
        best = t;
      }
    }
    const p = this.pos;
    const a = this.tris[3 * best] * 3;
    const b = this.tris[3 * best + 1] * 3;
    const c = this.tris[3 * best + 2] * 3;
    out[0] = (p[a] + p[b] + p[c]) / 3;
    out[1] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    out[2] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    return out;
  }

  /** The interior vertex closest to `axis`, which is where a catenoid's neck gives way. */
  neckPoint(axis, out) {
    let best = -1;
    let low = Infinity;
    const p = this.pos;
    for (let i = 0; i < this.n; i += 1) {
      if (this.pins[i] >= 0) continue;
      const d = Math.hypot(p[3 * i] - axis[0], p[3 * i + 1] - axis[1]);
      if (d < low) {
        low = d;
        best = i;
      }
    }
    if (best < 0) return null;
    out[0] = p[3 * best];
    out[1] = p[3 * best + 1];
    out[2] = p[3 * best + 2];
    return out;
  }

  /**
   * For every vertex, the boundary vertex a retraction would run back to. Breadth-first
   * from the pinned ring over the edge list: the film tears at one point and the holes
   * widen along the surface, so the path along the mesh is what decides the shape of a
   * film vanishing, not the straight-line distance through the air.
   */
  retractTargets() {
    if (this.#retract !== undefined) return this.#retract;
    const near = new Int32Array(this.n).fill(-1);
    const queue = [];
    for (let i = 0; i < this.n; i += 1) {
      if (this.pins[i] >= 0) {
        near[i] = i;
        queue.push(i);
      }
    }
    for (let head = 0; head < queue.length; head += 1) {
      const i = queue[head];
      for (const e of this.adj[i]) {
        const j = this.edges[e].i === i ? this.edges[e].j : this.edges[e].i;
        if (near[j] === -1) {
          near[j] = near[i];
          queue.push(j);
        }
      }
    }
    this.#retract = near;
    return near;
  }

  minThickness() {
    let m = Infinity;
    for (let t = 0; t < this.triCount; t += 1) if (this.thickness[t] < m) m = this.thickness[t];
    return m;
  }

  /**
   * The neck: the ring of the film closest to the line joining the two wires' centres. A
   * catenoid stops existing at a separation of 1.325 radii, and when it stops existing the
   * solver collapses the neck towards zero, so the neck radius is the measurement that says
   * whether an equilibrium is left. Not a tuned pop timer.
   */
  neckRadius(axis) {
    let m = Infinity;
    const p = this.pos;
    for (let i = 0; i < this.n; i += 1) {
      if (this.pins[i] >= 0) continue;
      const r = Math.hypot(p[3 * i] - axis[0], p[3 * i + 1] - axis[1]);
      if (r < m) m = r;
    }
    return m === Infinity ? 0 : m;
  }
}
