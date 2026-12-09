/**
 * What a film returns to an eye, as colour rather than as three numbers.
 *
 * A film's colour is an integral, and the shipped version used to sample it at three
 * wavelengths -- 650, 545, 465 nm -- and call the result red, green and blue. That is
 * not a cheap approximation of the same picture, it is a different picture: it can
 * only ever mix saturated primaries, so a film a few wavelengths thick came back as
 * neon magenta beside neon green, and the pearly silver that real films spend most of
 * their area wearing was not reachable at all. It is also unstable in the wrong place:
 * a fringe period in *wavelength* is about 30 nm, so three samples can land on either
 * side of it and disagree wildly about a thickness that differs by 1%.
 *
 * So this integrates. The reflectance of a film depends on light's wavelength only
 * through the phase `2 pi (path difference) / wavelength`, so the whole visible
 * response is a function of one variable -- the optical path -- and can be tabulated
 * once, over path difference, at sixty wavelengths. Per patch the renderer then does
 * what it did before: one lookup instead of three cosines, and cheaper for it.
 *
 * What the tabulated integral buys is the two things the picture was missing. Where
 * one band is suppressed the neighbouring wavelengths still arrive, so the colours are
 * pearly and warm before they are saturated -- the sequence Newton described, black
 * then silver then straw then crimson then blue then green, asserted in
 * `tests/colour.test.mjs` against published landmarks rather than against this file.
 * And beyond a handful of orders white light has stopped interfering with itself, so a
 * thick patch goes silvery-grey rather than picking an arbitrary hue off the fringe:
 * that is the `COHERENCE` term below, and it is what makes the liquid gathered at the
 * bottom of a wand look like poured metal.
 *
 * The colour matching functions are the piecewise-Gaussian fit of Wyman, Sloan &
 * Shirley, "Simple Analytic Approximations to the CIE XYZ Color Matching Functions",
 * JCGT 2(2) 2013, http://www.jcgt.org/published/0002/02/03/paper.pdf. Their `g` is
 * two-sided: width `1/tau1` below the centre, `1/tau2` above, with lambda in nm.
 * The suite checks the fit rather than trusting it, on three facts it must reproduce:
 * equal-energy light lands at chromaticity (1/3, 1/3), the luminosity function peaks
 * near 555 nm, and ybar(480) is about 0.139.
 */

/** Micrometres of path difference over which white light still interferes with itself. */
export const COHERENCE = 4;
/** Micrometres of path difference the table runs to; beyond it the film is neutral silver. */
export const PATH_MAX = 6;
/** Table entries. The finest structure in the integrand is one fringe, about 0.46 um of path. */
export const PATH_STEPS = 1024;
/** Nanometres. The visible range the integral is taken over, at 5 nm -- sixty samples. */
const LAMBDA_FROM = 380;
const LAMBDA_TO = 700;
const LAMBDA_STEP = 5;


const g = (l, mu, tau1, tau2) => Math.exp(-(((l - mu) ** 2) / 2) * (l < mu ? tau1 * tau1 : tau2 * tau2));
const xbar = (l) => 1.056 * g(l, 599.8, 0.0264, 0.0323) + 0.362 * g(l, 442.0, 0.0624, 0.0374) - 0.065 * g(l, 501.1, 0.0490, 0.0382);
const ybar = (l) => 0.821 * g(l, 568.8, 0.0213, 0.0247) + 0.286 * g(l, 530.9, 0.0613, 0.0322);
const zbar = (l) => 1.217 * g(l, 437.0, 0.0845, 0.0278) + 0.681 * g(l, 459.0, 0.0385, 0.0725);

export function cie1931(lambdaNm) {
  return [xbar(lambdaNm), ybar(lambdaNm), zbar(lambdaNm)];
}

/** Tristimulus values of a spectrum, with the equal-energy illuminant already folded in. */
function tristimulus(reflect) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let l = LAMBDA_FROM; l <= LAMBDA_TO; l += LAMBDA_STEP) {
    const r = reflect(l);
    x += r * xbar(l);
    y += r * ybar(l);
    z += r * zbar(l);
  }
  return [x, y, z];
}

/** The linear-sRGB rows for CIE 1931 X,Y,Z. */
const TO_SRGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.2040, 1.057],
];

