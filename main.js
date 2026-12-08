const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');

// Una sola instancia: en Windows abrir un .prn con la app ya abierta lanza otro proceso (y chocaría el puerto 9100).
if (!app.requestSingleInstanceLock()) process.exit(0);

const findPrn = (argv) => argv.slice(1).find((a) => /\.prn$/i.test(a)); // `npm start -- archivo.prn` / doble clic en Windows
let win = null, ready = false, server = null, quitting = false;
let pending = findPrn(process.argv);
const jobsDir = path.join(app.getPath('documents'), 'Tickets PRN');
const LOGIN = { args: ['--oculta'] }; // los args identifican el elemento de inicio en Windows
const atLogin = process.argv.includes('--oculta');
const agent = path.join(app.getPath('home'), 'Library/LaunchAgents/local.prnviewer.plist');

function setLogin(on) {
  if (process.platform !== 'darwin') {
    if (on !== undefined) app.setLoginItemSettings({ openAtLogin: on, ...LOGIN });
    return app.getLoginItemSettings(LOGIN).openAtLogin;
  }
  // macOS: LaunchAgent en vez de setLoginItemSettings (SMAppService no registra apps sin firma de Apple).
  // shortcut: guarda la ruta actual de la app; si se mueve la .app hay que desactivar y volver a activar.
  const xml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (on === true) {
    fs.mkdirSync(path.dirname(agent), { recursive: true });
    fs.writeFileSync(agent, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.prnviewer</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>--oculta</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
`);
  } else if (on === false) fs.rmSync(agent, { force: true });
  return fs.existsSync(agent);
}

function createWindow(minimized) {
  ready = false;
  win = new BrowserWindow({ width: 1100, height: 850, title: 'Visor PRN', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  if (minimized) win.minimize();
  win.webContents.on('did-finish-load', () => { ready = true; if (pending) openFile(pending); });
  // Windows no tiene Dock: cerrar minimiza para que la impresora virtual siga activa. Se sale con Archivo → Salir.
  win.on('close', (e) => { if (process.platform === 'win32' && !quitting) { e.preventDefault(); win.minimize(); } });
  win.on('closed', () => { win = null; ready = false; });
  win.loadFile('index.html');
}

app.on('before-quit', () => { quitting = true; });
app.on('second-instance', (_, argv) => {
  const f = findPrn(argv);
  if (f) return openFile(f);
  if (!win) return createWindow();
  win.restore(); win.show(); win.focus();
});

function openFile(p) {
  pending = p;
  if (!app.isReady()) return;
  if (!win) return createWindow();
  if (!ready) return;
  pending = null;
  try {
    win.webContents.send('open-file', { name: path.basename(p), path: p, data: fs.readFileSync(p) });
  } catch (e) {
    dialog.showErrorBox('No se pudo abrir el archivo', `${p}\n${e.message}`);
  }
}

// Impresora virtual: servidor RAW/JetDirect. Cada conexión (o ráfaga seguida de 2 s sin datos) es un ticket.
let current = '', status = Promise.resolve('Desactivada');
function startPrinter(opts) {
  if (JSON.stringify(opts) === current) return status;
  current = JSON.stringify(opts);
  if (server) server.close();
  server = null;
  const { port, lan } = opts;
  if (!port) return (status = Promise.resolve('Desactivada'));
  return (status = new Promise((resolve) => {
    const s = net.createServer((sock) => {
      let chunks = [];
      const save = () => {
        if (!chunks.length) return;
        const data = Buffer.concat(chunks);
        chunks = [];
        const d = new Date();
        const f = path.join(jobsDir, `ticket-${d.toLocaleString('sv-SE').replace(/[ :]/g, '-')}-${d.getMilliseconds()}.prn`);
        try {
          fs.mkdirSync(jobsDir, { recursive: true });
          fs.writeFileSync(f, data);
        } catch (e) {
          return dialog.showErrorBox('No se pudo guardar el ticket recibido', `${f}\n${e.message}`);
        }
        openFile(f);
        if (win) { if (win.isMinimized()) win.restore(); win.show(); }
        app.focus({ steal: true });
      };
      sock.on('data', (d) => {
        chunks.push(d);
        // Responder "en línea, sin errores" a DLE EOT para que los drivers no marquen la impresora como desconectada.
        for (let i = d.indexOf(0x10); i !== -1 && i < d.length - 1; i = d.indexOf(0x10, i + 1)) if (d[i + 1] === 0x04) sock.write(Buffer.of(0x12));
      });
      sock.setTimeout(2000);
      sock.on('timeout', save);
      sock.on('close', save);
      sock.on('error', () => {});
    });
    s.on('error', (e) => resolve(e.code === 'EADDRINUSE' ? `Error: el puerto ${port} ya lo usa otra app` : `Error: ${e.message}`));
    s.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => { server = s; resolve(`Activa en el puerto ${port}${lan ? ' (red local)' : ' (solo esta Mac)'}`); });
  }));
}

ipcMain.handle('printer', (_, opts) => startPrinter(opts));
ipcMain.handle('login', (_, on) => setLogin(on));
ipcMain.handle('open-jobs', () => { fs.mkdirSync(jobsDir, { recursive: true }); return shell.openPath(jobsDir); });

// Cola de tickets: la carpeta jobsDir. Solo se lee o se borra lo que está dentro de ella.
const inJobs = (p) => typeof p === 'string' && path.dirname(path.resolve(p)) === jobsDir && /\.prn$/i.test(p);
ipcMain.handle('jobs:list', () => {
  const out = [];
  for (const name of fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir) : []) {
    const p = path.join(jobsDir, name);
    if (!inJobs(p)) continue;
    try { const st = fs.statSync(p); out.push({ path: p, name, mtime: st.mtimeMs, size: st.size }); } catch { /* borrado mientras se listaba */ }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
});
ipcMain.handle('jobs:read', (_, p) => {
  if (!inJobs(p)) throw new Error('El archivo no está en la cola');
  return fs.readFileSync(p);
});
// A la papelera, no borrado definitivo: se puede recuperar desde Finder/Explorador.
ipcMain.handle('jobs:trash', async (_, paths) => { for (const p of paths) if (inJobs(p)) await shell.trashItem(p); });

let watchTimer;
function watchJobs() {
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.watch(jobsDir, () => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => win && ready && win.webContents.send('jobs:changed'), 200);
  });
}

// macOS: doble clic / "Abrir con" en Finder; puede llegar antes de que la app esté lista.
app.on('open-file', (e, p) => { e.preventDefault(); openFile(p); });
app.whenReady().then(() => { watchJobs(); createWindow(atLogin); });
app.on('activate', () => { if (!win) createWindow(); });
// En macOS la app sigue viva sin ventanas para seguir recibiendo trabajos; se cierra con Cmd+Q.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
