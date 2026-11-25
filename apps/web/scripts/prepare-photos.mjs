// Prepares the website photographs: node scripts/prepare-photos.mjs <folder-with-originals>
//
// For each slot in lib/photos.ts it takes <slot>.jpg|jpeg|png|webp (or 01-problem.jpg style names from
// the photo list), corrects orientation, crops to the slot's frame, resizes to 2400 px on the long side
// and writes public/photos/<slot>.webp. It prints the width/height to put in lib/photos.ts.
// Originals stay outside the repository; only the optimised files are committed.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const src = process.argv[2];
if (!src || !fs.existsSync(src)) throw new Error('Usage: node scripts/prepare-photos.mjs <folder-with-originals>');
const out = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'public', 'photos');
fs.mkdirSync(out, { recursive: true });

// Frame ratio per slot (width / height) and the long side to keep.
const SLOTS = {
  problem: { ratio: 16 / 9, long: 2560 },
  checkin: { ratio: 5 / 4, long: 1800 },
  security: { ratio: 4 / 5, long: 1600 },
  construction: { ratio: 16 / 10, long: 2000 },
  facility: { ratio: 4 / 3, long: 1400 },
  retail: { ratio: 4 / 3, long: 1400 },
  hospitality: { ratio: 4 / 3, long: 1400 },
  warehouse: { ratio: 4 / 3, long: 1400 },
  factory: { ratio: 4 / 3, long: 1400 },
  office: { ratio: 4 / 3, long: 1800 },
};

const files = fs.readdirSync(src).filter((f) => /\.(jpe?g|png|webp)$/i.test(f));
for (const [slot, { ratio, long }] of Object.entries(SLOTS)) {
  // "security.jpg", "03-security.jpg", "03-security-a.jpg" … the first match wins.
  const file = files.sort().find((f) => new RegExp(`^(\\d+-)?${slot}(-[a-z])?\\.`, 'i').test(f));
  if (!file) {
    console.log(`${slot.padEnd(13)} — no file`);
    continue;
  }
  const img = sharp(path.join(src, file)).rotate();
  const { width = 0, height = 0 } = await img.metadata();
  const w = ratio >= 1 ? long : Math.round(long * ratio);
  const h = Math.round(w / ratio);
  const target = path.join(out, `${slot}.webp`);
  // attention: keeps the most salient region (faces, contrast) in frame when cropping.
  await img.resize(w, h, { fit: 'cover', position: sharp.strategy.attention, withoutEnlargement: false }).webp({ quality: 80, effort: 6 }).toFile(target);
  const kb = Math.round(fs.statSync(target).size / 1024);
  console.log(`${slot.padEnd(13)} ${file} (${width}x${height}) -> photos/${slot}.webp ${w}x${h} ${kb} KB${Math.max(width, height) < long ? '  (smaller than wanted: may look soft)' : ''}`);
}
