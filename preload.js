const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prn', {
  onOpen: (cb) => ipcRenderer.on('open-file', (_, f) => cb(f)),
  setPrinter: (opts) => ipcRenderer.invoke('printer', opts),
  login: (on) => ipcRenderer.invoke('login', on),
  openJobs: () => ipcRenderer.invoke('open-jobs'),
  jobs: {
    list: () => ipcRenderer.invoke('jobs:list'),
    read: (p) => ipcRenderer.invoke('jobs:read', p),
    trash: (paths) => ipcRenderer.invoke('jobs:trash', paths),
    onChange: (cb) => ipcRenderer.on('jobs:changed', () => cb()),
  },
});
