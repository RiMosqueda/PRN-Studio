/* global ESCPOS, JsBarcode, qrcode */
const DEF = { width: 512, dpi: 180, margin: 28, codepage: 'cp437', fit: true, zoom: 1.5, font: '"Courier New", monospace',
  heavy: false, paper: '#fffdf6', ink: '#1b1b1b', cuts: true, ruler: false, vprinter: true, vport: 9100, vlan: false, panel: true, queue: true, editorW: 0, theme: 'system',
  prTarget: '', prHost: '', prPort: 9100 }; // pr*: última impresora usada al imprimir
let cfg = { ...DEF, ...JSON.parse(localStorage.getItem('cfg') || '{}') };
let cur = null; // { name, path, bytes, orig } del ticket en pantalla; orig = bytes sin editar
let shownZoom = 1;
const api = window.prn; // solo existe dentro de Electron
const $ = (id) => document.getElementById(id);
const canvas = document.createElement('canvas');
canvas.setAttribute('role', 'img');
const stage = $('stage');
const libs = { JsBarcode, qrcode };

/* ---------- Ajustes ---------- */
for (const [v, label] of Object.entries(ESCPOS.CODEPAGES)) $('codepage').add(new Option(label, v));
const FORM_KEYS = Object.keys(DEF).filter((k) => $(k) instanceof HTMLInputElement || $(k) instanceof HTMLSelectElement);

function syncForm() {
  for (const k of FORM_KEYS) $(k)[typeof DEF[k] === 'boolean' ? 'checked' : 'value'] = cfg[k];
  const p = `${cfg.width},${cfg.dpi},${cfg.margin}`;
  $('preset').value = [...$('preset').options].some((o) => o.value === p) ? p : '';
  $('fitBtn').setAttribute('aria-pressed', cfg.fit);
  document.body.dataset.panel = cfg.panel ? 'on' : 'off';
  document.body.dataset.queue = cfg.queue ? 'on' : 'off';
  $('queueBtn').setAttribute('aria-pressed', cfg.queue);
  $('queueBtn').setAttribute('aria-label', cfg.queue ? 'Ocultar la cola de tickets' : 'Mostrar la cola de tickets');
  applyTheme();
  $('panelBtn').setAttribute('aria-pressed', cfg.panel);
  $('panelBtn').setAttribute('aria-label', cfg.panel ? 'Ocultar ajustes' : 'Mostrar ajustes');
}
function save() {
  localStorage.setItem('cfg', JSON.stringify(cfg));
  syncForm();
  if (editing && srcCp !== cfg.codepage) { srcCp = cfg.codepage; $('src').value = ESCPOS.toText(cur.bytes, srcCp); } // el texto depende de la tabla
  render();
  printer();
}

for (const k of FORM_KEYS) {
  $(k).addEventListener('change', (e) => {
    const t = e.target, v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Number(t.value) : t.value;
    if (t.type === 'number' && !(v >= Number(t.min) && v <= Number(t.max))) return syncForm(); // fuera de rango
    cfg[k] = v; save();
  });
}
$('preset').onchange = (e) => {
  if (!e.target.value) return;
  [cfg.width, cfg.dpi, cfg.margin] = e.target.value.split(',').map(Number);
  save();
};
$('reset').onclick = () => { cfg = { ...DEF, panel: cfg.panel }; setEditorW(0); save(); };
$('panelBtn').onclick = () => { cfg.panel = !cfg.panel; save(); };
$('queueBtn').onclick = () => { cfg.queue = !cfg.queue; save(); };

/* ---------- Tema: solo la interfaz; el canvas del ticket usa siempre cfg.paper y cfg.ink ---------- */
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = cfg.theme === 'dark' || (cfg.theme === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  api?.setTheme(cfg.theme); // diálogos, menús nativos y barras de desplazamiento de Electron
}
darkQuery.addEventListener('change', applyTheme);

/* ---------- Zoom ---------- */
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
$('zoomIn').onclick = () => { cfg.zoom = STEPS.find((s) => s > shownZoom + 0.005) ?? 4; cfg.fit = false; save(); };
$('zoomOut').onclick = () => { cfg.zoom = [...STEPS].reverse().find((s) => s < shownZoom - 0.005) ?? 0.25; cfg.fit = false; save(); };
$('fitBtn').onclick = () => { cfg.fit = !cfg.fit; if (!cfg.fit) cfg.zoom = Math.round(shownZoom * 100) / 100; save(); };
new ResizeObserver(() => cfg.fit && cur && render()).observe(stage); // ventana, cola, ajustes o editor

