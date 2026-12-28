'use strict';
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu, powerSaveBlocker } = require('electron');
const path = require('path'), fs = require('fs'), fsp = fs.promises, os = require('os'), { spawn } = require('child_process'), { Readable } = require('stream');
const D = require('./lib/disc.js');
const WIN = process.platform === 'win32', un = p => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const FFMPEG = un(path.join(__dirname, 'node_modules', 'ffmpeg-static', WIN ? 'ffmpeg.exe' : 'ffmpeg'));
const BIN = un(path.join(__dirname, 'bin', WIN ? 'win' : 'linux')), tool = n => process.env['SUBCODE_' + n.toUpperCase()] || path.join(BIN, n + (WIN ? '.exe' : ''));
if (process.env.SUBCODE_DATA) app.setPath('userData', process.env.SUBCODE_DATA);
const DATA = app.getPath('userData'), LIB = path.join(DATA, 'library'), TMP = path.join(DATA, 'work'), SESSION = path.join(DATA, 'session.json');
let win, burning = null, seq = 0; const id = () => Date.now().toString(36) + (++seq).toString(36), media = new Map();
const cx = dir => ({ ffmpeg: FFMPEG, tmp: dir, id });

protocol.registerSchemesAsPrivileged([{ scheme: 'deck', privileges: { standard: true, stream: true, supportFetchAPI: true, bypassCSP: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  await fsp.mkdir(LIB, { recursive: true }); await fsp.rm(TMP, { recursive: true, force: true }); await fsp.mkdir(TMP, { recursive: true }); await cleanLibrary();
  // seekable audio for the players
  protocol.handle('deck', async req => {
    const f = media.get(new URL(req.url).pathname.slice(1)); if (!f) return new Response('', { status: 404 });
    const size = (await fsp.stat(f)).size, r = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || ''); const a = r ? +r[1] : 0, b = r && r[2] ? Math.min(+r[2], size - 1) : size - 1;
    if (a >= size) return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    return new Response(Readable.toWeb(fs.createReadStream(f, { start: a, end: b })), { status: r ? 206 : 200, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(b - a + 1), 'Content-Range': `bytes ${a}-${b}/${size}` } });
  });
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  win = new BrowserWindow({ width: 1400, height: 900, minWidth: 1120, minHeight: 700, backgroundColor: '#0b0c0f', title: 'Subcode Studio', icon: path.join(__dirname, 'build', 'icon.png'), show: false, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required' } });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('close', e => { if (burning) { e.preventDefault(); dialog.showMessageBox(win, { type: 'warning', message: 'A disc is being written.', detail: 'Closing now would ruin it. Please wait for the burn to finish.' }); } });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
});
app.on('window-all-closed', () => app.quit());

async function cleanLibrary() { let keep = new Set(); try { const s = JSON.parse(await fsp.readFile(SESSION, 'utf8')); for (const t of (s.disc && s.disc.tracks) || []) { keep.add(path.basename(t.wav)); keep.add(path.basename(t.cdg)); } } catch { } for (const f of await fsp.readdir(LIB)) if (!keep.has(f)) await fsp.rm(path.join(LIB, f), { force: true }).catch(() => { }); }
const send = (c, d) => { if (win && !win.isDestroyed()) win.webContents.send(c, d); };
const handle = (n, f) => ipcMain.handle(n, async (e, ...a) => { try { return { ok: await f(...a) }; } catch (x) { console.error(n, x); return { error: x.message || String(x) }; } });
const ab = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

const FILT = {
  images: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'svg', 'ico', 'tga', 'psd', 'jp2', 'exr', 'hdr', 'pcx', 'ppm', 'pgm', 'dds', 'jxl', 'qoi'] }, { name: 'All files', extensions: ['*'] }],
  audio: [{ name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aif', 'aiff', 'ape', 'wv', 'mka', 'mp4', 'mkv', 'webm'] }, { name: 'All files', extensions: ['*'] }],
  tracks: [{ name: 'CD+G tracks and disc images', extensions: ['zip', 'cdg', 'mp3', 'wav', 'flac', 'm4a', 'ogg', 'wma', 'cue', 'ccd', 'toc', 'bin', 'img', 'aac', 'aiff', 'opus'] }, { name: 'All files', extensions: ['*'] }],
  trackproject: [{ name: 'Subcode Studio track', extensions: ['sctrack'] }], discproject: [{ name: 'Subcode Studio disc', extensions: ['scdisc'] }]
};
handle('pick', async (kind, multi) => { const r = await dialog.showOpenDialog(win, { filters: FILT[kind], properties: multi ? ['openFile', 'multiSelections'] : ['openFile'] }); return r.canceled ? [] : r.filePaths; });
handle('pickSave', async (name, kind) => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath(kind === 'trackproject' || kind === 'discproject' ? 'documents' : 'music'), D.safe(name)), filters: FILT[kind] }); return r.canceled ? null : r.filePath; });

