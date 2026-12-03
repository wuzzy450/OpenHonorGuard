// Minimal raw-DEFLATE decoder (RFC 1951), tolerant of streams that end without
// a final block. InstallShield cabinets store each file as a run of chunks that
// are flushed (Z_SYNC_FLUSH) but never finished, which DecompressionStream
// rejects as truncated, so the installer decodes them with this instead.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// Canonical Huffman table: counts per length + symbols sorted by code.
function build(lengths, n) {
  const count = new Uint16Array(16);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  count[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
  return { count, symbol };
}

let FIXED_LIT = null;
let FIXED_DIST = null;
function fixed() {
  if (!FIXED_LIT) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
    FIXED_LIT = build(l, 288);
    FIXED_DIST = build(new Uint8Array(30).fill(5), 30);
  }
}

class Out {
  constructor(size) { this.buf = new Uint8Array(size || 65536); this.n = 0; }
  grow(k) {
    if (this.n + k <= this.buf.length) return;
    let s = this.buf.length * 2;
    while (s < this.n + k) s *= 2;
    const b = new Uint8Array(s); b.set(this.buf.subarray(0, this.n)); this.buf = b;
  }
}

/**
 * Inflate raw deflate data. `out` (an Out) accumulates across calls so chunks
 * can reference earlier output (InstallShield chunks share no window, but this
 * keeps it correct either way). Returns when input runs out or a final block ends.
 */
export function inflateRaw(src, sizeHint) {
  const out = new Out(sizeHint);
  inflateInto(src, out);
  return out.buf.subarray(0, out.n);
}

export function createOutput(size) { return new Out(size); }

export function inflateInto(src, out) {
  let pos = 0, bit = 0, bitcnt = 0;
  const need = (n) => {
    while (bitcnt < n) {
      if (pos >= src.length) throw new RangeError('eof');
      bit |= src[pos++] << bitcnt; bitcnt += 8;
    }
  };
  const bits = (n) => { need(n); const v = bit & ((1 << n) - 1); bit >>>= n; bitcnt -= n; return v; };
  const decode = (h) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbol[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('inflate: bad code');
  };
  try {
    for (;;) {
      const last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bit = 0; bitcnt = 0;
        if (pos + 4 > src.length) return;
        const len = src[pos] | (src[pos + 1] << 8); pos += 4;
        const take = Math.min(len, src.length - pos);
        out.grow(take); out.buf.set(src.subarray(pos, pos + take), out.n); out.n += take; pos += take;
      } else if (type === 1 || type === 2) {
        let lit, dist;
        if (type === 1) { fixed(); lit = FIXED_LIT; dist = FIXED_DIST; }
        else {
          const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
          const cl = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
          const clh = build(cl, 19);
          const lens = new Uint8Array(hlit + hdist);
          for (let i = 0; i < hlit + hdist;) {
            const sym = decode(clh);
            if (sym < 16) lens[i++] = sym;
            else {
              let rep = 0, val = 0;
              if (sym === 16) { val = lens[i - 1]; rep = 3 + bits(2); }
              else if (sym === 17) rep = 3 + bits(3);
              else rep = 11 + bits(7);
              while (rep--) lens[i++] = val;
            }
          }
          lit = build(lens.subarray(0, hlit), hlit);
          dist = build(lens.subarray(hlit), hdist);
        }
        for (;;) {
          const sym = decode(lit);
          if (sym < 256) { out.grow(1); out.buf[out.n++] = sym; }
          else if (sym === 256) break;
          else {
            const s = sym - 257;
            const len = LEN_BASE[s] + bits(LEN_EXTRA[s]);
            const ds = decode(dist);
            const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
            out.grow(len);
            const b = out.buf;
            let from = out.n - d;
            if (from < 0) throw new Error('inflate: distance too far');
            for (let k = 0; k < len; k++) b[out.n++] = b[from++];
          }
        }
      } else throw new Error('inflate: bad block type');
      if (last) return;
    }
  } catch (e) {
    if (e instanceof RangeError) return; // ran out of input: unfinished (sync-flushed) stream
    throw e;
  }
}
