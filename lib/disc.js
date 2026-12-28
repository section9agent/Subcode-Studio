/* Disc side: read existing CD+G tracks and images, build and burn new ones. (Node) */
'use strict';
const fs = require('fs'), fsp = fs.promises, path = require('path'), { spawn } = require('child_process');
const CDG = require('./cdg.js'); const { unzipSync } = require('fflate');
const AUDIO = 2352, SUB = 96, BLOCK = 2448, SPS = 75;
const AUDIO_EXT = ['.wav', '.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.aif', '.aiff', '.ape', '.wv', '.mka', '.mp2'];

/* ---------- helpers ---------- */
const msf = s => [Math.floor(s / 4500), Math.floor(s / 75) % 60, s % 75].map(v => String(v).padStart(2, '0')).join(':');
const unmsf = t => { const [m, s, f] = t.split(':').map(Number); return (m * 60 + s) * 75 + f; };
const safe = s => (s || 'Untitled').normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Untitled';
function run(bin, args, opt = {}) {
  return new Promise((res, rej) => { const p = spawn(bin, args, { windowsHide: true, ...opt.spawn }); let out = '', err = ''; p.stdout.on('data', d => { out += d; if (opt.onOut) opt.onOut(String(d)); }); p.stderr.on('data', d => { err += d; if (err.length > 4e5) err = err.slice(-2e5); if (opt.onOut) opt.onOut(String(d)); }); p.on('error', rej); p.on('close', c => c === 0 || opt.any ? res({ out, err, code: c }) : rej(new Error((err || out).trim().split('\n').slice(-3).join('\n') || path.basename(bin) + ' failed'))); if (opt.hold) opt.hold(p); });
}
async function readAt(fh, pos, len) { const b = Buffer.alloc(len); let got = 0; while (got < len) { const { bytesRead } = await fh.read(b, got, len - got, pos + got); if (!bytesRead) break; got += bytesRead; } return b; }

/* canonical WAV: 44.1k/16/stereo, header is always 44 bytes, length is whole sectors */
function wavHeader(bytes) { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(44100, 24); h.writeUInt32LE(176400, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40); return h; }
async function toWav(ffmpeg, src, out) {
  const raw = out + '.pcm'; await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-map', '0:a:0', '-ac', '2', '-ar', '44100', '-af', 'aresample=resampler=swr:dither_method=triangular', '-f', 's16le', raw]);
  const n = (await fsp.stat(raw)).size, sectors = Math.max(1, Math.ceil(n / AUDIO)), o = await fsp.open(out, 'w'); await o.write(wavHeader(sectors * AUDIO));
  const r = await fsp.open(raw, 'r'), B = AUDIO * 400; for (let p = 0; p < sectors * AUDIO; p += B) { const l = Math.min(B, sectors * AUDIO - p); await o.write(await readAt(r, p, l)); }
  await r.close(); await o.close(); await fsp.unlink(raw); return { wav: out, sectors };
}
// loudest sample and average level for each 1/75 second, left and right
async function peaks(wav, sectors) {
  const f = await fsp.open(wav, 'r'), pk = new Uint8Array(sectors * 2), rms = new Uint8Array(sectors * 2), C = 300;
  for (let s = 0; s < sectors; s += C) { const n = Math.min(C, sectors - s), b = await readAt(f, 44 + s * AUDIO, n * AUDIO), a = new Int16Array(b.buffer, b.byteOffset, n * 1176); for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) { let m = 0, q = 0; for (let k = c; k < 1176; k += 4) { const v = Math.abs(a[i * 1176 + k]); if (v > m) m = v; q += v * v; } pk[(s + i) * 2 + c] = Math.min(255, m >> 7); rms[(s + i) * 2 + c] = Math.min(255, Math.sqrt(q / 294) / 128); } }
  await f.close(); return { peak: pk, rms };
}

