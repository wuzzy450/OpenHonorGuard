import { readFile } from 'node:fs/promises';
import { IsoSource, ZipSource, expandDiscs } from '../app/sources.js';
const iso1 = await IsoSource.open(new Uint8Array(await readFile('a few different rips/Klingon Honour Guard Disc 1.iso')), 'd1');
const iso2 = await IsoSource.open(new Uint8Array(await readFile('a few different rips/Klingon Honour Guard Disc 2.iso')), 'd2');
const z = await ZipSource.open(new Uint8Array(await readFile('a few different rips/Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD1-US-Edition.zip')), 'z1');
const [zb] = await expandDiscs([z]);
for (const s of [iso1, iso2, zb]) {
  const l = s.list();
  console.log(`\n== ${s.name}: ${l.length} entries`);
  const interesting = l.filter(e => /\.(cab|hdr|exe|avi|u|unr|utx|uax|umx|ogg|wav)$/i.test(e.path));
  for (const e of interesting.slice(0, 25)) console.log(`   ${e.path}  (${(e.size/1048576).toFixed(1)} MB)`);
  const dirs = {};
  for (const e of l) { const d = e.path.split('/')[0]; dirs[d] = (dirs[d]||0)+1; }
  console.log('   top-level:', Object.entries(dirs).slice(0,15).map(([k,v])=>`${k}(${v})`).join(' '));
}
// peek at archive magic
for (const s of [iso1, zb]) {
  const cab = s.list().find(e => /data1\.cab$/i.test(e.path));
  if (!cab) continue;
  const b = await s.bytes_(cab.path);
  const magic = Array.from(b.subarray(0,4)).map(c=>String.fromCharCode(c)).join('');
  console.log(`\n${s.name} ${cab.path}: magic=${JSON.stringify(magic)} hex=${Array.from(b.subarray(0,16)).map(c=>c.toString(16).padStart(2,'0')).join(' ')}`);
  const hdr = s.list().find(e => /data1\.hdr$/i.test(e.path));
  console.log(`   data1.hdr present: ${!!hdr}`);
}
