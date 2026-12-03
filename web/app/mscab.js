// Minimal Microsoft Cabinet (MSCF) reader: stored and MSZIP folders only.
// The standalone 1.1 patch (khg_v11.exe) is an InstallShield web package whose
// payload is an MS cabinet holding the real patch cabinet, data1.cab.

import { createOutput, inflateInto } from './inflate.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** Every plausible MS cabinet embedded in `b` (an .exe may hold false "MSCF" hits). */
export function findMsCabs(b) {
  const out = [];
  for (let i = 0; i + 36 <= b.length; i++) {
    if (b[i] !== 0x4d || b[i + 1] !== 0x53 || b[i + 2] !== 0x43 || b[i + 3] !== 0x46) continue;
    const size = u32(b, i + 8), coffFiles = u32(b, i + 16);
    if (u32(b, i + 4) !== 0 || size < 36 || i + size > b.length || coffFiles >= size || b[i + 25] !== 1) continue;
    out.push(b.subarray(i, i + size));
  }
  return out;
}

/** List and extract files of one cabinet. */
export function openMsCab(b) {
  const flags = u16(b, 30);
  let o = 36, cbFolderRes = 0, cbDataRes = 0;
  if (flags & 4) { const cbHeaderRes = u16(b, 36); cbFolderRes = b[38]; cbDataRes = b[39]; o = 40 + cbHeaderRes; }
  if (flags & 1) { o = b.indexOf(0, o) + 1; o = b.indexOf(0, o) + 1; }
  if (flags & 2) { o = b.indexOf(0, o) + 1; o = b.indexOf(0, o) + 1; }
  const folders = [];
  for (let i = 0, n = u16(b, 26); i < n; i++, o += 8 + cbFolderRes) {
    folders.push({ start: u32(b, o), blocks: u16(b, o + 4), type: u16(b, o + 6) & 0xf, data: null });
  }
  const files = [];
  o = u32(b, 16);
  for (let i = 0, n = u16(b, 28); i < n; i++) {
    const end = b.indexOf(0, o + 16);
    const name = new TextDecoder('latin1').decode(b.subarray(o + 16, end)).replace(/\\/g, '/').replace(/^\//, '');
    files.push({ name, size: u32(b, o), offset: u32(b, o + 4), folder: u16(b, o + 8) });
    o = end + 1;
  }
  const folderData = (f) => {
    if (f.data) return f.data;
    if (f.type !== 0 && f.type !== 1) throw new Error(`cab: unsupported compression ${f.type}`);
    const out = createOutput(1 << 20);
    let p = f.start;
    for (let k = 0; k < f.blocks; k++) {
      const cb = u16(b, p + 4);
      const d = b.subarray(p + 8 + cbDataRes, p + 8 + cbDataRes + cb);
      if (f.type === 0) { out.grow(cb); out.buf.set(d, out.n); out.n += cb; }
      else {
        if (d[0] !== 0x43 || d[1] !== 0x4b) throw new Error('cab: bad MSZIP block');
        inflateInto(d.subarray(2), out); // history carries over between blocks
      }
      p += 8 + cbDataRes + cb;
    }
    return (f.data = out.buf.subarray(0, out.n));
  };
  return {
    files,
    extract(name) {
      const e = files.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!e) return null;
      return folderData(folders[e.folder]).subarray(e.offset, e.offset + e.size);
    },
  };
}

/** The InstallShield patch cabinet (data1.cab) inside a patch .exe, or null. */
export function patchCabFromExe(b) {
  for (const cab of findMsCabs(b)) {
    try {
      const c = openMsCab(cab);
      const d = c.files.find((f) => /(^|\/)data1\.cab$/i.test(f.name));
      if (d) return c.extract(d.name);
    } catch { /* not this one */ }
  }
  return null;
}
