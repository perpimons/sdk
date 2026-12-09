// LZ4 frame decoder (https://github.com/lz4/lz4/blob/dev/doc/lz4_Frame_format.md), enough for Hyperliquid's daily
// stats files. Block and content checksums are verified.

const MAGIC = 0x184d2204;

export class Lz4Error extends Error {}

const PRIME1 = 2654435761;
const PRIME2 = 2246822519;
const PRIME3 = 3266489917;
const PRIME4 = 668265263;
const PRIME5 = 374761393;

const rotl = (x: number, r: number) => ((x << r) | (x >>> (32 - r))) >>> 0;
const mul = (a: number, b: number) => Math.imul(a, b) >>> 0;
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;

export function xxh32(data: Uint8Array, seed = 0): number {
  let i = 0;
  const len = data.length;
  let h: number;
  if (len >= 16) {
    let v1 = (seed + PRIME1 + PRIME2) >>> 0;
    let v2 = (seed + PRIME2) >>> 0;
    let v3 = seed >>> 0;
    let v4 = (seed - PRIME1) >>> 0;
    for (; i + 16 <= len; i += 16) {
      v1 = mul(rotl((v1 + mul(u32(data, i), PRIME2)) >>> 0, 13), PRIME1);
      v2 = mul(rotl((v2 + mul(u32(data, i + 4), PRIME2)) >>> 0, 13), PRIME1);
      v3 = mul(rotl((v3 + mul(u32(data, i + 8), PRIME2)) >>> 0, 13), PRIME1);
      v4 = mul(rotl((v4 + mul(u32(data, i + 12), PRIME2)) >>> 0, 13), PRIME1);
    }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) >>> 0;
  } else {
    h = (seed + PRIME5) >>> 0;
  }
  h = (h + len) >>> 0;
  for (; i + 4 <= len; i += 4) h = mul(rotl((h + mul(u32(data, i), PRIME3)) >>> 0, 17), PRIME4);
  for (; i < len; i++) h = mul(rotl((h + mul(data[i]!, PRIME5)) >>> 0, 11), PRIME1);
  h = mul(h ^ (h >>> 15), PRIME2);
  h = mul(h ^ (h >>> 13), PRIME3);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Builder files decompress to tens of megabytes; anything past this is a malformed or hostile frame. */
export const MAX_OUTPUT = 512 * 1024 * 1024;

class Output {
  buf: Uint8Array;
  len = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(Math.min(Math.max(size, 1024), 64 * 1024 * 1024));
  }
  reserve(n: number) {
    if (this.len + n > MAX_OUTPUT) throw new Lz4Error("output exceeds the size limit");
    if (this.len + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
}

function decodeBlock(src: Uint8Array, out: Output) {
  let i = 0;
  const extend = (length: number) => {
    let b: number;
    do {
      if (i >= src.length) throw new Lz4Error("length runs past the block");
      b = src[i++]!;
      length += b;
    } while (b === 255);
    return length;
  };
  while (i < src.length) {
    const token = src[i++]!;
    let lit = token >>> 4;
    if (lit === 15) lit = extend(lit);
    if (i + lit > src.length) throw new Lz4Error("literal overruns block");
    out.reserve(lit);
    out.buf.set(src.subarray(i, i + lit), out.len);
    out.len += lit;
    i += lit;
    if (i >= src.length) break;

    if (i + 2 > src.length) throw new Lz4Error("match offset runs past the block");
    const offset = src[i]! | (src[i + 1]! << 8);
    i += 2;
    if (offset === 0 || offset > out.len) throw new Lz4Error("bad match offset");
    let match = (token & 15) + 4;
    if ((token & 15) === 15) match = extend(match);
    out.reserve(match);
    let from = out.len - offset;
    for (let k = 0; k < match; k++) out.buf[out.len++] = out.buf[from++]!;
  }
}

export function decompressFrame(input: Uint8Array): Uint8Array {
  if (input.length < 7 || u32(input, 0) !== MAGIC) throw new Lz4Error("not an LZ4 frame");
  const flg = input[4]!;
  if (flg >>> 6 !== 1) throw new Lz4Error("unsupported frame version");
  const blockChecksum = (flg & 0x10) !== 0;
  const hasContentSize = (flg & 0x08) !== 0;
  const contentChecksum = (flg & 0x04) !== 0;
  const hasDict = (flg & 0x01) !== 0;
  if (hasDict) throw new Lz4Error("dictionaries are not supported");

  let i = 6;
  let size = input.length * 4;
  if (hasContentSize) {
    size = u32(input, i) + u32(input, i + 4) * 2 ** 32;
    i += 8;
  }
  const hc = input[i]!;
  if (((xxh32(input.subarray(4, i)) >>> 8) & 0xff) !== hc) throw new Lz4Error("bad header checksum");
  i += 1;

  const out = new Output(size);
  for (;;) {
    if (i + 4 > input.length) throw new Lz4Error("truncated frame");
    const word = u32(input, i);
    i += 4;
    if (word === 0) break;
    const raw = (word & 0x80000000) !== 0;
    const n = word & 0x7fffffff;
    if (i + n > input.length) throw new Lz4Error("truncated block");
    const block = input.subarray(i, i + n);
    i += n;
    if (blockChecksum) {
      if (u32(input, i) !== xxh32(block)) throw new Lz4Error("bad block checksum");
      i += 4;
    }
    if (raw) {
      out.reserve(n);
      out.buf.set(block, out.len);
      out.len += n;
    } else {
      decodeBlock(block, out);
    }
  }
  const result = out.buf.subarray(0, out.len);
  if (hasContentSize && out.len !== size) throw new Lz4Error("content size does not match the header");
  if (contentChecksum) {
    if (u32(input, i) !== xxh32(result)) throw new Lz4Error("bad content checksum");
  }
  return result;
}
