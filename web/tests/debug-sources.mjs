import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IsoSource, ZipSource, expandDiscs } from '../app/sources.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIPS = path.join(ROOT, 'a few different rips');
const read = async (n) => {
  const b = await readFile(path.join(RIPS, n));
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
};

const iso = await IsoSource.open(await read('Klingon Honour Guard Disc 1.iso'), 'iso1');
const z = await ZipSource.open(
  await read('Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD1-US-Edition.zip'),
  'zip1',
);
const exp = await expandDiscs([z]);

for (const s of [iso, ...exp]) {
  console.log('==', s.name, s.layout ?? '', s.list().length, 'entries');
  for (const e of s.list().slice(0, 10)) console.log('   ', JSON.stringify(e.path), e.size);
  const pkgs = s.list().filter((e) => /\.(u|utx|unr|uax|umx)$/i.test(e.path));
  console.log('   packages:', pkgs.length, pkgs.slice(0, 5).map((e) => e.path));
  const dirs = [...new Set(s.list().map((e) => e.path.split('/')[0]))];
  console.log('   top dirs:', dirs.slice(0, 12));
}
