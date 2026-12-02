const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qcDesktop', {
  platform: process.platform,
  getMeta: () => ipcRenderer.invoke('qc:get-meta'),
});
