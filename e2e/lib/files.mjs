/**
 * Reading downloaded files: the text of a PDF (pdfjs-dist), the entries of a ZIP and the strings of an .xlsx,
 * so flows can check what a file says (masking of Aadhaar / bank numbers), not only its type.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

let pdfjs;
async function loadPdfjs() {
  if (!pdfjs) pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

/** All text of a PDF, pages joined by a form feed. */
export async function pdfText(file) {
  const lib = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(file));
  const doc = await lib.getDocument({ data, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const c = await page.getTextContent();
    pages.push(c.items.map((it) => `${it.str}${it.hasEOL ? '\n' : ''}`).join(' '));
  }
  await doc.destroy();
  return { pages: pages.length, text: pages.join('\f') };
}

/** The entries of a ZIP (central directory): [{ name, size, method, offset, csize }]. */
export function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    out.push({ name: buf.subarray(p + 46, p + 46 + nameLen).toString('utf8'), size, csize, method, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of one ZIP entry (stored or deflated). */
export function zipRead(buf, entry) {
  const p = entry.offset;
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`bad local header for ${entry.name}`);
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const data = buf.subarray(start, start + entry.csize);
  return entry.method === 0 ? data : zlib.inflateRawSync(data);
}

/** Every string in an .xlsx (shared strings and inline strings, plus numbers as text), for content checks. */
export function xlsxText(file) {
  const buf = fs.readFileSync(file);
  return zipEntries(buf)
    .filter((e) => /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(e.name))
    .map((e) => zipRead(buf, e).toString('utf8').replace(/<[^>]+>/g, ' '))
    .join('\n');
}
