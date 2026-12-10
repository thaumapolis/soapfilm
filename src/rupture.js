/**
 * How a film dies.
 *
 * A film does not tear. Pierce it and the sheet pulls back into its frame as a hole whose edge
 * runs across the surface at the Taylor-Culick speed,
 *
 *     v = sqrt(surface tension / (liquid density x thickness))
 *
 * which for a soap solution is about 6 m/s through a micrometre of film and faster through a
 * thinner one. A 3 cm sheet is therefore gone in a few milliseconds, and this page plays that
 * back a hundred times slower and says so on screen.
 *
 * The speed comes from the thickness *at the rim*, and the drainage model has already made the
 * thickness vary: liquid has run down, so the foot of the film is thicker than the crown. The
 * rim therefore does not open as a circle. It outruns itself where the sheet is thin and lags
 * where the liquid has collected, and nothing here is told to do that -- it is what integrating
 * that law over the shipped mesh gives.
 *
 * What was here before was the honest idea done dishonestly. `retractTargets` breadth-first
 * searched from the pinned ring to find, for every vertex, the wire it would run back to, and
 * `Render.#retract` walked every vertex towards its wire while dimming the whole sheet. That
 * shrinks a film; it does not open one. The mechanism this file implements is the one the
 * on-screen text promises.
 *
 * Units: the scene is in centimetres and thickness in micrometres, both converted here so the
 * physics reads in SI and the rest of the project does not have to.
 */

/** N/m. A soap solution at room temperature; pure water's 0.073 is stiffened by the surfactant. */
export const SURFACE_TENSION = 0.037;
/** kg/m^3. The liquid is water with a little soap in it. */
export const LIQUID_DENSITY = 1000;
/** The page plays a few milliseconds of real death over a few hundred, and says which. */
export const PLAYBACK_SLOWDOWN = 100;

const CM_TO_M = 0.01;
const UM_TO_M = 1e-6;

/**
 * Speed of a free rim, in m/s, across a film of `thicknessUm` micrometres.
 *
 * Inversely proportional to the square root of thickness: twice the liquid, 1/sqrt(2) the speed.
 */
export function rimSpeed(thicknessUm) {
  return Math.sqrt(SURFACE_TENSION / (LIQUID_DENSITY * thicknessUm * UM_TO_M));
}

/** The triangle whose centroid is nearest `at`, or -1 for a mesh with no triangles in it. */
export function nearestTriangle(film, at) {
  let best = -1;
  let bestD = Infinity;
  const c = [0, 0, 0];
  for (let t = 0; t < film.triCount; t += 1) {
    centroid(film, t, c);
    const d = (c[0] - at[0]) ** 2 + (c[1] - at[1]) ** 2 + (c[2] - at[2]) ** 2;
    if (d < bestD) { bestD = d; best = t; }
  }
  return best;
}

/** Centroid of triangle `t` into `out`, in scene centimetres. */
function centroid(film, t, out) {
  const p = film.pos;
  const a = film.tris[3 * t] * 3;
  const b = film.tris[3 * t + 1] * 3;
  const c = film.tris[3 * t + 2] * 3;
  out[0] = (p[a] + p[b] + p[c]) / 3;
  out[1] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
  out[2] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
  return out;
}

/** Triangle-triangle adjacency, from the same shared-edge map the drainage sweep uses. */
function neighbours(film) {
  const out = Array.from({ length: film.triCount }, () => []);
  for (const list of film.edgeTris.values()) {
    if (list.length !== 2) continue;
    const [t, u] = list;
    out[t].push(u);
    out[u].push(t);
  }
  return out;
}

/**
 * A binary heap over triangle indices keyed by a caller's distance array, with decrease-key.
 *
 * The keys are read from `dist` rather than copied in, because the relaxation step lowers a key
 * after a node is already queued. A heap without decrease-key has to push the node again and
 * skip stale entries on pop, which needs the queue to hold more entries than there are nodes --
 * and a bounded array queue that quietly refuses an update does not fail, it just makes a
 * triangle unreachable and leaves a patch of film that never pops.
 */
