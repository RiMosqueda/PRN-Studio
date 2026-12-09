const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

// Ejecutar el proceso principal real con dobles de Electron, sin abrir ventanas,
// escuchar puertos ni modificar los ajustes o tickets del usuario.
async function launch({ platform = 'win32', saved, login = false, writeError = false, loginSettings = { openAtLogin: false } } = {}) {
  const app = new EventEmitter();
  const paths = Object.fromEntries(['appData', 'documents', 'home'].map((key) => [key, path.join(root, 'test-data', key)]));
  app.getPath = (key) => paths[key];
  app.setPath = (key, value) => { paths[key] = value; };
  app.requestSingleInstanceLock = () => true;
  let startup;
  app.whenReady = () => ({ then: (onReady) => (startup = Promise.resolve().then(onReady)) });
  app.isReady = () => true;
  app.focus = () => {};
  const windows = [], trays = [], files = new Map(), writes = [];
  const loginWrites = [], commands = [], watcher = new EventEmitter();
  let applicationMenu;
  let currentLogin = { ...loginSettings };
  app.getLoginItemSettings = () => currentLogin;
  app.setLoginItemSettings = (settings) => { loginWrites.push(settings); currentLogin = { ...currentLogin, ...settings }; };
  let quitCalls = 0;
  app.quit = () => {
    if (quitCalls++) return;
    app.emit('before-quit');
    for (const win of windows) if (!win.closed) win.close();
    app.emit('will-quit');
  };
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.visible = options.show !== false;
      this.minimized = false;
      this.focused = false;
      this.closed = false;
      this.webContents = new EventEmitter();
      this.messages = [];
      this.webContents.send = (...message) => this.messages.push(message);
      this.webContents.getPrintersAsync = async () => [{ name: 'Bixolon' }];
      windows.push(this);
    }
    loadFile() { this.webContents.emit('did-finish-load'); }
    isMinimized() { return this.minimized; }
    isVisible() { return this.visible; }
    minimize() { this.minimized = true; this.emit('minimize'); }
    restore() { this.minimized = false; this.visible = true; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() { this.focused = true; }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (!prevented) {
        this.closed = true;
        this.visible = false;
        this.emit('closed');
        app.emit('window-all-closed');
      }
      return prevented;
    }
  }
  class Tray extends EventEmitter {
    constructor(icon) { super(); this.icon = icon; this.destroyed = false; trays.push(this); }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }
  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  const image = { resize: () => image };
  let iconPath, printer;
  const electron = {
    app, BrowserWindow, Tray, ipcMain,
    dialog: { showErrorBox: (...args) => assert.fail(args.join(': ')) },
    shell: {}, nativeTheme: {},
    Menu: {
      buildFromTemplate: (items) => items.map((item) => ({
        ...item,
        ...(item.role === 'quit' ? { click: () => app.quit() } : {}),
        ...(item.submenu ? { submenu: electron.Menu.buildFromTemplate(item.submenu) } : {}),
      })),
      setApplicationMenu: (menu) => { applicationMenu = menu; },
    },
    nativeImage: { createFromPath: (value) => { iconPath = value; return image; } },
  };
  const settingsPath = path.join(paths.appData, 'Visor PRN', 'window-settings.json');
  if (saved !== undefined) files.set(settingsPath, saved);
  const filesystem = {
    readFileSync: (file) => {
      if (!files.has(file)) throw Object.assign(new Error('No existe'), { code: 'ENOENT' });
      return files.get(file);
    },
    writeFileSync: (file, data) => {
      if (writeError) throw new Error('Sin permiso de escritura');
      files.set(file, data); writes.push(file);
    },
    mkdirSync: () => {},
    watch: () => watcher,
    rmSync: (file) => files.delete(file),
  };
  const childProcess = {
    execFile: (cmd, args, opts, done) => {
      commands.push({ cmd, args, opts, data: files.get(opts.env?.VISOR_PRN_FILE) });
      done(null, '', '');
    },
  };
  const network = {
    createServer: (onConnection) => {
      printer = new EventEmitter();
      printer.onConnection = onConnection;
      printer.listen = (_port, _host, done) => { printer.listening = true; done(); };
      printer.close = () => { printer.listening = false; };
      return printer;
    },
  };
  vm.runInNewContext(source, {
    require: (name) => ({ electron, fs: filesystem, net: network, child_process: childProcess }[name] || require(name)),
    __dirname: root, Buffer, setTimeout, clearTimeout,
    process: { platform, argv: ['electron', root, ...(login ? ['--oculta'] : [])], exit: () => assert.fail('Instancia duplicada') },
  }, { filename: 'main.js' });
  await startup;
  return {
    app, windows, trays, files, writes, settingsPath, applicationMenu, loginWrites, commands, watcher,
    setting: (...args) => handlers.get('minimize-to-tray')(null, ...args),
    invoke: (channel, ...args) => handlers.get(channel)(null, ...args),
    get printer() { return printer; },
    get iconPath() { return iconPath; },
    get quitCalls() { return quitCalls; },
  };
}

