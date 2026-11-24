/** lib/zip.ts: names are plain (no folders) and unique, also for duplicates of names that needed cleaning. */
import { describe, expect, it } from 'vitest';
import { zip } from '../src/lib/zip.js';

/** The file names in the central directory. */
function names(buf: Buffer) {
  const out: string[] = [];
  for (let i = 0; i + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(i) !== 0x02014b50) continue;
    const len = buf.readUInt16LE(i + 28);
    out.push(buf.subarray(i + 46, i + 46 + len).toString('utf8'));
    i += 45 + len;
  }
  return out;
}

describe('zip names', () => {
  it('a duplicate of a name with slashes is cleaned too (no folder, no path climbing)', () => {
    const data = Buffer.from('x');
    const z = zip([{ name: '../Ravi/Kumar.pdf', data }, { name: '../Ravi/Kumar.pdf', data }, { name: 'a:b.pdf', data }, { name: 'a:b.pdf', data }, { name: 'a:b.pdf', data }]);
    const list = names(z);
    expect(list).toEqual(['.._Ravi_Kumar.pdf', '.._Ravi_Kumar (2).pdf', 'a_b.pdf', 'a_b (2).pdf', 'a_b (3).pdf']);
    for (const n of list) expect(n).not.toMatch(/[\/:]/);
  });
});
