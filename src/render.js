/**
 * Painting a soap film with a 2D canvas.
 *
 * A film has no colour of its own. Light reflecting off its far surface has travelled twice
 * through the film, and the two reflections add or cancel wavelength by wavelength -- so the
 * colour *is* a measurement of the thickness, and tilting the film changes the path and
 * therefore the colour. That is computed here at three wavelengths rather than faked with a
 * gradient, which is why bands sit where the film has drained and why they slide as you
 * orbit. The hues are indicative, not colour-managed: three bands, composited in sRGB.
 *
 * Everything else is depth discipline: sort back to front, flip normals towards the eye
 * because a film has no back, and let a film that has thinned below the black-film limit go
 * nearly transparent, because that is what it does to your eye.
 */

/** Refractive index of soapy water, which is what sets the optical path. */
const N_FILM = 1.33;
/** Micrometres: one band each for red, green and blue. */
const LAMBDA = [0.65, 0.545, 0.46];
/**
 * Micrometres of path difference over which white light still interferes with itself.
 *
 * White light is not coherent for long, and that is a fact you can see: the fringes on a
 * film stop being visible after a handful of orders, which is why a film a few microns
 * thick is colourless and the liquid gathered at the bottom of a wand looks like poured
 * silver rather than like a oil slick. Drop this term and a 20 um pool sits on its 90th
 * fringe, where three sampled wavelengths pick hues about as meaningfully as noise.
 */
const COHERENCE = 3.5;
/** Key light, unit vector in scene space: high, to the left, slightly towards the viewer. */
const KEY = normalize([-0.42, -0.62, 0.66]);
/** Screen-space expansion of each triangle, in CSS px, to close the seams between them. */
const SEAM = 0.45;

function normalize(v) {
  const m = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / m, v[1] / m, v[2] / m];
}