/* ---------- Impresora virtual ---------- */
async function printer() {
  if (!api) return;
  const s = await api.setPrinter({ port: cfg.vprinter ? cfg.vport : 0, lan: cfg.vlan });
  const state = s.startsWith('Activa') ? 'ok' : s.startsWith('Error') ? 'err' : 'off';
  $('vstatus').textContent = s;
  $('vstatus').dataset.state = $('chip').dataset.state = state;
  $('chip').textContent = state === 'ok' ? `Recibiendo en el puerto ${cfg.vport}` : state === 'err' ? 'Impresora virtual con error' : 'Impresora virtual apagada';
}
if (api) {
  $('vbox').hidden = false;
  $('chip').hidden = false;
  $('printBtn').hidden = false;
  $('chip').onclick = () => { cfg.panel = true; save(); $('vprinter').focus(); };
  $('vjobs').onclick = () => api.openJobs();
  // El inicio con el sistema lo guarda el sistema operativo, no localStorage.
  api.login().then((on) => { $('login').checked = on; });
  $('login').onchange = async (e) => { e.target.checked = await api.login(e.target.checked).catch(() => !e.target.checked); };
}

/* ---------- Abrir archivos ---------- */
function show(name, bytes, path = null) {
  if (dirty() && !confirm('El ticket tiene cambios sin guardar. ¿Descartarlos?')) { markSelected(); return; }
  cur = { name, bytes, path, orig: bytes };
  $('png').disabled = $('editBtn').disabled = $('printBtn').disabled = false;
  if (editing) { srcCp = cfg.codepage; $('src').value = ESCPOS.toText(bytes, srcCp); editStatus(); }
  render();
  markSelected();
}
function closeDoc() {
  setEditing(false);
  cur = null;
  $('png').disabled = $('editBtn').disabled = $('printBtn').disabled = true;
  $('docName').textContent = 'Sin ticket abierto';
  $('docMeta').textContent = '';
  render();
}
async function loadFile(file) { show(file.name, new Uint8Array(await file.arrayBuffer())); }
for (const id of ['open', 'open2']) $(id).onclick = () => $('input').click();

/* ---------- Ticket nuevo: plantilla mínima en la tabla de caracteres elegida ---------- */
const CP_N = { cp437: 0, cp850: 2, cp858: 19, cp1252: 16 }; // valor de ESC t para cada tabla
const PLACEHOLDER = 'Escribe aquí tu ticket';
function newTicket() {
  const tpl = `{ESC}@{ESC}t{${CP_N[cfg.codepage] ?? 0}}{ESC}a{1}{ESC}E{1}MI TICKET{ESC}E{0}{LF}\n{ESC}a{0}${PLACEHOLDER}{LF}\n{ESC}d{3}\n{GS}V{66}{0}`;
  const prev = cur;
  show('ticket-nuevo.prn', ESCPOS.toBytes(tpl, cfg.codepage));
  if (cur === prev) return; // el usuario no quiso descartar los cambios del ticket abierto
  cur.isNew = true;
  setEditing(true);
  const i = $('src').value.indexOf(PLACEHOLDER);
  if (i >= 0) $('src').setSelectionRange(i, i + PLACEHOLDER.length); // escribir reemplaza el texto de ejemplo
}
for (const id of ['new', 'new2']) $(id).onclick = newTicket;
$('input').onchange = (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; };
document.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drag'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('drag'); });
document.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('drag'); if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); });
api?.onOpen((f) => { // Finder, doble clic o ticket recibido
  if (dirty()) return toast('Llegó un ticket nuevo a la cola'); // no pisar una edición en curso
  show(f.name, new Uint8Array(f.data), f.path);
});

$('png').onclick = () => canvas.toBlob((blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = cur.name.replace(/\.[^.]*$/, '') + '.png';
  a.click();
});

