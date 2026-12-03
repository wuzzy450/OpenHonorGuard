// Verifies the data-source layer against the real rips in this install.
//
//   node --max-old-space-size=6144 web/tests/sources.test.mjs
//
// Reads the ISO and ZIP rips from "a few different rips", expands BIN/CUE disc
// images inside them, and reports what the port would mount — including Unreal
// package versions, so patch-level handling is checkable without a browser.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipSource, IsoSource, buildTree, expandDiscs, readPackageVersion } from '../app/sources.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIPS = path.join(ROOT, 'a few different rips');

async function loadFile(name, Kind) {
  const file = path.join(RIPS, name);
  const buf = await readFile(file);
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const t0 = Date.now();
  const src = await Kind.open(bytes, name);
  console.log(`\n${name}`);
  console.log(`  parsed in ${Date.now() - t0} ms, ${src.list().length} entries`);
  for (const e of src.list().slice(0, 4)) console.log(`    ${e.path} (${e.size} b)`);
  return src;
}

const sources = [
  await loadFile('Klingon Honour Guard Disc 1.iso', IsoSource),
  await loadFile('Klingon Honour Guard Disc 2.iso', IsoSource),
  await loadFile('Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD1-US-Edition.zip', ZipSource),
  await loadFile('Star-Trek-The-Next-Generation-Klingon-Honor-Guard_Win_EN_CD2-US-Edition.zip', ZipSource),
];

console.log('\n--- expanding disc images (BIN/CUE) ---');
const expanded = await expandDiscs(sources);
for (const s of expanded) {
  console.log(`  ${s.name}: ${s.list().length} entries`);
}

console.log('\n--- merged tree (what the port would mount) ---');
const tree = buildTree(expanded);
for (const [dir, files] of Object.entries(tree)) {
  const mb = (files.reduce((n, f) => n + (f.size ?? 0), 0) / 1048576).toFixed(1);
  console.log(`  ${dir}: ${files.length} files, ${mb} MB`);
}

const pick = (dir, re) => tree[dir].find((f) => re.test(f.rel));
const check = async (dir, re) => {
  const f = pick(dir, re);
  if (!f) return `${re}: MISSING`;
  const v = readPackageVersion(await f.source.bytes_(f.path));
  return `${f.rel}: v${v ?? '?(not a package)'}`;
};

console.log('\n--- package checks ---');
for (const [dir, re] of [
  ['System', /^Core\.u$/i],
  ['System', /^Engine\.u$/i],
  ['System', /^Klingons\.u$/i],
  ['Maps', /^Entry\.unr$/i],
  ['Maps', /^M02\.unr$/i],
  ['Textures', /^Klingon_03\.utx$/i],
]) {
  console.log(`  ${await check(dir, re)}`);
}

const has11 = tree.System.some((f) => /^Khg\.exe$/i.test(f.rel));
const has10 = tree.System.some((f) => /^Klingons\.exe$/i.test(f.rel));
const inis = tree.System.filter((f) => /\.ini$/i.test(f.rel)).map((f) => f.rel);
console.log(`\n  patch level: ${has11 ? '1.1 (Khg.exe)' : has10 ? '1.0 (Klingons.exe)' : 'unknown'}`);
console.log(`  ini files: ${inis.join(', ') || 'none'}`);
console.log(`  avi count: ${tree.Avi.length}`);