test('Windows: bandeja activada por defecto; cerrar y minimizar conservan la ventana', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  assert.equal(ctx.setting(), true);
  assert.equal(ctx.writes.length, 0, 'consultar no escribe ajustes');
  assert.equal(ctx.trays.length, 1);
  assert.equal(ctx.trays[0].tooltip, 'PRN Studio');
  assert.equal(fs.existsSync(ctx.iconPath), true, 'el icono de bandeja existe');
  assert.equal(win.visible, true);
  win.minimize();
  assert.equal(win.visible, false);
  assert.equal(win.close(), true);
  assert.equal(win.closed, false);
  assert.equal(ctx.quitCalls, 0);
  assert.equal(ctx.windows.length, 1);
});

test('clic, doble clic y Abrir del menú recuperan la misma ventana', async () => {
  const ctx = await launch(), win = ctx.windows[0], tray = ctx.trays[0];
  for (const open of [() => tray.emit('click'), () => tray.emit('double-click'), () => tray.menu[0].click()]) {
    win.minimize();
    win.focused = false;
    open();
    assert.equal(win.visible, true);
    assert.equal(win.minimized, false);
    assert.equal(win.focused, true);
    assert.equal(ctx.windows.length, 1);
  }
});

test('el menú contextual permite cerrar por completo desde la bandeja', async () => {
  const ctx = await launch(), win = ctx.windows[0], tray = ctx.trays[0];
  win.close();
  const exit = tray.menu.find((item) => item.label === 'Cerrar por completo');
  assert.ok(exit, 'el menú nativo de clic derecho contiene la salida');
  exit.click();
  assert.equal(win.closed, true, 'salir no vuelve a ocultar la ventana');
  assert.equal(tray.destroyed, true);
});

test('app.quit también cierra la ventana con la opción activada', async () => {
  const ctx = await launch();
  ctx.app.quit();
  assert.equal(ctx.windows[0].closed, true);
  assert.equal(ctx.trays[0].destroyed, true);
});

test('Windows: Archivo → Salir y Ctrl+Q cierran por completo desde la bandeja', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  assert.equal(ctx.applicationMenu[0].label, 'Archivo');
  const exit = ctx.applicationMenu[0].submenu.find((item) => item.role === 'quit');
  assert.equal(exit.label, 'Salir');
  assert.equal(exit.accelerator, 'Ctrl+Q');
  assert.equal(ctx.applicationMenu[1].label, 'Ver');
  win.close();
  exit.click();
  assert.equal(win.closed, true);
  assert.equal(ctx.trays[0].destroyed, true);
});