/* ---------- Dibujo del ticket ---------- */
const cm = (r) => (r.height / cfg.dpi * 2.54).toLocaleString('es', { maximumFractionDigits: 1 });
const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toLocaleString('es', { maximumFractionDigits: 1 })} KB`);

function render() {
  $('empty').hidden = !!cur;
  if (!cur) { canvas.remove(); return; }
  const r = ESCPOS.layout(cur.bytes, cfg, libs);
  const top = cfg.ruler ? 26 : 0, pad = 20, W = r.width + 2 * cfg.margin, H = r.height + top + 2 * pad;
  $('work').style.setProperty('--stage-min', W + 80 + 'px'); // ticket al 100 % + padding + barra de desplazamiento
  const zoom = cfg.fit ? Math.min((stage.clientWidth - 64) / W, (stage.clientHeight - 64) / H, 4) : cfg.zoom; // 64 = padding del escenario
  let k = zoom * devicePixelRatio;
  // shortcut: Chromium limita el canvas a ~32k px de alto; tickets muy largos se ven con menos zoom. Partir en varios canvas si molesta.
  if (H * k > 32000) k = 32000 / H;
  shownZoom = k / devicePixelRatio;
  canvas.width = Math.ceil(W * k); canvas.height = Math.ceil(H * k);
  canvas.style.width = canvas.width / devicePixelRatio + 'px';
  canvas.setAttribute('aria-label', `Ticket ${cur.name}`);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.scale(k, k);
  ctx.fillStyle = cfg.paper; ctx.fillRect(0, 0, W, H);
  ctx.translate(cfg.margin, pad + top);
  ctx.textBaseline = 'top';

  if (cfg.ruler) {
    ctx.fillStyle = '#c33'; ctx.font = '10px sans-serif';
    for (let c = 0; c * 12 <= r.width; c++) {
      ctx.fillRect(c * 12, -top + (c % 10 ? 18 : 12), 1, c % 10 ? 6 : 12);
      if (c % 10 === 0 && c) ctx.fillText(c, c * 12 + 2, -top + 2);
    }
  }

  const mw = {};
  for (const o of r.ops) {
    if (o.type === 'text') {
      const cw = o.w / o.sx, ch = o.h / o.sy;
      ctx.save(); ctx.translate(o.x, o.y); ctx.scale(o.sx, o.sy);
      ctx.fillStyle = cfg.ink;
      if (o.inv) { ctx.fillRect(0, 0, cw, ch); ctx.fillStyle = cfg.paper; }
      if (o.ul) ctx.fillRect(0, ch - o.ul, cw, o.ul);
      if (o.c !== ' ') {
        ctx.font = `${o.bold || cfg.heavy ? 'bold ' : ''}${ch * 0.92}px ${cfg.font}`;
        mw[ctx.font] ??= ctx.measureText('M').width;
        ctx.scale(cw / mw[ctx.font], 1);
        ctx.fillText(o.c, 0, ch * 0.04);
      }
      ctx.restore();
    } else if (o.type === 'bmp') {
      const img = new ImageData(o.w, o.h), rgb = cfg.ink.match(/\w\w/g).map((h) => parseInt(h, 16));
      o.data.forEach((v, i) => v && img.data.set([...rgb, 255], i * 4));
      const off = new OffscreenCanvas(o.w, o.h);
      off.getContext('2d').putImageData(img, 0, 0);
      ctx.drawImage(off, o.x, o.y);
    } else if (o.type === 'cut' && cfg.cuts) {
      ctx.strokeStyle = '#999'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-cfg.margin, o.y + 6); ctx.lineTo(r.width + cfg.margin, o.y + 6); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = '#999'; ctx.font = '14px sans-serif'; ctx.fillText('✂', -cfg.margin + 2, o.y - 1);
    }
  }

  if (canvas.parentNode !== stage) stage.append(canvas);
  const job = cur.path && jobs.find((j) => j.path === cur.path);
  $('docName').textContent = job ? summarize(cur.bytes).title : cur.name;
  $('docName').title = cur.name;
  $('docMeta').textContent = [job && when(job.mtime), kb(cur.bytes.length), `${cm(r)} cm`, r.log.length && `${r.log.length} aviso${r.log.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
  $('zoomLabel').textContent = `${Math.round(shownZoom * 100)}%`;
  $('log').replaceChildren(...(r.log.length ? r.log : [['Ninguno', 0]]).map(([m, n]) => {
    const li = document.createElement('li');
    li.textContent = n > 1 ? `${m} (×${n})` : m;
    li.className = n ? 'warn' : 'muted';
    return li;
  }));
}

