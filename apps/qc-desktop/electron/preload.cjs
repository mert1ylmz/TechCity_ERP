const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('qcDesktop', {
  platform: process.platform,
});