class Heap {
  constructor(dist) {
    this.dist = dist;
    this.at = new Int32Array(dist.length);
    /** Where each triangle sits in `at`, or -1 when it is not queued. */
    this.pos = new Int32Array(dist.length).fill(-1);
    this.size = 0;
  }

  #swap(i, j) {
    const a = this.at;
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
    this.pos[a[i]] = i;
    this.pos[a[j]] = j;
  }

  /** Put `t` in the queue, or lower its key to what `dist` now says and sift it up. */
  pushOrLower(t) {
    const i = this.pos[t];
    if (i === -1) {
      this.pos[t] = this.size;
      this.at[this.size] = t;
      this.#siftUp(this.size);
      this.size += 1;
      return;
    }
    this.#siftUp(i);
  }

  pop() {
    const top = this.at[0];
    this.size -= 1;
    if (this.size > 0) {
      this.at[0] = this.at[this.size];
      this.pos[this.at[0]] = 0;
      this.#siftDown(0);
    }
    this.pos[top] = -1;
    return top;
  }

  #siftUp(i) {
    const d = this.dist;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (d[this.at[parent]] <= d[this.at[i]]) break;
      this.#swap(i, parent);
      i = parent;
    }
  }

  #siftDown(i) {
    const d = this.dist;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let small = i;
      if (left < this.size && d[this.at[left]] < d[this.at[small]]) small = left;
      if (right < this.size && d[this.at[right]] < d[this.at[small]]) small = right;
      if (small === i) break;
      this.#swap(i, small);
      i = small;
    }
  }
}

/**
 * When the rim reaches every triangle, in playback seconds after the pop.
 *
 * Dijkstra over the triangle graph with travel time as the cost, so the field is the arrival of
 * the rim along the surface rather than a radius through the air: a film on a bent wire opens
 * along its own geography. `at` is the point that was poked, in scene centimetres.
 *
 * The cost of one step is the centroid-to-centroid distance divided by the rim speed for the mean
 * thickness of the two triangles, which is the only thickness a rim straddling both can have.
 * A centroid path is a lattice path, so it is a little longer than the geodesic it stands in for.
 * Measured on the hoop, whose film stays in one plane and so has straight geodesics: at 3 to 4 cm
 * from the pop the median facet overstates by 1.11 and the worst by 1.14, against a cell of
 * 0.26 cm. A hole opened this way is therefore about a tenth smaller than the textbook radius at
 * the same instant -- the same order as the facet the edge has to land on, and the number
 * `tests/rupture.test.mjs` prints rather than asserts.
 */
export function arrivalTimes(film, at, seed) {
  const nT = film.triCount;
  const adj = neighbours(film);
  const arrival = new Float64Array(nT).fill(Infinity);
  const from = Number.isInteger(seed) && seed >= 0 && seed < nT ? seed : nearestTriangle(film, at);
  if (from < 0) return arrival;

  const heap = new Heap(arrival);
  arrival[from] = 0;
  heap.pushOrLower(from);

  const ca = [0, 0, 0];
  const cb = [0, 0, 0];
  while (heap.size > 0) {
    const t = heap.pop();
    const key = arrival[t];
    centroid(film, t, ca);
    for (const u of adj[t]) {
      const h = (film.thickness[t] + film.thickness[u]) / 2;
      if (!(h > 0)) continue;
      centroid(film, u, cb);
      const metres = Math.hypot(cb[0] - ca[0], cb[1] - ca[1], cb[2] - ca[2]) * CM_TO_M;
      const next = key + (metres / rimSpeed(h)) * PLAYBACK_SLOWDOWN;
      if (next < arrival[u]) {
        arrival[u] = next;
        heap.pushOrLower(u);
      }
    }
  }
  return arrival;
}

/**
 * Arrival spread onto the vertices, as the area-weighted mean of the facets that touch them.
 *
 * A facet's arrival is constant over the facet, so a threshold on it cuts a hole whose edge is the
 * lattice: forty-pixel steps, which is the mesh showing through rather than the film. Averaging
 * onto the vertices makes the same field continuous and piecewise linear, which is what a level set
 * needs, and it is the same reconstruction the sheet's colour already uses for the same reason --
 * see the gather pass in `render.js`. Nothing is smoothed beyond that: the field between two facets
 * is the average of what those two facets say, and the hole is its level set.
 */
