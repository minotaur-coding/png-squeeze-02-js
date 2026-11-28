// png-squeeze entry (pure JS, no binaries): palette/grey colour reduction, per-row min-sum filter
// heuristic, best-of zlib strategies per variant.
// Deterministic: fixed options, no clock reads.
import { inflateSync, deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';


const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function decodeStored(file: string): { w: number; h: number; rgba: Uint8Array } {
  const buf = readFileSync(file);
  const w = (buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19];
  const h = (buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23];
  let pos = 8; const idat: Uint8Array[] = [];
  while (pos < buf.length - 4) {
    const len = (buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    if (type === 'IDAT') idat.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const total = idat.reduce((a, b) => a + b.length, 0);
  const z = new Uint8Array(total); let off = 0; for (const p of idat) { z.set(p, off); off += p.length; }
  const raw = inflateSync(z);
  const rgba = new Uint8Array(w * h * 4);
  const stride = w * 4 + 1;
  for (let y = 0; y < h; y++) rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * w * 4);
  return { w, h, rgba };
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
/** Filter selection: build candidates (per-row min-sum heuristic mix + each global filter type),
 *  probe each with level-1 deflate, keep the two best, re-probe those with level 6. */
function filterProbe(px: Uint8Array, w: number, h: number, bpp: number): Uint8Array {
  const stride = w * bpp;
  const mkRow = (ft: number, y: number, out: Uint8Array) => {
    out[y * (stride + 1)] = ft;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const c = px[row + x];
      const l = x >= bpp ? px[row + x - bpp] : 0;
      const u = y > 0 ? px[row - stride + x] : 0;
      const ul = y > 0 && x >= bpp ? px[row - stride + x - bpp] : 0;
      let v: number;
      switch (ft) {
        case 1: v = c - l; break;
        case 2: v = c - u; break;
        case 3: v = c - ((l + u) >> 1); break;
        case 4: v = c - paeth(l, u, ul); break;
        default: v = c;
      }
      out[y * (stride + 1) + 1 + x] = v & 0xff;
    }
  };
  const candidates: Uint8Array[] = [];
  {
    const out = new Uint8Array(h * (stride + 1));
    for (let y = 0; y < h; y++) {
      let bestFt = 0, bestSum = Infinity;
      const tmp = new Uint8Array(stride);
      for (let ft = 0; ft < 5; ft++) {
        let sum = 0;
        const row = y * stride;
        for (let x = 0; x < stride; x++) {
          const c = px[row + x];
          const l = x >= bpp ? px[row + x - bpp] : 0;
          const u = y > 0 ? px[row - stride + x] : 0;
          const ul = y > 0 && x >= bpp ? px[row - stride + x - bpp] : 0;
          let v: number;
          switch (ft) {
            case 1: v = c - l; break;
            case 2: v = c - u; break;
            case 3: v = c - ((l + u) >> 1); break;
            case 4: v = c - paeth(l, u, ul); break;
            default: v = c;
          }
          tmp[x] = v & 0xff;
          sum += v < 128 ? v : 256 - v;
        }
        if (ft === 4) sum -= sum >> 4; else if (ft === 2) sum -= sum >> 6;
        if (sum < bestSum) { bestSum = sum; bestFt = ft; out.set(tmp, y * (stride + 1) + 1); }
      }
      out[y * (stride + 1)] = bestFt;
    }
    candidates.push(out);
  }
  for (let ft = 0; ft < 5; ft++) {
    const out = new Uint8Array(h * (stride + 1));
    for (let y = 0; y < h; y++) mkRow(ft, y, out);
    candidates.push(out);
  }
  const ranked = candidates.map(c => ({ c, sz: deflateSync(c, { level: 1 }).length })).sort((a, b) => a.sz - b.sz);
  let bestBuf = ranked[0].c; let bestSize = Infinity;
  for (const { c } of ranked.slice(0, 2)) {
    const sz = deflateSync(c, { level: 6 }).length;
    if (sz < bestSize) { bestSize = sz; bestBuf = c; }
  }
  return bestBuf;
}
interface Candidates { ihdrColour: number; plte: Uint8Array | null; trns: Uint8Array | null; pixelData: Uint8Array; }
function buildVariants(w: number, h: number, rgba: Uint8Array): Candidates[] {
  const n = w * h;
  const map = new Map<number, number>();
  for (let i = 0; i < n * 4; i += 4) {
    const key = (rgba[i] << 24 | rgba[i + 1] << 16 | rgba[i + 2] << 8 | rgba[i + 3]) >>> 0;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  const uniq = map.size;
  const variants: Candidates[] = [];
  let grey = true, opaque = true;
  for (let i = 0; i < n * 4; i += 4) {
    if (rgba[i] !== rgba[i + 1] || rgba[i + 1] !== rgba[i + 2]) { grey = false; break; }
    if (rgba[i + 3] !== 255) opaque = false;
  }
  if (grey && opaque) {
    const g = new Uint8Array(n);
    for (let i = 0; i < n; i++) g[i] = rgba[i * 4];
    variants.push({ ihdrColour: 0, plte: null, trns: null, pixelData: filterProbe(g, w, h, 1) });
  }
  if (grey) {
    const ga = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { ga[i * 2] = rgba[i * 4]; ga[i * 2 + 1] = rgba[i * 4 + 3]; }
    variants.push({ ihdrColour: 4, plte: null, trns: null, pixelData: filterProbe(ga, w, h, 2) });
  }
  if (uniq <= 256) {
    const entries = [...map.keys()];
    const idx = new Map<number, number>(); entries.forEach((k, i) => idx.set(k, i));
    const pal = new Uint8Array(entries.length * 3);
    entries.forEach((k, i) => { pal[i * 3] = (k >>> 24) & 0xff; pal[i * 3 + 1] = (k >>> 16) & 0xff; pal[i * 3 + 2] = (k >>> 8) & 0xff; });
    const hasAlpha = entries.some(k => (k & 0xff) !== 0xff);
    const px = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24 | rgba[i * 4 + 1] << 16 | rgba[i * 4 + 2] << 8 | rgba[i * 4 + 3]) >>> 0;
      px[i] = idx.get(key)!;
    }
    const trns = hasAlpha ? (() => { const t = new Uint8Array(entries.length); entries.forEach((k, i) => t[i] = k & 0xff); return t; })() : null;
    variants.push({ ihdrColour: 3, plte: pal, trns, pixelData: filterProbe(px, w, h, 1) });
  }
  if (opaque) {
    const rgb = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) { rgb[i * 3] = rgba[i * 4]; rgb[i * 3 + 1] = rgba[i * 4 + 1]; rgb[i * 3 + 2] = rgba[i * 4 + 2]; }
    variants.push({ ihdrColour: 2, plte: null, trns: null, pixelData: filterProbe(rgb, w, h, 3) });
  }
  variants.push({ ihdrColour: 6, plte: null, trns: null, pixelData: filterProbe(rgba, w, h, 4) });
  return variants;
}
function encodePng(w: number, h: number, v: Candidates, idat: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = v.ihdrColour;
  const parts: Uint8Array[] = [chunk('IHDR', ihdr)];
  if (v.plte) parts.push(chunk('PLTE', v.plte));
  if (v.trns) parts.push(chunk('tRNS', v.trns));
  parts.push(chunk('IDAT', idat));
  parts.push(chunk('IEND', new Uint8Array(0)));
  const SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const total = 8 + parts.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total); let o = 0;
  out.set(SIG, o); o += 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function bestZlib(px: Uint8Array): Uint8Array {
  let best: Uint8Array | null = null; let bs = Infinity;
  for (const st of [0, 1, 2, 3]) {
    const d = deflateSync(px, { level: 9, strategy: st, memLevel: 9 });
    if (d.length < bs) { bs = d.length; best = d; }
  }
  return best!;
}
function bestDeflate(px: Uint8Array): Uint8Array {
  return bestZlib(px);
}
const ids = readdirSync(I).sort();
for (const id of ids) {
  const { w, h, rgba } = decodeStored(join(I, id, 'image.png'));
  const variants = buildVariants(w, h, rgba);
  let best: Uint8Array | null = null; let bestSize = Infinity;
  for (const v of variants) {
    const idat = bestDeflate(v.pixelData);
    const full = encodePng(w, h, v, idat);
    if (full.length < bestSize) { bestSize = full.length; best = full; }
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), best!);
}