test('cerrar sesión o apagar Windows no queda bloqueado por la bandeja', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  let prevented = false;
  win.emit('query-session-end', { preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  win.minimize();
  assert.equal(win.visible, true, 'durante el apagado no vuelve a ocultarse');
  assert.equal(win.close(), false, 'permite cerrar sin volver a la bandeja');
  assert.equal(win.closed, true);
  assert.equal(ctx.trays[0].destroyed, true);
});

test('Windows repara el inicio automático del ejecutable anterior sin cambiar la preferencia de bandeja', async () => {
  const ctx = await launch({
    saved: '{"minimizeToTray":false}',
    loginSettings: { openAtLogin: false, launchItems: [{ args: ['--oculta'] }] },
  });
  assert.equal(ctx.loginWrites.length, 1);
  assert.equal(ctx.loginWrites[0].openAtLogin, true);
  assert.deepEqual(Array.from(ctx.loginWrites[0].args), ['--oculta']);
  assert.equal(ctx.setting(), false);
  assert.equal(ctx.trays.length, 0);
  assert.equal(await ctx.invoke('login'), true);
});

test('no activa el inicio automático si no estaba configurado ni vuelve a registrar uno válido', async () => {
  for (const loginSettings of [
    { openAtLogin: false },
    { openAtLogin: false, launchItems: [{ args: ['--otra-opcion'] }] },
    { openAtLogin: true, launchItems: [{ args: ['--oculta'] }] },
  ]) {
    const ctx = await launch({ loginSettings });
    assert.equal(ctx.loginWrites.length, 0);
  }
});

test('un error del monitor de tickets no termina la aplicación', async () => {
  const ctx = await launch();
  assert.doesNotThrow(() => ctx.watcher.emit('error', new Error('Carpeta eliminada')));
  assert.equal(ctx.windows[0].closed, false);
  assert.equal(ctx.quitCalls, 0);
});

test('Windows envía RAW por PowerShell en formato texto y limpia el archivo temporal', async () => {
  const ctx = await launch();
  assert.equal(await ctx.invoke('print-raw', { printer: 'Bixolon', data: [27, 64, 10] }), 'Enviado a Bixolon');
  const command = ctx.commands[0];
  assert.equal(command.cmd, 'powershell.exe');
  const output = command.args.indexOf('-OutputFormat');
  assert.ok(output >= 0);
  assert.equal(command.args[output + 1], 'Text');
  assert.equal(command.opts.env.VISOR_PRN_PRINTER, 'Bixolon');
  assert.deepEqual(command.data, Buffer.from([27, 64, 10]));
  assert.equal(ctx.files.has(command.opts.env.VISOR_PRN_FILE), false);
});

test('desactivar recupera la ventana oculta, elimina el icono y persiste entre sesiones', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  win.close();
  assert.equal(ctx.setting(false), false);
  assert.equal(ctx.trays[0].destroyed, true);
  assert.equal(win.visible, true);
  win.minimize();
  assert.equal(win.visible, true, 'no se oculta al minimizar sin bandeja');
  assert.equal(win.minimized, true);
  const next = await launch({ saved: ctx.files.get(ctx.settingsPath) });
  assert.equal(next.setting(), false);
  assert.equal(next.trays.length, 0);
  assert.equal(next.windows[0].close(), false);
  assert.ok(next.quitCalls > 0, 'cerrar termina la aplicación');
});

test('reactivar crea un solo icono y vuelve a interceptar el cierre', async () => {
  const ctx = await launch({ saved: '{"minimizeToTray":false}' });
  ctx.setting(true);
  ctx.setting(true);
  assert.equal(ctx.trays.length, 1);
  assert.equal(ctx.windows[0].close(), true);
  const next = await launch({ saved: ctx.files.get(ctx.settingsPath) });
  assert.equal(next.setting(), true);
  assert.equal(next.trays.length, 1);
});

test('ajustes ausentes, dañados o de tipo incorrecto usan el valor predeterminado', async () => {
  for (const saved of [undefined, '', '{', 'null', '{}', '{"minimizeToTray":"false"}', '{"minimizeToTray":0}']) {
    const ctx = await launch({ saved });
    assert.equal(ctx.setting(), true, `ajustes: ${saved}`);
    assert.equal(ctx.trays.length, 1);
  }
});

