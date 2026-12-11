'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The bridge for the browser window's own toolbar page.
contextBridge.exposeInMainWorld('browserUI', {
  action: (kind, arg) => ipcRenderer.invoke('browser:action', kind, arg),
  onState: (cb) => ipcRenderer.on('browser:state', (_e, state) => cb(state)),
});
