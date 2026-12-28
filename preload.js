const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = async (n, ...a) => { const r = await ipcRenderer.invoke(n, ...a); if (r.error) throw new Error(r.error); return r.ok; };
contextBridge.exposeInMainWorld('deck', { call, on: (c, f) => { if (['note', 'progress'].includes(c)) ipcRenderer.on(c, (e, d) => f(d)); }, pathOf: f => webUtils.getPathForFile(f) });