/* ---------- Cola de tickets ---------- */
let jobs = [];
const info = new Map(); // ruta+fecha → { title, meta }

function summarize(bytes) {
  const r = ESCPOS.layout(bytes, cfg, libs), rows = new Map();
  for (const o of r.ops) if (o.type === 'text') rows.set(o.y, (rows.get(o.y) || '') + o.c);
  const first = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t.trim()).find((t) => t && !/^[-=_*.\s]+$/.test(t));
  return { title: first || (r.ops.some((o) => o.type === 'bmp') ? 'Ticket con imágenes' : 'Ticket vacío'), meta: `${kb(bytes.length)} · ${cm(r)} cm` };
}
function when(ms) {
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString('es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function renderQueue() {
  $('qCount').textContent = jobs.length;
  $('qClear').disabled = !jobs.length;
  if (!jobs.length) {
    const li = document.createElement('li');
    li.className = 'q-empty';
    li.innerHTML = '<strong>La cola está vacía</strong>';
    li.append(api ? `Imprime en 127.0.0.1:${cfg.vport} y cada ticket aparecerá aquí.` : 'La cola funciona en la app de escritorio.');
    return $('qList').replaceChildren(li);
  }
  $('qList').replaceChildren(...jobs.map((j, i) => {
    const li = document.createElement('li');
    li.className = 'q-item'; li.id = `job-${i}`; li.setAttribute('role', 'option'); li.dataset.path = j.path;
    const s = info.get(j.path + j.mtime);
    li.innerHTML = '<span class="q-title"></span><time class="q-time"></time><span class="q-meta"></span>'
      + '<button class="icon-btn q-del" tabindex="-1" aria-label="Mover a la papelera"><svg><use href="#i-trash"/></svg></button>';
    li.querySelector('.q-title').textContent = s ? s.title : j.name;
    li.querySelector('.q-time').textContent = when(j.mtime);
    li.querySelector('.q-meta').textContent = s ? s.meta : kb(j.size);
    li.onclick = () => openJob(j);
    li.querySelector('.q-del').onclick = (e) => { e.stopPropagation(); trash([j.path]); };
    return li;
  }));
  markSelected();
}
function markSelected() {
  let sel = null;
  for (const li of $('qList').querySelectorAll('.q-item')) {
    const on = !!cur && li.dataset.path === cur.path;
    li.setAttribute('aria-selected', on);
    li.tabIndex = on ? 0 : -1;
    if (on) sel = li;
  }
  const first = $('qList').querySelector('.q-item');
  if (!sel && first) first.tabIndex = 0;
  sel?.scrollIntoView({ block: 'nearest' });
}
async function openJob(j) {
  try { show(j.name, new Uint8Array(await api.jobs.read(j.path)), j.path); }
  catch { refreshJobs(); } // ya no existe
}
async function trash(paths) {
  await api.jobs.trash(paths);
  if (cur?.path && paths.includes(cur.path)) { cur.orig = cur.bytes; closeDoc(); }
  refreshJobs();
}

let loading = false;
async function refreshJobs() {
  if (!api) return renderQueue();
  jobs = await api.jobs.list();
  renderQueue();
  if (cur?.path) render(); // el ticket recién llegado ya tiene hora en la cola
  if (loading) return;
  loading = true;
  // Resumen (primera línea y largo) de cada ticket, uno a uno para no bloquear la ventana.
  for (const j of jobs.slice(0, 300)) {
    const key = j.path + j.mtime;
    if (info.has(key)) continue;
    try { info.set(key, summarize(new Uint8Array(await api.jobs.read(j.path)))); } catch { continue; }
    const li = $('qList').querySelector(`[data-path="${CSS.escape(j.path)}"]`);
    if (li) { li.querySelector('.q-title').textContent = info.get(key).title; li.querySelector('.q-meta').textContent = info.get(key).meta; }
  }
  loading = false;
}

$('qList').addEventListener('keydown', (e) => {
  const items = [...$('qList').querySelectorAll('.q-item')], i = items.indexOf(document.activeElement);
  if (i < 0) return;
  const go = (n) => { e.preventDefault(); items[n]?.focus(); items[n]?.click(); };
  if (e.key === 'ArrowDown') go(Math.min(i + 1, items.length - 1));
  else if (e.key === 'ArrowUp') go(Math.max(i - 1, 0));
  else if (e.key === 'Enter' || e.key === ' ') go(i);
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); trash([items[i].dataset.path]); }
});
$('qClear').onclick = () => {
  if (jobs.length && confirm(`¿Mover los ${jobs.length} tickets de la cola a la papelera?`)) trash(jobs.map((j) => j.path));
};
api?.jobs.onChange(refreshJobs);

