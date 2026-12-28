importScripts('../lib/cdg.js', '../lib/encoder.js', '../lib/styles.js');
const cache = new Map(), styled = new Map(), frames = new Map(); let thumbTok = 0;
function look(s) { // apply knobs and art style, remembered
  const k = [s.frame, s.style, s.effect, s.bright, s.contrast, s.color, s.sharp].join('|'); let r = styled.get(k);
  if (!r) { r = Styles.apply(s.style, Styles.adjust(frames.get(s.id).rgb, s), s.effect); if (styled.size > 150) styled.clear(); styled.set(k, r); } return { k, rgb: r }; }
onmessage = e => {
  const m = e.data;
  try {
    if (m.type === 'frame') { frames.set(m.id, { rgb: m.rgb }); return; }
    if (m.type === 'encode') {
      const t0 = Date.now(), slides = m.slides.map((s, i) => { postMessage({ type: 'progress', p: i / m.slides.length * .4 }); const l = look(s), st = Styles.LIST.find(x => x.id === s.style); return { key: l.k, rgb: l.rgb, start: s.start, end: s.end, trans: s.trans, dur: s.dur, colors: s.colors, dither: s.dither === 'auto' ? st.dither : s.dither, amount: s.amount }; });
      const r = Encoder.encode({ sectors: m.sectors, border: m.border, outro: m.outro, globalPalette: m.globalPalette, slides }, p => postMessage({ type: 'progress', p: .4 + p * .6 }), cache);
      postMessage({ type: 'done', job: m.job, data: r.data, stats: r.stats, used: r.used, ms: Date.now() - t0 }, [r.data.buffer]);
    }
    if (m.type === 'thumb') { const l = look({ ...m.slide, style: m.style }), w = 96, h = 64, o = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) { if (c === 3) { o[(y * w + x) * 4 + 3] = 255; continue; } let v = 0; for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) v += l.rgb[((y * 3 + j) * 288 + x * 3 + i) * 3 + c]; o[(y * w + x) * 4 + c] = Math.round(v / 9 / 17) * 17; } postMessage({ type: 'thumb', style: m.style, tok: m.tok, w, h, px: o }, [o.buffer]); }
  } catch (x) { postMessage({ type: 'error', job: m.job, message: x.message, stack: x.stack }); }
};
