/**
 * Painting a soap film with a 2D canvas.
 *
 * A film has no colour of its own. Light reflecting off its far surface has travelled twice
 * through the film, and the two reflections add or cancel wavelength by wavelength -- so the
 * colour *is* a measurement of the thickness, and tilting the film changes the path and
 * therefore the colour. The integral over the visible spectrum that answers this is tabulated
 * in spectrum.js; this file asks it what one patch of a given thickness returns. Which is why
 * bands sit where the film has drained, why they slide as you orbit, and why a thick patch goes
 * silver rather than picking a hue out of the air.
 *
 * Everything else is depth discipline: sort back to front, flip normals towards the eye
 * because a film has no back, and let a film that has thinned below the black-film limit go
 * nearly transparent, because that is what it does to your eye.
 */

import { buildTable, encode, sample } from './spectrum.js';
import { holeRegion } from './rupture.js';

/** Refractive index of soapy water, which is what sets the optical path. */
const N_FILM = 1.33;

/**
 * The most of itself one layer of film adds to the picture.
 *
 * A bare dielectric returns about a twentieth of the light that falls on it, and even at the top of
 * a fringe a soap film is a sheet you look *through*, not a surface you look *at*. That matters
 * more now that the sheet is composited additively: two of them, one behind the other, each add
 * their own light. The waist of a catenoid is exactly that: the near sheet seen through the far
 * one, two layers adding where the film folds away from you. So the ceiling is set by the pair,
 * not by the single sheet -- at 0.45 two layers at the top of a fringe still come to 0.9, which
 * leaves a tenth for what is behind them and cannot clip the waist to a white hole.
 */
const FILM_GAIN = 0.45;

/** How many midpoints a facet is drawn with. Slot order for the four sub-facets' corners. */
const FILL_SUBDIV = 1;
/** Width in CSS pixels, and colour: wide cold glow under a hairline core. */
const RIM_STROKES = [
  [4.5, 'rgba(150,214,240,0.16)'],
  [1.6, 'rgba(236,251,255,0.92)'],
];

const MIDPOINTS = [[3, 0, 1], [4, 1, 2], [5, 2, 0]];
/**
 * Where inside a facet the film is measured, as barycentric weights: the centroids of
 * `FRINGE_SUBDIVISION`^2 equal-area sub-triangles.
 *
 * A facet on the shipped lattice is 0.26 cm of film, and the interference fringe turns over
 * every 0.21 um of thickness, so asking one sample what a whole facet reflects asked a smooth
 * field to be flat over an area where it is not -- and the sheet came back as a checkerboard
 * one tile per triangle, the most-criticised thing about the picture. Integrating over the
 * facet's own area is what a pixel does: a fringe finer than the mesh washes towards silver
 * instead of being drawn as one flat hue, and the gradient of a thick region turns into a
 * gradient rather than a staircase.
 */
const FRINGE_SUBDIVISION = 4;
const FRINGE_SAMPLES = (() => {
  const n = FRINGE_SUBDIVISION;
  const at = (i, j) => [(n - i - j) / n, i / n, j / n];
  const centroid = (tri) => [
    (tri[0][0] + tri[1][0] + tri[2][0]) / 3,
    (tri[0][1] + tri[1][1] + tri[2][1]) / 3,
    (tri[0][2] + tri[1][2] + tri[2][2]) / 3,
  ];
  const out = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j + i < n; j += 1) out.push(centroid([at(i, j), at(i + 1, j), at(i, j + 1)]));
    for (let j = 0; j + i < n - 1; j += 1) out.push(centroid([at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)]));
  }
  return out;
})();
/** Key light, unit vector in scene space: high, to the left, slightly towards the viewer. */
const KEY = normalize([-0.42, -0.62, 0.66]);
function normalize(v) {
  const m = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / m, v[1] / m, v[2] / m];
}

export class Painter {
  /** Screen-space vertices of the film, three floats per vertex. */
  #pts = new Float64Array(0);
  /** Per-triangle depth and colour, and the draw order derived from them. */
  #depth = new Float64Array(0);
  #order = new Int32Array(0);
  #scratch = [0, 0, 0];

  /** The three interference bands each facet reflects, before and after the patch average. */
  #band = new Float64Array(0);
  /** Twice the area of each facet: the weight it carries in the vertex gathers. */
  #fw = new Float64Array(0);

  /**
   * The film is painted into a buffer below the device resolution and blitted up.
   *
   * Two reasons. Each facet carries a slightly different hue and the eye reads that as a mesh,
   * however gently the field is shaded, while the fringes on a real sheet are a fraction of a
   * millimetre apart -- far finer than the 0.26 cm cell here, so resampling below the field's own
   * resolution hides nothing the lattice was entitled to claim. And the sheet is the only thing in
   * the scene without an edge to land on: the wire, the annotations and the pop's rim stay at full
   * resolution. A blur travels with the blow-up, because bilinear alone leaves the tile boundaries
   * as a spiderweb -- which is all the contrast a near-uniform disc has left to show.
   */
  #soft = null;
  #softCtx = null;
  /** Whether this canvas honours a filter, which is what makes the blow-up read as a surface. */
  #softBlur = true;
  /**
   * How far below, and how blurred -- chosen from pictures, and the *pair* is what matters.
   *
   * Full scale with 1 px keeps every hard edge and shows a diamond quilt straight through the
   * colour. Half scale with the 8 px blur tried before is frosted glass. Half scale with 2 px is
   * where the quilt goes and the bands stay. The judgement that settled on full scale had moved
   * both knobs at once, which is why it took a grid to see that the quilt belonged to the scale.
   *
   * Cheaper as well, though only just: 30.5 ms per painted frame against 33.5 on the two rings and
   * 24.6 against 25.7 on the hoop, headless software rasterisation at 1280x800 on chromium 153.
   * Half the blit area buys nine percent because a frame is mostly the facet shade and sort pass,
   * not the blit -- the old comment here claimed the cost could not move at all, and both halves
   * of that claim were wrong.
   */
  #softScale = 0.5;
  #softBlurPx = 2;