export class Painter {
  /** Screen-space vertices of the film, three floats per vertex. */
  #pts = new Float64Array(0);
  /** Per-triangle depth and colour, and the draw order derived from them. */
  #depth = new Float64Array(0);
  #rgba = new Float64Array(0);
  #order = new Int32Array(0);
  #scratch = [0, 0, 0];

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
    this.canvas.width = Math.max(1, Math.round(cssW * dpr));
    this.canvas.height = Math.max(1, Math.round(cssH * dpr));
  }

  /** @param fx.hint index of the wire the page wants marked as draggable, or null. */
  frame(scene, view, fx = {}) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const cam = this.#camera(view);
    this.#background(ctx, cam);
    if (scene.film.alive) this.#film(ctx, scene, cam, 0);
    else if (scene.pop !== null) this.#retracting(ctx, scene, cam);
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
    out[1] = this.h * 0.46 - y * k;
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

  /** Interference reflectance at the three bands. `d` is film thickness in micrometres. */
  #tint(d, cosInc, out, o) {
    const sin2 = (1 - cosInc * cosInc) / (N_FILM * N_FILM);
    const cosT = Math.sqrt(Math.max(0, 1 - sin2));
    const opd = 2 * N_FILM * d * cosT;
    const fringe = Math.exp(-((opd / COHERENCE) ** 2));
    for (let k = 0; k < 3; k += 1) {
      // 0.5 * (1 - cos) is the sin^2 of the same fringe, written so that the envelope can
      // fade a fringe out towards the neutral incoherent level instead of towards black:
      // a film with no coherence left still reflects, it just reflects every wavelength
      // the same. At zero path difference this is still exactly black.
      out[o + k] = 0.5 * (1 - fringe * Math.cos((2 * Math.PI * opd) / LAMBDA[k]));
    }
  }

  /**
   * Draw the film. Two passes: shade every triangle into `#rgba` with its depth, then walk
   * them far-to-near. The shade pass cannot draw, because a film is one surface folded in
   * front of itself and painting it in mesh order would put the far side on top.
   */
  #film(ctx, scene, cam, offset) {
    const f = scene.film;
    const p = f.pos;
    if (this.#pts.length < f.n * 3) this.#pts = new Float64Array(f.n * 3);
    if (this.#depth.length < f.triCount) {
      this.#depth = new Float64Array(f.triCount);
      this.#rgba = new Float64Array(f.triCount * 4);
      this.#order = new Int32Array(f.triCount);
    }
    const pts = this.#pts;
    const s = this.#scratch;
    this.#lastTris = f.tris;
    this.#lastTriN = f.triCount;
    for (let i = 0; i < f.n; i += 1) {
      this.#project(cam, p[3 * i], p[3 * i + 1], p[3 * i + 2], s);
      pts[3 * i] = s[0];
      pts[3 * i + 1] = s[1];
      pts[3 * i + 2] = s[2];
    }
    const tint = this.#tintScratch ?? (this.#tintScratch = new Float64Array(3));
    for (let t = 0; t < f.triCount; t += 1) {
      const a = f.tris[3 * t] * 3;
      const b = f.tris[3 * t + 1] * 3;
      const c = f.tris[3 * t + 2] * 3;
      this.#depth[t] = (pts[a + 2] + pts[b + 2] + pts[c + 2]) / 3;
      this.#order[t] = t;
      const ux = p[b] - p[a];
      const uy = p[b + 1] - p[a + 1];
      const uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a];
      const vy = p[c + 1] - p[a + 1];
      const vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nm = Math.hypot(nx, ny, nz) || 1;
      nx /= nm;
      ny /= nm;
      nz /= nm;
      const mx = (p[a] + p[b] + p[c]) / 3;
      const my = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
      const mz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
      let ex = cam.eye[0] - mx;
      let ey = cam.eye[1] - my;
      let ez = cam.eye[2] - mz;
      const em = Math.hypot(ex, ey, ez) || 1;
      ex /= em;
      ey /= em;
      ez /= em;
      if (nx * ex + ny * ey + nz * ez < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const cosInc = Math.max(0, nx * ex + ny * ey + nz * ez);
      this.#tint(f.thickness[t], cosInc, tint, 0);
      const lit = 0.30 + 0.90 * Math.abs(nx * KEY[0] + ny * KEY[1] + nz * KEY[2]);
      // Grazing light is what makes a film glow along its edge: a bare dielectric returns far
      // more at a shallow angle, and this is that Fresnel rise in a single term.
      const graze = 1 - cosInc;
      const hx = KEY[0] + ex;
      const hy = KEY[1] + ey;
      const hz = KEY[2] + ez;
      const hm = Math.hypot(hx, hy, hz) || 1;
      const spec = Math.max(0, (nx * hx + ny * hy + nz * hz) / hm) ** 48;
      const body = 0.05 + 0.17 * graze;
      const r = Math.min(1, tint[0] * 1.06 * lit + body * 0.66 + spec * 0.92);
      const g = Math.min(1, tint[1] * 1.02 * lit + body * 0.84 + spec * 0.98);
      const bl = Math.min(1, tint[2] * 1.12 * lit + body + spec);
      const alpha = Math.min(0.95, 0.11 + 2.3 * Math.max(r, g, bl) + offset);
      const o = t * 4;
      this.#rgba[o] = r;
      this.#rgba[o + 1] = g;
      this.#rgba[o + 2] = bl;
      this.#rgba[o + 3] = alpha;
    }
    const depth = this.#depth;
    const order = this.#order;
    order.sort((x, y) => depth[y] - depth[x]);
    for (let k = 0; k < order.length; k += 1) {
      const t = order[k];
      if (t >= f.triCount) continue;
      const a = f.tris[3 * t] * 3;
      const b = f.tris[3 * t + 1] * 3;
      const c = f.tris[3 * t + 2] * 3;
      const o = t * 4;
      this.#tri(ctx, pts, a, b, c, this.#rgba[o], this.#rgba[o + 1], this.#rgba[o + 2], this.#rgba[o + 3]);
    }
  }

  #tri(ctx, pts, a, b, c, r, g, bl, alpha) {
    const ax = pts[a];
    const ay = pts[a + 1];
    const bx = pts[b];
    const by = pts[b + 1];
    const cx = pts[c];
    const cy = pts[c + 1];
    const gx = (ax + bx + cx) / 3;
    const gy = (ay + by + cy) / 3;
    ctx.beginPath();
    ctx.moveTo(...this.#outward(ax, ay, gx, gy));
    ctx.lineTo(...this.#outward(bx, by, gx, gy));
    ctx.lineTo(...this.#outward(cx, cy, gx, gy));
    ctx.closePath();
    ctx.fillStyle = `rgba(${(r * 255) | 0},${(g * 255) | 0},${(bl * 255) | 0},${alpha.toFixed(3)})`;
    ctx.fill();
  }

  /** Push a corner away from its triangle's centre so adjacent fills overlap slightly. */
  #outward(x, y, gx, gy) {
    const dx = x - gx;
    const dy = y - gy;
    const m = Math.hypot(dx, dy);
    if (m < 1e-6) return [x, y];
    const k = SEAM / m;
    return [x + dx * k, y + dy * k];
  }

  #retracting(ctx, scene, cam) {
    const f = scene.film;
    const near = f.retractTargets();
    const p = f.pos;
    // A film empties itself at the Taylor-Culick speed, about eight metres a second for a
    // micrometre sheet: a 3 cm film is gone in roughly four milliseconds. The page plays
    // that back a hundred times slower and says so on screen, rather than inventing a
    // gentler way for it to die.
    const k = Math.min(1, (scene.pop.t / 0.4) ** 0.7);
    const draw = this.#retractPos ?? (this.#retractPos = new Float64Array(f.n * 3));
    for (let i = 0; i < f.n; i += 1) {
      const j = near[i] >= 0 ? near[i] : i;
      draw[3 * i] = p[3 * i] + (p[3 * j] - p[3 * i]) * k;
      draw[3 * i + 1] = p[3 * i + 1] + (p[3 * j + 1] - p[3 * i + 1]) * k;
      draw[3 * i + 2] = p[3 * i + 2] + (p[3 * j + 2] - p[3 * i + 2]) * k;
    }
    const saved = f.pos;
    f.pos = draw;
    this.#film(ctx, scene, cam, 0.10 * (1 - k));
    f.pos = saved;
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
    const x = right + lw * 3.4;
    for (const dy of [-9, 9]) {
      ctx.beginPath();
      ctx.moveTo(x - 5, ry + dy * 0.45);
      ctx.lineTo(x, ry + dy);
      ctx.lineTo(x + 5, ry + dy * 0.45);
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(206,242,252,${(a + 0.2).toFixed(3)})`;
    ctx.font = '600 13px "DejaVu Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('pull', x + 11, ry);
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

  #tintScratch;
  #retractPos;
  #lastTris = null;
  #lastTriN = 0;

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
    for (let t = 0; t < this.#lastTriN; t += 1) {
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
