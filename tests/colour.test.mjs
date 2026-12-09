/**
 * Does the colour come out of the spectrum, or out of a palette?
 *
 * Every assertion here is a fact about thin films that was known before this file was
 * written, from Newton's own order of colours outwards. The renderer is not asked to agree
 * with its own output; it is asked to agree with the sequence a soap film is reported to
 * show as it thickens -- black, then silvery white, then straw, then orange-red, then the
 * violet that ends the first order, then blue, green and yellow again -- and to lose that
 * colour altogether once the path difference runs past what white light will interfere
 * over, which is why the liquid at the bottom of a real wand is silver and not a rainbow.
 *
 * The colour matching functions are a published fit rather than measured data, so the first
 * block checks them against three numbers they must reproduce. A wrong fit would tint every
 * film in the org the same way and look plausible; that is what makes it worth a test.
 */
import { buildTable, cie1931, encode, linearSrgb, sample, PATH_MAX, PATH_STEPS } from '../src/spectrum.js';

const N_FILM = 1.33;
let checks = 0;
let failures = 0;
function ok(claim, pass, detail) {
  checks += 1;
  if (!pass) failures += 1;
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${claim}${detail === undefined ? '' : `: ${detail}`}`);
}

/** Thickness in micrometres for an optical path difference `p`, at normal incidence. */
const thickness = (p) => p / (2 * N_FILM);
const path = (d) => 2 * N_FILM * d;

const LUMINANCE = [0.2126, 0.7152, 0.0722];
const y = (rgb) => LUMINANCE[0] * rgb[0] + LUMINANCE[1] * rgb[1] + LUMINANCE[2] * rgb[2];
const saturation = (rgb) => {
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  return max <= 0 ? 0 : (max - min) / max;
};
const hue = (rgb) => {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const c = max - Math.min(r, g, b);
  if (c < 1e-6 || max <= 0) return null;
  const raw = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return (raw * 60 + 360) % 360;
};

console.log('== the colour matching functions reproduce the published observer ==');
{
  let X = 0;
  let Y = 0;
  let Z = 0;
  let peakNm = 0;
  let peakAt = 0;
  for (let l = 380; l <= 700; l += 1) {
    const [x, yy, z] = cie1931(l);
    X += x;
    Y += yy;
    Z += z;
    if (yy > peakAt) {
      peakAt = yy;
      peakNm = l;
    }
  }
  const cx = X / (X + Y + Z);
  const cy = Y / (X + Y + Z);
  // Equal-energy light has chromaticity exactly (1/3, 1/3) in this system. The fit is
  // smooth over the whole visible range, so a wrong lobe moves this by thousandths at
  // best and tenths if a term is missing.
  ok('equal-energy light lands at chromaticity 1/3, 1/3',
    Math.abs(cx - 1 / 3) < 0.01 && Math.abs(cy - 1 / 3) < 0.01,
    `x=${cx.toFixed(4)} y=${cy.toFixed(4)}`);
  ok('the luminosity function peaks near 555 nm', Math.abs(peakNm - 555) <= 15, `${peakNm} nm`);
  // CIE 1931 2-degree ybar(480) = 0.13900.
  ok('ybar(480 nm) is 0.139 as tabulated', Math.abs(cie1931(480)[1] - 0.139) < 0.02,
    cie1931(480)[1].toFixed(4));
}

console.log('\n== the table is the integral, not a guess about it ==');
{
  const table = buildTable();
  let worst = 0;
  for (const p of [0.09, 0.27, 0.53, 1.06, 2.0, 3.7, 5.9]) {
    const at = [0, 0, 0];
    sample(table, p, at, 0);
    const direct = linearSrgb(p);
    worst = Math.max(worst, ...at.map((v, k) => Math.abs(v - direct[k])));
  }
  ok('interpolating the table matches integrating it directly', worst < 0.002,
    `worst channel error ${worst.toFixed(5)} over ${PATH_STEPS} entries to ${PATH_MAX} um`);

  const steps = [];
  for (let i = 1; i < PATH_STEPS; i += 1) {
    for (let k = 0; k < 3; k += 1) steps.push(Math.abs(table[i * 3 + k] - table[(i - 1) * 3 + k]));
  }
  ok('no step in the table is a jump the eye could find', Math.max(...steps) < 0.2,
    `largest adjacent change ${Math.max(...steps).toFixed(3)} of a code value`);
}

console.log('\n== Newton\'s order of colours, in the order Newton gave it ==');
{
  const table = buildTable();
  const at = (d) => {
    const rgb = [0, 0, 0];
    sample(table, path(d), rgb, 0);
    return rgb;
  };

  const black = at(0);
  ok('a film of zero thickness returns nothing -- the black film',
    Math.max(...black) < 0.01, `linear rgb ${black.map((v) => v.toFixed(3)).join(' ')}`);

  // The first maximum of reflected light, and what colour it is. Two beams of equal
  // amplitude reinforce at a path of half a wavelength, which for the middle of the
  // visible range is about 0.27 um of path -- 0.10 um of film.
  let bestP = 0;
  let bestY = 0;
  for (let p = 0.02; p < 0.6; p += 0.002) {
    const v = y(linearSrgb(p));
    if (v > bestY) {
      bestY = v;
      bestP = p;
    }
  }
  ok('the first order peaks at about half a wavelength of path',
    bestP > 0.2 && bestP < 0.38, `${bestP.toFixed(3)} um of path, i.e. ${thickness(bestP).toFixed(3)} um of film`);
  // Newton's own words for this part of the scale are grey, white, then yellowish white:
  // the first order is a *white*, and it is only a white because it is far less coloured
  // than the fringes on either side of it. Below it, where the path is short against a
  // wavelength, reflectance goes as 1/lambda^2 and the film is a cool grey -- the silver
  // a drained film wears at the top, and the reason that silver reads as cold rather than
  // as neutral.
  const atFirstOrder = linearSrgb(bestP);
  const fringe = Math.max(...[0.16, 0.25, 0.35].map((d) => saturation(linearSrgb(path(d)))));
  ok('the first order is a white: far less coloured than the fringes either side',
    saturation(atFirstOrder) < 0.3 * fringe && y(atFirstOrder) > 0.9,
    `saturation ${saturation(atFirstOrder).toFixed(3)} against ${fringe.toFixed(2)} on the fringes, luminance ${y(atFirstOrder).toFixed(2)}`);
  const silver = linearSrgb(path(0.03));
  const silverHue = hue(silver);
  ok('and below it the film is a cool silver, because a thin film reflects blue best',
    silverHue !== null && silverHue > 180 && silverHue < 300
      && silver[2] > silver[0] && y(silver) < y(atFirstOrder),
    `hue ${silverHue?.toFixed(0)} deg, r=${silver[0].toFixed(2)} b=${silver[2].toFixed(2)} at 0.03 um`);

  // The published sequence after the silver: straw/orange, then the red/violet that ends
  // the first order, then second-order blue, then green, then yellow. A palette in place
  // of an integral gets this order wrong in some particular -- three sampled wavelengths
  // used to, and skipped the warm colours entirely.
  const BANDS = [
    ['straw/orange', (h) => h >= 25 && h <= 70],
    ['crimson/violet', (h) => h >= 270 && h <= 340],
    ['blue', (h) => h >= 185 && h < 260],
    ['green', (h) => h >= 85 && h <= 165],
  ];
  const seen = [];
  for (let d = 0.11; d <= 0.4; d += 0.002) {
    const rgb = at(d);
    // A floor on saturation only. The violet that closes the first order sits at a
    // minimum of reflected light -- first-order red is a dark crimson, and real films
    // show it as one -- so a floor on brightness would filter out exactly the stage
    // this test is there to catch.
    if (saturation(rgb) < 0.3) continue;
    const h = hue(rgb);
    for (const [name, inBand] of BANDS) {
      if (inBand(h) && !seen.includes(name)) seen.push(name);
    }
  }
  ok('thickening passes through straw, crimson, blue and green in that order',
    seen.join(',') === BANDS.map(([n]) => n).join(','), seen.join(' -> ') || 'nothing chromatic found');

  const straw = at(0.15);
  const secondBlue = at(0.25);
  ok('the first order has warm colour in it, which three sampled wavelengths never made',
    hue(straw) !== null && hue(straw) > 20 && hue(straw) < 70 && saturation(straw) > 0.6,
    `hue ${hue(straw)?.toFixed(0)} deg at ${0.15} um`);
  ok('and second-order blue is strongly saturated', saturation(secondBlue) > 0.6,
    `saturation ${saturation(secondBlue).toFixed(2)} at 0.25 um`);
}

console.log('\n== colour has an end, and the end is silver ==');
{
  const at = (d) => {
    const rgb = [0, 0, 0];
    sample(buildTable(), path(d), rgb, 0);
    return rgb;
  };
  const drained = at(0.75);
  ok('a freshly dipped film is pearly, not the brightest hue on the plate',
    saturation(drained) < 0.2, `saturation ${saturation(drained).toFixed(3)} at 0.75 um`);
  const fringeBlue = saturation(at(0.25));
  ok('by 1.2 um the colour is down to a tenth of what the fringes carry',
    saturation(at(1.2)) < 0.1 * fringeBlue,
    `${saturation(at(1.2)).toFixed(3)} against ${fringeBlue.toFixed(2)} at 0.25 um`);
  for (const d of [1.6, 2.5]) {
    const rgb = at(d);
    ok(`a film at ${d} um has run out of coherence and reads as metal`,
      saturation(rgb) < 0.06, `saturation ${saturation(rgb).toFixed(3)}, luminance ${y(rgb).toFixed(2)}`);
  }
  const pool = at(8);
  ok('and a deep pool keeps reflecting at the incoherent level rather than going black',
    Math.abs(y(pool) - 0.5) < 0.05, `luminance ${y(pool).toFixed(3)}`);
}

console.log('\n== the transfer function is sRGB, and it is applied once ==');
{
  ok('a quarter of the light becomes code value 0.53, not 0.25',
    Math.abs(encode(0.25) - 0.53) < 0.01, encode(0.25).toFixed(4));
  ok('the transfer is monotone and pinned at both ends',
    encode(0) === 0 && Math.abs(encode(1) - 1) < 1e-9
      && encode(0.1) < encode(0.5) && encode(0.5) < encode(0.9));
  ok('light outside the range is clamped rather than wrapped',
    encode(-0.2) === 0 && Math.abs(encode(3) - 1) < 1e-9);
}

console.log(`\ncolour: ${checks - failures}/${checks} assertions held`);
if (failures > 0) process.exit(1);