/* pictures: hand over anything the browser engine can show; convert the rest */
handle('image', async f => {
  const e = path.extname(f).toLowerCase(), types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
  if (types[e]) return { data: ab(await fsp.readFile(f)), type: types[e] };
  if (e === '.heic' || e === '.heif') { const r = await require('heic-decode')({ buffer: await fsp.readFile(f) }); return { rgba: ab(Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength)), w: r.width, h: r.height }; }
  const o = path.join(TMP, id() + '.png'); await D.run(FFMPEG, ['-v', 'error', '-y', '-i', f, '-frames:v', '1', '-vf', "scale='min(2400,iw)':-2", o]); const d = await fsp.readFile(o); await fsp.unlink(o); return { data: ab(d), type: 'image/png' };
});
handle('audio', async f => { const i = id(), w = await D.toWav(FFMPEG, f, path.join(TMP, i + '.wav')), p = await D.peaks(w.wav, w.sectors); media.set(i, w.wav); return { id: i, wav: w.wav, sectors: w.sectors, peak: ab(Buffer.from(p.peak)), rms: ab(Buffer.from(p.rms)) }; });
handle('silence', async sec => { const i = id(), n = Math.ceil(sec * 75), f = path.join(TMP, i + '.wav'); await D.run(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-t', String(n / 75), '-i', 'anullsrc=r=44100:cl=stereo', f + '.x.wav']); const w = await D.toWav(FFMPEG, f + '.x.wav', f); await fsp.unlink(f + '.x.wav'); media.set(i, w.wav); const z = new ArrayBuffer(w.sectors * 2); return { id: i, wav: w.wav, sectors: w.sectors, peak: z, rms: z }; });
handle('saveTrack', async o => { let out = o.out.replace(/\.(cdg|mp3|wav|flac|zip)$/i, ''); const f = await D.saveTrack(FFMPEG, { ...o, out, cdg: Buffer.from(o.cdg) }); return f; });
handle('toLibrary', async o => { const i = id(), w = path.join(LIB, i + '.wav'), g = path.join(LIB, i + '.cdg'); await fsp.copyFile(o.wav, w); await fsp.writeFile(g, Buffer.from(o.cdg)); return { id: i, wav: w, cdg: g, sectors: o.sectors, title: o.title || 'Untitled', artist: o.artist || '', graphics: true, source: 'Track deck' }; });
handle('import', async files => D.importFiles(cx(LIB), files, n => send('note', 'Reading ' + n)));
handle('openTrack', async t => { const p = await D.peaks(t.wav, t.sectors); media.set(t.id, t.wav); return { cdg: ab(await fsp.readFile(t.cdg)), peak: ab(Buffer.from(p.peak)), rms: ab(Buffer.from(p.rms)) }; });
handle('dropTrack', async t => { if (path.dirname(t.wav) === LIB) for (const f of [t.wav, t.cdg]) await fsp.rm(f, { force: true }).catch(() => { }); });
handle('writeJson', async (f, o) => { await fsp.writeFile(f, JSON.stringify(o, null, 1)); return true; });
handle('readJson', async f => ({ ...JSON.parse(await fsp.readFile(f, 'utf8')), _dir: path.dirname(f) }));
handle('exists', async (f, dir) => { if (fs.existsSync(f)) return f; const g = dir && path.join(dir, f.split(/[\\/]/).pop()); return g && fs.existsSync(g) ? g : null; });
handle('session', async o => { if (o) { await fsp.writeFile(SESSION + '.new', JSON.stringify(o)); await fsp.rename(SESSION + '.new', SESSION); return true; } try { return JSON.parse(await fsp.readFile(SESSION, 'utf8')); } catch { return null; } });
handle('saveDisc', async (f, disc) => { const dir = f.replace(/\.scdisc$/i, '') + ' tracks'; await fsp.mkdir(dir, { recursive: true }); const ts = []; let n = 0; for (const t of disc.tracks) { n++; send('note', `Copying track ${n} of ${disc.tracks.length}`); const b = String(n).padStart(2, '0') + ' ' + D.safe(t.title); const same = path.dirname(t.wav) === dir; const w = path.join(dir, b + '.wav'), g = path.join(dir, b + '.cdg'); if (!(same && t.wav === w)) { await fsp.copyFile(t.wav, w); await fsp.copyFile(t.cdg, g); } ts.push({ ...t, wav: path.basename(w), cdg: path.basename(g) }); } await fsp.writeFile(f, JSON.stringify({ app: 'Subcode Studio', kind: 'disc', ...disc, folder: path.basename(dir), tracks: ts }, null, 1)); return true; });
handle('openDisc', async f => { const j = JSON.parse(await fsp.readFile(f, 'utf8')); if (j.kind !== 'disc') throw new Error('That is not a disc project.'); const dir = path.join(path.dirname(f), j.folder); const ts = []; for (const t of j.tracks) { const i = id(), w = path.join(LIB, i + '.wav'), g = path.join(LIB, i + '.cdg'); send('note', 'Loading ' + t.title); await fsp.copyFile(path.join(dir, path.basename(t.wav)), w); await fsp.copyFile(path.join(dir, path.basename(t.cdg)), g); ts.push({ ...t, id: i, wav: w, cdg: g }); } return { ...j, tracks: ts }; });
handle('reveal', async f => { shell.showItemInFolder(f); });

/* ---------- disc ---------- */
async function roomFor(dir, bytes) { try { const s = await fsp.statfs(dir), free = s.bavail * s.bsize; if (free < bytes * 1.05) throw new Error(`Not enough free space: this needs ${(bytes / 1e9).toFixed(1)} GB and only ${(free / 1e9).toFixed(1)} GB is free.`); } catch (e) { if (/free space/.test(e.message)) throw e; } }
handle('exportImage', async (disc, kind, file) => { const base = file.replace(/\.(cue|bin|ccd|img|sub|toc|cdg)$/i, ''); await roomFor(path.dirname(base), D.layout(disc.tracks, disc.gap).total * D.BLOCK); const r = await D.writeImage(disc, base, kind, p => send('progress', { phase: 'image', p })); return r.files; });
handle('drives', async () => burning ? null : D.drives(tool('cdgdrive')));
handle('burn', async (disc, o) => {
  if (burning) throw new Error('A burn is already running.'); const L = D.layout(disc.tracks, disc.gap); if (L.total > (o.capacity || 359849)) throw new Error('This disc is too long for the blank in the drive.');
  const dir = path.join(TMP, 'burn'); await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true }); await roomFor(dir, L.total * D.BLOCK);
  burning = { stop: false }; const block = powerSaveBlocker.start('prevent-app-suspension'); let log = '';
  try {
    send('progress', { phase: 'image', p: 0 }); await D.writeImage({ ...disc, packed: o.packed }, path.join(dir, 'disc'), 'cdrdao', p => send('progress', { phase: 'image', p }), () => burning.stop); if (burning.stop) return { ok: false, cancelled: true };
    const args = D.burnArgs({ ...o, toc: 'disc.toc', cdtext: disc.cdtext }); let phase = 'prep', tail = '';
    const r = await D.run(tool('cdrdao'), args, { any: true, spawn: { cwd: dir }, hold: p => burning.proc = p, onOut: d => { log += d; tail = (tail + d).slice(-600); if (/Writing track|Writing lead-in/.test(d) && phase !== 'write') { phase = 'write'; send('progress', { phase, p: 0 }); } const m = [...tail.matchAll(/Wrote (\d+) of (\d+) MB \(Buffers?\s+(\d+)%/g)].pop(); if (m) send('progress', { phase: 'write', p: +m[1] / Math.max(1, +m[2]), buffer: +m[3] }); if (/Flushing cache|Writing lead-out/.test(d)) send('progress', { phase: 'close', p: 1 }); } });
    const good = r.code === 0; return { ok: good, simulate: !!o.simulate, message: good ? '' : burning.stop ? 'Burn stopped. If writing had already started, that disc cannot be used.' : D.explain(log), log };
  } finally { powerSaveBlocker.stop(block); burning = null; fsp.rm(dir, { recursive: true, force: true }).catch(() => { }); }
});
handle('stopBurn', async () => { if (burning) { burning.stop = true; if (burning.proc) burning.proc.kill('SIGQUIT'); } });
handle('info', async () => ({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform }));
if (!app.isPackaged && process.env.SUBCODE_TEST) app.whenReady().then(() => setTimeout(() => require(process.env.SUBCODE_TEST)({ win, app, media, handle, D }), 1500));
