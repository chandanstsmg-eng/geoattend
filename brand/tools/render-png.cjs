// Renders the brand SVGs to PNG with headless Chrome, and packs favicon.ico from the 16/32/48 px favicon PNGs.
//
//   node brand/tools/render-png.cjs
//
// Needs playwright-core (set PLAYWRIGHT_CORE to its folder) and Google Chrome (set CHROME to chrome.exe if it is
// not in the default Windows location).
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'D:/ga-e2e/e2e/node_modules/playwright-core');

const BRAND = path.resolve(__dirname, '..');
const PNG = path.join(BRAND, 'png');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// [svg, output name, width, height]
const jobs = [];
for (const s of [16, 32, 48, 192, 512]) jobs.push(['timesync-symbol.svg', `timesync-symbol-${s}.png`, s, s]);
for (const s of [16, 32, 48, 180, 192, 512]) jobs.push(['timesync-favicon.svg', `timesync-favicon-${s}.png`, s, s]);
for (const s of [48, 180, 192, 512, 1024]) jobs.push(['timesync-app-icon.svg', `timesync-app-icon-${s}.png`, s, s]);
jobs.push(['timesync-app-icon-foreground.svg', 'timesync-app-icon-foreground-1024.png', 1024, 1024]);
jobs.push(['timesync-app-icon-monochrome.svg', 'timesync-app-icon-monochrome-1024.png', 1024, 1024]);
for (const k of [1, 2, 4]) {
  jobs.push(['timesync-logo-horizontal.svg', `timesync-logo-horizontal@${k}x.png`, 256 * k, 64 * k]);
  jobs.push(['timesync-logo-white.svg', `timesync-logo-white@${k}x.png`, 256 * k, 64 * k]);
}

(async () => {
  fs.mkdirSync(PNG, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME });
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [src, out, w, h] of jobs) {
    const markup = fs.readFileSync(path.join(BRAND, src), 'utf8').replace(/ width="\d+" height="\d+"/, ` width="${w}" height="${h}"`);
    await page.setViewportSize({ width: w, height: h });
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${markup}`);
    await page.screenshot({ path: path.join(PNG, out), omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
    console.log(out);
  }
  await browser.close();

  // favicon.ico: an ICO directory with PNG-compressed 16, 32 and 48 px images (supported by every current browser).
  const imgs = [16, 32, 48].map((s) => ({ s, data: fs.readFileSync(path.join(PNG, `timesync-favicon-${s}.png`)) }));
  const header = Buffer.alloc(6 + 16 * imgs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(imgs.length, 4);
  let offset = header.length;
  imgs.forEach(({ s, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(s, e);
    header.writeUInt8(s, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  fs.writeFileSync(path.join(BRAND, 'favicon.ico'), Buffer.concat([header, ...imgs.map((i) => i.data)]));
  console.log('favicon.ico');
})();
