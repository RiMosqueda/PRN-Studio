const { app, BrowserWindow, dialog, ipcMain, shell, nativeTheme, Tray, Menu, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const { execFile } = require('child_process');

// Una sola instancia: en Windows abrir un .prn con la app ya abierta lanza otro proceso (y chocaría el puerto 9100).
// La app se llamaba "Visor PRN": se conserva su carpeta de datos para no perder ajustes al cambiar de nombre.
app.setPath('userData', path.join(app.getPath('appData'), 'Visor PRN'));
if (!app.requestSingleInstanceLock()) process.exit(0);

const findPrn = (argv) => argv.slice(1).find((a) => /\.prn$/i.test(a)); // `npm start -- archivo.prn` / doble clic en Windows
let win = null, ready = false, server = null, quitting = false;
let tray = null, minimizeToTray = true;
const windowSettings = path.join(app.getPath('userData'), 'window-settings.json');
let pending = findPrn(process.argv);
const jobsDir = path.join(app.getPath('documents'), 'Tickets PRN');
const LOGIN = { args: ['--oculta'] }; // los args identifican el elemento de inicio en Windows
const atLogin = process.argv.includes('--oculta');
const agent = path.join(app.getPath('home'), 'Library/LaunchAgents/local.prnviewer.plist');

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  if (process.platform !== 'win32') return;
  if (!minimizeToTray) {
    // No dejar una ventana oculta sin un icono desde el que recuperarla.
    if (win && !win.isVisible()) showWindow();
    if (tray) tray.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('PRN Studio');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir PRN Studio', click: showWindow },
    { type: 'separator' },
    { label: 'Cerrar por completo', click: () => app.quit() },
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function loadWindowSettings() {
  if (process.platform !== 'win32') return;
  try {
    const saved = JSON.parse(fs.readFileSync(windowSettings, 'utf8'));
    if (typeof saved?.minimizeToTray === 'boolean') minimizeToTray = saved.minimizeToTray;
  } catch { /* Primera ejecución o archivo dañado: usar el valor predeterminado. */ }
}

ipcMain.handle('minimize-to-tray', (_, on) => {
  if (process.platform !== 'win32') return null;
  if (on !== undefined) {
    if (typeof on !== 'boolean') throw new Error('La opción de bandeja debe ser booleana');
    fs.mkdirSync(path.dirname(windowSettings), { recursive: true });
    fs.writeFileSync(windowSettings, JSON.stringify({ minimizeToTray: on }));
    minimizeToTray = on;
    updateTray();
  }
  return minimizeToTray;
});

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
  win = new BrowserWindow({ show: !(minimized && tray), backgroundColor: nativeTheme.shouldUseDarkColors ? '#161616' : '#ffffff', width: 1320, height: 880, minWidth: 980, minHeight: 600, title: 'PRN Studio', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.webContents.on('did-finish-load', () => { ready = true; if (pending) openFile(pending); });
  // Se conserva la ventana y la impresora virtual mientras la app está en la bandeja.
  win.on('minimize', () => { if (tray && !quitting) win.hide(); });
  win.on('close', (e) => { if (tray && !quitting) { e.preventDefault(); win.hide(); } });
  win.on('query-session-end', () => { quitting = true; }); // si no, la ventana impediría apagar o cerrar sesión en Windows
  win.on('closed', () => { win = null; ready = false; });
  if (minimized && !tray) win.minimize();
  win.loadFile('index.html');
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { if (tray) tray.destroy(); tray = null; });
app.on('second-instance', (_, argv) => {
  const f = findPrn(argv);
  if (f) return openFile(f);
  showWindow();
});

function openFile(p) {
  pending = p;
  if (!app.isReady()) return;
  if (!win) return createWindow();
  if (!ready) return;
  pending = null;
  showWindow();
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
    s.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => { server = s; resolve(`Activa en el puerto ${port}${lan ? ' (red local)' : ' (solo este equipo)'}`); });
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

/* ---------- Impresión en crudo (RAW): los bytes ESC/POS llegan tal cual a la impresora ---------- */
ipcMain.on('theme', (_, t) => {
  if (!['system', 'light', 'dark'].includes(t)) return;
  nativeTheme.themeSource = t;
  if (win) win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#161616' : '#ffffff');
});

ipcMain.handle('printers', async () => (await win.webContents.getPrintersAsync())
  .map((p) => ({ name: p.name, label: p.displayName || p.name, isDefault: p.isDefault })));

const run = (cmd, args, opts) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 30000, ...opts },
  (e, out, err) => (e ? reject(new Error((err || e.message).trim())) : resolve(out.trim()))));

