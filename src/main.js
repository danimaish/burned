'use strict';
const { app, BrowserWindow, ipcMain, protocol, net, shell, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createStore } = require('./store');
const sd = require('./showdown');
const { loadConfig, createCloud } = require('./cloud');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const RENDERER = path.join(__dirname, '..', 'renderer');
let win = null;
let store = null;
let showdownContents = null;

const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };
const LOG = [];
function dlog(msg) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + String(msg).slice(0, 300);
  LOG.push(line); if (LOG.length > 400) LOG.shift();
}
const tracker = new sd.Tracker({
  log: dlog,
  onUser: (user) => send('sd:user', user),
  onLines: (p) => send('sd:lines', p),
  onFinished: (p) => send('sd:finished', p),
  onReplay: (p) => send('sd:replay', p),
});

/** Solo se pide texto a estas webs (Pokepaste y las replays de Showdown). */
const ALLOWED = new Set(['pokepast.es', 'replay.pokemonshowdown.com']);
async function getText(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !ALLOWED.has(u.hostname)) throw new Error('Dirección no permitida');
  const r = await net.fetch(u.toString(), { headers: { 'User-Agent': 'Burned' } });
  if (!r.ok) throw new Error(`La web respondió ${r.status}`);
  return await r.text();
}

function openExternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString());
  } catch { /* enlace raro: se ignora */ }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#170c0b',
    title: 'Burned',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); openExternal(url); } });
  // El <webview> de Jugar solo puede abrir Showdown, sin preload ni Node.
  win.webContents.on('will-attach-webview', (_e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    params.partition = 'persist:showdown';
    params.src = 'about:blank';
  });
  win.webContents.on('did-attach-webview', (_e, contents) => {
    showdownContents = contents;
    contents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
    contents.on('will-navigate', (e, url) => {
      try { if (!new URL(url).hostname.endsWith('pokemonshowdown.com') && url !== 'about:blank') { e.preventDefault(); openExternal(url); } } catch { e.preventDefault(); }
    });
    contents.on('destroyed', () => { if (showdownContents === contents) showdownContents = null; });
    sd.attach(contents, tracker);
  });
  win.loadURL('app://burned/index.html');
}

app.whenReady().then(() => {
  store = createStore(path.join(app.getPath('userData'), 'datos'));
  protocol.handle('app', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '');
    const file = path.normalize(path.join(RENDERER, rel || 'index.html'));
    if (!file.startsWith(RENDERER)) return new Response('No encontrado', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  ipcMain.handle('store:load', () => store.loadAll());
  ipcMain.handle('store:save', (_e, kind, value) => store.save(kind, value));
  ipcMain.handle('net:pokepaste', async (_e, url) => {
    const m = String(url).match(/pokepast\.es\/([0-9a-f]{8,})/i);
    if (!m) throw new Error('No es un enlace de pokepast.es');
    return JSON.parse(await getText(`https://pokepast.es/${m[1]}/json`));
  });
  ipcMain.handle('net:replay', async (_e, url) => {
    const m = String(url).match(/replay\.pokemonshowdown\.com\/([a-z0-9-]+)/i);
    if (!m) throw new Error('No es un enlace de replay de Showdown');
    return await getText(`https://replay.pokemonshowdown.com/${m[1]}.log`);
  });
  ipcMain.handle('file:save', async (_e, name, bytes) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), String(name).replace(/[\\/]/g, '-')) });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, Buffer.from(bytes));
    return true;
  });
  ipcMain.handle('sd:team', async (_e, name, paste, format) => {
    if (!showdownContents) return { ok: false, motivo: 'Abre la pestaña Jugar primero.' };
    try { return await showdownContents.executeJavaScript(sd.teamScript(name, paste, format)); }
    catch (e) { return { ok: false, motivo: String(e && e.message || e) }; }
  });
  ipcMain.handle('sd:savereplay', async (_e, roomId) => {
    if (!showdownContents || !/^battle-[a-z0-9-]+$/i.test(String(roomId))) return false;
    try { const ok = await showdownContents.executeJavaScript(sd.saveReplayScript(roomId)); dlog(`savereplay ${roomId}: ${ok}`); return ok; } catch (e) { dlog('savereplay falló: ' + e.message); return false; }
  });
  ipcMain.handle('diag:log', (_e, msg) => { if (msg) dlog('[app] ' + msg); return LOG.slice(); });
  ipcMain.handle('sd:reload', () => { if (showdownContents) showdownContents.loadURL(sd.SHOWDOWN_URL); });
  ipcMain.handle('sd:user', () => tracker.user);
  ipcMain.handle('app:version', () => app.getVersion());
  const cloudCfg = loadConfig(__dirname);
  const cloud = cloudCfg ? createCloud({ config: cloudCfg, sessionFile: path.join(app.getPath('userData'), 'datos', 'nube.json'), openExternal: (u) => shell.openExternal(u), onAuth: (acc) => send('cloud:auth', acc) }) : null;
  ipcMain.handle('cloud:call', async (_e, op, args) => {
    if (!cloud) return { error: 'sin-config' };
    try { return { data: await cloud.call(op, args), me: cloud.me() }; }
    catch (e) { return { error: String(e && e.message || e) }; }
  });

  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]));
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