const toLinearSrgb = (xyz) => TO_SRGB.map((row) => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]);

/**
 * sRGB's transfer function, applied to a linear fraction of the white point.
 *
 * A canvas is told colours in the code values a display expects, not in light
 * intensities, so the integral has to be encoded before it is painted. Skipping this
 * is not a small brightness change: a film reflecting a quarter of the light lands at
 * code value 0.25 instead of 0.53, and the whole sheet reads as a dark smudge.
 */
export function encode(v) {
  const c = Math.max(0, Math.min(1, v));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/**
 * Two-beam reflectance of a film at path difference `opd` (micrometres).
 *
 * Equal-amplitude beams, so the answer is `0.5 (1 - cos)` scaled to 0..1: a real
 * air/water pair returns about a fortieth of the light per surface, and the two beams
 * are therefore nowhere near equal amplitude, which is why a film at rest is mostly
 * transparent. That asymmetry belongs to the *strength* of the fringes, and the page
 * applies it as the opacity a patch gets; keeping it out of the hue is deliberate --
 * with equal amplitudes the fringe washes to the incoherent level, which is the part
 * of the physics the colour depends on.
 */
function reflectance(opd, lambdaNm) {
  const env = Math.exp(-((opd / COHERENCE) ** 2));
  return 0.5 * (1 - env * Math.cos((2 * Math.PI * opd) / (lambdaNm / 1000)));
}

/**
 * Equal-energy light reflected flat, as linear sRGB. One surface reflecting everything
 * is white by definition, so this is what divides the integral to make a neutral film
 * read as neutral -- and the reason it is a constant is that building the table calls
 * for it a thousand times.
 */
const WHITE = toLinearSrgb(tristimulus(() => 1));

/** The linear sRGB a film of optical path `opd` micrometres reflects, balanced to white. */
export function linearSrgb(opd) {
  const rgb = toLinearSrgb(tristimulus((l) => reflectance(opd, l)));
  return rgb.map((c, k) => Math.max(0, Math.min(1, c / WHITE[k])));
}

/**
 * Tabulate the sRGB a film reflects, against its optical path difference.
 *
 * Three code values per entry, at `PATH_MAX / PATH_STEPS` per step. The entry for zero
 * path difference is exactly black -- that is the black film a real soap film reaches
 * just before it lets go -- and the last entry is the neutral grey of a film thicker
 * than the coherence length of white light.
 *
 * Balanced so that an ordinary white surface under the same equal-energy illuminant
 * lands on white: the illuminant's own RGB divides the result, which is the von Kries
 * adaptation done in sensor space rather than in chromaticity space.
 *
 * The table is *linear*, and stays linear all the way to `#colour`, because the renderer
 * adds samples of it together and averages neighbouring patches -- both of which are only
 * the physics they sound like in linear light. The sRGB transfer is applied to the lit
 * patch, once, at `encode`.
 */
export function buildTable() {
  const table = new Float32Array(PATH_STEPS * 3);
  for (let i = 0; i < PATH_STEPS; i += 1) {
    // Gamut clipping happens here, once per entry: some second-order blues sit outside
    // sRGB, and the honest thing to do with a colour the display cannot show is to spend
    // the missing saturation rather than invent a different hue in its place.
    const rgb = linearSrgb((i / (PATH_STEPS - 1)) * PATH_MAX);
    for (let k = 0; k < 3; k += 1) table[i * 3 + k] = rgb[k];
  }
  return table;
}

/**
 * Look up `opd` (micrometres) in a table from `buildTable`, writing three code values.
 *
 * Linear interpolation. The finest structure left in the tabulated integral is a
 * fringe -- 0.46 um of path, about eighty entries -- so the chord error across one is
 * under a thousandth of a code value and the eye has nothing else in the picture to
 * compare it with.
 */
export function sample(table, opd, out, o) {
  const at = (opd / PATH_MAX) * (PATH_STEPS - 1);
  const i = Math.max(0, Math.min(PATH_STEPS - 2, Math.floor(at)));
  const f = Math.max(0, Math.min(1, at - i));
  const j = i + 1;
  for (let k = 0; k < 3; k += 1) {
    out[o + k] = table[i * 3 + k] + (table[j * 3 + k] - table[i * 3 + k]) * f;
  }
}
