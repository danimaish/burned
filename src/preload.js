'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, cb) => {
  const l = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, l);
  return () => ipcRenderer.removeListener(channel, l);
};

contextBridge.exposeInMainWorld('burnedDesktop', {
  load: () => ipcRenderer.invoke('store:load'),
  save: (kind, value) => ipcRenderer.invoke('store:save', kind, value),
  pokepaste: (url) => ipcRenderer.invoke('net:pokepaste', url),
  replay: (url) => ipcRenderer.invoke('net:replay', url),
  saveFile: (name, bytes) => ipcRenderer.invoke('file:save', name, bytes),
  sendTeam: (name, paste, format) => ipcRenderer.invoke('sd:team', name, paste, format),
  reloadShowdown: () => ipcRenderer.invoke('sd:reload'),
  diag: (msg) => ipcRenderer.invoke('diag:log', msg),
  saveReplay: (roomId) => ipcRenderer.invoke('sd:savereplay', roomId),
  showdownUser: () => ipcRenderer.invoke('sd:user'),
  version: () => ipcRenderer.invoke('app:version'),
  cloud: (op, args) => ipcRenderer.invoke('cloud:call', op, args),
  onUser: (cb) => on('sd:user', cb),
  onLines: (cb) => on('sd:lines', cb),
  onFinished: (cb) => on('sd:finished', cb),
  onReplay: (cb) => on('sd:replay', cb),
  onCloudAuth: (cb) => on('cloud:auth', cb),
});
