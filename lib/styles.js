/* Picture treatments. Everything runs locally on a 288x192 RGB picture, tuned so
 * the result survives being squeezed into 16 colours. */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(); else root.Styles = f(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const W = 288, H = 192, N = W * H;
  const cl = v => v < 0 ? 0 : v > 255 ? 255 : v, cx = x => x < 0 ? 0 : x >= W ? W - 1 : x, cy = y => y < 0 ? 0 : y >= H ? H - 1 : y;
  const luma = a => { const g = new Float32Array(N); for (let i = 0; i < N; i++) g[i] = a[i * 3] * .299 + a[i * 3 + 1] * .587 + a[i * 3 + 2] * .114; return g; };
  function blur1(g, s) { const r = Math.ceil(s * 2.5), k = []; let t = 0; for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * s * s)); k.push(v); t += v; } const a = new Float32Array(N), b = new Float32Array(N); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = 0; for (let i = -r; i <= r; i++) v += g[y * W + cx(x + i)] * k[i + r]; a[y * W + x] = v / t; } for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = 0; for (let i = -r; i <= r; i++) v += a[cy(y + i) * W + x] * k[i + r]; b[y * W + x] = v / t; } return b; }
  function blur3(a, s) { const o = new Float32Array(N * 3); for (let c = 0; c < 3; c++) { const g = new Float32Array(N); for (let i = 0; i < N; i++) g[i] = a[i * 3 + c]; const b = blur1(g, s); for (let i = 0; i < N; i++) o[i * 3 + c] = b[i]; } return o; }
  function bilateral(a, r, sc, it) { let s = Float32Array.from(a); const q = 1 / (2 * sc * sc); for (let n = 0; n < it; n++) { const o = new Float32Array(N * 3); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = (y * W + x) * 3; let R = 0, G = 0, B = 0, t = 0; for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const k = (cy(y + j) * W + cx(x + i)) * 3, d0 = s[k] - s[p], d1 = s[k + 1] - s[p + 1], d2 = s[k + 2] - s[p + 2], w = 1 / (1 + (d0 * d0 + d1 * d1 + d2 * d2) * q * (1 + (i * i + j * j) * .08)); const ww = w * w; R += s[k] * ww; G += s[k + 1] * ww; B += s[k + 2] * ww; t += ww; } o[p] = R / t; o[p + 1] = G / t; o[p + 2] = B / t; } s = o; } return s; }
  function kuwahara(a, r) { // painterly: each pixel takes the calmest neighbouring patch
    const o = new Float32Array(N * 3); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let bv = 1e18, br = 0, bg = 0, bb = 0; for (let q = 0; q < 4; q++) { const x0 = q & 1 ? 0 : -r, y0 = q & 2 ? 0 : -r; let R = 0, G = 0, B = 0, s2 = 0, n = 0; for (let j = 0; j <= r; j++) for (let i = 0; i <= r; i++) { const k = (cy(y + y0 + j) * W + cx(x + x0 + i)) * 3; R += a[k]; G += a[k + 1]; B += a[k + 2]; s2 += a[k] * a[k] + a[k + 1] * a[k + 1] + a[k + 2] * a[k + 2]; n++; } const v = s2 - (R * R + G * G + B * B) / n; if (v < bv) { bv = v; br = R / n; bg = G / n; bb = B / n; } } const p = (y * W + x) * 3; o[p] = br; o[p + 1] = bg; o[p + 2] = bb; } return o; }
  function edges(a, s, gain) { // difference of gaussians, 0 = line, 1 = clear
    const g = luma(a), b1 = blur1(g, s), b2 = blur1(g, s * 1.6), o = new Float32Array(N); for (let i = 0; i < N; i++) { const d = b1[i] - .985 * b2[i]; o[i] = d > 0 ? 1 : Math.max(0, 1 + Math.tanh(d * gain)); } return o; }
  function sat(a, s) { for (let i = 0; i < N; i++) { const p = i * 3, g = a[p] * .299 + a[p + 1] * .587 + a[p + 2] * .114; for (let c = 0; c < 3; c++) a[p + c] = cl(g + (a[p + c] - g) * s); } return a; }
  function post(a, lv) { // posterise brightness, keep hue
    for (let i = 0; i < N; i++) { const p = i * 3, g = a[p] * .299 + a[p + 1] * .587 + a[p + 2] * .114 + .01, q = Math.round(g / 255 * lv) / lv * 255, m = (q * .85 + g * .15) / g; for (let c = 0; c < 3; c++) a[p + c] = cl(a[p + c] * m); } return a; }
  // reduce to k flat colours and tidy away specks
  function flat(a, k) {
    const m = 4000, S = new Float32Array(m * 3); for (let i = 0; i < m; i++) { const j = (i * 7919) % N * 3; S.set(a.subarray(j, j + 3), i * 3); }
    const C = new Float32Array(k * 3), D = new Float32Array(m).fill(1e9); let pick = 0; for (let j = 0; j < k; j++) { C.set(S.subarray(pick * 3, pick * 3 + 3), j * 3); let b = -1; for (let i = 0; i < m; i++) { const d = (S[i * 3] - C[j * 3]) ** 2 + (S[i * 3 + 1] - C[j * 3 + 1]) ** 2 + (S[i * 3 + 2] - C[j * 3 + 2]) ** 2; if (d < D[i]) D[i] = d; if (D[i] > b) { b = D[i]; pick = i; } } }
    const near = (p, q) => { let b = 1e9, r = 0; for (let j = 0; j < k; j++) { const d = (p[q] - C[j * 3]) ** 2 * .8 + (p[q + 1] - C[j * 3 + 1]) ** 2 * 1.4 + (p[q + 2] - C[j * 3 + 2]) ** 2 * .6; if (d < b) { b = d; r = j; } } return r; };
    for (let t = 0; t < 10; t++) { const s = new Float64Array(k * 4); for (let i = 0; i < m; i++) { const j = near(S, i * 3) * 4; s[j]++; s[j + 1] += S[i * 3]; s[j + 2] += S[i * 3 + 1]; s[j + 3] += S[i * 3 + 2]; } for (let j = 0; j < k; j++) if (s[j * 4]) for (let c = 0; c < 3; c++) C[j * 3 + c] = s[j * 4 + 1 + c] / s[j * 4]; }
    let L = new Uint8Array(N); for (let i = 0; i < N; i++) L[i] = near(a, i * 3);
    for (let t = 0; t < 3; t++) { const o = new Uint8Array(N), cnt = new Uint8Array(k); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { cnt.fill(0); let b = 0, r = L[y * W + x]; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const v = L[cy(y + j) * W + cx(x + i)]; if (++cnt[v] > b) { b = cnt[v]; r = v; } } o[y * W + x] = r; } L = o; }
    const o = new Float32Array(N * 3); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) o[i * 3 + c] = C[L[i] * 3 + c]; o.labels = L; return o;
  }
  const ramp = (stops, t) => { t = Math.max(0, Math.min(1, t)) * (stops.length - 1); const i = Math.min(stops.length - 2, t | 0), f = t - i; return [0, 1, 2].map(c => stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f); };
  const mapG = (a, stops, con = 1) => { const g = luma(a); let lo = 255, hi = 0; const s = Array.from(g).filter((_, i) => i % 37 === 0).sort((p, q) => p - q); lo = s[s.length * .02 | 0]; hi = s[s.length * .98 | 0]; const o = new Float32Array(N * 3); for (let i = 0; i < N; i++) { const c = ramp(stops, .5 + ((g[i] - lo) / Math.max(20, hi - lo) - .5) * con); o[i * 3] = c[0]; o[i * 3 + 1] = c[1]; o[i * 3 + 2] = c[2]; } return o; };

  const LIST = [
    { id: 'photo', name: 'Photo', dither: 'smooth', hint: 'As close to the original as 16 colours allow' },
    { id: 'cartoon', name: 'Cartoon', dither: 'none', hint: 'Flat shading with ink outlines' },
    { id: 'flat', name: 'Flat 2D', dither: 'none', hint: 'Clean poster shapes, no outlines. Draws fastest' },
    { id: 'comic', name: 'Comic', dither: 'none', hint: 'Bold ink and printed dots in the shadows' },
    { id: 'oil', name: 'Oil paint', dither: 'none', hint: 'Soft brush patches' },
    { id: 'pencil', name: 'Pencil', dither: 'smooth', hint: 'Sketch on paper' },
    { id: 'ink', name: 'Ink', dither: 'none', hint: 'Pure black and white line art. Draws in one pass' },
    { id: 'pixel', name: '8-bit', dither: 'none', hint: 'Chunky game pixels' },
    { id: 'synth', name: 'Synthwave', dither: 'smooth', hint: 'Navy to magenta to gold' },
    { id: 'vapor', name: 'Vaporwave', dither: 'smooth', hint: 'Teal, lilac and pink' },
    { id: 'neon', name: 'Neon', dither: 'smooth', hint: 'Glowing outlines on black' },
    { id: 'halftone', name: 'Halftone', dither: 'none', hint: 'Newspaper dots in colour' },
    { id: 'phosphor', name: 'Phosphor', dither: 'smooth', hint: 'Blue monochrome tube' }
  ];
  const BLUE = [[2, 4, 14], [6, 32, 92], [20, 104, 214], [96, 190, 255], [232, 248, 255]];
  function apply(id, src, amt) { // amt 0..1
    let a = Float32Array.from(src);
    switch (id) {
      case 'cartoon': { const sm = bilateral(a, 3, 26 + amt * 30, 4), e = edges(sm, 1.1, .1 + amt * .35); a = sat(post(sm, 9 - Math.round(amt * 4)), 1.2 + amt * .35); a = flat(a, 14); for (let i = 0; i < N; i++) if (e[i] < .62) for (let c = 0; c < 3; c++) a[i * 3 + c] *= .08; break; }
      case 'flat': a = flat(sat(kuwahara(bilateral(a, 3, 40, 2), 3), 1.15 + amt * .3), Math.round(15 - amt * 8)); break;
      case 'comic': { const g = blur1(luma(a), .8), sm = bilateral(a, 3, 45, 3), e = edges(sm, 1.2, .2 + amt * .5); a = flat(sat(sm, 1.5 + amt * .4), 9); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x, u = (x + y) % 6 - 2.5, v = ((x - y) % 6 + 6) % 6 - 2.5, d = Math.hypot(u, v), k = Math.max(0, (125 - g[i]) / 125) * (2.2 + amt * 1.4); if (e[i] < .6 || d < k) for (let c = 0; c < 3; c++) a[i * 3 + c] *= .08; } break; }
      case 'oil': a = sat(kuwahara(kuwahara(a, 2 + Math.round(amt * 3)), 2), 1.2); break;
      case 'pencil': { const g = luma(a), inv = new Float32Array(N); for (let i = 0; i < N; i++) inv[i] = 255 - g[i]; const b = blur1(inv, 2 + amt * 5); for (let i = 0; i < N; i++) { const v = Math.min(255, g[i] * 255 / Math.max(1, 255 - b[i])), t = Math.pow(v / 255, 2.4) * .82 + g[i] / 255 * .18; a[i * 3] = 28 + 226 * t; a[i * 3 + 1] = 28 + 220 * t; a[i * 3 + 2] = 36 + 200 * t; } break; }
      case 'ink': { const g = luma(a), m = blur1(g, 14), e = edges(blur3(a, .5), 1.1, .3 + amt * .7), b = blur1(g, .9); for (let i = 0; i < N; i++) { const v = e[i] < .6 || b[i] < m[i] * (.62 + amt * .2) - 6 ? 0 : 255; a[i * 3] = a[i * 3 + 1] = a[i * 3 + 2] = v; } break; }
      case 'pixel': { const s = amt < .34 ? 2 : amt < .67 ? 3 : 6, o = new Float32Array(N * 3); a = sat(a, 1.35); for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) { let R = 0, G = 0, B = 0, n = 0; for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) { const k = (cy(y + j) * W + cx(x + i)) * 3; R += a[k]; G += a[k + 1]; B += a[k + 2]; n++; } for (let j = 0; j < s && y + j < H; j++) for (let i = 0; i < s && x + i < W; i++) { const k = ((y + j) * W + x + i) * 3; o[k] = R / n; o[k + 1] = G / n; o[k + 2] = B / n; } } a = o; break; }
      case 'synth': { const o = mapG(a, [[8, 4, 36], [58, 10, 110], [178, 20, 150], [255, 70, 120], [255, 170, 70], [255, 244, 170]], 1.05); for (let i = 0; i < N * 3; i++) a[i] = a[i] * (1 - amt) * .6 + o[i] * (1 - (1 - amt) * .6); break; }
      case 'vapor': { const o = mapG(a, [[36, 16, 84], [92, 60, 168], [70, 170, 200], [150, 220, 220], [255, 170, 214], [255, 236, 240]], 1); for (let i = 0; i < N * 3; i++) a[i] = a[i] * (1 - amt) * .6 + o[i] * (1 - (1 - amt) * .6); break; }
      case 'neon': { const g = blur1(luma(a), .9), m = new Float32Array(N), col = sat(blur3(a, 3), 3.2); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const q = (i, j) => g[cy(y + j) * W + cx(x + i)], dx = q(1, 0) - q(-1, 0) + .5 * (q(1, 1) - q(-1, 1) + q(1, -1) - q(-1, -1)), dy = q(0, 1) - q(0, -1) + .5 * (q(1, 1) - q(1, -1) + q(-1, 1) - q(-1, -1)); m[y * W + x] = Math.min(1, Math.max(0, Math.hypot(dx, dy) - 10) / (70 - amt * 40)); } const gl = blur1(m, 3); for (let i = 0; i < N; i++) { const p = i * 3, mx = Math.max(col[p], col[p + 1], col[p + 2], 40); for (let c = 0; c < 3; c++) { const h = 40 + 215 * col[p + c] / mx; a[p + c] = cl(h * (m[i] * 1.1 + gl[i] * .8) + (m[i] > .8 ? (m[i] - .8) * 300 : 0) + a[p + c] * .06); } } break; }
      case 'halftone': { const g = blur1(luma(a), 1); const col = flat(sat(bilateral(a, 3, 50, 2), 1.6), 7), s = 4 + Math.round(amt * 2); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const u = (x * .8 + y * .6) / s, v = (-x * .6 + y * .8) / s, t = (Math.cos(u * Math.PI * 2) + Math.cos(v * Math.PI * 2)) / 4 + .5, i = y * W + x, on = t > g[i] / 255 * .95 + .05; for (let c = 0; c < 3; c++) a[i * 3 + c] = on ? col[i * 3 + c] * .55 : 244 - c * 8; } break; }
      case 'phosphor': a = mapG(a, BLUE, .9 + amt * .4); break;
    }
    const o = new Uint8Array(N * 3); for (let i = 0; i < o.length; i++) o[i] = cl(a[i] + .5) | 0; return o;
  }
  /* knob adjustments, each -1..1 */
  function adjust(src, k) {
    const a = Float32Array.from(src), br = (k.bright || 0) * 90, co = Math.pow(3, k.contrast || 0), sa = Math.pow(3.2, k.color || 0) * ((k.color || 0) <= -.98 ? 0 : 1), sh = k.sharp || 0;
    if (sh) { const b = blur3(a, 1.1), q = sh > 0 ? sh * 1.6 : sh; for (let i = 0; i < a.length; i++) a[i] = cl(a[i] + (a[i] - b[i]) * q); }
    if (br || co !== 1) for (let i = 0; i < a.length; i++) a[i] = cl((a[i] + br - 128) * co + 128);
    if (sa !== 1) sat(a, sa);
    const o = new Uint8Array(a.length); for (let i = 0; i < o.length; i++) o[i] = cl(a[i] + .5) | 0; return o;
  }
  return { LIST, apply, adjust, W, H };
});