/* ---------- Editor ESC/POS ---------- */
let editing = false, srcCp = cfg.codepage, parseTimer, panelBeforeEdit = false;
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
function dirty() { return !!cur && cur.bytes !== cur.orig && !same(cur.bytes, cur.orig); }
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 2400);
}

function setEditing(on) {
  if (on && !cur) return;
  editing = on;
  $('editor').hidden = !on;
  $('work').classList.toggle('editing', on);
  $('editBtn').setAttribute('aria-pressed', on);
  // Más espacio para editar: los ajustes se ocultan mientras tanto y vuelven al salir.
  if (on && cfg.panel) { panelBeforeEdit = true; cfg.panel = false; syncForm(); }
  if (!on && panelBeforeEdit) { panelBeforeEdit = false; cfg.panel = true; syncForm(); }
  if (on) { srcCp = cfg.codepage; $('src').value = ESCPOS.toText(cur.bytes, srcCp); editStatus(); $('src').focus(); $('src').setSelectionRange(0, 0); }
  if (cur) render();
}
function editStatus(error) {
  const st = $('srcStatus');
  if (error) { st.dataset.state = 'err'; st.textContent = error; return; }
  st.dataset.state = dirty() ? 'dirty' : '';
  st.textContent = `${dirty() ? 'Modificado, sin guardar' : 'Sin cambios'} · ${cur.bytes.length.toLocaleString('es')} bytes`;
}
$('editBtn').onclick = () => setEditing(!editing);

/* ---------- Ancho del editor (el máximo lo limita el CSS con --stage-min) ---------- */
const splitter = $('splitter');
function setEditorW(px, persist) {
  cfg.editorW = px > 0 ? Math.round(px) : 0;
  if (cfg.editorW) $('work').style.setProperty('--editor-w', cfg.editorW + 'px');
  else $('work').style.removeProperty('--editor-w');
  splitter.setAttribute('aria-valuenow', Math.round($('editor').getBoundingClientRect().width));
  if (persist) localStorage.setItem('cfg', JSON.stringify(cfg));
}
splitter.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add('drag'); document.body.classList.add('resizing');
  const left = $('work').getBoundingClientRect().left;
  const move = (ev) => setEditorW(ev.clientX - left);
  const up = () => {
    splitter.removeEventListener('pointermove', move);
    splitter.classList.remove('drag'); document.body.classList.remove('resizing');
    setEditorW($('editor').getBoundingClientRect().width, true); // guarda el ancho real, ya limitado
  };
  splitter.addEventListener('pointermove', move);
  splitter.addEventListener('lostpointercapture', up, { once: true });
});
splitter.addEventListener('dblclick', () => setEditorW(0, true));
splitter.addEventListener('keydown', (e) => {
  const d = { ArrowLeft: -24, ArrowRight: 24 }[e.key];
  if (!d) return;
  e.preventDefault();
  setEditorW($('editor').getBoundingClientRect().width + d, false);
  setEditorW($('editor').getBoundingClientRect().width, true);
});
setEditorW(cfg.editorW, false);
$('src').addEventListener('input', () => {
  clearTimeout(parseTimer);
  parseTimer = setTimeout(() => {
    try { cur.bytes = ESCPOS.toBytes($('src').value, srcCp); editStatus(); render(); }
    catch (e) { editStatus(e.message); } // la vista previa se queda con la última versión válida
  }, 200);
});

