// InstallShield 5 cabinet reader (data1.cab with an embedded header, as on the
// KHG discs and the 1.1 patch). Layout follows libunshield's v5 code path:
//
//   common header (20 B): 'ISc(' | version | volume info | cab descriptor off | size
//   cab descriptor: file table offset (+0x0c), directory count (+0x1c),
//                   file count (+0x28), file group table (+0x3e), components
//   file table: u32 offsets (directories first, then files), relative to the
//               descriptor + file-table offset
//   file record: name off, dir index, flags, expanded size, compressed size,
//                0x14 reserved, data offset, md5
//   data: compressed files are runs of [u16 length][raw deflate, sync-flushed]
//
// Only what the game needs is implemented: one volume, zlib or stored files.

import { createOutput, inflateInto } from './inflate.js';

const SIG = 0x28635349; // 'ISc('
const FILE_SPLIT = 1;
const FILE_OBFUSCATED = 2;
const FILE_COMPRESSED = 4;
const FILE_INVALID = 8;

function cstr(bytes, off) {
  let end = off;
  while (end < bytes.length && bytes[end]) end++;
  return new TextDecoder('latin1').decode(bytes.subarray(off, end));
}

export class IsCab {
  constructor(bytes, name = 'data1.cab') {
    this.bytes = bytes;
    this.name = name;
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this._parse();
  }

  static isCab(bytes) {
    return bytes.length > 20 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === SIG;
  }

  _parse() {
    const v = this.v;
    if (v.getUint32(0, true) !== SIG) throw new Error(`${this.name}: not an InstallShield cabinet`);
    const descOff = v.getUint32(12, true);
    const ftOff = v.getUint32(descOff + 0x0c, true);
    const dirCount = v.getUint32(descOff + 0x1c, true);
    const fileCount = v.getUint32(descOff + 0x28, true);
    const base = descOff + ftOff;
    const table = (i) => v.getUint32(base + i * 4, true);

    this.dirs = [];
    for (let i = 0; i < dirCount; i++) this.dirs.push(cstr(this.bytes, base + table(i)));

    this.files = [];
    for (let i = 0; i < fileCount; i++) {
      const p = base + table(dirCount + i);
      const nameOff = v.getUint32(p, true);
      const dir = v.getUint32(p + 4, true);
      const flags = v.getUint16(p + 8, true);
      const size = v.getUint32(p + 10, true);
      const csize = v.getUint32(p + 14, true);
      const dataOff = v.getUint32(p + 18 + 0x14, true);
      if (flags & FILE_INVALID || !dataOff) continue;
      this.files.push({ index: i, name: cstr(this.bytes, base + nameOff), dir: this.dirs[dir] ?? '', flags, size, csize, dataOff });
    }

  }

  list() { return this.files.map((f) => ({ path: f.dir ? `${f.dir}/${f.name}` : f.name, size: f.size, file: f })); }

  extract(f) {
    if (f.flags & FILE_SPLIT) throw new Error(`${f.name}: split across volumes (unsupported)`);
    if (f.flags & FILE_OBFUSCATED) throw new Error(`${f.name}: obfuscated (unsupported)`);
    if (!(f.flags & FILE_COMPRESSED)) return this.bytes.slice(f.dataOff, f.dataOff + f.size);
    const out = createOutput(f.size);
    let p = f.dataOff;
    const end = f.dataOff + f.csize;
    while (p + 2 <= end && out.n < f.size) {
      const len = this.v.getUint16(p, true); p += 2;
      inflateInto(this.bytes.subarray(p, p + len), out);
      p += len;
    }
    if (out.n !== f.size) throw new Error(`${f.name}: expanded to ${out.n} bytes, expected ${f.size}`);
    return out.buf.subarray(0, f.size);
  }
}