test('rechaza valores no booleanos y conserva los ajustes si no se pueden guardar', async () => {
  const ctx = await launch({ writeError: true });
  for (const on of [null, 0, 1, 'false', {}]) assert.throws(() => ctx.setting(on), /booleana/);
  assert.throws(() => ctx.setting(false), /Sin permiso/);
  assert.equal(ctx.setting(), true);
  assert.equal(ctx.trays[0].destroyed, false);
  assert.equal(ctx.writes.length, 0);
});

test('iniciar con el sistema respeta la preferencia antes de cargar el renderer', async () => {
  const ctx = await launch({ login: true });
  assert.equal(ctx.windows[0].options.show, false, 'no muestra la ventana al iniciar en la bandeja');
  assert.equal(ctx.windows[0].visible, false);
  const disabled = await launch({ login: true, saved: '{"minimizeToTray":false}' });
  assert.equal(disabled.windows[0].options.show, true);
  assert.equal(disabled.windows[0].minimized, true, 'inicio minimizado normal si no hay bandeja');
});

test('otra instancia restaura la ventana incluso al abrir un PRN', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  win.close();
  ctx.app.emit('second-instance', {}, ['electron', root]);
  assert.equal(win.visible, true);
  win.minimize();
  const file = path.join(root, 'ticket.prn');
  ctx.files.set(file, Buffer.from('Ticket'));
  ctx.app.emit('second-instance', {}, ['electron', file]);
  assert.equal(win.visible, true);
  assert.equal(win.minimized, false);
  assert.equal(win.messages.at(-1)[0], 'open-file');
  assert.equal(win.messages.at(-1)[1].path, file);
});

test('la impresora virtual sigue recibiendo tickets con la ventana en la bandeja', async () => {
  const ctx = await launch(), win = ctx.windows[0];
  assert.equal(await ctx.invoke('printer', { port: 9100, lan: false }), 'Activa en el puerto 9100 (solo este equipo)');
  win.close();
  assert.equal(ctx.printer.listening, true);
  const socket = new EventEmitter();
  socket.setTimeout = () => {};
  ctx.printer.onConnection(socket);
  socket.emit('data', Buffer.from('Ticket recibido'));
  socket.emit('close');
  assert.equal(ctx.printer.listening, true);
  assert.equal(win.visible, true);
  assert.equal(win.messages.at(-1)[0], 'open-file');
  assert.equal(win.messages.at(-1)[1].data.toString(), 'Ticket recibido');
});

test('macOS y Linux mantienen el comportamiento nativo y no crean bandeja', async () => {
  for (const platform of ['darwin', 'linux']) {
    const ctx = await launch({ platform });
    assert.equal(ctx.setting(), null);
    assert.equal(ctx.setting(true), null);
    assert.equal(ctx.trays.length, 0);
    assert.equal(ctx.writes.length, 0);
    assert.equal(ctx.applicationMenu, undefined);
    assert.equal(ctx.loginWrites.length, 0);
    assert.equal(ctx.windows[0].close(), false);
    assert.equal(ctx.quitCalls > 0, platform !== 'darwin');
  }
});

test('preload expone la lectura y escritura de la preferencia por IPC', async () => {
  let bridge;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, value) => { assert.equal(name, 'prn'); bridge = value; } },
      ipcRenderer: { invoke: async (...args) => { calls.push(args); return args[1] ?? true; } },
    }),
  });
  assert.equal(await bridge.minimizeToTray(), true);
  assert.equal(await bridge.minimizeToTray(false), false);
  assert.deepEqual(calls, [['minimize-to-tray', undefined], ['minimize-to-tray', false]]);
});

test('el empaquetado incluye el PNG necesario para la bandeja', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('build/icon.png'));
});