/* ---------- import ---------- */
async function tagsOf(ffmpeg, file) { const r = await run(ffmpeg, ['-hide_banner', '-i', file, '-f', 'ffmetadata', '-v', 'error', '-'], { any: true }).catch(() => ({ out: '' })); const t = {}; for (const l of r.out.split('\n')) { const m = /^(\w+)=(.*)$/.exec(l); if (m) t[m[1].toLowerCase()] = m[2].replace(/\\([=;#\\])/g, '$1').trim(); } return t; }
function fromName(n) { n = n.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim(); const p = n.split(/\s+-\s+/); if (p.length >= 3 && /^[A-Z]{2,6}[- ]?\d[\w-]*$/i.test(p[0])) p.shift(); return p.length > 1 ? { artist: p[0], title: p.slice(1).join(' - ') } : { artist: '', title: n.replace(/^\d{1,2}[ ._-]+(?=\D)/, '') }; }
async function fromPair(cx, audio, cdg, name) {
  const id = cx.id(), w = await toWav(cx.ffmpeg, audio, path.join(cx.tmp, id + '.wav')), t = await tagsOf(cx.ffmpeg, audio), g = fromName(name);
  let d = cdg; if (d && d.length / SUB > w.sectors + SPS * 3 && !CDG.score(d).tot) d = null;
  return finishTrack(cx, id, w.wav, w.sectors, d, t.title || g.title, t.artist || g.artist, name);
}
async function finishTrack(cx, id, wav, sectors, cdg, title, artist, source) {
  const g = Buffer.alloc(sectors * SUB); if (cdg) Buffer.from(cdg.buffer, cdg.byteOffset, Math.min(cdg.length, g.length)).copy(g);
  const file = path.join(cx.tmp, id + '.cdg'); await fsp.writeFile(file, g); const sc = CDG.score(g);
  return { id, wav, cdg: file, sectors, title: title || 'Untitled', artist: artist || '', graphics: sc.ok > 0, source };
}
function plainPacks(sub) { // accept either plain or scrambled packs
  const a = CDG.score(sub); if (a.frac > .9) return sub; const d = CDG.descramble(sub), b = CDG.score(d); return b.frac > a.frac ? d : sub; }
function subToRaw(b) { // CloneCD .sub: eight 12 byte channels -> 96 symbol bytes
  const o = Buffer.alloc(b.length); for (let s = 0; s + 96 <= b.length; s += 96) for (let c = 2; c < 8; c++) for (let i = 0; i < 12; i++) { const v = b[s + c * 12 + i]; if (v) for (let k = 0; k < 8; k++) if (v >> (7 - k) & 1) o[s + i * 8 + k] |= 1 << (7 - c); } return o; }
function parseCue(t) { const d = { tracks: [], title: '', artist: '' }; let file = null, cur = null; const q = s => s.replace(/^"|"$/g, '').trim();
  for (let l of t.replace(/^\uFEFF/, '').split(/\r?\n/)) { l = l.trim(); let m; if ((m = /^FILE\s+(".*?"|\S+)\s+(\w+)/i.exec(l))) file = { name: q(m[1]), type: m[2].toUpperCase() }; else if ((m = /^TRACK\s+(\d+)\s+(\S+)/i.exec(l))) d.tracks.push(cur = { n: +m[1], mode: m[2].toUpperCase(), file, idx: {}, title: '', artist: '' }); else if ((m = /^INDEX\s+(\d+)\s+(\S+)/i.exec(l)) && cur) { cur.idx[+m[1]] = unmsf(m[2]); if (+m[1] === 1) cur.file = file; } else if ((m = /^TITLE\s+(.*)$/i.exec(l))) (cur || d).title = q(m[1]); else if ((m = /^PERFORMER\s+(.*)$/i.exec(l))) (cur || d).artist = q(m[1]); } return d; }
async function sliceImage(cx, o) { // o: file, offset sector, count, stride, big (big endian), sub: {fh|null, off, fmt}
  const id = cx.id(), wav = path.join(cx.tmp, id + '.wav'), out = await fsp.open(wav, 'w'), G = Buffer.alloc(o.count * SUB); await out.write(wavHeader(o.count * AUDIO));
  const f = await fsp.open(o.file, 'r'), C = 300;
  for (let s = 0; s < o.count; s += C) { const n = Math.min(C, o.count - s), b = await readAt(f, (o.offset + s) * o.stride + (o.base || 0), n * o.stride); let a = b;
    if (o.stride !== AUDIO) { a = Buffer.alloc(n * AUDIO); for (let i = 0; i < n; i++) { b.copy(a, i * AUDIO, i * o.stride, i * o.stride + AUDIO); b.copy(G, (s + i) * SUB, i * o.stride + AUDIO, i * o.stride + BLOCK); } }
    if (o.big) a.swap16(); await out.write(a); }
  await f.close(); await out.close(); return { id, wav, G };
}
async function importCue(cx, file) {
  const d = parseCue(await readText(file)), dir = path.dirname(file), res = [], groups = new Map();
  for (const t of d.tracks) { if (!t.file) continue; const k = t.file.name; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
  const base = file.replace(/\.[^.]+$/, ''); let global = null; for (const c of [base + '.cdg', base + '.CDG']) if (fs.existsSync(c)) global = await fsp.readFile(c);
  let before = 0;
  for (const [name, ts] of groups) {
    let src = findFile(dir, name); if (!src) throw new Error('The cue sheet points to "' + name + '", which is not next to it.');
    let stride = ts.some(t => t.mode === 'CDG') ? BLOCK : AUDIO, base0 = 0; const wave = ts[0].file.type !== 'BINARY' && ts[0].file.type !== 'MOTOROLA';
    if (wave) { const w = await toWav(cx.ffmpeg, src, path.join(cx.tmp, cx.id() + '.wav')); src = w.wav; base0 = 44; stride = AUDIO; }
    const size = (await fsp.stat(src)).size - base0; if (stride === BLOCK && size % BLOCK && size % AUDIO === 0) stride = AUDIO; const total = Math.floor(size / stride);
    let gd = global; if (!gd) { const c = src.replace(/\.[^.]+$/, '.cdg'); if (!wave && fs.existsSync(c)) { gd = await fsp.readFile(c); } }
    for (let i = 0; i < ts.length; i++) { const t = ts[i]; if (!/^(AUDIO|CDG)$/.test(t.mode)) continue; const a = t.idx[1] || 0, nx = ts[i + 1], e = nx ? (nx.idx[0] !== undefined ? nx.idx[0] : nx.idx[1]) : total; if (e <= a) continue;
      const r = await sliceImage(cx, { file: src, base: base0, offset: a, count: e - a, stride, big: t.file.type === 'MOTOROLA' }); let g = r.G; if (stride === AUDIO) { g = null; const off = gd === global ? before + a : a; if (gd) g = gd.subarray(off * SUB, (off + e - a) * SUB); } else g = plainPacks(g);
      res.push(await finishTrack(cx, r.id, r.wav, e - a, g, t.title || 'Track ' + t.n, t.artist || d.artist, path.basename(file))); }
    before += total;
  }
  return { tracks: res, title: d.title, artist: d.artist };
}
async function importCcd(cx, file) {
  const t = await readText(file), base = file.replace(/\.[^.]+$/, ''), img = ['.img', '.IMG', '.bin'].map(e => base + e).find(fs.existsSync), sub = ['.sub', '.SUB'].map(e => base + e).find(fs.existsSync); if (!img) throw new Error('No .img file found next to ' + path.basename(file));
  const pts = [], idx0 = {}; let cur = {}, tn = 0; for (const l of t.split(/\r?\n/)) { let m; if ((m = /^\[TRACK\s+(\d+)/i.exec(l))) { tn = +m[1]; cur = {}; } else if ((m = /^INDEX\s+0=(\d+)/i.exec(l))) idx0[tn] = +m[1]; else if (/^\[Entry/i.test(l)) pts.push(cur = {}); else if (/^\[/.test(l)) cur = {}; else if ((m = /^(\w+)=(.*)$/.exec(l))) cur[m[1].toLowerCase()] = m[2].trim(); }
  const P = pts.map(p => ({ n: parseInt(p.point, 16), lba: +p.plba, ctl: parseInt(p.control, 16) || 0 })), tr = P.filter(p => p.n >= 1 && p.n <= 99).sort((a, b) => a.n - b.n), lead = P.find(p => p.n === 0xa2), total = Math.floor((await fsp.stat(img)).size / AUDIO); const res = [], sf = sub ? await fsp.open(sub, 'r') : null;
  for (let i = 0; i < tr.length; i++) { if (tr[i].ctl & 4) continue; const a = tr[i].lba, e = Math.min(total, i + 1 < tr.length ? idx0[tr[i + 1].n] || tr[i + 1].lba : lead ? lead.lba : total); const r = await sliceImage(cx, { file: img, offset: a, count: e - a, stride: AUDIO }); let g = null; if (sf) g = plainPacks(subToRaw(await readAt(sf, a * SUB, (e - a) * SUB))); res.push(await finishTrack(cx, r.id, r.wav, e - a, g, 'Track ' + tr[i].n, '', path.basename(file))); }
  if (sf) await sf.close(); return { tracks: res };
}
async function importToc(cx, file) {
  const t = (await readText(file)).replace(/\/\/.*$/gm, ''), dir = path.dirname(file), parts = t.split(/^\s*TRACK\s+/m).slice(1), res = []; let n = 0; const un = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))).replace(/\\(.)/g, '$1'), get = (s, k) => { const m = new RegExp(k + '\\s+"((?:[^"\\\\]|\\\\.)*)"').exec(s); return m ? un(m[1]) : ''; }; const head = t.split(/^\s*TRACK\s+/m)[0];
  for (const p of parts) { n++; if (!/^AUDIO/.test(p)) continue; const m = /(DATAFILE|AUDIOFILE|FILE)\s+"([^"]+)"\s*(?:#(\d+))?\s*([\d:]+)?\s*([\d:]+)?/.exec(p); if (!m) continue; const src = findFile(dir, m[2]); if (!src) throw new Error('Missing ' + m[2]); const stride = /^AUDIO\s+RW/.test(p) ? BLOCK : AUDIO; const st = /START\s+([\d:]+)/.exec(p), zero = /(?:ZERO|SILENCE|PREGAP)[^\n]*?(\d+:\d+:\d+)/.exec(p), off = +(m[3] || 0); const len1 = m[1] === 'DATAFILE' ? m[4] : m[5]; const total = Math.floor(((await fsp.stat(src)).size - off) / stride); let count = len1 && len1.includes(':') ? unmsf(len1) : total, skip = 0; if (m[1] !== 'DATAFILE' && m[4] && m[4].includes(':')) { skip = unmsf(m[4]); if (!len1) count -= skip; } if (st) { const s = unmsf(st[1]) - (zero ? unmsf(zero[1]) : 0); if (s > 0) { skip += s; count -= s; } }
    const r = await sliceImage(cx, { file: src, base: off, offset: skip, count, stride, big: true }); res.push(await finishTrack(cx, r.id, r.wav, count, stride === BLOCK ? plainPacks(r.G) : null, get(p, 'TITLE') || 'Track ' + n, get(p, 'PERFORMER'), path.basename(file))); }
  return { tracks: res, title: get(head, 'TITLE'), artist: get(head, 'PERFORMER') };
}
async function readText(f) { const b = await fsp.readFile(f); if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le'); const s = b.toString('utf8'); return s.includes('\uFFFD') ? b.toString('latin1') : s; }
function findFile(dir, name) { const b = name.split(/[\\/]/).pop(); for (const c of [path.join(dir, name), path.join(dir, b)]) if (fs.existsSync(c)) return c; const h = fs.readdirSync(dir).find(f => f.toLowerCase() === b.toLowerCase()); return h ? path.join(dir, h) : null; }

/* Accepts any mix of files. Pairs audio with .cdg by name. */
async function importFiles(cx, files, onNote) {
  const out = [], notes = []; let title = '', artist = ''; const done = new Set(), low = f => f.toLowerCase();
  const list = []; for (const f of files) { if (fs.statSync(f).isDirectory()) for (const g of fs.readdirSync(f).sort()) { const p = path.join(f, g); if (fs.statSync(p).isFile()) list.push(p); } else list.push(f); }
  const has = new Set(list.map(low));
  for (const f of list) {
    if (done.has(low(f))) continue; const ext = path.extname(f).toLowerCase(), stem = f.slice(0, f.length - ext.length); if (onNote) onNote(path.basename(f));
    try {
      let r = null;
      if (ext === '.cue') r = await importCue(cx, f); else if (ext === '.ccd') r = await importCcd(cx, f); else if (ext === '.toc') r = await importToc(cx, f);
      else if (ext === '.zip') { const z = unzipSync(new Uint8Array(await fsp.readFile(f)), { filter: e => /\.(cdg|mp3|wav|flac|m4a|ogg|aac|wma)$/i.test(e.name) }), names = Object.keys(z).filter(n => !/(^|\/)(\._|__MACOSX)/.test(n)); const au = names.filter(n => !/\.cdg$/i.test(n)); if (!au.length) throw new Error('no audio inside'); r = { tracks: [] };
        for (const a of au) { const st = a.replace(/\.[^.]+$/, '').toLowerCase(), g = names.find(n => /\.cdg$/i.test(n) && n.replace(/\.[^.]+$/, '').toLowerCase() === st) || (au.length === 1 ? names.find(n => /\.cdg$/i.test(n)) : null), tf = path.join(cx.tmp, cx.id() + path.extname(a).toLowerCase()); await fsp.writeFile(tf, z[a]); const t = await fromPair(cx, tf, g ? Buffer.from(z[g]) : null, au.length === 1 ? path.basename(f) : path.basename(a)); await fsp.unlink(tf); if (!g) notes.push(path.basename(a) + ': no graphics in the zip, added as plain audio'); r.tracks.push(t); } }
      else if (ext === '.cdg') { const a = AUDIO_EXT.map(e => findFile(path.dirname(f), path.basename(stem) + e)).find(Boolean); const cue = findFile(path.dirname(f), path.basename(stem) + '.cue'); if (a) { done.add(low(a)); r = { tracks: [await fromPair(cx, a, await fsp.readFile(f), path.basename(f))] }; } else if (cue && !has.has(low(cue))) { r = await importCue(cx, cue); done.add(low(cue)); } else if (cue) continue; else throw new Error('no matching audio file next to it'); }
      else if (AUDIO_EXT.includes(ext)) { const g = findFile(path.dirname(f), path.basename(stem) + '.cdg'); if (g) done.add(low(g)); else notes.push(path.basename(f) + ': no matching .cdg, added as plain audio'); r = { tracks: [await fromPair(cx, f, g ? await fsp.readFile(g) : null, path.basename(f))] }; }
      else if (['.bin', '.img', '.sub'].includes(ext)) { const c = ['.cue', '.ccd', '.toc'].map(e => findFile(path.dirname(f), path.basename(stem) + e)).find(Boolean); if (!c) throw new Error('needs its .cue, .ccd or .toc file'); if (has.has(low(c)) || done.has(low(c))) continue; done.add(low(c)); const e = path.extname(c).toLowerCase(); r = e === '.cue' ? await importCue(cx, c) : e === '.ccd' ? await importCcd(cx, c) : await importToc(cx, c); }
      else continue;
      if (r) { out.push(...r.tracks); title = title || r.title || ''; artist = artist || r.artist || ''; } done.add(low(f));
    } catch (e) { notes.push(path.basename(f) + ': ' + e.message); }
  }
  return { tracks: out, notes, title, artist };
}

/* ---------- save one track ---------- */
async function saveTrack(ffmpeg, o) { // o: wav, cdg(Buffer), out (path without extension), fmt, title, artist
  const meta = ['-metadata', 'title=' + (o.title || ''), '-metadata', 'artist=' + (o.artist || '')], made = [];
  const enc = { mp3: ['-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3'], flac: ['-c:a', 'flac', '-compression_level', '8'], wav: ['-c:a', 'pcm_s16le'] };
  const kind = o.fmt === 'mp3zip' ? 'mp3' : o.fmt, a = o.out + '.' + kind; await run(ffmpeg, ['-v', 'error', '-y', '-i', o.wav, ...meta, ...enc[kind], a]);
  if (o.fmt === 'mp3zip') { const { zipSync } = require('fflate'), b = path.basename(o.out); const z = zipSync({ [b + '.mp3']: [new Uint8Array(await fsp.readFile(a)), { level: 0 }], [b + '.cdg']: [new Uint8Array(o.cdg), { level: 6 }] }); await fsp.writeFile(o.out + '.zip', z); await fsp.unlink(a); made.push(o.out + '.zip'); }
  else { await fsp.writeFile(o.out + '.cdg', o.cdg); made.push(a, o.out + '.cdg'); }
  return made;
}

/* ---------- build disc images ---------- */
function layout(tracks, gap) { let p = 0; const L = tracks.map((t, i) => { const g = i ? (t.gap == null ? gap : t.gap) : 0, len = Math.max(300, t.sectors); const r = { ...t, pre: g, start: p + g, len }; p += g + len; return r; }); return { tracks: L, total: p }; }
const crc16 = (b, n) => { let c = 0; for (let i = 0; i < n; i++) { c ^= b[i] << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? (c << 1 ^ 0x1021) & 0xffff : c << 1 & 0xffff; } return ~c & 0xffff; };
const bcd = v => (v / 10 | 0) << 4 | v % 10;

/* kind: 'cdgbin' (one 2448 bin, sound and plain packs per sector, TRACK CDG cue), 'cdrdao' (2448 big endian, scrambled), 'cuebin' (2352 + whole-disc .cdg), 'clone' (img/sub/ccd) */
async function writeImage(disc, base, kind, onP, stop) {
  const L = layout(disc.tracks, disc.gap), scr = new CDG.Scrambler(), name = path.basename(base), files = [];
  const main = await fsp.open(base + (kind === 'clone' ? '.img' : '.bin'), 'w'); files.push(base + (kind === 'clone' ? '.img' : '.bin')); let side = null;
  if (kind !== 'cdrdao' && kind !== 'cdgbin') { const f = base + (kind === 'clone' ? '.sub' : '.cdg'); side = await fsp.open(f, 'w'); files.push(f); }
  let lba = 0;
  const emit = async (audio, packs, n, tr, first) => { // n sectors
    if (kind === 'cuebin') { await main.write(audio); await side.write(packs); }
    else if (kind === 'cdgbin') { for (let o = 0; o < packs.length; o += 24) if (packs[o] & 63) CDG.parity(packs, o); const o = Buffer.alloc(n * BLOCK); for (let i = 0; i < n; i++) { audio.copy(o, i * BLOCK, i * AUDIO, (i + 1) * AUDIO); packs.copy(o, i * BLOCK + AUDIO, i * SUB, (i + 1) * SUB); } await main.write(o); }
    else { const s = scr.run(packs);
      if (kind === 'cdrdao') { audio.swap16(); const o = Buffer.alloc(n * BLOCK); for (let i = 0; i < n; i++) { audio.copy(o, i * BLOCK, i * AUDIO, (i + 1) * AUDIO); o.set(s.subarray(i * SUB, (i + 1) * SUB), i * BLOCK + AUDIO); } await main.write(o); }
      else { await main.write(audio); const o = Buffer.alloc(n * SUB); for (let i = 0; i < n; i++) { const b = i * SUB, at = lba + i, pre = at < tr.start, q = Buffer.alloc(12), rel = pre ? tr.start - at : at - tr.start, abs = at + 150; q[0] = 1; q[1] = bcd(tr.n); q[2] = pre ? 0 : 1; q[3] = bcd(rel / 4500 | 0); q[4] = bcd((rel / 75 | 0) % 60); q[5] = bcd(rel % 75); q[7] = bcd(abs / 4500 | 0); q[8] = bcd((abs / 75 | 0) % 60); q[9] = bcd(abs % 75); q.writeUInt16BE(crc16(q, 10), 10); if (pre) o.fill(0xff, b, b + 12); q.copy(o, b + 12); for (let k = 0; k < 96; k++) { const v = s[b + k]; if (v) for (let c = 2; c < 8; c++) if (v >> (7 - c) & 1) o[b + c * 12 + (k >> 3)] |= 0x80 >> (k & 7); } } await side.write(o); } }
    lba += n; if (onP) onP(lba / L.total);
  };
  for (let i = 0; i < L.tracks.length; i++) { const t = L.tracks[i]; t.n = i + 1; if (stop && stop()) break; if (t.pre) await emit(Buffer.alloc(t.pre * AUDIO), Buffer.alloc(t.pre * SUB), t.pre, t);
    const w = await fsp.open(t.wav, 'r'), g = await fsp.open(t.cdg, 'r'), C = 300; for (let s = 0; s < t.len; s += C) { const n = Math.min(C, t.len - s); await emit(await readAt(w, 44 + s * AUDIO, n * AUDIO), await readAt(g, s * SUB, n * SUB), n, t); } await w.close(); await g.close(); }
  await main.close(); if (side) await side.close();
  if (kind === 'cdrdao') { await fsp.writeFile(base + '.toc', tocText(disc, L, name + '.bin', false)); files.push(base + '.toc'); }
  else if (kind === 'cuebin' || kind === 'cdgbin') { await fsp.writeFile(base + '.cue', cueText(disc, L, name + '.bin', kind === 'cdgbin' ? 'CDG' : 'AUDIO')); files.push(base + '.cue'); }
  else { await fsp.writeFile(base + '.ccd', ccdText(L)); files.push(base + '.ccd'); }
  return { files, total: L.total };
}
// CD-TEXT is Latin-1 territory: keep what fits, simplify the rest
function latin(s) { return [...(s || '').normalize('NFC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...')].map(c => c.charCodeAt(0) < 256 && c.length === 1 ? c : (c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '?')).join('').replace(/[\x00-\x1f]/g, ' ').slice(0, 158); }
const q = s => '"' + [...latin(s)].map(c => { const n = c.charCodeAt(0); return c === '"' || c === '\\' ? '\\' + c : n > 126 ? '\\' + n.toString(8).padStart(3, '0') : c; }).join('') + '"';
function tocText(disc, L, bin) {
  const text = disc.cdtext !== false, mode = disc.packed ? 'RW' : 'RW_RAW'; let o = 'CD_DA\n\n';
  if (text) o += `CD_TEXT {\n  LANGUAGE_MAP { 0 : EN }\n  LANGUAGE 0 {\n    TITLE ${q(disc.title)}\n    PERFORMER ${q(disc.artist)}\n  }\n}\n\n`;
  let off = 0; L.tracks.forEach((t, i) => { o += `// Track ${i + 1}\nTRACK AUDIO ${mode}\nNO COPY\nNO PRE_EMPHASIS\nTWO_CHANNEL_AUDIO\n`; if (text) o += `CD_TEXT {\n  LANGUAGE 0 {\n    TITLE ${q(t.title)}\n    PERFORMER ${q(t.artist || disc.artist)}\n  }\n}\n`; o += `DATAFILE "${bin}" #${off} ${msf(t.pre + t.len)}\n`; if (t.pre) o += `START ${msf(t.pre)}\n`; o += '\n'; off += (t.pre + t.len) * BLOCK; }); return o; }
function cueText(disc, L, bin, mode) { const e = s => (s || '').replace(/"/g, "'"); let o = `PERFORMER "${e(disc.artist)}"\r\nTITLE "${e(disc.title)}"\r\nFILE "${bin}" BINARY\r\n`; L.tracks.forEach((t, i) => { o += `  TRACK ${String(i + 1).padStart(2, '0')} ${mode}\r\n    TITLE "${e(t.title)}"\r\n    PERFORMER "${e(t.artist || disc.artist)}"\r\n`; if (t.pre) o += `    INDEX 00 ${msf(t.start - t.pre)}\r\n`; o += `    INDEX 01 ${msf(t.start)}\r\n`; }); return o; }
function ccdText(L) { const E = [], add = (pt, m, s, f, plba) => E.push({ pt, m, s, f, plba }); add(0xa0, 1, 0, 0, 4350); add(0xa1, L.tracks.length, 0, 0, L.tracks.length * 4500 - 150); const at = l => { const a = l + 150; return [a / 4500 | 0, (a / 75 | 0) % 60, a % 75]; }; add(0xa2, ...at(L.total), L.total); L.tracks.forEach((t, i) => add(i + 1, ...at(t.start), t.start)); let o = `[CloneCD]\r\nVersion=3\r\n[Disc]\r\nTocEntries=${E.length}\r\nSessions=1\r\nDataTracksScrambled=0\r\nCDTextLength=0\r\n[Session 1]\r\nPreGapMode=0\r\nPreGapSubC=1\r\n`; E.forEach((e, i) => o += `[Entry ${i}]\r\nSession=1\r\nPoint=0x${e.pt.toString(16).padStart(2, '0')}\r\nADR=0x01\r\nControl=0x00\r\nTrackNo=0\r\nAMin=0\r\nASec=0\r\nAFrame=0\r\nALBA=-150\r\nZero=0\r\nPMin=${e.m}\r\nPSec=${e.s}\r\nPFrame=${e.f}\r\nPLBA=${e.plba}\r\n`); L.tracks.forEach((t, i) => { o += `[TRACK ${i + 1}]\r\nMODE=0\r\n`; if (t.pre) o += `INDEX 0=${t.start - t.pre}\r\n`; o += `INDEX 1=${t.start}\r\n`; }); return o; }

/* ---------- drives and burning ---------- */
async function drives(tool) { const r = await run(tool, [], { any: true }); const m = /\[.*\]/s.exec(r.out); return m ? JSON.parse(m[0].replace(/\r?\n/g, '')) : []; }
function burnArgs(o) { const a = [o.simulate ? 'simulate' : 'write', '--device', o.dev, '--driver', o.raw ? 'generic-mmc-raw' : 'generic-mmc' + (o.cdtext === false ? '' : ':0x10'), '-n', '-v', '2', '--buffers', '64']; if (o.speed) a.push('--speed', String(o.speed)); if (o.eject && !o.simulate) a.push('--eject'); a.push(o.toc); return a; }
function explain(log) {
  const L = log.toLowerCase();
  if (/cue sheet|write parameters/.test(L)) return 'This drive refused CD+G graphics in this write mode. Nothing was written to the disc. Try a different setting in the Write mode box, or another drive.';
  if (/permission|access is denied|cannot open scsi|unable to open|failed: 5\b/.test(L)) return process.platform === 'win32' ? 'Windows would not give the app control of the drive. Close anything using it, then start Subcode Studio with "Run as administrator".' : 'No permission to use the drive. Add your user to the "cdrom" group (or run with the right access) and try again.';
  if (/no disk|medium not present|unit not ready|not appendable|not empty/.test(L)) return 'No blank disc found. Put in a blank CD-R and try again.';
  if (/exceeds capacity|too long|length of toc/.test(L)) return 'The disc is too full for this blank.';
  if (/calibration/.test(L)) return 'The drive could not tune its laser to this disc. Try another blank or a slower speed.';
  const e = log.split('\n').filter(l => /ERROR/i.test(l)).pop(); return e ? e.replace(/^.*?ERROR:\s*/i, '') : 'The burn did not finish. Open the log for details.';
}
module.exports = { toWav, peaks, importFiles, saveTrack, layout, writeImage, drives, burnArgs, explain, run, safe, msf, latin, SPS, AUDIO, SUB, BLOCK };
