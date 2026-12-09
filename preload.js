const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('prn', {
  onOpen: (cb) => ipcRenderer.on('open-file', (_, f) => cb(f)),
  setPrinter: (opts) => ipcRenderer.invoke('printer', opts),
  login: (on) => ipcRenderer.invoke('login', on),
  minimizeToTray: (on) => ipcRenderer.invoke('minimize-to-tray', on),
  openJobs: () => ipcRenderer.invoke('open-jobs'),
  setTheme: (t) => ipcRenderer.send('theme', t),
  printers: () => ipcRenderer.invoke('printers'),
  printRaw: (opts) => ipcRenderer.invoke('print-raw', opts),
  savePrn: (name, data) => ipcRenderer.invoke('save-prn', { name, data }),
  jobs: {
    list: () => ipcRenderer.invoke('jobs:list'),
    read: (p) => ipcRenderer.invoke('jobs:read', p),
    trash: (paths) => ipcRenderer.invoke('jobs:trash', paths),
    onChange: (cb) => ipcRenderer.on('jobs:changed', () => cb()),
  },
});
