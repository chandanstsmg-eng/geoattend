// Builds every TimeSync SVG in brand/ from one geometry.
// The wordmark is Plus Jakarta Sans ExtraBold (SIL Open Font License 1.1), converted to outlines here,
// so the SVGs contain no <text> and look identical on every machine.
//
//   node brand/tools/build-svg.cjs <path to plus-jakarta-sans-latin-800-normal.woff>
//
// The .woff comes from the npm package @fontsource/plus-jakarta-sans (files/). fontkit is already in the
// repository's node_modules (pulled in by pdfkit). Re-run brand/tools/render-png.cjs afterwards.
const fs = require('node:fs');
const path = require('node:path');
const fontkit = require('fontkit');

const fontFile = process.argv[2];
if (!fontFile) throw new Error('Pass the path to plus-jakarta-sans-latin-800-normal.woff');
const OUT = path.resolve(__dirname, '..');

const C = {
  navy: '#083E5A',
  navyDeep: '#04212F',
  orange: '#E36C00',
  white: '#FFFFFF',
};

const r = (s) => s.replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n) * 100) / 100));

// ---- Symbol: a location pin whose head is a clock face; the hands read 10:05 and form a tick. ----
// Drawn on a 64 x 64 grid. Pin head centre (32, 25), radius 21; tip at (32, 61), slightly rounded.
const PIN = 'M33.75 58.56Q32 61 30.25 58.56L14.95 37.25A21 21 0 1 1 49.05 37.25Z';
const FACE = { cx: 32, cy: 25, r: 13 };
const HANDS = 'M26.37 21.75 32 25 36.75 16.77';
const HAND_W = 4.6;

function symbol({ pin, face, hands, transform = '' }) {
  return (
    `<g${transform ? ` transform="${transform}"` : ''}>` +
    `<path d="${PIN}" fill="${pin}"/>` +
    `<circle cx="${FACE.cx}" cy="${FACE.cy}" r="${FACE.r}" fill="${face}"/>` +
    `<path d="${HANDS}" fill="none" stroke="${hands}" stroke-width="${HAND_W}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `</g>`
  );
}

// ---- Wordmark ----
const font = fontkit.openSync(fontFile);
function wordmark(text, size, tracking) {
  const scale = size / font.unitsPerEm;
  const run = font.layout(text);
  let x = 0;
  const parts = [];
  run.glyphs.forEach((g, i) => {
    parts.push(r(g.path.scale(scale, -scale).translate(x, 0).toSVG()));
    x += run.positions[i].xAdvance * scale + tracking;
  });
  return { parts, width: x - tracking, cap: font.capHeight * scale };
}

const svg = (w, h, body, title) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}"><title>${title}</title>${body}</svg>\n`;

function write(name, content) {
  fs.writeFileSync(path.join(OUT, name), content);
  console.log(name, content.length, 'bytes');
}

// Symbol alone (transparent background).
write('timesync-symbol.svg', svg(64, 64, symbol({ pin: C.navy, face: C.white, hands: C.orange }), 'TimeSync'));
write('timesync-symbol-white.svg', svg(64, 64, symbol({ pin: C.white, face: C.navy, hands: C.orange }), 'TimeSync'));

// Horizontal lock-up: symbol + wordmark. "Time" and "Sync" in two tones.
const WM_SIZE = 40;
const wm = wordmark('TimeSync', WM_SIZE, -0.6);
const GAP = 10; // symbol to wordmark
const textX = 53 + GAP; // the pin's right edge is x = 53
const baseline = 32.5 + wm.cap / 2 + 0.5; // cap height centred on the symbol
const W = Math.ceil(textX + wm.width + 4);
function horizontal(pin, face, hands, time, sync) {
  const t = wm.parts.slice(0, 4).join('');
  const s = wm.parts.slice(4).join('');
  return (
    symbol({ pin, face, hands }) +
    `<g transform="translate(${textX} ${r(baseline.toFixed(2))})"><path d="${t}" fill="${time}"/><path d="${s}" fill="${sync}"/></g>`
  );
}
write('timesync-logo-horizontal.svg', svg(W, 64, horizontal(C.navy, C.white, C.orange, C.navy, C.orange), 'TimeSync'));
write('timesync-logo-white.svg', svg(W, 64, horizontal(C.white, C.navy, C.orange, C.white, C.orange), 'TimeSync'));
// One-colour versions for stamps, fax, embroidery and single-ink print.
write('timesync-logo-mono-navy.svg', svg(W, 64, horizontal(C.navy, C.white, C.navy, C.navy, C.navy), 'TimeSync'));

// Wordmark alone (for places where the symbol already appears).
write(
  'timesync-wordmark.svg',
  svg(Math.ceil(wm.width + 2), 44, `<g transform="translate(1 ${r((22 + wm.cap / 2).toFixed(2))})"><path d="${wm.parts.slice(0, 4).join('')}" fill="${C.navy}"/><path d="${wm.parts.slice(4).join('')}" fill="${C.orange}"/></g>`, 'TimeSync'),
);

// App icon on the Android adaptive-icon grid (108 x 108). The symbol stays inside the central 66 % safe circle.
// Symbol 64-grid -> scale 1.1, centred on (54, 54). Every point of the pin lies within 28.5 units of (32, 32.5) on
// the 64 grid, i.e. 31.4 units after scaling: inside the 33-unit safe-zone radius.
const S = 1.1;
const tx = 54 - 32 * S;
const ty = 54 - 32.5 * S;
const iconSymbol = symbol({ pin: C.white, face: C.navy, hands: C.orange, transform: `translate(${r(tx.toFixed(2))} ${r(ty.toFixed(2))}) scale(${S})` });
write('timesync-app-icon.svg', svg(108, 108, `<rect width="108" height="108" fill="${C.navy}"/>${iconSymbol}`, 'TimeSync'));
write('timesync-app-icon-foreground.svg', svg(108, 108, iconSymbol, 'TimeSync'));
write('timesync-app-icon-background.svg', svg(108, 108, `<rect width="108" height="108" fill="${C.navy}"/>`, 'TimeSync background'));
// Monochrome layer for Android 13 themed icons (the launcher tints it).
write(
  'timesync-app-icon-monochrome.svg',
  svg(
    108,
    108,
    `<g transform="translate(${r(tx.toFixed(2))} ${r(ty.toFixed(2))}) scale(${S})"><mask id="m"><rect width="64" height="64" fill="#fff"/><circle cx="${FACE.cx}" cy="${FACE.cy}" r="${FACE.r}" fill="#000"/></mask><path d="${PIN}" fill="#000" mask="url(#m)"/><path d="${HANDS}" fill="none" stroke="#000" stroke-width="${HAND_W}" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    'TimeSync',
  ),
);

// Favicon: rounded navy tile, white pin, the face and hands drawn heavier so they survive 16 px.
const fav =
  `<rect width="64" height="64" rx="12" fill="${C.navy}"/>` +
  `<g transform="translate(-0.4 -0.6) scale(1.02)">` +
  `<path d="${PIN}" fill="${C.white}"/><circle cx="32" cy="25" r="14.2" fill="${C.navy}"/>` +
  `<path d="${HANDS}" fill="none" stroke="${C.orange}" stroke-width="6.6" stroke-linecap="round" stroke-linejoin="round"/></g>`;
write('timesync-favicon.svg', svg(64, 64, fav, 'TimeSync'));
