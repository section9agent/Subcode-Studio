/* CD+G slideshow encoder.
 *
 * CD+G gives us 300 instructions a second. One instruction paints a 6x12 tile
 * in two colours; XOR instructions add more colours to it. So a picture arrives
 * in passes: two colours per tile first, then detail where it helps the most.
 * Everything works on a 288x192 picture (48x16 tiles) inside the border. */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(require('./cdg.js')); else root.Encoder = f(root.CDG); })(typeof self !== 'undefined' ? self : this, function (CDG) {
  'use strict';
  const IW = 288, IH = 192, TC = 48, TR = 16, NT = TC * TR, PPS = 300;

  /* ---------------- colour ---------------- */
  const LIN = new Float32Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  const CB = new Float32Array(1025); for (let i = 0; i <= 1024; i++) CB[i] = Math.cbrt(i / 1024);
  const lab3 = new Float32Array(3);
  function lab(r, g, b, out, o) { // linear 0..1 -> oklab
    const l = 0.4122 * r + 0.5363 * g + 0.0515 * b, m = 0.2119 * r + 0.6807 * g + 0.1074 * b, s = 0.0883 * r + 0.2817 * g + 0.6300 * b;
    const L = CB[l <= 0 ? 0 : l >= 1 ? 1024 : (l * 1024 + .5) | 0], M = CB[m <= 0 ? 0 : m >= 1 ? 1024 : (m * 1024 + .5) | 0], S = CB[s <= 0 ? 0 : s >= 1 ? 1024 : (s * 1024 + .5) | 0];
    out[o] = 0.2105 * L + 0.7936 * M - 0.0041 * S;
    out[o + 1] = (1.9780 * L - 2.4286 * M + 0.4506 * S);
    out[o + 2] = (0.0259 * L + 0.7828 * M - 0.8087 * S);
  }
  const C = c => [(c >> 8 & 15) * 17, (c >> 4 & 15) * 17, (c & 15) * 17];
  const snap = (r, g, b) => (Math.max(0, Math.min(15, Math.round(r / 17))) << 8) | (Math.max(0, Math.min(15, Math.round(g / 17))) << 4) | Math.max(0, Math.min(15, Math.round(b / 17)));
  function palInfo(pal) {
    const n = pal.length, l = new Float32Array(n * 3), q = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const [r, g, b] = C(pal[i]); l[i * 3] = LIN[r]; l[i * 3 + 1] = LIN[g]; l[i * 3 + 2] = LIN[b]; lab(LIN[r], LIN[g], LIN[b], q, i * 3); }
    return { lin: l, lab: q };
  }
  function distMatrix(pal, pal2) {
    const a = palInfo(pal).lab, b = palInfo(pal2 || pal).lab, n = 16, D = new Float32Array(256);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = a[i * 3] - b[j * 3], y = a[i * 3 + 1] - b[j * 3 + 1], z = a[i * 3 + 2] - b[j * 3 + 2]; D[i * 16 + j] = x * x + y * y + z * z; }
    return D;
  }
  function rng(seed) { let s = seed | 0 || 1; return () => { s = Math.imul(s ^ s >>> 15, 0x2c1b3c6d); s = Math.imul(s ^ s >>> 12, 0x297a2d39); s ^= s >>> 15; return (s >>> 0) / 4294967296; }; }

  /* choose k colours for a picture; the first ones may be fixed */
  function buildPalette(rgb, k, fixed, refine) {
    const bins = new Map(), n = rgb.length / 3;
    for (let i = 0; i < n; i++) { const key = (rgb[i * 3] >> 3) << 10 | (rgb[i * 3 + 1] >> 3) << 5 | rgb[i * 3 + 2] >> 3; let b = bins.get(key); if (!b) bins.set(key, b = [0, 0, 0, 0]); b[0]++; b[1] += LIN[rgb[i * 3]]; b[2] += LIN[rgb[i * 3 + 1]]; b[3] += LIN[rgb[i * 3 + 2]]; }
    const B = [...bins.values()], m = B.length, P = new Float32Array(m * 3), L = new Float32Array(m * 3), w = new Float32Array(m);
    B.forEach((b, i) => { for (let c = 0; c < 3; c++) L[i * 3 + c] = b[c + 1] / b[0]; w[i] = Math.pow(b[0], 0.8); lab(L[i * 3], L[i * 3 + 1], L[i * 3 + 2], P, i * 3); });
    const fx = palInfo(fixed).lab, cent = new Float32Array(k * 3); cent.set(fx);
    const nf = fixed.length, dist = new Float32Array(m).fill(1e9), rand = rng(n + m);
    const upd = j => { for (let i = 0; i < m; i++) { const a = P[i * 3] - cent[j * 3], b = P[i * 3 + 1] - cent[j * 3 + 1], c = P[i * 3 + 2] - cent[j * 3 + 2], d = a * a + b * b + c * c; if (d < dist[i]) dist[i] = d; } };
    for (let j = 0; j < nf; j++) upd(j);
    for (let j = nf; j < k; j++) { // greedy farthest-weighted seeding
      let best = -1, bi = 0; for (let i = 0; i < m; i++) { const s = dist[i] * w[i] * (0.9 + 0.2 * rand()); if (s > best) { best = s; bi = i; } }
      cent.set(P.subarray(bi * 3, bi * 3 + 3), j * 3); upd(j);
    }
    const sum = new Float64Array(k * 7);
    let assign = new Uint8Array(m);
    for (let it = 0; it < 24; it++) {
      sum.fill(0); let moved = 0;
      for (let i = 0; i < m; i++) {
        let bd = 1e9, bj = 0; for (let j = 0; j < k; j++) { const a = P[i * 3] - cent[j * 3], b = P[i * 3 + 1] - cent[j * 3 + 1], c = P[i * 3 + 2] - cent[j * 3 + 2], d = a * a + b * b + c * c; if (d < bd) { bd = d; bj = j; } }
        if (assign[i] !== bj) { moved++; assign[i] = bj; }
        const s = bj * 7, q = w[i]; sum[s] += q; for (let c = 0; c < 3; c++) { sum[s + 1 + c] += P[i * 3 + c] * q; sum[s + 4 + c] += L[i * 3 + c] * q; }
      }
      for (let j = nf; j < k; j++) if (sum[j * 7]) for (let c = 0; c < 3; c++) cent[j * 3 + c] = sum[j * 7 + 1 + c] / sum[j * 7];
      if (!moved) break;
    }
    const pal = fixed.slice(), un = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255;
    for (let j = nf; j < k; j++) {
      const s = j * 7; let c = sum[s] ? snap(un(sum[s + 4] / sum[s]), un(sum[s + 5] / sum[s]), un(sum[s + 6] / sum[s])) : 0;
      pal.push(c);
    }
    if (refine) climb(rgb, pal, nf, refine);
    return pal;
  }
  /* nudge each colour while a dithered thumbnail keeps getting closer to the picture */
  function climb(rgb, pal, nf, passes) {
    const w = 96, h = 64, small = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) small[(y * w + x) * 3 + c] = LIN[rgb[((y * 3 + 1) * IW + x * 3 + 1) * 3 + c]];
    const err = new Float32Array((w + 2) * 3 * 2), rec = new Float32Array(w * h * 3), a = new Float32Array(3), b = new Float32Array(3), px = new Float32Array(3);
    const cost = p => {
      const inf = palInfo(p), n = p.length, pl = inf.lab, ln = inf.lin; err.fill(0);
      for (let y = 0; y < h; y++) {
        const cur = (y & 1) * (w + 2) * 3, nxt = ((y + 1) & 1) * (w + 2) * 3; err.fill(0, nxt, nxt + (w + 2) * 3);
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 3, e = cur + (x + 1) * 3; const r = small[o] + err[e], g = small[o + 1] + err[e + 1], bb = small[o + 2] + err[e + 2];
          lab(r, g, bb, px, 0); let bd = 1e9, bj = 0; for (let j = 0; j < n; j++) { const q = px[0] - pl[j * 3], s = px[1] - pl[j * 3 + 1], t = px[2] - pl[j * 3 + 2], d = q * q + s * s + t * t; if (d < bd) { bd = d; bj = j; } }
          for (let c = 0; c < 3; c++) { const v = c === 0 ? r : c === 1 ? g : bb, d = Math.max(-.5, Math.min(.5, v - ln[bj * 3 + c])); rec[o + c] = ln[bj * 3 + c]; err[e + 3 + c] += d * 7 / 16; const f = nxt + (x + 1) * 3 + c; err[f - 3] += d * 3 / 16; err[f] += d * 5 / 16; err[f + 3] += d / 16; }
        }
      }
      let t = 0; // compare 2x2 averages (what the eye blends) plus some grain penalty
      for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
        for (let c = 0; c < 3; c++) { const o = (y * w + x) * 3 + c, v = w * 3; a[c] = (small[o] + small[o + 3] + small[o + v] + small[o + v + 3]) / 4; b[c] = (rec[o] + rec[o + 3] + rec[o + v] + rec[o + v + 3]) / 4; }
        lab(a[0], a[1], a[2], px, 0); const l0 = px[0], l1 = px[1], l2 = px[2]; lab(b[0], b[1], b[2], px, 0); t += (l0 - px[0]) ** 2 + (l1 - px[1]) ** 2 + (l2 - px[2]) ** 2;
        for (let q = 0; q < 2; q++) { const o = (y * w + x + q) * 3; lab(small[o], small[o + 1], small[o + 2], px, 0); const s0 = px[0], s1 = px[1], s2 = px[2]; lab(rec[o], rec[o + 1], rec[o + 2], px, 0); t += .12 * ((s0 - px[0]) ** 2 + (s1 - px[1]) ** 2 + (s2 - px[2]) ** 2); }
      }
      return t;
    };
    let best = cost(pal);
    for (let p = 0; p < passes; p++) {
      let any = false;
      for (let j = nf; j < pal.length; j++) for (const sh of [8, 4, 0]) for (const d of [1, -1]) {
        const v = (pal[j] >> sh & 15) + d; if (v < 0 || v > 15) continue; const old = pal[j]; pal[j] = old & ~(15 << sh) | v << sh; const c = cost(pal); if (c < best - 1e-6) { best = c; any = true; } else pal[j] = old;
      }
      if (!any) break;
    }
  }

  /* ---------------- dithering ---------------- */
  const BAYER = (() => { const b = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]; return b.map(v => (v + .5) / 16 - .5); })();
  // allow: optional Uint16 mask per tile of usable colours
  function dither(rgb, pal, mode, amt, allow, w = IW, h = IH) {
    const idx = new Uint8Array(w * h), inf = palInfo(pal), pl = inf.lab, ln = inf.lin, n = pal.length, px = new Float32Array(3);
    const er = new Float32Array((w + 2) * 3 * 2), fs = mode === 'smooth', ord = mode === 'pattern';
    const cache = !fs && !ord ? new Map() : null;
    for (let y = 0; y < h; y++) {
      const cur = (y & 1) * (w + 2) * 3, nxt = ((y + 1) & 1) * (w + 2) * 3; er.fill(0, nxt, nxt + (w + 2) * 3);
      const rev = y & 1, tr = (y / 12 | 0) * TC;
      for (let i = 0; i < w; i++) {
        const x = rev ? w - 1 - i : i, o = (y * w + x) * 3, e = cur + (x + 1) * 3; const A = allow ? allow[tr + (x / 6 | 0)] : 0xffff;
        let r = LIN[rgb[o]], g = LIN[rgb[o + 1]], b = LIN[rgb[o + 2]];
        if (fs) { r += er[e]; g += er[e + 1]; b += er[e + 2]; }
        let key; if (cache) { key = (rgb[o] << 16 | rgb[o + 1] << 8 | rgb[o + 2]) * 65536 + A; const k = cache.get(key); if (k !== undefined) { idx[y * w + x] = k; continue; } }
        lab(r, g, b, px, 0); if (ord) px[0] += BAYER[(y & 3) * 4 + (x & 3)] * amt * .16;
        let bd = 1e9, bj = 0; for (let j = 0; j < n; j++) { if (!(A >> j & 1)) continue; const q = px[0] - pl[j * 3], s = px[1] - pl[j * 3 + 1], t = px[2] - pl[j * 3 + 2], d = q * q + s * s + t * t; if (d < bd) { bd = d; bj = j; } }
        idx[y * w + x] = bj; if (cache) cache.set(key, bj);
        if (fs) { const s = rev ? -3 : 3; for (let c = 0; c < 3; c++) { const v = c === 0 ? r : c === 1 ? g : b, d = Math.max(-.4, Math.min(.4, v - ln[bj * 3 + c])) * amt; er[e + s + c] += d * 7 / 16; const f = nxt + (x + 1) * 3 + c; er[f - s] += d * 3 / 16; er[f] += d * 5 / 16; er[f + s] += d / 16; } }
      }
    }
    return idx;
  }

  /* ---------------- GF(2)^4 bookkeeping for multi-colour tiles ---------------- */
  const PARITY = new Uint8Array(16); for (let i = 0; i < 16; i++) PARITY[i] = (i ^ i >> 1 ^ i >> 2 ^ i >> 3) & 1;
  const dot = (a, b) => PARITY[a & b];
  function spanOf(vs) { let s = [0]; for (const v of vs) if (!s.includes(v)) s = s.concat(s.map(x => x ^ v)); return s; }
  // all flat sets of 2, 4 and 8 colours reachable with 1, 2, 3 instructions
  const FLATS = [null, [], [], []];
  { const seen = new Set();
    for (let a = 1; a < 16; a++) for (let b = 0; b < 16; b++) for (let c = 0; c < 16; c++) { const s = spanOf([a, b, c]); const d = s.length === 2 ? 1 : s.length === 4 ? 2 : 3; for (let t = 0; t < 16; t++) { let m = 0; for (const x of s) m |= 1 << (x ^ t); if (!seen.has(m)) { seen.add(m); FLATS[d].push(m); } } } }

  function tileHist(idx) { const h = new Uint16Array(NT * 16); for (let y = 0; y < IH; y++) { const tr = (y / 12 | 0) * TC; for (let x = 0; x < IW; x++) h[(tr + (x / 6 | 0)) * 16 + idx[y * IW + x]]++; } return h; }
  function flatCosts(D, F) { const t = new Float32Array(F.length * 16); F.forEach((m, f) => { for (let i = 0; i < 16; i++) { let b = 1e9; for (let j = 0; j < 16; j++) if (m >> j & 1 && D[i * 16 + j] < b) b = D[i * 16 + j]; t[f * 16 + i] = b; } }); return t; }

  /* limit every tile to 2^lv colours, picking the best set for each */
  function quantize(rgb, pal0, mode, amt, lv, lockOrder, only) {
    const lim = only ? new Uint16Array(NT).fill(only) : null; let bits = 0; for (let i = 0; i < 16; i++) bits += (only || 0xffff) >> i & 1;
    let pal = pal0.slice(), idx = dither(rgb, pal, mode, amt, lim);
    if (1 << lv >= bits) return { pal, idx };
    if (!lockOrder && lv > 1) { // reorder the palette so that colours used together sit in reachable sets
      const hist = tileHist(idx), step = 3, rand = rng(77); let perm = Array.from({ length: 16 }, (_, i) => i);
      const F = FLATS[lv], D0 = distMatrix(pal);
      const evalP = p => { const D = new Float32Array(256); for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) D[i * 16 + j] = D0[i * 16 + p[j]]; const T = flatCosts(D, F); let tot = 0; for (let t = 0; t < NT; t += step) { let b = 1e9; for (let f = 0; f < F.length; f++) { let s = 0; for (let i = 0; i < 16; i++) { const h = hist[t * 16 + i]; if (h) s += h * T[f * 16 + i]; } if (s < b) b = s; } tot += b; } return tot; };
      let best = evalP(perm); const tries = lv === 2 ? 60 : 160;
      for (let k = 0; k < tries; k++) { const a = 1 + (rand() * 15 | 0), b = 1 + (rand() * 15 | 0); if (a === b) continue; const q = perm.slice(); q[a] = perm[b]; q[b] = perm[a]; const c = evalP(q); if (c < best) { best = c; perm = q; } }
      const inv = []; perm.forEach((p, i) => inv[p] = i); pal = perm.map(p => pal0[p]); idx = idx.map(v => inv[v]);
    }
    const F = only ? FLATS[lv].filter(m => (m & ~only) === 0) : FLATS[lv], hist = tileHist(idx), T = flatCosts(distMatrix(pal), F), allow = new Uint16Array(NT);
    for (let t = 0; t < NT; t++) { let b = 1e9, bf = 0; for (let f = 0; f < F.length; f++) { let s = 0; for (let i = 0; i < 16; i++) { const h = hist[t * 16 + i]; if (h) s += h * T[f * 16 + i]; } if (s < b) { b = s; bf = f; } } allow[t] = F[bf]; }
    return { pal, idx: dither(rgb, pal, mode, amt, allow) };
  }

  /* ---------------- plan the instructions for one tile ---------------- */
  // tgt/cur: 72 pixel arrays. Returns list of {xor,c0,c1,rows(12)} with the visible error after each.
  function basisOf(used) { // used: 16 bit mask -> {t0, basis}
    let t0 = -1; const B = []; let S = [0]; for (let i = 0; i < 16; i++) if (used >> i & 1) { if (t0 < 0) { t0 = i; continue; } const d = i ^ t0; if (!S.includes(d)) { B.push(d); S = S.concat(S.map(x => x ^ d)); } } return { t0, B, S };
  }
  function planTile(tgt, cur, D, force) {
    let used = 0, dused = 0; const h = new Uint8Array(16);
    let curErr = 0;
    for (let i = 0; i < 72; i++) { used |= 1 << tgt[i]; h[tgt[i]]++; const d = tgt[i] ^ cur[i]; dused |= 1 << d; curErr += D[tgt[i] * 16 + cur[i]]; }
    if (dused === 1) return null;
    const { B, S } = basisOf(used), k = Math.max(1, B.length), db = basisOf(dused), dk = Math.max(1, db.B.length);
    const steps = [];
    const rowsBy = (arr, sel) => { const r = new Uint8Array(12); for (let y = 0; y < 12; y++) { let b = 0; for (let x = 0; x < 6; x++) b = b << 1 | (sel >> arr[y * 6 + x] & 1); r[y] = b; } return r; };
    if (force || dk < k) { // flip only what differs
      const diff = new Uint8Array(72); for (let i = 0; i < 72; i++) diff[i] = tgt[i] ^ cur[i];
      // coordinates of each diff value relative to t0 in basis B
      let sh = cur.slice();
      for (let s = 0; s < dk; s++) {
        const v = db.B[s] || 0; let sel = 0;
        for (let m = 0; m < 1 << db.B.length; m++) { let x = db.t0; for (let q = 0; q < db.B.length; q++) if (m >> q & 1) x ^= db.B[q]; if (m >> s & 1) sel |= 1 << x; }
        const c0 = s === 0 ? db.t0 : 0, c1 = c0 ^ v; const rows = rowsBy(diff, v ? sel : 0);
        if (c0 === 0 && v === 0) continue;
        let e = 0; for (let i = 0; i < 72; i++) { sh[i] ^= (v && sel >> diff[i] & 1) ? c1 : c0; e += D[tgt[i] * 16 + sh[i]]; }
        steps.push({ xor: true, c0, c1, rows, err: e });
      }
      return { steps, start: curErr, at: 0 };
    }
    const T = []; for (let i = 0; i < 16; i++) if (h[i]) T.push(i);
    if (!B.length) { const c = T[0]; return { steps: [{ xor: false, c0: c, c1: c, rows: new Uint8Array(12), err: 0 }], start: curErr, at: 0 }; }
    // first instruction: best two colours whose leftover still fits the budget
    let best = 1e9, bf = 0, ba = 0, bb = 0; const s0 = new Float32Array(16), s1 = new Float32Array(16), seenF = new Set();
    for (let f = 1; f < 16; f++) {
      let pat = 0; for (const t of T) pat = pat << 1 | dot(f, t); let non = false; for (const b of B) if (dot(f, b)) non = true; if (!non || seenF.has(pat)) continue; seenF.add(pat);
      s0.fill(0); s1.fill(0); for (const t of T) { const s = dot(f, t) ? s1 : s0; for (let c = 0; c < 16; c++) s[c] += h[t] * D[t * 16 + c]; }
      for (const c of S) { if (!c || !dot(f, c)) continue; for (let a = 0; a < 16; a++) { const e = s0[a] + s1[a ^ c]; if (e < best - 1e-9) { best = e; bf = f; ba = a; bb = a ^ c; } } }
    }
    const show = new Uint8Array(16); let sel = 0;
    for (const t of T) { if (dot(bf, t)) { sel |= 1 << t; show[t] = bb; } else show[t] = ba; }
    steps.push({ xor: false, c0: ba, c1: bb, rows: rowsBy(tgt, sel), err: best });
    for (let rem = B.length - 1; rem > 0; rem--) {
      let ru = 0; const r = new Uint8Array(16); for (const t of T) { r[t] = t ^ show[t]; ru |= 1 << r[t]; }
      const R = basisOf(ru); if (!R.B.length && R.t0 === 0) break;
      if (!R.B.length) { for (const t of T) show[t] ^= R.t0; steps.push({ xor: true, c0: R.t0, c1: R.t0, rows: new Uint8Array(12), err: 0 }); break; }
      let be = 1e9, bg = 0, bc = 0, bo = 0; const seen = new Set(), last = R.B.length === 1;
      for (let g = 1; g < 16; g++) {
        let pat = 0; for (const b of R.B) pat = pat << 1 | dot(g, b); if (!pat || seen.has(pat)) continue; seen.add(pat);
        for (const c of R.S) { if (!c || !dot(g, c)) continue;
          for (let o = 0; o < 16; o++) { if (last) { if ((R.t0 ^ o ^ (dot(g, R.t0) ? c : 0)) !== 0) continue; }
            let e = 0; for (const t of T) e += h[t] * D[t * 16 + (show[t] ^ o ^ (dot(g, r[t]) ? c : 0))]; if (e < be - 1e-9) { be = e; bg = g; bc = c; bo = o; } } }
      }
      sel = 0; for (const t of T) { if (dot(bg, r[t])) { sel |= 1 << t; show[t] ^= bo ^ bc; } else show[t] ^= bo; }
      steps.push({ xor: true, c0: bo, c1: bo ^ bc, rows: rowsBy(tgt, sel), err: be });
    }
    return { steps, start: curErr, at: 0 };
  }

  /* ---------------- drawing orders ---------------- */
  function order(type) {
    const a = []; const cx = TC / 2 - .5, cy = TR / 2 - .5, r = rng(4242);
    for (let y = 0; y < TR; y++) for (let x = 0; x < TC; x++) {
      const dx = x - cx, dy = (y - cy) * 2; let k;
      switch (type) {
        case 'left': k = -x * 100 + y; break;
        case 'right': k = x * 100 + y; break;
        case 'up': k = -y * 100 + x; break;
        case 'down': k = y * 100 + x; break;
        case 'diag': k = (x + y * 2) * 10 + y * .1; break;
        case 'iris': k = Math.hypot(dx, dy) * 10 + r(); break;
        case 'irisin': k = -Math.hypot(dx, dy) * 10 + r(); break;
        case 'box': k = Math.max(Math.abs(dx), Math.abs(dy) * 1.5) * 100 + Math.atan2(dy, dx); break;
        case 'clock': k = ((Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2)) * 1000 + Math.hypot(dx, dy) * .01; break;
        case 'blindsh': k = (y % 4) * 1000 + (y >> 2) * 48 + x; break;
        case 'blindsv': k = (x % 8) * 1000 + (x >> 3) * 16 + y; break;
        case 'checker': k = (((x >> 2) + (y >> 1)) & 1) * 1e5 + (y * 100 + x); break;
        case 'spiral': { const q = Math.min(x, y, TC - 1 - x, TR - 1 - y), w = TC - 2 * q, h = TR - 2 * q; const u = x - q, v = y - q; let p = v === 0 ? u : u === w - 1 ? w - 1 + v : v === h - 1 ? w + h - 2 + (w - 1 - u) : 2 * w + h - 3 + (h - 1 - v); k = q * 1000 + p; break; }
        case 'weave': k = y & 1 ? y * 2 + (TC - 1 - x) * 100 : y * 2 + x * 100; break;
        case 'rain': k = y * 60 + ((Math.sin(x * 12.9898) * 43758.5453 % 1 + 1) % 1) * 1000; break;
        case 'dissolve': k = r(); break;
        default: k = y * 100 + x;
      }
      a.push([k, y * TC + x]);
    }
    return a.sort((p, q) => p[0] - q[0]).map(p => p[1]);
  }

  /* ---------------- the packet writer ---------------- */
  class Writer {
    constructor(total, border) { this.out = new Uint8Array(total * 24); this.total = total; this.n = 0; this.dec = new CDG.Decoder(); this.pal = new Array(16).fill(border); this.anim = null; this.lastPal = -1e9; this.lastStep = -99; this.usedPacks = 0; }
    raw(ins, data) { if (this.n >= this.total) return; const o = this.n * 24, d = this.out; d[o] = 9; d[o + 1] = ins; for (let i = 0; i < 16; i++) d[o + 4 + i] = data[i] & 63 || 0; CDG.parity(d, o); this.dec.pack(d, o); this.n++; this.usedPacks++; }
    clut(half) { const d = []; for (let i = 0; i < 8; i++) { const c = this.pal[half * 8 + i]; d.push(c >> 6 & 63, c & 63); } for (let i = 0; i < 8; i++) { const c = this.pal[half * 8 + i], r = c >> 8 & 15, g = c >> 4 & 15, b = c & 15; d[i * 2] = r << 2 | g >> 2; d[i * 2 + 1] = (g & 3) << 4 | b; } this.raw(30 + half, d); }
    setPal(p) { const old = this.pal; this.pal = p.slice(); for (let h = 0; h < 2; h++) { let ch = false; for (let i = 0; i < 8; i++) if (this.dec.pal[h * 8 + i] !== p[h * 8 + i]) ch = true; if (ch) this.clut(h); } this.lastPal = this.n; }
    fade(to, s, e) { this.anim = { from: this.pal.slice(), to: to.slice(), s, e: Math.max(s + 1, e) }; }
    pump() { // keep any running palette fade on schedule
      const a = this.anim; if (!a || this.n < a.s || this.n - this.lastStep < 5 && this.n < a.e) return;
      const t = Math.min(1, (this.n - a.s) / (a.e - a.s)), p = [];
      for (let i = 0; i < 16; i++) { let c = 0; for (const sh of [8, 4, 0]) { const x = a.from[i] >> sh & 15, y = a.to[i] >> sh & 15; c |= Math.round(x + (y - x) * t) << sh; } p.push(c); }
      if (t >= 1) this.anim = null; this.lastStep = this.n; this.setPal(p);
    }
    endFade() { if (this.anim) { const t = this.anim.to; this.anim = null; this.setPal(t); } }
    idle(until) { until = Math.min(until, this.total); while (this.n < until) { this.pump(); if (this.n >= until) break; if (!this.anim && this.n - this.lastPal > 900) { this.clut(0); if (this.n < until) this.clut(1); this.lastPal = this.n; continue; } this.n++; } }
    tile(t, s) { this.raw(s.xor ? 38 : 6, [s.c0, s.c1, (t / TC | 0) + 1, t % TC + 1, ...s.rows]); }
    curTile(t, out) { const v = this.dec.v, ty = ((t / TC | 0) + 1) * 12, tx = (t % TC + 1) * 6; for (let y = 0; y < 12; y++) for (let x = 0; x < 6; x++) out[y * 6 + x] = v[(ty + y) * 300 + tx + x]; return out; }
    hist() { const h = new Float32Array(16); const v = this.dec.v; for (let y = 12; y < 204; y += 2) for (let x = 6; x < 294; x += 2) h[v[y * 300 + x]]++; return h; }
  }
  function getTile(idx, t, out) { const ty = (t / TC | 0) * 12, tx = (t % TC) * 6; for (let y = 0; y < 12; y++) for (let x = 0; x < 6; x++) out[y * 6 + x] = idx[(ty + y) * IW + tx + x]; return out; }

  /* draw target picture. opts: order, pace (slot by which the first pass should end), until, force */
  function draw(w, idx, D, o) {
    const a = new Uint8Array(72), b = new Uint8Array(72), plans = new Array(NT); let left = 0;
    for (let t = 0; t < NT; t++) { const p = planTile(getTile(idx, t, a), w.curTile(t, b), D, o.force); if (p && p.steps.length) { plans[t] = p; left += p.steps.length; } }
    const total = left, ord = order(o.order).filter(t => plans[t]); let oi = 0; const until = Math.min(o.until, w.total), start = w.n, pace = o.pace ? Math.min(o.pace, until) : 0;
    // refinement queue: best improvement per instruction first
    const gain = p => { let g = 0; const e = p.at ? p.steps[p.at - 1].err : p.start; for (let j = p.at; j < p.steps.length; j++) g = Math.max(g, (e - p.steps[j].err) / (j - p.at + 1)); return g + 1e-6; };
    const heap = []; const push = (t) => { heap.push([gain(plans[t]), t]); let i = heap.length - 1; while (i) { const q = i - 1 >> 1; if (heap[q][0] >= heap[i][0]) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q; } };
    const pop = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] > heap[c][0]) c++; if (heap[i][0] >= heap[c][0]) break; [heap[c], heap[i]] = [heap[i], heap[c]]; i = c; } } return r[1]; };
    const step = t => { const p = plans[t]; w.tile(t, p.steps[p.at++]); left--; if (p.at < p.steps.length) push(t); };
    const finish = t => { const p = plans[t]; while (p.at < p.steps.length && w.n < until) { w.tile(t, p.steps[p.at++]); left--; } };
    let firstDone = 0;
    while (left > 0 && w.n < until) {
      w.pump(); if (w.n >= until) break;
      if (oi < ord.length) {
        const due = pace ? (w.n - start) / Math.max(1, pace - start) * ord.length : 1e9;
        if (oi <= due || (!heap.length && !pace)) { const t = ord[oi++]; if (o.force || plans[t].steps[0].xor) finish(t); else step(t); if (oi === ord.length) firstDone = w.n; continue; }
        if (heap.length) { step(pop()); continue; }
        w.n++; continue;
      }
      if (heap.length) step(pop()); else break;
    }
    return { left, total, firstDone, done: w.n };
  }

  /* hardware scroll: old picture pushed off by the new one */
  function push(w, dir, q, D, S, dur) {
    const a = new Uint8Array(72), blank = new Uint8Array(72).fill(255 & 0); const horiz = dir === 'left' || dir === 'right', steps = horiz ? TC : TR;
    for (let i = 0; i < steps; i++) {
      const due = S + Math.floor(i * dur / steps); while (w.n < due) { w.pump(); if (w.n < due) w.n++; }
      const h = dir === 'left' ? 2 : dir === 'right' ? 1 : 0, v = dir === 'up' ? 2 : dir === 'down' ? 1 : 0;
      w.raw(20, [0, h << 4, v << 4]); w.raw(2, [0]);
      const n = horiz ? TR : TC;
      for (let k = 0; k < n; k++) {
        w.pump(); let src, dst;
        if (dir === 'left') { src = k * TC + i; dst = k * TC + TC - 1; } else if (dir === 'right') { src = k * TC + TC - 1 - i; dst = k * TC; }
        else if (dir === 'up') { src = i * TC + k; dst = (TR - 1) * TC + k; } else { src = (TR - 1 - i) * TC + k; dst = k; }
        const p = planTile(getTile(q.idx, src, a), blank, D, false); // blank may equal the tile
        if (p) { const s = p.steps[0]; if (s.xor) for (const z of p.steps) w.tile(dst, z); else w.tile(dst, s); }
      }
    }
  }

  const MIN = { cross: 1, fade: 2, push: 3, wipe: 2.6 };
  const kindOf = t => t === 'cross' ? 'cross' : t.startsWith('fade') || t === 'snap' ? 'fade' : t.startsWith('push-') ? 'push' : 'wipe';

  /* job: {sectors, border(444), outro, globalPalette, slides:[{start,end,rgb,trans,dur,colors,dither,amount}]} */
  function encode(job, progress, cache) {
    const total = job.sectors * 4, border = job.border || 0, w = new Writer(total, border), S = job.slides, stats = [];
    const slot = s => Math.max(0, Math.min(total, Math.round(s * PPS)));
    // opening: clear everything, repeated the way the Red Book likes it
    w.setPal(new Array(16).fill(border)); w.clut(0); w.clut(1); for (let r = 0; r < 8; r++) { w.raw(1, [0, r]); } for (let r = 0; r < 4; r++) w.raw(2, [0]);
    let shared = null;
    if (job.globalPalette && S.length) {
      const all = new Uint8Array(IW * IH * 3); const n = IW * IH; for (let i = 0; i < n; i++) { const s = S[i % S.length].rgb, j = i * 3; all[j] = s[j]; all[j + 1] = s[j + 1]; all[j + 2] = s[j + 2]; }
      shared = buildPalette(all, 16, [border], 0);
    }
    /* Every picture gets a layout inside the 16 colour slots, so the next one can
     * move in without disturbing it:
     *  pos4 - four slots on two bit planes, used for crossfades
     *  pos8 - half of the palette, used while a wipe or push has both on screen */
    const kinds = S.map(s => kindOf(s.trans)), moving = k => (k === 'wipe' || k === 'push') && !shared, lay = [];
    for (let i = 0; i < S.length; i++) {
      const p = lay[i - 1], k = kinds[i], n = kinds[i + 1] || ''; let base = 0, f = 8, side = 0;
      if (k === 'cross') { base = p ? p.base ^ 1 : 1; f = base ? 1 : 8; }
      else if (p && moving(k)) { f = p.f; side = p.side ^ 1; base = f === 1 ? 1 : 0; }
      const L = { base, f, side, four: k === 'cross' || n === 'cross', eight: moving(n) || (i > 0 && moving(k)) };
      L.pos4 = base ? [0, 4, 8, 12] : [0, 1, 2, 3]; L.pos8 = []; for (let c = 0; c < 16; c++) if (dot(f, c) === side) L.pos8.push(c);
      L.mask8 = L.pos8.reduce((m, c) => m | 1 << c, 0); lay.push(L);
    }
    const prod = i => { // colour reduction, cached per picture and settings
      const s = S[i], L = lay[i], hold = (s.end - s.start) * PPS, amt = s.amount == null ? 1 : s.amount; let lv = s.colors | 0;
      if (!lv) { lv = 4; while (lv > 1 && lv * NT * .95 > hold * .55) lv--; }
      const key = [s.key, lv, s.dither, amt, border, L.base, L.f, L.side, L.four, L.eight, shared ? shared.join() : ''].join('|');
      if (cache && s.key && cache.has(key)) return cache.get(key);
      const r = { lv }, pal = new Array(16).fill(-1); pal[0] = border;
      if (L.four) { r.pal4 = buildPalette(s.rgb, 4, [border], 4); r.idx4 = dither(s.rgb, r.pal4, s.dither, amt); L.pos4.forEach((p, j) => pal[p] = r.pal4[j]); }
      if (L.eight) {
        const fix = L.pos8.filter(p => pal[p] >= 0), free = L.pos8.filter(p => pal[p] < 0), c = buildPalette(s.rgb, 8, fix.map(p => pal[p]), 2);
        free.forEach((p, j) => pal[p] = c[fix.length + j]);
        r.idx8 = quantize(s.rgb, pal.map(c => c < 0 ? border : c), s.dither, amt, Math.min(3, lv), true, L.mask8).idx;
      }
      const fix = [], free = []; for (let p = 0; p < 16; p++) (pal[p] >= 0 ? fix : free).push(p);
      if (shared) Object.assign(r, quantize(s.rgb, shared, s.dither, amt, lv, true));
      else { const c = buildPalette(s.rgb, 16, fix.map(p => pal[p]), 2); free.forEach((p, j) => pal[p] = c[fix.length + j]); Object.assign(r, quantize(s.rgb, pal, s.dither, amt, lv, fix.length > 1)); }
      if (cache && s.key) { if (cache.size > 400) cache.clear(); cache.set(key, r); } return r;
    };
    const dup = (pal4, base) => Array.from({ length: 16 }, (_, i) => pal4[base ? i >> 2 : i & 3]);
    const emb4 = (idx4, base) => base ? idx4.map(v => v << 2) : idx4;
    const flat16 = new Array(16).fill(border), UPG = 1500; // instructions worth having before going back to 16 colours
    let mode = 16, ready = -1; // how many colours the picture on screen is using; which slide has been pre-drawn

    for (let i = 0; i < S.length; i++) {
      const s = S[i], k = kinds[i], kn = kinds[i + 1] || '', L = lay[i], N = lay[i + 1], T0 = slot(s.start), dur = Math.max(1, slot(s.dur));
      const r = prod(i); if (progress) progress((i + .5) / S.length, i);
      const end = i === S.length - 1 ? total - (job.outro ? slot(1.6) : 0) : slot(S[i + 1].start), brief = end - T0 - dur < UPG + 1200;
      const stat = { first: 0, done: 0, colors: 16 }, out8 = kn && moving(kn), nx = N && (kn === 'cross' || out8) ? prod(i + 1) : null;
      const lowIdx = out8 && brief ? r.idx8 : r.idx; // no time to change down later, so start low

      if (k === 'cross') {
        if (ready !== i) { w.idle(T0); draw(w, emb4(r.idx4, L.base), distMatrix(dup(r.pal4, L.base)), { order: 'down', until: end, force: true }); }
        w.idle(T0); const f0 = w.n; w.fade(dup(r.pal4, L.base), f0, f0 + dur); w.idle(f0 + dur); w.endFade(); mode = 4; stat.first = w.n;
      } else if (k === 'fade') {
        w.idle(T0); const col = s.trans === 'fade-white' ? 0xfff : border, f = s.trans === 'snap' ? 2 : Math.min(Math.round(dur * .22), 260), e = Math.min(T0 + dur, end);
        if (i > 0 || col !== border) { w.fade(new Array(16).fill(col), w.n, w.n + f); w.idle(w.n + f); w.endFade(); } w.raw(1, [0, 0]); w.raw(1, [0, 1]);
        draw(w, lowIdx, distMatrix(r.pal), { order: 'down', until: Math.max(w.n + 30, e - f) }); w.idle(e - f);
        w.fade(r.pal, w.n, w.n + f); stat.first = w.n + f; mode = lowIdx === r.idx8 ? 8 : 16;
      } else {
        w.idle(T0); let idx = lowIdx;
        if (i === 0 || shared) { w.setPal(r.pal); mode = idx === r.idx8 ? 8 : 16; }
        else { idx = r.idx8; const p = w.pal.slice(); L.pos8.forEach(c => p[c] = r.pal[c]); w.endFade(); w.setPal(p); mode = 8; }
        const D = distMatrix(w.pal);
        if (k === 'push') { push(w, s.trans.slice(5), { idx }, D, T0, dur); draw(w, idx, D, { order: 'down', until: end }); stat.first = Math.min(w.n, T0 + dur); }
        else stat.first = draw(w, idx, D, { order: s.trans.slice(5), pace: T0 + dur, until: end }).firstDone || w.n;
      }

      /* hold: keep improving the picture, then make room for the next one */
      let x2 = 0; if (kn === 'cross') { const a = new Uint8Array(72); for (let t = 0; t < NT; t++) { getTile(nx.idx4, t, a); let u = 1; for (const v of a) u |= 1 << v; x2 += u === 1 ? 0 : basisOf(u).B.length; } x2 += 20; }
      const lim = end - x2, room = kn === 'cross' ? NT * 2 : out8 ? NT * 3 : 0;
      if (mode < 16 && lim - w.n - room > UPG) {
        if (mode === 4) draw(w, emb4(r.idx4, L.base), distMatrix(w.pal), { order: 'down', until: lim, force: true });
        w.endFade(); w.setPal(r.pal); mode = 16;
      }
      stat.colors = mode;
      if (mode === 16) { const d = draw(w, r.idx, distMatrix(r.pal), { order: 'down', until: lim - Math.min(room, Math.max(0, (lim - w.n) * .5)) }); stat.done = d.left ? 0 : d.done; }
      else if (mode === 8) { const d = draw(w, r.idx8, distMatrix(r.pal), { order: 'down', until: lim }); stat.done = d.left ? 0 : d.done; }
      else stat.done = w.n;
      if (kn === 'cross') {
        if (mode !== 4) { w.idle(lim - Math.min(room, Math.max(0, lim - w.n))); draw(w, emb4(r.idx4, L.base), distMatrix(r.pal), { order: 'dissolve', until: end }); mode = 4; }
        w.endFade(); w.setPal(dup(r.pal4, L.base)); // the spare bit planes no longer show
        const A = emb4(r.idx4, L.base), B = emb4(nx.idx4, N.base), X = A.map((v, p) => v | B[p]);
        draw(w, X, distMatrix(w.pal), { order: 'down', until: Math.min(total, end + 900), force: true }); ready = i + 1;
      } else if (out8 && mode !== 8) {
        if (mode === 4) draw(w, emb4(r.idx4, L.base), distMatrix(w.pal), { order: 'down', until: end, force: true });
        else { w.idle(lim - Math.min(room, Math.max(0, lim - w.n))); draw(w, r.idx8, distMatrix(r.pal), { order: 'dissolve', until: end }); }
      }
      w.idle(end); stats.push({ first: stat.first / PPS, done: stat.done / PPS, colors: stat.colors, level: r.lv });
    }
    if (job.outro && S.length) { w.fade(flat16, w.n, w.n + slot(1.2)); w.idle(w.n + slot(1.3)); w.endFade(); w.raw(1, [0, 0]); }
    w.idle(total); if (progress) progress(1);
    return { data: w.out, stats, used: w.usedPacks / Math.max(1, total) };
  }

  return { IW, IH, encode, buildPalette, dither, quantize, distMatrix, kindOf, MIN, C, snap, order };
});