// [nombre, texto antes, texto después]; con "después" envuelve la selección (o la palabra "texto").
const SNIPPETS = [
  ['Inicializar impresora', '{ESC}@'],
  ['Alinear a la izquierda', '{ESC}a{0}'], ['Centrar', '{ESC}a{1}'], ['Alinear a la derecha', '{ESC}a{2}'],
  ['Negrita', '{ESC}E{1}', '{ESC}E{0}'], ['Subrayado', '{ESC}-{1}', '{ESC}-{0}'], ['Invertido (blanco sobre negro)', '{GS}B{1}', '{GS}B{0}'],
  ['Doble alto y ancho', '{GS}!{17}', '{GS}!{0}'], ['Doble ancho', '{GS}!{16}', '{GS}!{0}'], ['Doble alto', '{GS}!{1}', '{GS}!{0}'],
  ['Fuente B (pequeña)', '{ESC}M{1}', '{ESC}M{0}'],
  ['Salto de línea', '{LF}\n'], ['Avanzar 3 líneas', '{ESC}d{3}\n'],
  ['Tabla PC850 (multilingüe)', '{ESC}t{2}'], ['Tabla WPC1252 (Windows)', '{ESC}t{16}'], ['Tabla PC858 (con €)', '{ESC}t{19}'],
  ['Código de barras CODE128', '{GS}H{2}{GS}h{80}{GS}w{2}{GS}k{73}{10}{{B12345678{LF}\n'],
  ['Código QR', '{GS}(k{3}{0}{49}{67}{6}{GS}(k{3}{0}{49}{69}{49}{GS}(k{21}{0}{49}{80}{48}https://ejemplo.mx{GS}(k{3}{0}{49}{81}{48}{LF}\n'],
  ['Cortar papel', '{ESC}d{3}{GS}V{66}{0}\n'], ['Abrir cajón de dinero', '{ESC}p{0}{25}{250}'],
];
SNIPPETS.forEach(([label], i) => $('insert').add(new Option(label, i)));
$('insert').onchange = (e) => {
  const sn = SNIPPETS[e.target.value];
  e.target.value = '';
  if (!sn) return;
  const ta = $('src'), a = ta.selectionStart, z = ta.selectionEnd, sel = ta.value.slice(a, z), [, before, after] = sn;
  const mid = after !== undefined ? sel || 'texto' : sel;
  ta.focus();
  ta.setSelectionRange(a, z);
  // insertText conserva el deshacer (Cmd/Ctrl+Z) del área de texto
  if (!document.execCommand('insertText', false, before + mid + (after ?? ''))) ta.setRangeText(before + mid + (after ?? ''), a, z, 'end');
  if (after !== undefined && !sel) ta.setSelectionRange(a + before.length, a + before.length + mid.length);
  ta.dispatchEvent(new Event('input'));
};

// Copiar como…: para pegar el ticket en tu propio código
const hx = (v) => v.toString(16).padStart(2, '0');
const rows = (arr, per) => Array.from({ length: Math.ceil(arr.length / per) }, (_, k) => arr.slice(k * per, k * per + per));
const FORMATS = {
  text: ['Texto ESC/POS', () => (editing ? $('src').value : ESCPOS.toText(cur.bytes, cfg.codepage))],
  hex: ['hexadecimal', (b) => rows([...b].map((v) => hx(v).toUpperCase()), 16).map((l) => l.join(' ')).join('\n')],
  cs: ['C#', (b) => `byte[] ticket = {\n${rows([...b].map((v) => '0x' + hx(v).toUpperCase()), 16).map((l) => '    ' + l.join(', ')).join(',\n')}\n};`],
  js: ['JavaScript', (b) => `const ticket = new Uint8Array([\n${rows([...b].map((v) => '0x' + hx(v)), 16).map((l) => '  ' + l.join(', ')).join(',\n')}\n]);`],
  py: ['Python', (b) => `ticket = bytes.fromhex(\n${rows([...b].map(hx), 32).map((l) => `    "${l.join('')}"`).join('\n')}\n)`],
};
async function copyAs(fmt) {
  const [label, f] = FORMATS[fmt], txt = f(cur.bytes);
  try { await navigator.clipboard.writeText(txt); }
  catch { const t = Object.assign(document.createElement('textarea'), { value: txt }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast(`Copiado como ${label} · ${cur.bytes.length.toLocaleString('es')} bytes`);
}
function closeMenus() {
  $('copyMenu').hidden = true; $('copyBtn').setAttribute('aria-expanded', false);
  $('printPop').hidden = true; $('printBtn').setAttribute('aria-expanded', false);
}
$('copyBtn').onclick = () => {
  const open = $('copyMenu').hidden;
  closeMenus();
  $('copyMenu').hidden = !open; $('copyBtn').setAttribute('aria-expanded', open);
  if (open) $('copyMenu').querySelector('button').focus();
};
$('copyMenu').onclick = (e) => { const b = e.target.closest('[data-fmt]'); if (b) { closeMenus(); copyAs(b.dataset.fmt); $('copyBtn').focus(); } };
$('copyMenu').addEventListener('keydown', (e) => {
  const items = [...$('copyMenu').querySelectorAll('button')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
});

async function saveAs() {
  if (!cur) return;
  const name = cur.isNew ? cur.name : cur.name.replace(/(-editado)?\.[^.]*$/, '') + '-editado.prn';
  if (!api) { // navegador: descarga
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([cur.bytes])), download: name });
    a.click();
    return;
  }
  const p = await api.savePrn(name, cur.bytes);
  if (!p) return;
  cur.orig = cur.bytes;
  cur.name = p.split(/[\\/]/).pop();
  cur.path = p;
  cur.isNew = false;
  editStatus(); render(); refreshJobs();
  toast(`Guardado: ${cur.name}`);
}
$('saveBtn').onclick = saveAs;
$('revertBtn').onclick = () => {
  if (!dirty() || !confirm('¿Descartar los cambios y volver al ticket original?')) return;
  cur.bytes = cur.orig;
  $('src').value = ESCPOS.toText(cur.bytes, srcCp);
  editStatus(); render();
};

