// Data sources for the KHG web port.
//
// The port never ships game data. It reads whatever the user already owns, in
// whatever shape it happens to be in:
//
//   * an extracted install folder            (File System Access API)
//   * a ZIP of a disc rip                    (central directory + DecompressionStream)
//   * an .iso disc image                     (ISO9660, Joliet aware)
//   * a .cue/.bin rip (common in archive dumps) — raw CD sectors, 2048/2352
//
// All of them reduce to a list of {path, bytes()} entries which `buildTree`
// normalises into the layout the engine expects (System/, Maps/, Textures/,
// Sounds/, Music/, Avi/) regardless of how the disc was authored. When several
// sources provide the same file, the higher Unreal package version wins, so a
// 1.1 patch overlay beats a 1.0 disc without the user sorting anything out.

const UE1_MAGIC = 0x9e2a83c1;
const PKG_EXT = /\.(u|utx|unr|uax|umx|int|ini)$/i;
const DISC_ROOT_DIRS = ['System', 'Maps', 'Textures', 'Sounds', 'Music', 'Avi', 'Patch', 'Help'];
const BLOCK = 2048;

// ---------------------------------------------------------------- zip --------

const SIG_EOCD = 0x06054b50;
const SIG_CEN = 0x02014b50;

export class ZipSource {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.entries = [];
    this.name = 'zip';
  }

  static async open(bytes, name) {
    const z = new ZipSource(bytes);
    z.name = name ?? 'zip';
    z._readCentralDirectory();
    return z;
  }

  _readCentralDirectory() {
    const v = this.view;
    let eocd = -1;
    const floor = Math.max(0, this.bytes.length - 65558);
    for (let i = this.bytes.length - 22; i >= floor; i--) {
      if (v.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip: no end-of-central-directory record');
    const count = v.getUint16(eocd + 10, true);
    let off = v.getUint32(eocd + 16, true);

    for (let i = 0; i < count; i++) {
      if (off + 46 > this.bytes.length) break;
      if (v.getUint32(off, true) !== SIG_CEN) break;
      const method = v.getUint16(off + 10, true);
      const compSize = v.getUint32(off + 20, true);
      const size = v.getUint32(off + 24, true);
      const nameLen = v.getUint16(off + 28, true);
      const extraLen = v.getUint16(off + 30, true);
      const commentLen = v.getUint16(off + 32, true);
      const localOff = v.getUint32(off + 42, true);
      const name = new TextDecoder('utf-8').decode(this.bytes.subarray(off + 46, off + 46 + nameLen));
      if (!name.endsWith('/')) this.entries.push({ name, method, compSize, size, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
  }

  list() {
    return this.entries.map((e) => ({ path: e.name, size: e.size }));
  }

  async bytes_(path) {
    const e = this.entries.find((x) => x.name.toLowerCase() === path.toLowerCase());
    if (!e) throw new Error(`zip: no entry ${path}`);
    const v = this.view;
    const nameLen = v.getUint16(e.localOff + 26, true);
    const extraLen = v.getUint16(e.localOff + 28, true);
    const start = e.localOff + 30 + nameLen + extraLen;
    const raw = this.bytes.subarray(start, start + e.compSize);
    if (e.method === 0) return raw;
    if (e.method !== 8) throw new Error(`zip: unsupported compression method ${e.method}`);
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
}

// ------------------------------------------------------- iso / cd image ------

// Byte layouts seen in practice: plain .iso (2048-byte sectors, data at 0) and
// raw CD dumps (2352-byte sectors, 2048 user bytes at offset 16 for Mode 1 or
// 24 for Mode 2 / Form 1).
const LAYOUTS = [
  { sector: 2048, data: 0 },
  { sector: 2352, data: 16 },
  { sector: 2352, data: 24 },
  { sector: 2336, data: 8 },
];

export class IsoSource {
  constructor(bytes, name, layout) {
    this.bytes = bytes;
    this.name = name ?? 'iso';
    this.layout = layout;
    this.entries = [];
  }

  /** Detect the sector layout by looking for the primary volume descriptor. */
  static probe(bytes) {
    const probeAt = (layout) => {
      const p = 16 * layout.sector + layout.data;
      if (p + 6 > bytes.length) return false;
      if (bytes[p] !== 1) return false;
      return String.fromCharCode(bytes[p + 1], bytes[p + 2], bytes[p + 3], bytes[p + 4], bytes[p + 5]) === 'CD001';
    };
    return LAYOUTS.find(probeAt) ?? null;
  }

  static async open(bytes, name) {
    const layout = IsoSource.probe(bytes);
    if (!layout) throw new Error('no ISO9660 volume descriptor found (not a disc image?)');
    const iso = new IsoSource(bytes, name, layout);
    iso._read();
    return iso;
  }

  /** Read `size` bytes starting at logical block `block`. */
  readRange(block, size) {
    const { sector, data } = this.layout;
    if (sector === BLOCK && data === 0) return this.bytes.subarray(block * BLOCK, block * BLOCK + size);
    const out = new Uint8Array(size);
    let done = 0;
    while (done < size) {
      const b = block + Math.floor(done / BLOCK);
      const within = done % BLOCK;
      const start = b * sector + data + within;
      const chunk = Math.min(BLOCK - within, size - done);
      out.set(this.bytes.subarray(start, start + chunk), done);
      done += chunk;
    }
    return out;
  }

  _descriptor(block) {
    const bytes = this.readRange(block, BLOCK);
    return { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  }

  _read() {
    // Volume descriptors occupy blocks 16..; type 1 = primary, type 2 = secondary.
    // Only treat a type-2 descriptor as Joliet when it carries the UCS-2 escape
    // sequences (%/@, %/C, %/E); otherwise its "names" are plain ASCII and
    // decoding them as UTF-16 produces garbage.
    let primary = -1;
    let joliet = -1;
    for (let block = 16; block < 48; block++) {
      const { bytes } = this._descriptor(block);
      if (String.fromCharCode(bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]) !== 'CD001') break;
      const type = bytes[0];
      if (type === 1) primary = block;
      else if (type === 2) {
        const esc = String.fromCharCode(bytes[88], bytes[89], bytes[90]);
        const jolietLevel = bytes[90];
        if (esc.startsWith('%/') && (jolietLevel === 0x40 || jolietLevel === 0x43 || jolietLevel === 0x45)) {
          joliet = block;
        }
      } else if (type === 255) break;
    }
    if (primary < 0) throw new Error('ISO9660 primary volume descriptor missing');

    const useBlock = joliet >= 0 ? joliet : primary;
    const { bytes: pvd } = this._descriptor(useBlock);
    const view = new DataView(pvd.buffer, pvd.byteOffset, pvd.byteLength);
    // Root directory record is at offset 156 in the volume descriptor.
    const rdr = 156;
    const extent = view.getUint32(rdr + 2, true);
    const size = view.getUint32(rdr + 10, true);
    this._walk(extent, size, '', joliet >= 0, 0);
  }

  _walk(block, size, prefix, isJoliet, depth) {
    if (depth > 32) return;
    const bytes = this.readRange(block, size);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let off = 0;
    while (off + 33 <= bytes.length) {
      const recLen = bytes[off];
      if (recLen === 0) { // records never straddle blocks
        off = (Math.floor(off / BLOCK) + 1) * BLOCK;
        continue;
      }
      if (off + recLen > bytes.length) break;
      const childExtent = view.getUint32(off + 2, true);
      const childSize = view.getUint32(off + 10, true);
      const flags = bytes[off + 25];
      const nameLen = bytes[off + 32];
      // "." and ".." are 1-byte records 0x00 / 0x01 in both encodings.
      const selfOrParent = nameLen === 1 && (bytes[off + 33] === 0 || bytes[off + 33] === 1);
      if (!selfOrParent && nameLen > 0) {
        const raw = bytes.subarray(off + 33, off + 33 + nameLen);
        // Joliet stores names as UCS-2 (big-endian); plain ISO9660 is ASCII.
        let nm = isJoliet
          ? new TextDecoder('utf-16be').decode(raw)
          : new TextDecoder('utf-8').decode(raw);
        nm = nm.replace(/;\d+$/, '').replace(/\u0000/g, '').trim();
        if (nm && nm !== '.' && nm !== '..') {
          const p = prefix ? `${prefix}/${nm}` : nm;
          if (flags & 2) this._walk(childExtent, childSize, p, isJoliet, depth + 1);
          else this.entries.push({ name: p, block: childExtent, size: childSize });
        }
      }
      off += recLen;
    }
  }

  list() {
    return this.entries.map((e) => ({ path: e.name, size: e.size }));
  }

  async bytes_(path) {
    const e = this.entries.find((x) => x.name.toLowerCase() === path.toLowerCase());
    if (!e) throw new Error(`iso: no entry ${path}`);
    return this.readRange(e.block, e.size);
  }
}

// ------------------------------------------------------------ helpers --------

export function readPackageVersion(bytes) {
  if (!bytes || bytes.length < 8) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== UE1_MAGIC) return null;
  return v.getUint16(4, true);
}

/**
 * Expand archive sources that contain disc images. A .bin next to a .cue is a
 * CD dump, so it gets mounted as its own ISO9660 source rather than being
 * ignored as an unknown file.
 */
export async function expandDiscs(sources) {
  const out = [];
  for (const src of sources) {
    const listing = src.list();
    const hasCue = listing.some((e) => /\.cue$/i.test(e.path));
    const bins = listing.filter((e) => /\.(bin|iso)$/i.test(e.path));
    if (hasCue && bins.length) {
      for (const bin of bins) {
        try {
          const bytes = await src.bytes_(bin.path);
          out.push(await IsoSource.open(bytes, `${src.name}:${bin.path}`));
        } catch (err) {
          console.warn(`could not mount ${bin.path}: ${err.message}`);
        }
      }
    } else {
      out.push(src);
    }
  }
  return out;
}

/** Normalise arbitrary source paths into the layout the engine expects. */
export function buildTree(sources) {
  const files = new Map();

  const consider = (dir, rel, entry) => {
    const key = `${dir}/${rel}`.toLowerCase();
    const prev = files.get(key);
    if (!prev) { files.set(key, { dir, rel, entry }); return; }
    if (entry.version != null && (prev.entry.version ?? -1) < entry.version) {
      files.set(key, { dir, rel, entry });
    }
  };

  for (const src of sources) {
    for (const item of src.list()) {
      const parts = item.path.split('/').filter(Boolean);
      const base = parts[parts.length - 1];
      if (!PKG_EXT.test(base)) continue;

      let dir = null;
      for (let i = parts.length - 2; i >= 0; i--) {
        const hit = DISC_ROOT_DIRS.find((d) => d.toLowerCase() === parts[i].toLowerCase());
        if (hit) { dir = hit; break; }
      }
      if (!dir) {
        if (/\.unr$/i.test(base)) dir = 'Maps';
        else if (/\.(uax|umx|utx)$/i.test(base)) continue; // ambiguous without a folder
        else if (/\.(u|int|ini)$/i.test(base)) dir = 'System';
        else continue;
      }
      consider(dir, base, { source: src, path: item.path, size: item.size });
    }
  }

  const tree = { System: [], Maps: [], Textures: [], Sounds: [], Music: [], Avi: [] };
  for (const f of files.values()) if (tree[f.dir]) tree[f.dir].push({ rel: f.rel, ...f.entry });
  for (const k of Object.keys(tree)) tree[k].sort((a, b) => a.rel.localeCompare(b.rel));
  return tree;
}
