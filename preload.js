const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prn', {
  onOpen: (cb) => ipcRenderer.on('open-file', (_, f) => cb(f)),
  setPrinter: (opts) => ipcRenderer.invoke('printer', opts),
  openJobs: () => ipcRenderer.invoke('open-jobs'),
});