/* ---------- Imprimir en una impresora real (RAW) ---------- */
async function openPrint() {
  if (!cur || !api) return;
  const open = $('printPop').hidden;
  closeMenus();
  if (!open) return $('printBtn').focus();
  $('printPop').hidden = false; $('printBtn').setAttribute('aria-expanded', true);
  $('printStatus').textContent = '';
  const list = await api.printers().catch(() => []);
  const sel = $('printer'), def = list.find((p) => p.isDefault);
  sel.replaceChildren(...list.map((p) => new Option(p.label + (p.isDefault ? ' (predeterminada)' : ''), 'p:' + p.name)), new Option('Impresora de red (IP)…', 'net'));
  sel.value = [...sel.options].some((o) => o.value === cfg.prTarget) ? cfg.prTarget : def ? 'p:' + def.name : sel.options[0].value;
  $('netHost').value = cfg.prHost; $('netPort').value = cfg.prPort;
  $('netRow').hidden = sel.value !== 'net';
  sel.focus();
}
$('printBtn').onclick = openPrint;
$('printer').onchange = (e) => { $('netRow').hidden = e.target.value !== 'net'; };
$('printGo').onclick = async () => {
  const sel = $('printer').value, st = $('printStatus'), go = $('printGo');
  const opts = sel === 'net' ? { host: $('netHost').value.trim(), port: Number($('netPort').value) } : { printer: sel.slice(2) };
  if (sel === 'net' && !opts.host) { st.dataset.state = 'err'; st.textContent = 'Escribe la dirección IP de la impresora.'; return $('netHost').focus(); }
  cfg.prTarget = sel;
  if (sel === 'net') { cfg.prHost = opts.host; cfg.prPort = opts.port; }
  localStorage.setItem('cfg', JSON.stringify(cfg));
  go.disabled = true; st.dataset.state = ''; st.textContent = 'Enviando…';
  try { st.textContent = await api.printRaw({ ...opts, data: cur.bytes }); st.dataset.state = 'ok'; }
  catch (e) { st.dataset.state = 'err'; st.textContent = e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  finally { go.disabled = false; }
};

document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#printPop, #printBtn, #copyMenu, #copyBtn')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (!$('printPop').hidden || !$('copyMenu').hidden)) { closeMenus(); return; }
  if (!(e.metaKey || e.ctrlKey)) return;
  const k = e.key.toLowerCase();
  if (k === 'b') { e.preventDefault(); return $('queueBtn').click(); }
  if (k === 'n') { e.preventDefault(); return newTicket(); }
  if (!cur) return;
  if (k === 'e') { e.preventDefault(); setEditing(!editing); }
  else if (k === 'p' && api) { e.preventDefault(); openPrint(); }
  else if (k === 's' && editing) { e.preventDefault(); saveAs(); }
});

syncForm();
render();
printer();
refreshJobs();
