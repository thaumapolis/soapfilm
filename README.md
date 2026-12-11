# Soap
<!-- Front page image: docs/card.png -->

**[▶ Open it live](https://thaumapolis.github.io/soapfilm/)** · [![check](https://github.com/thaumapolis/soapfilm/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/thaumapolis/soapfilm/actions/workflows/check.yml)

A film of soapy water on a wire frame. It relaxes itself to the least area the wire allows, drains under gravity, and is coloured by its own thickness — the colour is an interference measurement, not a texture. Pull the rings apart past 1.33 radii and there is no surface left for it to relax into, so it goes.

![Two rings at gap 1.00, four seconds after a dip: the catenoid fills the frame with its waist drawn in to 2.55 cm. The colour is the thickness -- green through the middle near 0.6 µm, violet and magenta over the shoulders where drainage has taken the film thinner, and yellow gathering above the lower wire where the liquid ends up. The mark beside the upper ring is the page's own hint that the ring is the thing to pull.](docs/card.png)

![The same apparatus in the page around it: the wordmark, then the measured chips — area 53.9 cm², waist 2.55 cm, gap 1.00 of 1.33, thinnest 0.61 µm — and the rail with the three wands, the GAP slider marked with the 1.33 limit, TILT, Dip and Pop](docs/desktop.png)

One self-contained `index.html`, 41 KB, no build step to use it, no network, no storage, no sibling files. It works from `file://` inside a sandboxed frame with an opaque origin.

## What you are looking at

A lattice of a few thousand triangles spanning one or two wire hoops, advanced by mean-curvature flow: every vertex is pulled towards the average of its neighbours until the surface stops moving, which is what a film does when there is no pressure difference across it. Thickness is a separate field, one value per triangle, drained down the surface and evaporated off it. The colour of each patch comes from the optical path `2 n d cosθ` through that thickness, evaluated at three wavelengths and averaged over the patch your eye resolves.

So the bands are not decoration. Where the film is 0.03 µm thick it returns almost nothing and goes black — the **black film** a real soap film reaches before it lets go. Where it is a few microns thick the fringes are finer than your eye and it looks like poured silver. Between those, hue *is* a reading of thickness, and it slides as you orbit because tilting the film changes the path.

## What you can do

- **Drag anywhere** to orbit. **Drag a ring** to move the wand itself — the film goes with it, because the contact line is the wire.
- **GAP** — separation of the two rings in ring radii. The tick marks 1.33, the classical limit past which no minimal surface spans two equal rings.
- **TILT** — leans the top hoop. This is the dial that changes the boundary rather than the size of it, and the film answers with a different surface and a different waist.
- **two rings / hoop / bent wire** — the catenoid; a flat disc on one hoop; a saddle forced out of its plane by a wire that is not planar.
- **Dip** — put the water back, at the 0.75 µm a film is when it comes out of the dish.
- **Pop**, or **tap the film** — a hole opens at the thinnest patch and its edge runs out across the sheet at the Taylor–Culick speed `√(γ/ρh)`, which the page measures at **7–8.5 m/s** depending on how much liquid the film has left where it went. The bright line is that edge: the water the sheet has pulled itself into. A 3 cm disc is gone in about **5 ms** and a pair of rings in **17 ms**, because their thinnest patch is at the crown and the rim has to run down and round; the page plays those back as 0.5 s and 1.7 s and says which, rather than inventing a gentler way to die.

The chips under the wand are measurements of the current surface — area, waist, gap, thinnest patch — not labels for what the dials were set to.

## What it gets right, and what it does not

Measured by `nix build`, in CI, on every push:

- The catenoid's area is within **0.05%** of the published value at three gaps, and its profile within **0.14%** of `c cosh(z/c)` per vertex. A finer lattice is closer, which says the error belongs to the method and not to the tuning.
- Two equal rings lose the surface at a separation of **1.35 radii** against the classical **1.3254**. The gap is critical slowing down near the loss of existence, and the test prints both numbers instead of hiding the difference.
- Drainage closes a balance sheet: film + run-off + what the air took equals what was dipped, to 1e-9.
- A pinhole of black film is *not* a broken film: an area fraction has to go before a crack can run, so the film survives a thin spot and dies when a patch dries.
- The hole obeys its own law rather than an animator's: on a sheet of even thickness the front stays within **1.7 lattice cells** of a circle, and on a sheet with a 4× step in thickness it opens **2.1×** wider through the thin half against the **2.00** the square root asks for. Nothing in the code names a direction.

Honest limitations, stated rather than smoothed over:

- **The hoop drains evenly.** Its polar lattice cannot carry liquid down through the disc's flanks — measured 0.70 0.70 0.71 0.70 0.70 0.71 µm top to bottom after five seconds — so it shows concentric fringes from the viewing angle rather than the top-thin, bottom-thick gradient the two-rings wand shows (0.26 → 0.64 → 0.19 µm along the waist). Fixing it means replacing the disc's polar mesh with a Cartesian-clipped one. The `0.26 → 0.64 → 0.19` comes from an older build: a hold on 2026-12-10 measured the waist flat, so the two profiles have never come from one build and the numbers need re-measuring before they are quoted again.
- **Bands are as fine as the mesh.** The colour field is one thickness per triangle — 72 cells around a 3 cm hoop — and the interference is integrated over each triangle's own area, at sixteen points inside it, before it is painted through a half-resolution soft blit. Where two bands would sit inside one cell you get their average: that is honest, and it is a resolution limit, not a simulation of a film finer than this. What the integration buys is that a band boundary crossing a cell reads as a partial band, not as a triangle of the wrong colour.
- **The bent wire pinches itself, and dies young.** Its disc lattice folds about sixteen facets down to a millionth of the median area within half a second; drainage then pours liquid into the pinch, because a facet's thickness is its liquid divided by its area and that area is going to nothing. The patch goes black and the film lets go at **3.4 s**, so `tests/golden/desktop-saddle.png` and the saddle baseline are posed one second in — five seconds would record a death instead of the saddle. The fix is the disc's lattice, not the drainage law: a Cartesian grid clipped to the wire has no apex to fold at, which is also what the hoop needs before it can drain unevenly.
- **Three wavelengths, composited in sRGB.** The hues are indicative, not colour-managed.
- **The collecting border is a colour change, not a resolved channel.** Liquid does gather at the wire and the film pales to silver there, but a real Plateau border is a millimetre-scale rivulet running round the frame and this is a band one cell wide.

## Build it, run it, check it

Open `index.html` in a browser. That is the whole usage story — it is a generated file, committed so that a preview pane or a Pages URL needs no build.

To change it, use the pinned toolchain ([Nix](https://nixos.org/download.html), flake enabled):

```console
$ nix develop                 # node, esbuild, Playwright, Chromium, a fixed font set
$ node tools/build.mjs         # regenerates index.html from src/
$ bash tools/check.sh          # suites + generated-page freshness, no browser
$ bash tools/check.sh --browser # also drives the built page and its ten golden frames
```

The front page of the organisation's showcase takes `docs/card.png`. It is painted by `tools/capture-card.mjs`, deliberately and by hand, the same way the goldens are recorded:

```console
$ CARD_MODE=tight CARD_POSE=catenoid node tools/capture-card.mjs
```

It is a real state of the page -- the same `window.soap.pose` seam the golden checks drive -- with the narration set to `visibility: hidden` so the camera framing is the one a visitor gets. Re-run it after anything that changes the look, or the card keeps an old film.

The second figure on this page is not a separate capture: it is `tests/golden/desktop-twin-held.png`, copied over. The golden layer already proves that frame is what the built page paints at that pose, so the figure cannot drift from the product the way a hand-taken screenshot does.

`index.html` is checked byte-for-byte against a fresh build from `src/`, so a stale generated page is a build failure rather than a preview that quietly shows somebody else's film. The browser layer drives the *built* file and refuses to run if it is stale, because baselines painted from a page nobody ships are worse than no baselines.

The frames are golden-compared at a per-channel tolerance of 2/255 over at most 0.4% of pixels, on desktop and on a phone held both ways up, and every state is reached by simulated seconds through `window.soap.pose` — no wall clock enters a baseline. Font rendering is pinned by a generated fontconfig with one family in it, because the page paints the word *pull* next to the ring meant to be dragged and that word sits inside a baseline.

## Layout

| Path | What it is |
| --- | --- |
| `src/scene.js` | what exists: which frame is in the stand, its gap and lean, when the film stops existing |
| `src/film.js` | the solver: mean-curvature flow, drainage with a balance sheet, rupture |
| `src/rigs.js` | wires as analytic curves, and the lattice each one carries |
| `src/render.js` | painting: projection, the interference colour, the soft sheet, the wire |
| `src/app.js` | the page: pointer and touch handling, framing, the readout, the check seam |
| `tools/build.mjs` | the bundler that produces the single file |
| `tools/check.sh` | the acceptance checklist, in one command |
| `tests/` | the physics against published numbers; `tests/golden/` the accepted frames |