// Windows: API de la cola de impresión (winspool) con tipo de datos RAW, desde PowerShell para no depender de módulos nativos.
const WIN_RAW = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.ComponentModel;
public class RawPrn {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern int StartDocPrinter(IntPtr h, int level, DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Win32Exception();
    try {
      if (StartDocPrinter(h, 1, new DOCINFO { pDocName = "PRN Studio", pDataType = "RAW" }) == 0) throw new Win32Exception();
      StartPagePrinter(h);
      int w; bool ok = WritePrinter(h, data, data.Length, out w);
      EndPagePrinter(h); EndDocPrinter(h);
      if (!ok || w != data.Length) throw new Win32Exception();
    } finally { ClosePrinter(h); }
  }
}
"@
[RawPrn]::Send($env:VISOR_PRN_PRINTER, [IO.File]::ReadAllBytes($env:VISOR_PRN_FILE))
`;

function sendSocket(host, port, data) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port }, () => s.end(data));
    s.setTimeout(8000, () => s.destroy(new Error(`Sin respuesta de ${host}:${port}`)));
    s.on('data', () => {}); // respuestas de estado de la impresora: se descartan
    s.on('error', reject);
    s.on('close', (hadError) => { if (!hadError) resolve(`Enviado a ${host}:${port}`); });
  });
}

ipcMain.handle('print-raw', async (_, { printer, host, port, data }) => {
  const bytes = Buffer.from(data);
  if (host !== undefined) {
    if (!/^[\w.-]+$/.test(host) || !(port >= 1 && port <= 65535)) throw new Error('Dirección o puerto no válidos');
    return sendSocket(host, port, bytes);
  }
  const known = (await win.webContents.getPrintersAsync()).some((p) => p.name === printer);
  if (!known) throw new Error(`La impresora "${printer}" no está instalada`);
  const file = path.join(os.tmpdir(), `prn-studio-${Date.now()}.prn`);
  fs.writeFileSync(file, bytes);
  try {
    if (process.platform === 'win32') {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(WIN_RAW, 'utf16le').toString('base64')],
        { env: { ...process.env, VISOR_PRN_PRINTER: printer, VISOR_PRN_FILE: file } });
      return `Enviado a ${printer}`;
    }
    await run('lp', ['-d', printer, '-o', 'raw', '-t', 'PRN Studio', file]);
    return `Enviado a ${printer.replace(/_/g, ' ')}`;
  } finally {
    fs.rmSync(file, { force: true });
  }
});

ipcMain.handle('save-prn', async (_, { name, data }) => {
  fs.mkdirSync(jobsDir, { recursive: true });
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(jobsDir, name), filters: [{ name: 'Ticket ESC/POS', extensions: ['prn'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(data));
  return r.filePath;
});

let watchTimer;
function watchJobs() {
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.watch(jobsDir, () => {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => win && ready && win.webContents.send('jobs:changed'), 200);
  }).on('error', () => {}); // Windows avisa con error si se borra la carpeta; sin esto la app se cerraría
}

// macOS: doble clic / "Abrir con" en Finder; puede llegar antes de que la app esté lista.
app.on('open-file', (e, p) => { e.preventDefault(); openFile(p); });
app.whenReady().then(() => {
  if (process.platform === 'win32') {
    // Salida explícita, disponible también cuando cerrar solo oculta la ventana en la bandeja.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Archivo', submenu: [{ role: 'quit', label: 'Salir', accelerator: 'Ctrl+Q' }] },
      { label: 'Ver', submenu: [{ role: 'toggleDevTools', label: 'Herramientas de desarrollo' }] }]));
    // Al pasar de "Visor PRN.exe" a "PRN Studio.exe" el inicio automático apunta al ejecutable viejo: se vuelve a registrar.
    const s = app.getLoginItemSettings(LOGIN);
    if (!s.openAtLogin && s.launchItems?.some((i) => i.args?.includes('--oculta'))) setLogin(true);
  }
  loadWindowSettings(); updateTray();
  watchJobs(); createWindow(atLogin);
});
app.on('activate', showWindow);
// En macOS la app sigue viva sin ventanas para seguir recibiendo trabajos; se cierra con Cmd+Q.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
