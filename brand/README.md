# TimeSync brand

TimeSync (formerly GeoAttend) is GPS-geofenced attendance and payroll for Indian businesses with field, site and shift staff.

## The symbol

A location pin whose head is a clock face. The hands stand at about five past ten, which also draws a tick:
**the right place, the right time, confirmed.** It is built from three flat shapes (pin, face, hands), so it stays
readable down to 16 px.

## Files

| File | Use |
|---|---|
| `timesync-logo-horizontal.svg` | Main logo (symbol + wordmark) on white or light backgrounds |
| `timesync-logo-white.svg` | Main logo on navy or other dark backgrounds |
| `timesync-logo-mono-navy.svg` | One-colour navy, for single-ink print, stamps and embossing |
| `timesync-wordmark.svg` | Wordmark alone, where the symbol already appears nearby |
| `timesync-symbol.svg` | Symbol alone, on light backgrounds |
| `timesync-symbol-white.svg` | Symbol alone, on dark backgrounds |
| `timesync-favicon.svg`, `favicon.ico` | Browser tab icon (navy tile; the ICO holds 16, 32 and 48 px) |
| `timesync-app-icon.svg` | Square app icon (navy background, full bleed; the launcher applies its own mask) |
| `timesync-app-icon-foreground.svg`, `-background.svg`, `-monochrome.svg` | Android adaptive-icon layers on the 108 × 108 dp grid; the monochrome layer is for Android 13 themed icons |
| `png/` | PNG exports: symbol 16/32/48/192/512, favicon 16/32/48/180/192/512, app icon 48/180/192/512/1024, adaptive foreground and monochrome 1024, horizontal logos at 1×/2×/4× (256/512/1024 px wide) |
| `tools/` | `build-svg.cjs` regenerates every SVG from one geometry; `render-png.cjs` renders the PNGs and `favicon.ico` with headless Chrome |

All artwork is plain SVG with no `<text>`: the wordmark is converted to outlines, so it looks the same on every
machine. The app icon keeps the whole symbol within 31.4 units of the centre, inside Android's 33-unit (66 %) safe
circle, so no launcher mask can cut it.

## Colours

| Name | Hex | Use | Contrast |
|---|---|---|---|
| TimeSync Navy | `#083E5A` | Pin, "Time", headings, dark backgrounds | 11.4 : 1 on white |
| Deep Navy | `#04212F` | Footer, darkest surfaces | 16.6 : 1 on white |
| Signal Orange | `#E36C00` | Clock hands, "Sync", accents, icons | 3.3 : 1 on white, 3.5 : 1 on navy (large text and graphics) |
| Action Orange | `#BA5700` | Buttons with white text, small orange text | 4.7 : 1 with white (AA for body text) |
| Canvas | `#F4F7FA` | Page background | |
| White | `#FFFFFF` | Clock face, text on navy | |

Signal Orange is a refinement of the old GeoAttend orange `#EE7600` (2.9 : 1 on white), darkened just enough to reach
the 3 : 1 needed for large text and graphics. Never set small text in Signal Orange; use Action Orange.

Typeface of the wordmark: **Plus Jakarta Sans ExtraBold** (SIL Open Font License 1.1), tracked slightly tight. Interface
text uses the platform's own font (Segoe UI, Roboto, system-ui; Nirmala UI / Noto Sans Devanagari for Hindi).

## Clear space

Keep free space around the logo equal to **the diameter of the clock face** (about 40 % of the symbol's height) on
every side. Nothing else (text, edges, other logos) enters that space.

## Minimum size

| Item | Screen | Print |
|---|---|---|
| Horizontal logo | 96 px wide | 25 mm wide |
| Symbol | 16 px (use the favicon tile below 24 px) | 6 mm high |

## Do

- Use the horizontal logo wherever there is room, the symbol alone where space is square or tiny.
- Use `timesync-logo-white.svg` on navy, photos with a dark overlay, or any background darker than mid-grey.
- Scale proportionally, always from the SVG.
- Write the name as **TimeSync**: one word, capital T and S. In Hindi copy the name stays in Latin letters: TimeSync.

## Don't

- Don't recolour the symbol or swap the navy and orange parts, except for the supplied one-colour version.
- Don't stretch, rotate, outline, add shadows, gradients or glow.
- Don't set the wordmark in another font or retype it; use the files.
- Don't place the full-colour logo on orange or on busy photos.
- Don't put the symbol on a background where the white clock face disappears (white symbol on white, for example).
- Don't add a tagline inside the clear space or lock the logo up with other marks without a new lock-up.

## Rebuilding

```sh
# 1. SVGs (needs the Plus Jakarta Sans 800 .woff from the npm package @fontsource/plus-jakarta-sans)
node brand/tools/build-svg.cjs path/to/plus-jakarta-sans-latin-800-normal.woff
# 2. PNGs and favicon.ico (needs playwright-core and Google Chrome)
PLAYWRIGHT_CORE=path/to/node_modules/playwright-core node brand/tools/render-png.cjs
```
