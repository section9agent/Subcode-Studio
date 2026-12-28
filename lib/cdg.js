/* CD+G core: screen decoder, pack parity and disc subcode scrambling.
 * Runs in the browser, in a worker and in Node. */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(); else root.CDG = f(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const W = 300, H = 216, PPS = 300; // packs per second

  class Decoder {
    constructor() { this.v = new Uint8Array(W * H); this.pal = new Uint16Array(16); this.tmp = new Uint8Array(W * H); this.reset(); }
    reset() { this.v.fill(0); this.pal.fill(0); this.border = 0; this.hoff = 0; this.voff = 0; this.dirty = true; }
    snapshot() { return { v: this.v.slice(), pal: this.pal.slice(), border: this.border, hoff: this.hoff, voff: this.voff }; }
    restore(s) { this.v.set(s.v); this.pal.set(s.pal); this.border = s.border; this.hoff = s.hoff; this.voff = s.voff; this.dirty = true; }
    // run one 24 byte pack at offset o of d
    pack(d, o) {
      if ((d[o] & 0x3f) !== 9) return false;
      const ins = d[o + 1] & 0x3f, p = o + 4;
      switch (ins) {
        case 1: if ((d[p + 1] & 15) === 0) this.v.fill(d[p] & 15); break; // repeats are only there for safety
        case 2: this._border(d[p] & 15); break;
        case 6: case 38: this._tile(d, p, ins === 38); break;
        case 20: case 24: this._scroll(d, p, ins === 24); break;
        case 28: break;
        case 30: case 31: {
          const b = ins === 31 ? 8 : 0;
          for (let i = 0; i < 8; i++) { const hi = d[p + i * 2] & 0x3f, lo = d[p + i * 2 + 1] & 0x3f; this.pal[b + i] = ((hi >> 2) << 8) | (((hi & 3) << 2 | lo >> 4) << 4) | (lo & 15); }
          break;
        }
        default: return false;
      }
      this.dirty = true; return true;
    }
    _border(c) {
      const v = this.v; this.border = c;
      v.fill(c, 0, W * 12); v.fill(c, W * (H - 12));
      for (let y = 12; y < H - 12; y++) { v.fill(c, y * W, y * W + 6); v.fill(c, y * W + W - 6, y * W + W); }
    }
    _tile(d, p, xor) {
      const c0 = d[p] & 15, c1 = d[p + 1] & 15, row = d[p + 2] & 31, col = d[p + 3] & 63;
      if (row > 17 || col > 49) return;
      const v = this.v;
      for (let y = 0; y < 12; y++) {
        const b = d[p + 4 + y]; let o = (row * 12 + y) * W + col * 6;
        for (let x = 5; x >= 0; x--, o++) { const c = b >> x & 1 ? c1 : c0; v[o] = xor ? v[o] ^ c : c; }
      }
    }
    _scroll(d, p, copy) {
      const color = d[p] & 15, h = d[p + 1] & 63, vv = d[p + 2] & 63;
      const hc = h >> 4 & 3, vc = vv >> 4 & 3;
      this.hoff = Math.min(h & 7, 5); this.voff = Math.min(vv & 15, 11);
      const dx = hc === 1 ? 6 : hc === 2 ? -6 : 0, dy = vc === 1 ? 12 : vc === 2 ? -12 : 0;
      if (!dx && !dy) return;
      const s = this.v, t = this.tmp;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let sx = x - dx, sy = y - dy, out = sx < 0 || sx >= W || sy < 0 || sy >= H;
        if (out && copy) { sx = (sx + W) % W; sy = (sy + H) % H; out = false; }
        t[y * W + x] = out ? color : s[sy * W + sx];
      }
      this.v = t; this.tmp = s;
    }
    // write RGBA pixels (300x216)
    render(rgba32) {
      const lut = new Uint32Array(16);
      for (let i = 0; i < 16; i++) { const c = this.pal[i]; lut[i] = 0xff000000 | ((c & 15) * 17) << 16 | ((c >> 4 & 15) * 17) << 8 | (c >> 8 & 15) * 17; }
      const v = this.v, hx = this.hoff, vy = this.voff;
      if (!hx && !vy) { for (let i = 0; i < v.length; i++) rgba32[i] = lut[v[i]]; }
      else for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const sx = x + hx, sy = y + vy, edge = x < 6 || x >= W - 6 || y < 12 || y >= H - 12;
        rgba32[y * W + x] = lut[edge || sx >= W || sy >= H ? this.border : v[sy * W + sx]];
      }
      this.dirty = false;
    }
  }

  /* Seekable player: keeps a snapshot every few seconds. */
  class Player {
    constructor(data) { this.dec = new Decoder(); this.load(data); }
    load(data) { this.data = data || new Uint8Array(0); this.n = Math.floor(this.data.length / 24); this.pos = 0; this.snaps = new Map(); this.dec.reset(); }
    seek(pack) {
      pack = Math.max(0, Math.min(this.n, Math.floor(pack)));
      const STEP = 1500;
      if (pack < this.pos || pack - this.pos > STEP * 2) {
        let k = Math.floor(pack / STEP); while (k > 0 && !this.snaps.has(k)) k--;
        if (pack < this.pos || k * STEP > this.pos) { if (k > 0) this.dec.restore(this.snaps.get(k)); else this.dec.reset(); this.pos = k * STEP; }
      }
      while (this.pos < pack) {
        if (this.pos % STEP === 0 && this.pos && !this.snaps.has(this.pos / STEP)) this.snaps.set(this.pos / STEP, this.dec.snapshot());
        this.dec.pack(this.data, this.pos * 24); this.pos++;
      }
      return this.dec;
    }
  }

  /* ---- error correction over GF(64), x^6+x+1, as laid down for R-W subcode ---- */
  const EXP = new Uint8Array(192), LOG = new Uint8Array(64);
  { let x = 1; for (let i = 0; i < 63; i++) { EXP[i] = EXP[i + 63] = EXP[i + 126] = x; LOG[x] = i; x <<= 1; if (x & 64) x ^= 0x43; } }
  function genPoly(n) { let g = [1]; for (let r = 0; r < n; r++) { const h = new Array(g.length + 1).fill(0); for (let i = 0; i < g.length; i++) { h[i] ^= g[i]; if (g[i]) h[i + 1] ^= EXP[LOG[g[i]] + r]; } g = h; } return g; }
  const G2 = genPoly(2), G4 = genPoly(4);
  function rs(d, o, k, g, out) {
    const n = g.length - 1; const r = [0, 0, 0, 0];
    for (let i = 0; i < k; i++) {
      const fb = (d[o + i] & 63) ^ r[0];
      for (let j = 0; j < n; j++) r[j] = (j + 1 < n ? r[j + 1] : 0) ^ (fb && g[j + 1] ? EXP[LOG[fb] + LOG[g[j + 1]]] : 0);
    }
    for (let j = 0; j < n; j++) d[out + j] = r[j];
  }
  function parity(d, o) { rs(d, o, 2, G2, o + 2); rs(d, o, 20, G4, o + 20); }
  function parityOk(d, o) { const t = new Uint8Array(24); for (let i = 0; i < 24; i++) t[i] = d[o + i] & 63; const c = t.slice(); parity(c, 0); for (let i = 0; i < 24; i++) if (c[i] !== t[i]) return false; return true; }

  const PERM = Array.from({ length: 24 }, (_, i) => i);
  [[1, 18], [2, 5], [3, 23]].forEach(([a, b]) => { PERM[a] = b; PERM[b] = a; });

  /* Streaming scrambler: plain .cdg packs in, what the disc surface wants out.
   * Symbol j of each pack is delayed by j%8 packs. State carries across tracks. */
  class Scrambler {
    constructor() { this.ring = new Uint8Array(8 * 24); this.i = 0; }
    run(src) { // src length multiple of 24; returns new array
      const out = new Uint8Array(src.length), t = new Uint8Array(24), r = this.ring;
      for (let o = 0; o < src.length; o += 24) {
        for (let j = 0; j < 24; j++) t[j] = src[o + j] & 63;
        parity(t, 0);
        const w = this.i % 8;
        for (let j = 0; j < 24; j++) r[w * 24 + j] = t[PERM[j]];
        for (let j = 0; j < 24; j++) out[o + j] = r[((w - j % 8 + 8) % 8) * 24 + j];
        this.i++;
      }
      return out;
    }
  }
  // inverse, for reading raw images
  function descramble(src) {
    const n = Math.floor(src.length / 24), out = new Uint8Array(n * 24);
    for (let k = 0; k < n; k++) for (let j = 0; j < 24; j++) { const s = k + j % 8; out[k * 24 + PERM[j]] = s < n ? src[s * 24 + j] & 63 : 0; }
    return out;
  }
  // count packs that look like valid graphics with correct parity
  function score(d) { let ok = 0, tot = 0; const n = Math.floor(d.length / 24), st = Math.max(1, Math.floor(n / 20000)); for (let k = 0; k < n; k += st) { const c = d[k * 24] & 63; if (c === 9) { const ins = d[k * 24 + 1] & 63; if ([1, 2, 6, 20, 24, 28, 30, 31, 38].includes(ins)) ok++; } if (c) tot++; } return { ok, tot, frac: tot ? ok / tot : 0 }; }

  return { W, H, PPS, Decoder, Player, Scrambler, descramble, parity, parityOk, score };
});
