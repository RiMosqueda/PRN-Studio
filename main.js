const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');

let win = null, ready = false, server = null;
let pending = process.argv.slice(1).find((a) => /\.prn$/i.test(a)); // `npm start -- archivo.prn`
const jobsDir = path.join(app.getPath('documents'), 'Tickets PRN');

function createWindow() {
  ready = false;
  win = new BrowserWindow({ width: 1100, height: 850, title: 'Visor PRN', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.webContents.on('did-finish-load', () => { ready = true; if (pending) openFile(pending); });
  win.on('closed', () => { win = null; ready = false; });
  win.loadFile('index.html');
}

function openFile(p) {
  pending = p;
  if (!app.isReady()) return;
  if (!win) return createWindow();
  if (!ready) return;
  pending = null;
  try {
    win.webContents.send('open-file', { name: path.basename(p), data: fs.readFileSync(p) });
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
ipcMain.handle('open-jobs', () => { fs.mkdirSync(jobsDir, { recursive: true }); return shell.openPath(jobsDir); });

// macOS: doble clic / "Abrir con" en Finder; puede llegar antes de que la app esté lista.
app.on('open-file', (e, p) => { e.preventDefault(); openFile(p); });
app.whenReady().then(createWindow);
app.on('activate', () => { if (!win) createWindow(); });
// En macOS la app sigue viva sin ventanas para seguir recibiendo trabajos; se cierra con Cmd+Q.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