  /** Area-weighted normals gathered at the vertices, so the surface is shaded smooth. */
  #vnorm = new Float64Array(0);
  /** Patch colour gathered at the vertices, so a facet can be filled with a ramp. */
  #vband = new Float64Array(0);
  /**
   * Key, sheen and body at each vertex, evaluated there rather than per facet.
   *
   * The sheen is a narrow lobe, and a lobe measured a facet at a time has its edge on mesh lines:
   * at forty pixels to a facet that is a hard-edged patch, not a highlight. Evaluating at the
   * vertex puts the edge in the interpolation, where it becomes a curve again.
   */
  #vpar = new Float64Array(0)
  #vw = new Float64Array(0);
  /** Liquid thickness gathered at the vertices, so a facet can be integrated over its area. */
  #vth = new Float64Array(0);
  #vthw = new Float64Array(0);
  /** Scratch for one sub-facet sample of the film's reflectance, in linear light. */
  #sampleBand = new Float64Array(3);
  /** Path difference -> linear sRGB, tabulated once per painter. See spectrum.js. */
  #table = buildTable();

  /** cosInc at each vertex, so a facet can average the angle the way it averages thickness. */
  #vcos = new Float64Array(0);

  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    /** Screen-space polylines of the wires from the last frame, for hit-testing drags. */
    this.wirePaths = [];
  }

  resize(cssW, cssH, dpr) {
    this.w = cssW;
    this.h = cssH;
    this.dpr = dpr;
    // Where the world's middle lands vertically. The page puts this on the band between the
    // wordmark and the rail; the default is where it used to be guessed from the viewport.
    this.focusY = cssH * 0.46;
    this.canvas.width = Math.max(1, Math.round(cssW * dpr));
    this.canvas.height = Math.max(1, Math.round(cssH * dpr));
  }

  /** @param fx.hint index of the wire the page wants marked as draggable, or null. */
  frame(scene, view, fx = {}) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const cam = this.#camera(view);
    this.#background(ctx, cam);
    this.#holeAt(scene);
    if (scene.film.alive || scene.pop !== null) {
      this.#filmSoft(scene, cam);
      if (this.#softBlur) {
        ctx.filter = `blur(${this.#softBlurPx}px)`;
        ctx.drawImage(this.#soft, 0, 0, this.w, this.h);
        ctx.filter = 'none';
      } else {
        ctx.drawImage(this.#soft, 0, 0, this.w, this.h);
      }
    }
    if (!scene.film.alive && scene.pop !== null) {
      this.#popFlash(ctx, scene, cam);
      this.#rim(ctx, scene, cam);
    }
    this.#wires(ctx, scene, cam, fx.hint ?? null);
    this.#vignette(ctx);
  }

  #camera(view) {
    const cp = Math.cos(view.pitch);
    const sp = Math.sin(view.pitch);
    const eye = [
      view.target[0] + view.dist * cp * Math.cos(view.yaw),
      view.target[1] + view.dist * cp * Math.sin(view.yaw),
      view.target[2] - view.dist * sp,
    ];
    const f = normalize([view.target[0] - eye[0], view.target[1] - eye[1], view.target[2] - eye[2]]);
    // `z` is up in this scene, so the right vector is the horizontal component of the view.
    let right = normalize([f[1], -f[0], 0]);
    if (!Number.isFinite(right[0]) || (right[0] === 0 && right[1] === 0)) right = [1, 0, 0];
    const up = [
      right[1] * f[2] - right[2] * f[1],
      right[2] * f[0] - right[0] * f[2],
      right[0] * f[1] - right[1] * f[0],
    ];
    // Pixels per world unit at unit distance: a phone sees the same apparatus, it simply has
    // fewer pixels for it, which is the only honest way to keep framing device-independent.
    const scale = this.h * 0.5 / Math.tan(view.fov * 0.5);
    return { eye, f, right, up, scale };
  }

  #project(cam, px, py, pz, out) {
    const vx = px - cam.eye[0];
    const vy = py - cam.eye[1];
    const vz = pz - cam.eye[2];
    const depth = vx * cam.f[0] + vy * cam.f[1] + vz * cam.f[2];
    const x = vx * cam.right[0] + vy * cam.right[1] + vz * cam.right[2];
    const y = vx * cam.up[0] + vy * cam.up[1] + vz * cam.up[2];
    const k = cam.scale / Math.max(depth, 1e-3);
    out[0] = this.w * 0.5 + x * k;
    out[1] = this.focusY - y * k;
    out[2] = depth;
    return out;
  }

  #background(ctx, cam) {
    const g = ctx.createLinearGradient(0, 0, 0, this.h);
    g.addColorStop(0, '#070a10');
    g.addColorStop(0.55, '#0a0f17');
    g.addColorStop(1, '#05070b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.w, this.h);
    const at = this.#project(cam, 0, 0, 0, this.#scratch);
    const r = Math.max(this.w, this.h) * 0.54;
    const glow = ctx.createRadialGradient(at[0], at[1], 0, at[0], at[1], r);
    glow.addColorStop(0, 'rgba(52,80,104,0.44)');
    glow.addColorStop(0.55, 'rgba(24,38,54,0.20)');
    glow.addColorStop(1, 'rgba(10,14,20,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  /**
   * What a patch of film `d` micrometres thick reflects, in linear sRGB.
   *
   * Tilt enters through the length of the path inside the film -- `2 n d cos(theta_inside)`,
   * with `theta_inside` from Snell's law -- and through nothing else here: the angle's effect
   * on fringe *strength* is not modelled, only its effect on the phase. See the note on
   * `reflectance` in spectrum.js for what that leaves out and why it is left out.
   */
  #tint(d, cosInc, out, o) {
    const sin2 = (1 - cosInc * cosInc) / (N_FILM * N_FILM);
    const cosT = Math.sqrt(Math.max(0, 1 - sin2));
    sample(this.#table, 2 * N_FILM * d * cosT, out, o);
  }

  /**
   * Draw the film in two passes: shade every triangle and gather what it found onto the
   * vertices, then walk the triangles far-to-near and fill them. The shade pass cannot draw,
   * because a film is one surface folded in front of itself and painting it in mesh order
   * would put the far side on top.
   */
  /** Ensure the soft buffer exists and is cleared, then paint the film into it. */
  #filmSoft(scene, cam) {
    const scale = this.dpr * this.#softScale;
    const w = Math.max(1, Math.ceil(this.w * scale));
    const h = Math.max(1, Math.ceil(this.h * scale));
    if (this.#soft === null) {
      this.#soft = document.createElement('canvas');
      this.#softCtx = this.#soft.getContext('2d');
      this.#softBlur = typeof this.#softCtx.filter === 'string';
    }
    if (this.#soft.width !== w || this.#soft.height !== h) {
      this.#soft.width = w;
      this.#soft.height = h;
    }
    const ctx = this.#softCtx;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    // Each facet is laid over what is behind it, which is what a sheet of soap does: it reflects
    // a fraction of the light that reaches it and lets the rest through, so what comes back from
    // several along one ray is 1 - (1-R1)(1-R2)..., a sum that saturates below white.
    //
    // `lighter` was here because a canvas multiplies the coverage of two adjacent triangles at
    // their shared edge instead of summing it, and the missing quarter is a dark hairline along
    // every edge of the mesh. Adding closes that for free -- and then three sheets where the film
    // turns to meet the wire landed on one pixel and clipped it to a white blob with the mesh's
    // teeth in it.
    //
    // The hairline is not closed by moving geometry either, which is what was tried here: growing
    // every facet by a fraction of a pixel makes neighbours overlap, and the strip they overlap
    // gets painted twice, so the whole lattice comes back as a bright grid -- the loudest thing
    // on the sheet at 1280x800 on chromium 153. It is closed by making the two facets agree: a
    // facet's colour is gathered onto its corners from the facets around it, so a half-pixel of
    // missing coverage along their shared edge has nothing to disagree about and no line to draw.
    ctx.globalCompositeOperation = 'source-over';
    // Each facet the rim is standing in trims itself, which is what lets this one pass do the whole
    // sheet: a facet that is half gone is painted with its own colour and clipped to the half the
    // rim has not taken. See `holeRegion` for why the trim cannot be done to the finished picture.
    this.#film(ctx, scene, cam, 0);
  }

  /**
   * Draw the film: gather the surface, shade every facet, then paint them back to front.
   *
   * The gather pass exists because a facet has two jobs that cannot be done in one sweep. Its
   * normal is a sample of a smooth field, so it has to be built from every facet that touches its
   * three vertices -- and reading those sums while still accumulating them made the shading depend
   * on mesh order, with a facet shaded from whichever neighbours happened to come earlier. So the
   * normals and the vertex thickness are finished here, and nothing is coloured until they are.
   *
   * A facet is then filled with a ramp rather than a flat colour. A band of interference is a
   * curve, and a triangle paints it as a staircase one step per facet: at forty pixels a side on
   * the shipped lattice that staircase was the most expensive thing in the picture, because there
   * is nothing else on a film for the eye to hold on to. The thickness field is smooth enough to
   * be locally linear over one facet, so a linear gradient along its screen-space gradient gets
   * the interpolation right where it matters and costs one object per triangle.
   */
  #film(ctx, scene, cam, offset) {
    const f = scene.film;
    const p = f.pos;
    const nT = f.triCount;
    const gone = this.#gone;
    const keep = this.#hole === null ? null : this.#hole.keep;
    if (this.#pts.length < f.n * 3) this.#pts = new Float64Array(f.n * 3);
    if (this.#depth.length < nT) {
      this.#depth = new Float64Array(nT);
      this.#order = new Int32Array(nT);
      this.#band = new Float64Array(nT * 3);
      this.#fw = new Float64Array(nT);
    }
    if (this.#vnorm.length < f.n * 3) this.#vnorm = new Float64Array(f.n * 3);
    if (this.#vband.length < f.n * 3) this.#vband = new Float64Array(f.n * 3);
    if (this.#vpar.length < f.n * 3) this.#vpar = new Float64Array(f.n * 3);
    if (this.#vw.length < f.n) this.#vw = new Float64Array(f.n);
    if (this.#vth.length < f.n) this.#vth = new Float64Array(f.n);
    if (this.#vcos.length < f.n) this.#vcos = new Float64Array(f.n);
    if (this.#vthw.length < f.n) this.#vthw = new Float64Array(f.n);
    this.#vnorm.fill(0, 0, f.n * 3);
    this.#vband.fill(0, 0, f.n * 3);
    this.#vpar.fill(0, 0, f.n * 3);
    this.#vw.fill(0, 0, f.n);
    this.#vth.fill(0, 0, f.n);
    this.#vthw.fill(0, 0, f.n);
    const pts = this.#pts;
    const s = this.#scratch;
    this.#lastTris = f.tris;
    this.#lastTriN = nT;
    this.#lastGone = gone;
    for (let i = 0; i < f.n; i += 1) {
      this.#project(cam, p[3 * i], p[3 * i + 1], p[3 * i + 2], s);
      pts[3 * i] = s[0];
      pts[3 * i + 1] = s[1];
      pts[3 * i + 2] = s[2];
    }

    // Gather the normals. The cross product is left unnormalised because its length is twice the
    // facet's area, which is the weight a vertex normal should give that facet -- and the same
    // weight averages its colour, so a vertex sitting on three tiny facets is not told it is thick.
    // `nP` is how many facets are still there, which is not `nT` while a hole is open. The
    // buffers are sized and reused across frames and across presets, so the count that the sort
    // and the paint loop use has to come from this pass rather than from either array -- the
    // stale-tail bug at `order.subarray` below is exactly what happens when it does not.
    let nP = 0;
    for (let t = 0; t < nT; t += 1) {
      if (gone !== null && gone[t] === 1) continue;
      const a = f.tris[3 * t] * 3;
      const b = f.tris[3 * t + 1] * 3;
      const c = f.tris[3 * t + 2] * 3;
      this.#depth[nP] = (pts[a + 2] + pts[b + 2] + pts[c + 2]) / 3;
      this.#order[nP] = t;
      nP += 1;
      const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
      const ny = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2]);
      const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
      const w = Math.hypot(nx, ny, nz);
      this.#fw[t] = w;
      const th = f.thickness[t];
      for (const i of [a, b, c]) {
        this.#vnorm[i] += nx;
        this.#vnorm[i + 1] += ny;
        this.#vnorm[i + 2] += nz;
        this.#vth[i / 3] += th * w;
        this.#vthw[i / 3] += w;
      }
    }

    // A vertex's thickness is the area-weighted mean of the facets touching it, finished before
    // any facet reads it back: the field is stored per facet, and integrating across a facet
    // needs it at the corners for the interpolation to be the smooth thing it already is.
    for (let i = 0; i < f.n; i += 1) {
      const w = this.#vthw[i];
      this.#vth[i] = w > 0 ? this.#vth[i] / w : 0;
    }

    // Light the sheet once per vertex, from the normal gathered there.
    //
    // A lobe is only as smooth as the points it is evaluated at. Measured per facet, the sheen's
    // edge falls along mesh lines and nothing done afterwards can un-step it; per vertex, the edge
    // lands wherever the fill interpolates it, which is a curve. What does have its boundary on
    // the triangulation is a facet painted twice, which is what the sort at the bottom of this
    // function went wrong about.
    for (let i = 0; i < f.n; i += 1) {
      const o = i * 3;
      let nx = this.#vnorm[o];
      let ny = this.#vnorm[o + 1];
      let nz = this.#vnorm[o + 2];
      let ex = cam.eye[0] - p[o];
      let ey = cam.eye[1] - p[o + 1];
      let ez = cam.eye[2] - p[o + 2];
      const em = Math.hypot(ex, ey, ez) || 1;
      ex /= em;
      ey /= em;
      ez /= em;
      const sm = Math.hypot(nx, ny, nz);
      if (sm === 0) {
        // No live facet touches this vertex. Face the viewer and add nothing: it is drawn only
        // as a corner of a facet that does have a surface, and a made-up normal there would
        // show up as a highlight nobody can explain.
        this.#vpar[o] = 0.30 + 0.90 * Math.abs(ex * KEY[0] + ey * KEY[1] + ez * KEY[2]);
        this.#vpar[o + 1] = 1;
        this.#vpar[o + 2] = 0.02;
        this.#vcos[i] = 1;
        continue;
      }
      nx /= sm;
      ny /= sm;
      nz /= sm;
      // A film has no back, so whichever way the surface happens to face, it faces you.
      if (nx * ex + ny * ey + nz * ez < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const cosInc = Math.max(0, nx * ex + ny * ey + nz * ez);
      const lit = 0.30 + 0.90 * Math.abs(nx * KEY[0] + ny * KEY[1] + nz * KEY[2]);
      // What a sheet reflects before any interference is counted: a bare dielectric returns a few
      // per cent, rising towards a mirror at a grazing angle. Small on purpose -- a film you can
      // see through is not a mirror -- and the reason it stays at 0.09 is the picture rather than
      // the arithmetic. It is worth saying so plainly because this term was blamed for
      // the bright band along the bottom of a hoop: taking the coefficient from 0.09 to 0.04 moves
      // no channel of that frame by more than 4 of 255, and the band was the double paint the sort
      // below explains.
      const body = 0.02 + 0.09 * (1 - cosInc);
      const hx = KEY[0] + ex;
      const hy = KEY[1] + ey;
      const hz = KEY[2] + ez;
      const hm = Math.hypot(hx, hy, hz) || 1;
      // A wide, soft sheen rather than a mirror glint: a facet is a tenth of the film's height,
      // and a lobe that narrow paints one facet at a time, which reads as a white hole in it.
      const lift = 1 + 0.45 * Math.max(0, (nx * hx + ny * hy + nz * hz) / hm) ** 8;
      this.#vpar[o] = lit;
      this.#vpar[o + 1] = lift;
      this.#vpar[o + 2] = body;
      this.#vcos[i] = cosInc;
    }

    // Reflect every facet, before any of it is averaged: the angle is part of what the patch
    // returns, so the average has to come after it.
    for (let t = 0; t < nT; t += 1) {
      const a = f.tris[3 * t] * 3;
      const b = f.tris[3 * t + 1] * 3;
      const c = f.tris[3 * t + 2] * 3;
      const cosInc = (this.#vcos[a / 3] + this.#vcos[b / 3] + this.#vcos[c / 3]) / 3;
      // What this facet reflects is the integral of the film's response over its own area, with
      // thickness interpolated linearly between the corners. Averaging the *light*, not the
      // thickness, is the point: the fringes that fit inside a facet have to wash out the way
      // they wash out on a real film, and averaging thickness first would erase them instead.
      // Both the samples and the average are in linear light, which is what makes that average
      // the same operation a sensor performs over one photosite.
      const ta = this.#vth[a / 3];
      const tb = this.#vth[b / 3];
      const tc = this.#vth[c / 3];
      const o = t * 3;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let k = 0; k < FRINGE_SAMPLES.length; k += 1) {
        const w = FRINGE_SAMPLES[k];
        this.#tint(w[0] * ta + w[1] * tb + w[2] * tc, cosInc, this.#sampleBand, 0);
        sr += this.#sampleBand[0];
        sg += this.#sampleBand[1];
        sb += this.#sampleBand[2];
      }
      const inv = 1 / FRINGE_SAMPLES.length;
      this.#band[o] = sr * inv;
      this.#band[o + 1] = sg * inv;
      this.#band[o + 2] = sb * inv;
    }

    // What a facet returns is already the sum of what its parts return: the loop above evaluated
    // the bands at sixteen points inside it and added them -- light, incoherently, because that is
    // what broadens a fringe instead of stepping on it. Nothing is averaged across *neighbours*
    // after that. That blur was standing in for the integration, and paying for it took the band
    // structure with it: where both were on, the sheet was smooth and the hues were mud.
    const band = this.#band;
    for (let t = 0; t < nT; t += 1) {
      const a = f.tris[3 * t];
      const b = f.tris[3 * t + 1];
      const c = f.tris[3 * t + 2];
      const w = this.#fw[t];
      const o = t * 3;
      for (let k = 0; k < 3; k += 1) {
        const v = band[o + k] * w;
        this.#vband[a * 3 + k] += v;
        this.#vband[b * 3 + k] += v;
        this.#vband[c * 3 + k] += v;
      }
      this.#vw[a] += w;
      this.#vw[b] += w;
      this.#vw[c] += w;
    }

    const depth = this.#depth;
    // The live prefix of the order buffer, not the buffer. Both arrays are kept when a wand
    // changes, and a hoop has fewer facets than the pulled pair it replaces, so the tail still
    // holds the previous permutation: sorting and walking it drew some facets a second time, and
    // a sheet painted twice over itself is twice as opaque -- 180 of them at the twin-to-hoop
    // switch, which is what pooled bright mint with the mesh's teeth along its edge along the
    // bottom of every hoop. `t >= nT` did not catch that: a stale slot holds a facet index of the
    // *old* count, and most of those are perfectly legal indices now.
    const order = this.#order.subarray(0, nP);
    order.sort((x, y) => depth[y] - depth[x]);
    const fx = this.#fillXY;
    const fl = this.#fillLin;
    for (let k = 0; k < nP; k += 1) {
      const t = order[k];
      const a = f.tris[3 * t];
      const b = f.tris[3 * t + 1];
      const c = f.tris[3 * t + 2];
      fx[0] = pts[a * 3];
      fx[1] = pts[a * 3 + 1];
      fx[2] = pts[b * 3];
      fx[3] = pts[b * 3 + 1];
      fx[4] = pts[c * 3];
      fx[5] = pts[c * 3 + 1];
      this.#vertex(a, offset, fl, 0);
      this.#vertex(b, offset, fl, 4);
      this.#vertex(c, offset, fl, 8);
      // The rim is standing in this one, so it is drawn as far as the rim and no further. The clip
      // goes here rather than over the finished sheet because the film is one surface folded in
      // front of itself: erase the composite and the far side's rim takes a bite out of the near
      // side wherever the two share a pixel, in straight lattice lines instead of the film's curve.
      const cut = keep === null ? undefined : keep.get(t);
      if (cut !== undefined) {
        ctx.save();
        ctx.beginPath();
        this.#project(cam, cut[0], cut[1], cut[2], s);
        ctx.moveTo(s[0], s[1]);
        for (let q = 3; q < cut.length; q += 3) {
          this.#project(cam, cut[q], cut[q + 1], cut[q + 2], s);
          ctx.lineTo(s[0], s[1]);
        }
        ctx.closePath();
        ctx.clip();
      }
      if (FILL_SUBDIV === 0) {
        this.#facet(ctx, fx, fl, 0, 1, 2);
        if (cut !== undefined) ctx.restore();
        continue;
      }
      // One round of midpoint subdivision, in linear light. A facet is forty pixels across on
      // the shipped lattice and a gradient can only carry two of its three corners, so the
      // third corner is what the lattice shows as: a crease along every shared edge, at forty
      // pixel spacing, which is far too coarse for a blur to hide. Halving the facet halves the
      // crease error and halves the spacing, and midpoints of a linear field are exact, so the
      // surface itself is untouched -- nothing here redraws the film any differently in shape.
      fx[6] = (fx[0] + fx[2]) / 2;
      fx[7] = (fx[1] + fx[3]) / 2;
      fx[8] = (fx[2] + fx[4]) / 2;
      fx[9] = (fx[3] + fx[5]) / 2;
      fx[10] = (fx[4] + fx[0]) / 2;
      fx[11] = (fx[5] + fx[1]) / 2;
      for (const [m, i, j] of MIDPOINTS) {
        for (let q = 0; q < 4; q += 1) fl[m * 4 + q] = (fl[i * 4 + q] + fl[j * 4 + q]) / 2;
      }
      this.#facet(ctx, fx, fl, 0, 3, 5);
      this.#facet(ctx, fx, fl, 3, 1, 4);
      this.#facet(ctx, fx, fl, 5, 4, 2);
      this.#facet(ctx, fx, fl, 3, 4, 5);
      if (cut !== undefined) ctx.restore();
    }
  }

  /**
   * What one vertex of the sheet returns: its gathered band lit by its gathered key, sheen and
   * body, in **linear** light, with the opacity that luminance earns.
   *
   * Linear, and encoded only when a facet is about to be filled, because midpoints average
   * these values: light adds, code values do not. `lit` runs from 0.3 to 1.2 over the sheet, so
   * multiplying a code value instead of an intensity presses the film's shading flat.
   *
   * Everything here is gathered at the vertex rather than owned by a facet, so two facets that
   * share a corner agree about it and the lattice has no step left to show. The opacity comes
   * from luminance -- what the eye adds up -- rather than from the brightest channel: keying it
   * to brightness drew the mesh, because where the film is a near-uniform thickness the colour
   * barely differs from facet to facet and the only thing left for the eye to find was the
   * opacity step across each shared edge. Luminance is smooth in thickness, and it says the
   * physical thing: a film approaching the black-film limit returns almost nothing, so it stops
   * being seen.
   */
  #vertex(vi, offset, out, o) {
    const w = this.#vw[vi] || 1;
    const lit = this.#vpar[vi * 3];
    const lift = this.#vpar[vi * 3 + 1];
    const body = this.#vpar[vi * 3 + 2];
    const r = (this.#vband[vi * 3] / w) * lit * lift + body * 0.66;
    const g = (this.#vband[vi * 3 + 1] / w) * lit * lift + body * 0.84;
    const b = (this.#vband[vi * 3 + 2] / w) * lit * lift + body;
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    // Saturating, not clamped. A clamp has a threshold, and a threshold across a field that
    // varies a little facet to facet is a visible edge -- a straight line with the lattice printed
    // along its boundary. This has the same slope at zero and the same ceiling as the clamp it
    // replaced, and no boundary anywhere to be seen.
    out[o + 3] = FILM_GAIN * (1 - Math.exp(-(1.65 * (0.2126 * r + 0.7152 * g + 0.0722 * b) + offset)));
  }

  #css(c, o) {
    return `rgba(${(c[o] * 255) | 0},${(c[o + 1] * 255) | 0},${(c[o + 2] * 255) | 0},${c[o + 3].toFixed(3)})`;
  }

  /** One corner's linear colour, transferred to code values: `fl` slot in, shade-buffer offset out. */
  #encode(fl, slot, sh, o) {
    sh[o] = encode(Math.max(0, Math.min(1, fl[slot * 4])));
    sh[o + 1] = encode(Math.max(0, Math.min(1, fl[slot * 4 + 1])));
    sh[o + 2] = encode(Math.max(0, Math.min(1, fl[slot * 4 + 2])));
    sh[o + 3] = fl[slot * 4 + 3];
  }

  /**
   * Fill one facet between slots `i`, `j`, `m` of the per-facet scratch: encode the three
   * corners, then run a ramp between the two that disagree most.
   *
   * A linear gradient runs between two points, so one of the three corners is always left out
   * of the ramp; subdivision is what keeps what it leaves out small. Where all three agree --
   * on a channel including alpha, since a flat fill that varies in opacity is itself a facet
   * edge -- any corner is the facet's colour, and the corner chosen is one the neighbours agree
   * with too.
   *
   * Exact, not grown: filling each facet a fraction of a pixel proud closes the antialias
   * hairline between neighbours by painting that edge twice, which on a translucent sheet draws
   * the lattice brighter than it fills it.
   */
  #facet(ctx, fx, fl, i, j, m) {
    const sh = this.#shadeOut;
    this.#encode(fl, i, sh, 0);
    this.#encode(fl, j, sh, 4);
    this.#encode(fl, m, sh, 8);
    // How far each corner is from the next, in code values, alpha included: the flat fill is
    // only invisible if the opacity agrees too.
    const da = Math.max(Math.abs(sh[0] - sh[4]), Math.abs(sh[1] - sh[5]), Math.abs(sh[2] - sh[6]),
      Math.abs(sh[3] - sh[7]));
    const db = Math.max(Math.abs(sh[4] - sh[8]), Math.abs(sh[5] - sh[9]), Math.abs(sh[6] - sh[10]),
      Math.abs(sh[7] - sh[11]));
    const dc = Math.max(Math.abs(sh[8] - sh[0]), Math.abs(sh[9] - sh[1]), Math.abs(sh[10] - sh[2]),
      Math.abs(sh[11] - sh[3]));
    let worst = da;
    let i0 = i;
    let i1 = j;
    let o0 = 0;
    let o1 = 4;
    if (db > worst) { worst = db; i0 = j; i1 = m; o0 = 4; o1 = 8; }
    if (dc > worst) { worst = dc; i0 = m; i1 = i; o0 = 8; o1 = 0; }
    // Where the corners agree, their mean -- in linear light, because that is what a patch of
    // three-corner agreement reflects. Taking one corner instead would make the fill depend on
    // which of three indices the facet happens to be, and the lattice alternates: that is what
    // printed a crown of spikes along the bottom of a hoop.
    const lm = 12;
    for (let q = 0; q < 4; q += 1) {
      const mean = (fl[i * 4 + q] + fl[j * 4 + q] + fl[m * 4 + q]) / 3;
      sh[lm + q] = q === 3 ? mean : encode(Math.max(0, Math.min(1, mean)));
    }
    let style = this.#css(sh, lm);
    if (worst > 1 / 96) {
      const grad = ctx.createLinearGradient(fx[i0 * 2], fx[i0 * 2 + 1], fx[i1 * 2], fx[i1 * 2 + 1]);
      grad.addColorStop(0, this.#css(sh, o0));
      grad.addColorStop(1, this.#css(sh, o1));
      style = grad;
    }
    ctx.beginPath();
    ctx.moveTo(fx[i * 2], fx[i * 2 + 1]);
    ctx.lineTo(fx[j * 2], fx[j * 2 + 1]);
    ctx.lineTo(fx[m * 2], fx[m * 2 + 1]);
    ctx.closePath();
    ctx.fillStyle = style;
    ctx.fill();
  }

  /**
   * Where the rim is this frame: which facets it has cleared, the outlines it has trimmed, the chords.
   *
   * Null while the film is intact, which is every frame but the second or so of a burst.
   */
  #holeAt(scene) {
    const pop = scene.pop;
    if (pop === null) {
      this.#hole = null;
      this.#gone = null;
      return;
    }
    this.#hole = holeRegion(scene.film, pop.vertexArrival, pop.t);
    this.#gone = this.#hole.gone;
  }

  /**
   * The free rim: the liquid the sheet has retracted into, drawn along the level set.
   *
   * Full resolution, not the soft sheet, for the same reason the wire is: it is a line rather
   * than a surface, and at a few tens of micrometres across there is nothing for a blur to keep.
   * Two strokes -- a wide cold glow and a hairline core -- because the rim is the brightest thing
   * in a bursting film and a single translucent line reads as a scratch.
   */
  #rim(ctx, scene, cam) {
    const hole = this.#hole;
    if (hole === null || hole.rim.length === 0) return;
    const s = this.#scratch;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [width, style] of RIM_STROKES) {
      ctx.beginPath();
      for (let k = 0; k < hole.rim.length; k += 6) {
        this.#project(cam, hole.rim[k], hole.rim[k + 1], hole.rim[k + 2], s);
        ctx.moveTo(s[0], s[1]);
        this.#project(cam, hole.rim[k + 3], hole.rim[k + 4], hole.rim[k + 5], s);
        ctx.lineTo(s[0], s[1]);
      }
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      ctx.stroke();
    }
    ctx.restore();
  }

  #popFlash(ctx, scene, cam) {
    if (scene.pop.t < 0.5) {
      const s = this.#project(cam, scene.pop.at[0], scene.pop.at[1], scene.pop.at[2], this.#scratch);
      const life = scene.pop.t / 0.5;
      const rr = 6 + Math.min(this.w, this.h) * 0.22 * life;
      const ring = ctx.createRadialGradient(s[0], s[1], Math.max(0, rr - 7), s[0], s[1], rr + 7);
      ring.addColorStop(0, 'rgba(150,210,235,0)');
      ring.addColorStop(0.6, `rgba(198,240,255,${(0.34 * (1 - life)).toFixed(3)})`);
      ring.addColorStop(1, 'rgba(150,210,235,0)');
      ctx.fillStyle = ring;
      ctx.fillRect(s[0] - rr - 8, s[1] - rr - 8, rr * 2 + 16, rr * 2 + 16);
    }
  }

  #wires(ctx, scene, cam, hint) {
    this.wirePaths = [];
    const samples = 96;
    const out = [0, 0, 0];
    for (const wire of scene.rig.wires) {
      if (wire.pointAt === undefined) continue;
      const path = [];
      let sum = 0;
      for (let i = 0; i <= samples; i += 1) {
        wire.pointAt((i / samples) * Math.PI * 2, out);
        this.#project(cam, out[0], out[1], out[2], out);
        path.push(out[0], out[1], out[2]);
        sum += out[2];
      }
      this.wirePaths.push(path);
      const lw = Math.max(1.5, this.h * 0.0105 * (15 / Math.max(sum / (samples + 1), 5)));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Liquid collects along the wire: a Plateau border is a fat channel of soap running
      // round the frame, so the wire is drawn wet rather than as a hairline.
      ctx.strokeStyle = 'rgba(188,210,230,0.15)';
      ctx.lineWidth = lw * 3.2;
      this.#stroke(ctx, path);
      ctx.strokeStyle = 'rgba(222,230,238,0.90)';
      ctx.lineWidth = lw;
      this.#stroke(ctx, path);
      ctx.strokeStyle = 'rgba(255,251,242,0.62)';
      ctx.lineWidth = Math.max(0.7, lw * 0.32);
      this.#stroke(ctx, path);
      if (hint === this.wirePaths.length - 1) this.#pullMark(ctx, path, lw, scene.time);
    }
  }

  /**
   * The ring you are meant to drag, marked. A glyph plus the word, because an affordance
   * that has to be discovered by experiment is not an affordance -- and because it is text,
   * it explains in the same breath as it points.
   */
  #pullMark(ctx, path, lw, time) {
    let right = path[0];
    let ry = path[1];
    for (let i = 0; i < path.length; i += 3) {
      if (path[i] > right) {
        right = path[i];
        ry = path[1 + i];
      }
    }
    const a = 0.55 + 0.25 * Math.sin(time * 3.4);
    ctx.strokeStyle = `rgba(180,235,250,${a.toFixed(3)})`;
    ctx.lineWidth = Math.max(1.4, lw * 0.7);
    ctx.font = '600 13px "DejaVu Sans", sans-serif';
    ctx.textBaseline = 'middle';
    // A portrait phone spans the ring nearly edge to edge, so the word outside the widest point
    // came out cut and left two chevrons with nothing to say. When it will not fit, the mark goes
    // inside that point instead, with the text hanging back from the chevrons.
    const offset = lw * 3.4;
    const width = ctx.measureText('pull').width;
    const outside = right + offset + 11 + width <= this.w - 8;
    const x = right + (outside ? offset : -offset);
    for (const dy of [-9, 9]) {
      ctx.beginPath();
      ctx.moveTo(x - 5, ry + dy * 0.45);
      ctx.lineTo(x, ry + dy);
      ctx.lineTo(x + 5, ry + dy * 0.45);
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(206,242,252,${(a + 0.2).toFixed(3)})`;
    ctx.textAlign = outside ? 'left' : 'right';
    ctx.fillText('pull', x + (outside ? 11 : -11), ry);
  }

  #stroke(ctx, path) {
    ctx.beginPath();
    ctx.moveTo(path[0], path[1]);
    for (let i = 3; i < path.length; i += 3) ctx.lineTo(path[i], path[i + 1]);
    ctx.stroke();
  }

  #vignette(ctx) {
    const g = ctx.createRadialGradient(this.w * 0.5, this.h * 0.44, Math.min(this.w, this.h) * 0.34,
      this.w * 0.5, this.h * 0.44, Math.max(this.w, this.h) * 0.8);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(2,4,7,0.74)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  #shadeOut = new Float64Array(16);
  /** One facet's fill: six screen points and six linear colours, three corners and three
   *  midpoints, in the slot order `MIDPOINTS` writes. */
  #fillXY = new Float64Array(12);
  #fillLin = new Float64Array(24);
  #gone = null;
  #lastGone = null;
  #hole = null;
  #lastTris = null;
  #lastTriN = 0;

  /**
   * The box the apparatus occupies on screen, wires and film together.
   *
   * Framing is a claim about pixels, so it is measured through the projection the frame itself
   * uses instead of guessed from a radius. Every estimate tried here has been wrong in a way the
   * eye notices: first a film two fifths of the frame with the lower half empty, then a ring cut
   * off at the top, because a hoop close to the eye is not the size the orthographic picture of
   * it says it is.
   */
  /**
   * Where a point of the scene lands on screen, in CSS pixels from the canvas corner.
   *
   * The page's own hit test is asked in viewport coordinates and the canvas is `position: fixed`
   * over the whole viewport, so this answers in the same numbers a pointer event carries. It is
   * also what lets a check ask where the pop happened instead of guessing at the middle.
   */
  project(view, at) {
    const cam = this.#camera(view);
    const out = [0, 0, 0];
    this.#project(cam, at[0], at[1], at[2], out);
    return [out[0], out[1]];
  }

  screenBox(view, scene) {
    const cam = this.#camera(view);
    const out = [0, 0, 0];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const take = () => {
      if (out[0] < minX) minX = out[0];
      if (out[0] > maxX) maxX = out[0];
      if (out[1] < minY) minY = out[1];
      if (out[1] > maxY) maxY = out[1];
    };
    for (const wire of scene.rig.wires) {
      for (let i = 0; i <= 64; i += 1) {
        wire.pointAt(i / 64, out);
        this.#project(cam, out[0], out[1], out[2], out);
        take();
      }
    }
    if (scene.film.alive) {
      const p = scene.film.pos;
      for (let i = 0; i < scene.film.n; i += 1) {
        this.#project(cam, p[3 * i], p[3 * i + 1], p[3 * i + 2], out);
        take();
      }
    }
    return { minX, maxX, minY, maxY };
  }

  /**
   * Was this screen point on the film in the frame just drawn? The page asks when a tap
   * lands, and the honest answer comes from the triangles that were painted rather than
   * from a bounding box around the apparatus -- a box would answer "yes" in the air beside
   * a saddle film.
   */
  hitFilm(x, y) {
    const tris = this.#lastTris;
    if (tris === null) return false;
    const pts = this.#pts;
    const gone = this.#lastGone;
    for (let t = 0; t < this.#lastTriN; t += 1) {
      if (gone !== null && gone[t] === 1) continue;
      const a = tris[3 * t] * 3;
      const b = tris[3 * t + 1] * 3;
      const c = tris[3 * t + 2] * 3;
      const ax = pts[a];
      const ay = pts[a + 1];
      const bx = pts[b];
      const by = pts[b + 1];
      const cx = pts[c];
      const cy = pts[c + 1];
      const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
      const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
      const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
      const neg = d1 < 0 || d2 < 0 || d3 < 0;
      const pos = d1 > 0 || d2 > 0 || d3 > 0;
      if (!(neg && pos)) return true;
    }
    return false;
  }
}