export function vertexArrivals(film, arrival) {
  const sum = new Float64Array(film.n);
  const weight = new Float64Array(film.n);
  for (let t = 0; t < film.triCount; t += 1) {
    const a = arrival[t];
    if (!Number.isFinite(a)) continue;
    const w = film.triArea(t);
    for (const v of [film.tris[3 * t], film.tris[3 * t + 1], film.tris[3 * t + 2]]) {
      sum[v] += a * w;
      weight[v] += w;
    }
  }
  const out = new Float64Array(film.n);
  for (let v = 0; v < film.n; v += 1) out[v] = weight[v] > 0 ? sum[v] / weight[v] : Infinity;
  return out;
}

/**
 * The hole at one instant, cut where the continuous arrival equals `t`.
 *
 * `keep` maps the facets the rim is standing in to the outline of the part that is still there, as
 * xyz triples in the scene's centimetres, walked in the triangle's own order. The renderer paints
 * that outline and nothing else, which is what turns a facet vanishing into an edge sweeping. A
 * facet entirely behind the rim is not drawn at all and says so in `gone`; a facet the rim has not
 * reached is in neither, and is drawn whole.
 *
 * The trim is handed out per facet rather than as one region to erase from the finished picture,
 * because the sheet folds in front of itself: the near side of a catenoid and the far side share
 * pixels, and an eraser that works on the composite takes a bite out of whichever of the two the
 * other one's rim happens to cross on screen. Cutting facet by facet puts the trim at the depth the
 * facet is at, which is the only place it can be right.
 *
 * `rim` is one xyz pair per crossing chord: the free edge, whose endpoints coincide with its
 * neighbours' because a crossing on a shared edge is computed from that edge's two vertices and
 * nothing else.
 */
export function holeRegion(film, varr, t) {
  const gone = new Uint8Array(film.triCount);
  const keep = new Map();
  const rim = [];
  const pos = film.pos;
  const point = (i) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
  for (let q = 0; q < film.triCount; q += 1) {
    const vi = [film.tris[3 * q], film.tris[3 * q + 1], film.tris[3 * q + 2]];
    const at = vi.map((v) => varr[v]);
    const back = at.map((a) => a <= t);
    if (back[0] && back[1] && back[2]) {
      gone[q] = 1;
      continue;
    }
    if (!back[0] && !back[1] && !back[2]) continue;
    // Side k runs from vertex k to vertex k+1, and carries a crossing exactly when the two ends
    // disagree about which side of the rim they are on. The crossing is a function of that edge's
    // two vertices alone, which is what makes neighbouring facets agree to the bit about where the
    // rim crosses their shared edge, and so makes the chords join into one curve.
    const cross = [];
    for (let k = 0; k < 3; k += 1) {
      const j = (k + 1) % 3;
      if (back[k] === back[j]) continue;
      const w = (t - at[k]) / (at[j] - at[k]);
      const a = point(vi[k]);
      const b = point(vi[j]);
      cross[k] = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
    }
    if (cross.filter((c) => c !== undefined).length !== 2) continue;
    for (const c of cross) if (c !== undefined) rim.push(c[0], c[1], c[2]);
    // Walk the triangle's own cycle and keep what has not been reached: every corner still ahead of
    // the rim, and one crossing wherever the cycle passes the rim. That order is already the outline
    // of the survivor, whether it is a triangle (one corner left) or a quad (two).
    const outline = [];
    for (let k = 0; k < 3; k += 1) {
      if (!back[k]) {
        const c = point(vi[k]);
        outline.push(c[0], c[1], c[2]);
      }
      if (cross[k] !== undefined) outline.push(cross[k][0], cross[k][1], cross[k][2]);
    }
    keep.set(q, outline);
  }
  return { gone, keep, rim: Float64Array.from(rim) };
}
