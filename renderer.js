/* global ESCPOS, JsBarcode, qrcode */
const DEF = { width: 512, dpi: 180, margin: 28, codepage: 'cp437', fit: true, zoom: 1.5, font: '"Courier New", monospace',
  heavy: false, paper: '#fffdf6', ink: '#1b1b1b', cuts: true, ruler: false, vprinter: true, vport: 9100, vlan: false, panel: true, queue: true, editorW: 0, editMode: 'easy', showSetup: false, theme: 'system',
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
  if (editing && loadedFor !== cfg.codepage + '/' + cfg.width) loadMode(); // el texto y los bloques dependen de la tabla y del ancho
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
  // Se guarda en el proceso principal para aplicarla antes de crear la ventana.
  api.minimizeToTray().then((on) => {
    if (on === null) return; // Opción exclusiva de Windows.
    $('trayOption').hidden = false;
    $('minimizeToTray').checked = on;
    $('minimizeToTray').disabled = false;
  });
  $('minimizeToTray').onchange = async (e) => {
    const input = e.target, on = input.checked;
    input.disabled = true;
    try { input.checked = await api.minimizeToTray(on); }
    catch { input.checked = !on; alert('No se pudo guardar la opción de minimizar a la bandeja.'); }
    finally { input.disabled = false; }
  };
}

/* ---------- Abrir archivos ---------- */
function show(name, bytes, path = null) {
  if (dirty() && !confirm('El ticket tiene cambios sin guardar. ¿Descartarlos?')) { markSelected(); return; }
  cur = { name, bytes, path, orig: bytes };
  $('png').disabled = $('editBtn').disabled = $('printBtn').disabled = false;
  if (editing) loadMode();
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
  // El texto de ejemplo queda seleccionado: escribir lo reemplaza.
  if (cfg.editMode === 'pro') {
    const i = $('src').value.indexOf(PLACEHOLDER);
    if (i >= 0) $('src').setSelectionRange(i, i + PLACEHOLDER.length);
  } else {
    const k = model.findIndex((b) => b.runs?.[0]?.text === PLACEHOLDER);
    if (k >= 0) { selIdx = k; markSel(); const inp = $('cards').children[k].querySelector('.run'); inp.focus(); inp.select(); }
  }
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

/* ---------- Del ticket al editor: clic en una parte del ticket = seleccionarla en el editor ---------- */
// Cada trazo del dibujo guarda el byte del que salió (src); con los rangos de bytes de cada bloque se sabe a qué bloque pertenece.
let drawn = null, hitCache = null, proSel = -1, hoverIdx = -1;
const easyMode = () => editing && cfg.editMode !== 'pro';
function hitInfo() {
  const m = easyMode() ? model : null;
  if (hitCache && hitCache.bytes === cur.bytes && hitCache.model === m) return hitCache;
  const blocks = m || BLOCKS.parse(cur.bytes, ectx()), ranges = [];
  BLOCKS.build(blocks, ectx(), ranges);
  return (hitCache = { bytes: cur.bytes, model: m, blocks, ranges });
}
const opBox = (o) => (o.type === 'cut' ? [o.y - 4, o.y + 14] : [o.y, o.y + o.h]);
// Trazo bajo el puntero: el que ocupa esa altura y está más cerca en horizontal; si no, el más cercano en vertical.
function opAt(e) {
  if (!drawn) return null;
  const rect = canvas.getBoundingClientRect();
  const px = (e.clientX - rect.left) / shownZoom - drawn.ox, py = (e.clientY - rect.top) / shownZoom - drawn.oy;
  let best = null, bestD = Infinity;
  for (const o of drawn.ops) {
    const [y0, y1] = opBox(o);
    const dy = py < y0 ? y0 - py : py >= y1 ? py - y1 : 0;
    const dx = o.type === 'cut' ? 0 : px < o.x ? o.x - px : px >= o.x + o.w ? px - o.x - o.w : 0;
    const d = dy * 1000 + dx; // primero la altura, luego la distancia horizontal
    if (d < bestD) { best = o; bestD = d; }
  }
  return bestD <= 14 * 1000 + 10000 ? best : null; // a más de ~14 puntos de cualquier renglón no se selecciona nada
}
const blockOf = (op) => (op ? hitInfo().ranges.findIndex(([a, z]) => op.src >= a && op.src < z) : -1);
// Altura que ocupa un bloque en el dibujo.
function blockSpan(i) {
  if (i < 0 || !drawn || !cur) return null;
  const [a, z] = hitInfo().ranges[i] || [];
  let y0 = Infinity, y1 = -Infinity;
  for (const o of drawn.ops) if (o.src >= a && o.src < z) { const [t, b] = opBox(o); y0 = Math.min(y0, t); y1 = Math.max(y1, b); }
  return y0 < y1 ? [y0, y1] : null;
}
// Marcas sobre el ticket (fuera del canvas: no cambian sus colores ni el PNG exportado).
const selMark = Object.assign(document.createElement('div'), { className: 'mark', hidden: true });
const hoverMark = Object.assign(document.createElement('div'), { className: 'mark mark--hover', hidden: true });
stage.append(selMark, hoverMark);
function place(mark, i) {
  const span = cur && canvas.isConnected ? blockSpan(i) : null;
  mark.hidden = !span;
  if (!span) return;
  const t = canvas.offsetTop + (drawn.oy + span[0]) * shownZoom, b = canvas.offsetTop + (drawn.oy + span[1]) * shownZoom;
  Object.assign(mark.style, { left: canvas.offsetLeft + 6 + 'px', width: canvas.offsetWidth - 12 + 'px', top: t - 4 + 'px', height: b - t + 8 + 'px' });
}
function paintMarks() {
  const sel = !editing ? -1 : easyMode() ? selIdx : proSel;
  place(selMark, sel);
  place(hoverMark, hoverIdx === sel ? -1 : hoverIdx);
}
canvas.title = 'Haz clic en una parte del ticket para editarla';
canvas.addEventListener('mousemove', (e) => {
  const i = cur ? blockOf(opAt(e)) : -1;
  canvas.style.cursor = i >= 0 ? 'pointer' : '';
  if (i !== hoverIdx) { hoverIdx = i; paintMarks(); }
});
canvas.addEventListener('mouseleave', () => { hoverIdx = -1; paintMarks(); });
canvas.addEventListener('click', (e) => {
  if (!cur) return;
  const op = opAt(e), i = blockOf(op);
  if (i < 0) return;
  if (!editing) setEditing(true); // el bloque i es el mismo: el editor lee el ticket con la misma conversión
  hoverIdx = -1;
  if (easyMode()) selectCard(i, op); else selectText(i);
});
// Modo Fácil: selecciona la tarjeta y pone el cursor en la letra en la que se hizo clic.
function selectCard(i, op) {
  if (!visible(i)) { cfg.showSetup = true; setupShown(); }
  selIdx = i; markSel();
  const card = $('cards').children[i], b = model[i];
  card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  const [a] = hitInfo().ranges[i];
  let n = 0; // letras impresas del bloque antes de la que se tocó
  for (let k = a; k < op.src;) {
    const c = cur.bytes[k];
    if (c === 0x1b || c === 0x1d || c === 0x1c || c === 0x10) { k = ESCPOS.cmdEnd(cur.bytes, k); continue; }
    if (c >= 0x20 || c === 0x09) n++;
    k++;
  }
  const caret = (inp, at) => { inp.focus({ preventScroll: true }); inp.setSelectionRange?.(at, at); };
  const runs = [...card.querySelectorAll('.run')];
  if (op.type === 'text' && b.type === 'text' && runs.length && !b.locked) {
    for (const [k, r] of b.runs.entries()) { const len = [...r.text].length; if (n <= len || k === b.runs.length - 1) return caret(runs[k], Math.min(n, len)); n -= len; }
  }
  if (op.type === 'text' && b.type === 'cols' && runs.length === 2) {
    const full = BLOCKS.cols(cfg.width, b.runs[0].st.font, b.runs[0].st.w), R = [...b.params.right].length, L = [...b.params.left].length;
    return n >= full - R ? caret(runs[1], n - (full - R)) : caret(runs[0], Math.min(n, L));
  }
  (card.querySelector('.run, input:not([type=file]):not([type=checkbox]), select') || card).focus({ preventScroll: true });
}
// Modo ESC/POS: selecciona en el texto los comandos y letras de ese bloque.
function selectText(i) {
  proSel = i; paintMarks();
  const [a, z] = hitInfo().ranges[i], canon = ESCPOS.toText(cur.bytes, srcCp);
  let s0 = ESCPOS.toText(cur.bytes.subarray(0, a), srcCp).length, s1 = ESCPOS.toText(cur.bytes.subarray(0, z), srcCp).length;
  // Si el texto tiene otros saltos de línea que la forma canónica, se cuentan las posiciones sin saltos (no cambian los bytes).
  const value = ta.value;
  if (value !== canon && value.replace(/\n/g, '') === canon.replace(/\n/g, '')) {
    const strip = (t) => t.replace(/\n/g, '').length, want0 = strip(canon.slice(0, s0)), want1 = strip(canon.slice(0, s1));
    const posOf = (want) => { let c = 0; for (let k = 0; k < value.length; k++) { if (c === want && value[k] !== '\n') return k; if (value[k] !== '\n') c++; } return value.length; };
    s0 = posOf(want0); s1 = posOf(want1);
  }
  while (s1 > s0 && value[s1 - 1] === '\n') s1--;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(s0, s1);
  const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20, line = value.slice(0, s0).split('\n').length - 1;
  ta.scrollTop = Math.max(0, line * lh - ta.clientHeight / 3); ta.scrollLeft = 0;
}
$('src').addEventListener('input', () => { proSel = -1; paintMarks(); });

/* ---------- Dibujo del ticket ---------- */
const cm = (r) => (r.height / cfg.dpi * 2.54).toLocaleString('es', { maximumFractionDigits: 1 });
const kb = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toLocaleString('es', { maximumFractionDigits: 1 })} KB`);

function render() {
  $('empty').hidden = !!cur;
  if (!cur) { canvas.remove(); paintMarks(); return; }
  const r = ESCPOS.layout(cur.bytes, cfg, libs);
  const top = cfg.ruler ? 26 : 0, pad = 20, W = r.width + 2 * cfg.margin, H = r.height + top + 2 * pad;
  drawn = { ops: r.ops, ox: cfg.margin, oy: pad + top };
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
  paintMarks();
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
function toast(msg, action) { // action: [texto del botón, función], p. ej. Deshacer
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  if (action) {
    const b = Object.assign(document.createElement('button'), { className: 'toast__act', textContent: action[0] });
    b.onclick = () => { t.remove(); action[1](); };
    t.append(b);
  }
  document.body.append(t);
  setTimeout(() => t.remove(), action ? 6000 : 2400);
}

function setEditing(on) {
  if (on && !cur) return;
  editing = on;
  if (!on) $('toolForm').hidden = true;
  $('editor').hidden = !on;
  $('work').classList.toggle('editing', on);
  $('editBtn').setAttribute('aria-pressed', on);
  // Más espacio para editar: los ajustes se ocultan mientras tanto y vuelven al salir.
  if (on && cfg.panel) { panelBeforeEdit = true; cfg.panel = false; syncForm(); }
  if (!on && panelBeforeEdit) { panelBeforeEdit = false; cfg.panel = true; syncForm(); }
  if (on) {
    loadMode();
    if (cfg.editMode === 'pro') { $('src').focus(); $('src').setSelectionRange(0, 0); }
  }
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

/* ---------- Herramientas del editor (los generadores viven en tools.js) ---------- */
const ta = $('src');
// Inserta en el cursor como si se tecleara: conserva Cmd/Ctrl+Z y actualiza la vista previa.
function insertAt(text, a = ta.selectionStart, z = ta.selectionEnd, select) {
  ta.focus();
  ta.setSelectionRange(a, z);
  if (!document.execCommand('insertText', false, text)) ta.setRangeText(text, a, z, 'end');
  if (select) ta.setSelectionRange(a + select[0], a + select[1]);
  ta.dispatchEvent(new Event('input'));
}
// Bloques (códigos, imágenes, líneas…) empiezan en su propio renglón del texto.
// Nunca reemplazan texto seleccionado: van justo después de la selección.
function insertBlock(text) {
  const z = ta.selectionEnd;
  insertAt((z && ta.value[z - 1] !== '\n' ? '\n' : '') + text, z, z);
}
// Estilos: rodean la selección con encendido/apagado; sin selección dejan "texto" listo para reemplazar.
const WRAPS = { bold: ['{ESC}E{1}', '{ESC}E{0}'], under: ['{ESC}-{1}', '{ESC}-{0}'], inv: ['{GS}B{1}', '{GS}B{0}'], fontB: ['{ESC}M{1}', '{ESC}M{0}'] };
function wrap([on, off]) {
  const a = ta.selectionStart, z = ta.selectionEnd, mid = ta.value.slice(a, z) || 'texto';
  insertAt(on + mid + off, a, z, [on.length, on.length + mid.length]);
}
// Alinear solo la línea del cursor: reemplaza su {ESC}a{n} (o lo pone al inicio) y, como en ESC/POS
// la alineación se hereda, la devuelve a la anterior al terminar la línea.
const ALIGN = /\{ESC\}a\{(\d+)\}/;
function align(n) {
  const v = ta.value, a = ta.selectionStart, start = v.lastIndexOf('\n', a - 1) + 1;
  let end = v.indexOf('\n', a); if (end < 0) end = v.length;
  let line = v.slice(start, end);
  const kept = /\{LF\}\{ESC\}a\{\d+\}$/.exec(line); // restauración que ya pusimos antes
  if (kept) line = line.slice(0, kept.index + 4);
  const m = ALIGN.exec(line);
  const inherited = (() => { // alineación vigente antes de la línea ({ESC}@ la reinicia)
    const prev = v.slice(0, start), all = [...prev.matchAll(/\{ESC\}(?:a\{(\d+)\}|@)/g)];
    return all.length && all.at(-1)[1] !== undefined ? Number(all.at(-1)[1]) : 0;
  })();
  const after = m ? Number(m[1]) % 48 : inherited; // lo que heredaba la línea siguiente
  // Tras el {LF} final la impresora está al inicio de renglón: ahí se restaura (una sola vez).
  if (!kept && /\{LF\}$/.test(line) && after !== Number(n)) insertAt(`{ESC}a{${after}}`, end, end);
  if (m) insertAt(`{ESC}a{${n}}`, start + m.index, start + m.index + m[0].length);
  else insertAt(`{ESC}a{${n}}`, start, start);
}
const fmtBar = $('fmtBar');
fmtBar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // no quitar el foco al texto
fmtBar.onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.align) align(b.dataset.align);
  else if (b.dataset.wrap) wrap(WRAPS[b.dataset.wrap]);
};
$('sizeSel').onchange = (e) => { const n = e.target.value; e.target.value = ''; if (n) wrap([`{GS}!{${n}}`, '{GS}!{0}']); };

// Enter = salto de línea en el papel. Tras un comando ({…}) solo ordena el texto; Mayús+Enter nunca agrega {LF}.
ta.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const before = ta.value.slice(ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1, ta.selectionStart);
  if (/\}$/.test(before) && !/\{\{$/.test(before)) return;
  e.preventDefault();
  insertAt('{LF}\n');
});

/* Herramientas del menú Insertar. Las que tienen campos abren un formulario; recuerdan los últimos valores. */
const colsA = () => TOOLS.columns(cfg.width), colsB = () => TOOLS.columns(cfg.width, true);
const fontSel = () => ({ k: 'font', label: 'Fuente', half: true, options: [['a', `A · ${colsA()} col.`], ['b', `B · ${colsB()} col.`]] });
const inFont = (font, txt) => (font === 'b' ? `{ESC}M{1}${txt.replace(/\n$/, '')}{ESC}M{0}\n` : txt);
const CENTER = { k: 'centered', label: 'Centrar', type: 'check', value: true };
const TOOL_DEFS = [
  ['Texto'],
  { id: 'sep', label: 'Línea separadora', fields: () => [
    { k: 'ch', label: 'Trazo', half: true, options: [['-', '- - - guiones'], ['=', '= = = doble'], ['*', '* * * asteriscos'], ['.', '. . . puntos'], ['_', '___ continua']] }, fontSel()],
    build: (v) => inFont(v.font, TOOLS.separator(v.ch, v.font === 'b' ? colsB() : colsA())) },
  { id: 'cols', label: 'Producto y precio', fields: () => [
    { k: 'left', label: 'Izquierda', value: 'Café americano' }, { k: 'right', label: 'Derecha', value: '$35.00' },
    { k: 'fill', label: 'Relleno', half: true, options: [[' ', 'Espacios'], ['.', 'Puntos']] }, fontSel(),
    { note: 'Alinea el precio al borde derecho del papel. Si el texto no cabe, se recorta.' }],
    build: (v) => inFont(v.font, TOOLS.twoColumns(v.left, v.right, v.font === 'b' ? colsB() : colsA(), v.fill)) },
  ['Códigos e imágenes'],
  { id: 'barcode', label: 'Código de barras', fields: () => [
    { k: 'type', label: 'Tipo', half: true, options: Object.keys(TOOLS.BARCODES).map((t) => [t, t]) },
    { k: 'hri', label: 'Número legible', half: true, options: [['below', 'Debajo'], ['above', 'Arriba'], ['both', 'Arriba y debajo'], ['none', 'Sin número']] },
    { k: 'data', label: 'Contenido', value: '12345678' },
    { k: 'height', label: 'Alto (puntos)', type: 'number', min: 1, max: 255, value: 80, half: true },
    { k: 'width', label: 'Grosor de barra', half: true, options: [['2', '2 · fino'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6 · grueso']] }, CENTER],
    build: (v) => TOOLS.barcode(v) },
  { id: 'qr', label: 'Código QR', fields: () => [
    { k: 'data', label: 'Texto o dirección', value: 'https://' },
    { k: 'size', label: 'Tamaño del módulo', type: 'number', min: 1, max: 16, value: 6, half: true },
    { k: 'level', label: 'Corrección de errores', half: true, value: 'M', options: [['L', 'L · 7 %'], ['M', 'M · 15 %'], ['Q', 'Q · 25 %'], ['H', 'H · 30 %']] }, CENTER],
    build: (v) => TOOLS.qr(v, srcCp) },
  { id: 'image', label: 'Imagen o logotipo', fields: () => [
    { k: 'file', label: 'Imagen (PNG, JPG…)', type: 'file' },
    { k: 'width', label: `Ancho en puntos (máx. ${cfg.width})`, type: 'number', min: 8, max: cfg.width, value: Math.min(cfg.width, 384), half: true },
    { k: 'mode', label: 'Conversión', half: true, options: [['thr', 'Logotipo (umbral)'], ['dither', 'Foto (tramado)']] }, CENTER],
    build: imageTool },
  ['Papel e impresora'],
  { id: 'feed', label: 'Avanzar papel', fields: () => [{ k: 'n', label: 'Líneas en blanco', type: 'number', min: 1, max: 255, value: 3 }], build: (v) => TOOLS.feed(v.n) },
  { id: 'cut', label: 'Avanzar y cortar', build: () => TOOLS.cut(true) },
  { id: 'drawer', label: 'Abrir cajón de dinero', build: () => '{ESC}p{0}{25}{250}\n' },
  { id: 'init', label: 'Inicializar impresora', key: 'ESC @', build: () => '{ESC}@' },
  { id: 'cp', label: 'Tabla de caracteres', fields: () => [{ k: 'cp', label: 'Tabla', value: srcCp, options: Object.entries(ESCPOS.CODEPAGES) }],
    build: (v) => TOOLS.codepage(v.cp) },
];
const TOOL = Object.fromEntries(TOOL_DEFS.filter((d) => d.id).map((d) => [d.id, d]));
const lastVals = {};

$('insertMenu').append(...TOOL_DEFS.map((d) => {
  if (!d.id) return Object.assign(document.createElement('p'), { className: 'menu__head', role: 'presentation', textContent: d[0] });
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: d.label + (d.fields ? '…' : '') });
  b.setAttribute('role', 'menuitem'); b.dataset.tool = d.id;
  if (d.key) b.append(Object.assign(document.createElement('kbd'), { textContent: d.key }));
  return b;
}));
$('insertBtn').onclick = () => {
  const open = $('insertMenu').hidden;
  closeMenus();
  $('insertMenu').hidden = !open; $('insertBtn').setAttribute('aria-expanded', open);
  if (open) $('insertMenu').querySelector('button').focus();
};
$('insertMenu').addEventListener('mousedown', (e) => e.preventDefault());
$('insertMenu').onclick = (e) => {
  const b = e.target.closest('[data-tool]'); if (!b) return;
  closeMenus();
  const d = TOOL[b.dataset.tool];
  if (d.fields) openTool(d);
  else insertBlock(d.build());
};
$('insertMenu').addEventListener('keydown', (e) => menuKeys(e, $('insertMenu')));

// Campos de formulario a partir de su definición; se usan en Insertar (ESC/POS) y en las tarjetas (Fácil).
function fieldEls(fields, vals = {}) {
  return fields.map((f) => {
    if (f.note) return Object.assign(document.createElement('p'), { className: 'toolform__note', textContent: f.note });
    const val = vals[f.k] ?? f.value;
    let input;
    if (f.options) {
      input = document.createElement('select');
      f.options.forEach(([v, t]) => input.add(new Option(t, v)));
      if (val !== undefined) input.value = val;
    } else {
      input = Object.assign(document.createElement('input'), { type: f.type === 'check' ? 'checkbox' : f.type || 'text' });
      if (f.type === 'check') input.checked = val;
      else if (f.type === 'file') input.accept = 'image/*';
      else { input.value = val ?? ''; input.spellcheck = false; }
      if (f.min !== undefined) Object.assign(input, { min: f.min, max: f.max });
    }
    input.name = f.k;
    input.className = f.type === 'check' ? 'switch' : 'field';
    const label = document.createElement('label');
    label.className = f.type === 'check' ? 'row' : 'stack' + (f.half ? ' half' : '');
    label.append(Object.assign(document.createElement('span'), { textContent: f.label }), input);
    return label;
  });
}
const readFields = (box) => Object.fromEntries([...box.querySelectorAll('[name]')].map((el) =>
  [el.name, el.type === 'checkbox' ? el.checked : el.type === 'file' ? el.files[0] : el.value]));
function openTool(d) {
  const form = $('toolForm'), box = $('toolFields');
  form.dataset.tool = d.id;
  $('toolTitle').textContent = d.label;
  $('toolErr').textContent = '';
  box.replaceChildren(...fieldEls(d.fields(), lastVals[d.id]));
  const top = fmtBar.offsetTop + fmtBar.offsetHeight + 6;
  form.style.top = top + 'px';
  form.hidden = false;
  const first = box.querySelector('input:not([type=checkbox]), select');
  first?.focus(); if (first?.select && first.type === 'text') first.select();
}
function closeTool(refocus = true) { $('toolForm').hidden = true; if (refocus) ta.focus(); }
$('toolClose').onclick = () => closeTool();
$('toolForm').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTool(); } });
$('toolForm').onsubmit = async (e) => {
  e.preventDefault();
  const form = $('toolForm'), d = TOOL[form.dataset.tool], v = readFields(form);
  try {
    const txt = await d.build(v);
    const { file, ...keep } = v; lastVals[d.id] = keep;
    closeTool();
    insertBlock(txt);
  } catch (err) { $('toolErr').textContent = err.message; }
};

// Imagen → gris sobre fondo blanco (las transparencias salen en blanco) → raster GS v 0.
async function imageTool(v) {
  if (!v.file) throw new Error('Elige una imagen.');
  let bmp;
  try { bmp = await createImageBitmap(v.file); } catch { throw new Error('No pude leer esa imagen.'); }
  const max = Math.floor(cfg.width / 8) * 8;
  const w = Math.min(max, Math.max(8, Math.floor(Number(v.width) / 8) * 8 || 8));
  const h = Math.max(1, Math.round(bmp.height * w / bmp.width));
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.drawImage(bmp, 0, 0, w, h);
  const px = x.getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  return TOOLS.raster(gray, w, h, { dither: v.mode === 'dither', centered: v.centered });
}

function menuKeys(e, menu) {
  const items = [...menu.querySelectorAll('button')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
}

/* ---------- Modo Fácil: el ticket como bloques (blocks.js); sin comandos a la vista ---------- */
let model = [], selIdx = -1, renderTimer, loadedFor = '';
const ectx = () => ({ cp: cfg.codepage, width: cfg.width });
const BLOCK_INFO = {
  text: ['Texto', 'b-text'], cols: ['Producto y precio', 'b-cols'], sep: ['Línea separadora', 'b-sep'], feed: ['Espacio en blanco', 'b-feed'],
  barcode: ['Código de barras', 'b-barcode'], qr: ['Código QR', 'b-qr'], image: ['Imagen', 'b-image'], cut: ['Corte de papel', 'b-cut'],
  drawer: ['Abrir el cajón de dinero', 'b-drawer'], setup: ['Ajustes de la impresora', 'b-setup'],
};
const ADD = [['text', 'Texto', 'Un renglón de texto'], ['cols', 'Producto y precio', 'Nombre a la izquierda y precio a la derecha'],
  ['sep', 'Línea', 'Línea separadora de lado a lado'], ['feed', 'Espacio', 'Renglones en blanco'], ['barcode', 'Código de barras', 'Código de barras'],
  ['qr', 'Código QR', 'Enlace o texto en un código QR'], ['image', 'Imagen', 'Logotipo o foto'], ['cut', 'Corte', 'Corta el papel'],
  ['drawer', 'Cajón', 'Abre el cajón de dinero']];
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((x) => x != null && x !== false)); return e; };
const icon = (id, cls = '') => { const v = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); v.setAttribute('class', cls); v.setAttribute('aria-hidden', 'true'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); v.append(u); return v; };
function iconBtn(id, label, fn, disabled) {
  const b = el('button', { type: 'button', className: 'icon-btn', title: label, disabled: !!disabled }, icon(id));
  b.setAttribute('aria-label', label); b.onclick = fn;
  return b;
}

$('modeEasy').onclick = () => setMode('easy');
// Los ajustes técnicos (reiniciar, tabla de caracteres, interlineado…) se conservan aunque estén ocultos.
const setupShown = () => { $('easy').dataset.setup = cfg.showSetup ? 'on' : 'off'; $('showSetup').checked = cfg.showSetup; };
$('showSetup').onchange = (e) => { cfg.showSetup = e.target.checked; localStorage.setItem('cfg', JSON.stringify(cfg)); setupShown(); };
setupShown();
const visible = (i) => model[i] && (cfg.showSetup || model[i].type !== 'setup');
// Índice del bloque visible más cercano en la dirección d (o -1).
function nextVisible(i, d) { for (let j = i + d; j >= 0 && j < model.length; j += d) if (visible(j)) return j; return -1; }
$('modePro').onclick = () => setMode('pro');
function setMode(m) {
  if (m === cfg.editMode) return;
  if (cfg.editMode === 'pro' && $('srcStatus').dataset.state === 'err'
    && !confirm('El texto ESC/POS tiene un error. Si cambias de modo se usará la última versión que funcionaba. ¿Continuar?')) return;
  cfg.editMode = m; localStorage.setItem('cfg', JSON.stringify(cfg));
  loadMode();
}
// Muestra el ticket actual en el modo elegido.
function loadMode() {
  const easy = cfg.editMode !== 'pro';
  $('editor').dataset.mode = easy ? 'easy' : 'pro';
  $('modeEasy').setAttribute('aria-selected', easy); $('modePro').setAttribute('aria-selected', !easy);
  $('easy').hidden = !easy; $('pro').hidden = easy;
  $('toolForm').hidden = true;
  if (!cur) return;
  loadedFor = cfg.codepage + '/' + cfg.width;
  proSel = -1;
  if (easy) { model = BLOCKS.parse(cur.bytes, ectx()); selIdx = -1; renderCards(); }
  else { srcCp = cfg.codepage; $('src').value = ESCPOS.toText(cur.bytes, srcCp); }
  editStatus();
}
// El modelo cambió: nuevos bytes, estado y vista previa.
function commit() {
  cur.bytes = BLOCKS.build(model, ectx());
  editStatus();
  clearTimeout(renderTimer); renderTimer = setTimeout(render, 60);
}

function renderCards() {
  $('cards').replaceChildren(...model.map(cardEl));
  markSel();
}
function replaceCard(i, focusSel) {
  const old = $('cards').children[i], fresh = cardEl(model[i], i);
  old.replaceWith(fresh); markSel();
  if (focusSel) fresh.querySelector(focusSel)?.focus();
}
function markSel() { [...$('cards').children].forEach((li, i) => li.classList.toggle('is-sel', i === selIdx)); paintMarks(); }
$('cards').addEventListener('focusin', (e) => {
  const li = e.target.closest('.card');
  if (li && selIdx !== +li.dataset.i) { selIdx = +li.dataset.i; markSel(); }
});
const cardErr = (i, msg) => { const p = $('cards').children[i]?.querySelector('.card__err'); if (p) p.textContent = msg || ''; };

const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
function summary(b) {
  const p = b.params || {};
  switch (b.type) {
    case 'barcode': return `${p.type || 'Otro tipo'} · ${p.data ?? ''}`;
    case 'qr': return p.data || '';
    case 'image': return b.raw.length ? '' : 'Elige una imagen';
    case 'feed': return plural(b.n, 'renglón', 'renglones');
    case 'cut': return b.partial ? 'Parcial' : 'Completo';
    case 'setup': return describe(b.raw);
    default: return '';
  }
}
// Nombres sencillos para los comandos de preparación.
const DESC = { '1b40': 'Reiniciar', '1b74': 'Tabla de caracteres', '1b32': 'Interlineado normal', '1b33': 'Interlineado', '1b52': 'Idioma',
  '1b20': 'Espacio entre letras', '1c2e': 'Sin kanji', '1c26': 'Kanji', '1d4c': 'Margen izquierdo', '1d57': 'Ancho de impresión',
  '1b61': 'Alineación', '1b45': 'Negrita', '1b21': 'Estilo', '1d21': 'Tamaño', '1b4d': 'Fuente', '1b2d': 'Subrayado', '1d42': 'Invertido',
  '1d68': 'Alto de código', '1d77': 'Grosor de código', '1d48': 'Número del código', '1b7b': 'Al revés', '1b56': 'Girado', '1b3d': 'Activar impresora',
  '1d2a': 'Guardar imagen', '1028': 'Imagen guardada' };
function describe(raw) {
  const out = [];
  for (let i = 0; i < raw.length;) {
    const c = raw[i];
    if (c === 0x1b || c === 0x1d || c === 0x1c || c === 0x10) {
      const key = c.toString(16) + (raw[i + 1] ?? 0).toString(16).padStart(2, '0');
      const name = DESC[key] || 'Comando especial';
      if (!out.includes(name)) out.push(name);
      i = ESCPOS.cmdEnd(raw, i);
    } else i++;
  }
  return out.join(' · ') || 'Sin efecto visible';
}

function cardEl(b, i) {
  const [title, ic] = BLOCK_INFO[b.type] || ['Comando', 'b-setup'];
  const li = el('li', { className: `card card--${b.type}`, tabIndex: -1 });
  li.dataset.i = i;
  li.append(el('div', { className: 'card__head' }, icon(ic, 'card__icon'), el('span', { className: 'card__title', textContent: title }),
    el('span', { className: 'card__sum', textContent: summary(b) }),
    el('span', { className: 'card__tools' },
      iconBtn('i-up', 'Subir este bloque', () => move(i, -1), nextVisible(i, -1) < 0),
      iconBtn('i-chev', 'Bajar este bloque', () => move(i, 1), nextVisible(i, 1) < 0),
      iconBtn('i-trash', 'Quitar este bloque', () => remove(i)))));
  const body = cardBody(b, i);
  if (body) li.append(body);
  li.append(el('p', { className: 'card__err', role: 'alert' }));
  return li;
}

// Prueba que el texto existe en la tabla de caracteres; devuelve el mensaje de error o ''.
function badChar(text, cp) {
  for (const ch of new Set(text)) {
    try { ESCPOS.toBytes(TOOLS.esc(ch).replace(/\t/g, '{HT}'), cp); }
    catch { return `La impresora no tiene «${ch}» en la tabla de caracteres ${ESCPOS.CODEPAGES[cp] || cp}. Cámbiala en Ajustes → Caracteres o usa otra letra.`; }
  }
  return '';
}
function runStyle(input, st) {
  const scale = Math.min(3, Math.max(st.w, st.h)) * (st.font ? 0.82 : 1);
  input.style.fontSize = 13 * scale + 'px';
  input.style.fontWeight = st.bold ? '700' : '';
  input.style.textDecoration = st.under ? 'underline' : '';
  input.style.textAlign = ['left', 'center', 'right'][st.align] || 'left';
  input.classList.toggle('inv', !!st.inv);
}
function textInput(b, i, value, st, onText, label) {
  const inp = el('input', { className: 'run', value, spellcheck: false });
  inp.setAttribute('aria-label', label);
  runStyle(inp, st);
  if (b.locked) { inp.readOnly = true; return inp; }
  inp.addEventListener('input', () => {
    const err = badChar(inp.value, st.cp ?? cfg.codepage);
    cardErr(i, err);
    if (err) return;
    onText(inp.value); BLOCKS.touch(b); commit();
  });
  inp.addEventListener('keydown', (e) => textKeys(e, b, i, inp));
  return inp;
}
// Teclado en los textos: Enter crea el renglón siguiente, Borrar en un renglón vacío lo quita, ↑/↓ cambian de bloque.
function textKeys(e, b, i, inp) {
  if (e.isComposing) return;
  if (e.key === 'Enter' && b.type === 'text') {
    e.preventDefault();
    const st = { ...b.runs.at(-1).st, cp: null };
    let rest = '';
    if (b.runs.length === 1 && inp.selectionStart < inp.value.length) { // partir el renglón en el cursor
      rest = inp.value.slice(inp.selectionEnd); b.runs[0].text = inp.value.slice(0, inp.selectionStart); BLOCKS.touch(b);
    }
    insertBlock2(i + 1, BLOCKS.make('text', { text: rest, st }), (card) => { const r = card.querySelector('.run'); r.focus(); r.setSelectionRange(0, 0); });
  } else if (e.key === 'Backspace' && b.type === 'text' && b.runs.every((r) => !r.text) && model.length > 1) {
    e.preventDefault();
    model.splice(i, 1); selIdx = Math.max(0, i - 1); commit(); renderCards();
    const prev = $('cards').children[selIdx]?.querySelector('.run:last-of-type, input, select');
    prev?.focus(); if (prev?.setSelectionRange && prev.type === 'text') prev.setSelectionRange(prev.value.length, prev.value.length);
  } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey) {
    const j = nextVisible(i, e.key === 'ArrowUp' ? -1 : 1), next = $('cards').children[j];
    if (!next) return;
    e.preventDefault();
    (next.querySelector('input:not([type=file]), select') || next).focus();
  }
}

// Barra de estilo de un bloque de texto: se aplica a todo el renglón.
const SIZES = [['1,1', 'Normal'], ['1,2', 'Doble alto'], ['2,1', 'Doble ancho'], ['2,2', 'Doble (2×)'], ['3,3', 'Triple (3×)'], ['4,4', 'Cuádruple (4×)']];
function cardFmt(b, i, withAlign) {
  const st = b.runs[0].st, all = (p) => b.runs.every((r) => r.st[p]);
  const set = (props) => { for (const r of b.runs) Object.assign(r.st, props); BLOCKS.touch(b); commit(); replaceCard(i, '.run'); };
  const tog = (p, label, glyph) => {
    const btn = el('button', { type: 'button', className: 'icon-btn glyph', title: label }, glyph);
    btn.setAttribute('aria-label', label); btn.setAttribute('aria-pressed', !!all(p));
    btn.onclick = () => set({ [p]: all(p) ? 0 : 1 });
    return btn;
  };
  const bar = el('div', { className: 'cardfmt only-sel', role: 'toolbar' });
  bar.setAttribute('aria-label', 'Estilo del renglón');
  if (withAlign) {
    [['Alinear a la izquierda', 'i-al0'], ['Centrar', 'i-al1'], ['Alinear a la derecha', 'i-al2']].forEach(([label, id], n) => {
      const btn = iconBtn(id, label, () => set({ align: n }));
      btn.setAttribute('aria-pressed', st.align === n);
      bar.append(btn);
    });
    bar.append(el('span', { className: 'sep' }));
  }
  bar.append(tog('bold', 'Negrita', el('b', { textContent: 'B' })), tog('under', 'Subrayado', el('u', { textContent: 'U' })),
    tog('inv', 'Invertido (blanco sobre negro)', el('span', { className: 'inv', textContent: 'A' })),
    tog('font', 'Letra pequeña (fuente B)', el('small', { textContent: 'Aa' })), el('span', { className: 'sep' }));
  const size = el('select', { className: 'field field--sm', title: 'Tamaño de la letra' });
  size.setAttribute('aria-label', 'Tamaño de la letra');
  SIZES.forEach(([v, t]) => size.add(new Option(t, v)));
  size.value = `${st.w},${st.h}`;
  if (!size.value) size.add(new Option(`${st.w}× ancho, ${st.h}× alto`, `${st.w},${st.h}`, true, true));
  size.onchange = () => { const [w, h] = size.value.split(',').map(Number); set({ w, h }); };
  bar.append(size);
  return bar;
}

function cardBody(b, i) {
  const p = b.params || {};
  const note = (t) => el('p', { className: 'card__note', textContent: t });
  if (b.type === 'text') {
    const runs = el('div', { className: 'runs' + (b.runs.length > 1 ? ' runs--multi' : '') });
    runs.style.justifyContent = ['flex-start', 'center', 'flex-end'][b.runs[0]?.st.align] || 'flex-start';
    b.runs.forEach((r, k) => runs.append(textInput(b, i, r.text, r.st, (v) => { r.text = v; }, b.runs.length > 1 ? `Texto, parte ${k + 1}` : 'Texto del renglón')));
    if (!b.runs.length) runs.append(textInput(b, i, '', { ...BLOCKS.reset(null) }, (v) => { b.runs.push({ text: v, st: { ...BLOCKS.reset(null) } }); }, 'Texto del renglón'));
    return el('div', { className: 'card__body' }, runs, b.locked
      ? note('Este renglón usa comandos especiales. Puedes cambiarlo en el modo ESC/POS.')
      : b.runs.length ? cardFmt(b, i, true) : null);
  }
  if (b.type === 'sep') {
    const sel = el('select', { className: 'field' });
    sel.setAttribute('aria-label', 'Trazo de la línea');
    [['-', '- - - - guiones'], ['=', '= = = = doble'], ['*', '* * * * asteriscos'], ['.', '. . . . puntos'], ['_', '_____ continua'], ['~', '~ ~ ~ ~ ondas']].forEach(([v, t]) => sel.add(new Option(t, v)));
    sel.value = p.ch;
    sel.onchange = () => { p.ch = sel.value; BLOCKS.touch(b); commit(); };
    return el('div', { className: 'card__body' }, sel, cardFmt(b, i, false));
  }
  if (b.type === 'cols') {
    const st = b.runs[0].st;
    const left = textInput(b, i, p.left, { ...st, align: 0, w: 1, h: 1 }, (v) => { p.left = v; }, 'Texto de la izquierda');
    const right = textInput(b, i, p.right, { ...st, align: 2, w: 1, h: 1 }, (v) => { p.right = v; }, 'Texto de la derecha (precio)');
    const fill = el('select', { className: 'field field--sm' });
    fill.setAttribute('aria-label', 'Relleno entre los dos textos');
    fill.add(new Option('Con puntos', '.')); fill.add(new Option('Con espacios', ' '));
    fill.value = p.fill;
    fill.onchange = () => { p.fill = fill.value; BLOCKS.touch(b); commit(); };
    const bar = cardFmt(b, i, false); bar.append(el('span', { className: 'sep' }), fill);
    return el('div', { className: 'card__body' }, el('div', { className: 'card__pair' }, left, right), bar);
  }
  if (b.type === 'feed' || b.type === 'cut') {
    const box = el('div', { className: 'card__body only-sel' });
    const input = b.type === 'feed'
      ? el('input', { className: 'field', type: 'number', min: 1, max: 255, value: b.n })
      : el('select', { className: 'field' });
    if (b.type === 'cut') { input.add(new Option('Corte parcial (deja una tira)', '1')); input.add(new Option('Corte completo', '0')); input.value = b.partial ? '1' : '0'; }
    input.setAttribute('aria-label', b.type === 'feed' ? 'Renglones en blanco' : 'Tipo de corte');
    input.addEventListener(b.type === 'feed' ? 'input' : 'change', () => {
      b.params = b.type === 'feed' ? { n: input.value } : { partial: input.value === '1' };
      try { BLOCKS.regen(b, cfg.codepage); cardErr(i); commit(); $('cards').children[i].querySelector('.card__sum').textContent = summary(b); }
      catch (err) { cardErr(i, err.message); }
    });
    box.append(el('label', { className: 'stack' }, el('span', { textContent: b.type === 'feed' ? 'Renglones en blanco' : 'Tipo de corte' }), input));
    if (b.type === 'cut') box.append(note('La mayoría de las impresoras necesita unos renglones en blanco antes del corte para que no se corte el texto.'));
    return box;
  }
  if (b.type === 'barcode' || b.type === 'qr' || b.type === 'image') {
    const box = el('div', { className: 'card__body' });
    if (b.type === 'image' && b.raw.length) box.append(thumb(b));
    if (b.locked) { box.append(note('Este código usa un formato especial. Puedes cambiarlo en el modo ESC/POS.')); return box; }
    const vals = b.type === 'image' ? { width: p.width, mode: p.mode, centered: p.centered ?? true } : p;
    const form = el('div', { className: 'toolform__fields only-sel' }, ...fieldEls(TOOL[b.type].fields(), vals));
    if (b.type === 'image' && !b.file) form.prepend(el('p', { className: 'toolform__note', textContent: b.raw.length ? 'Para cambiar el tamaño o la conversión, vuelve a elegir la imagen.' : 'Elige la imagen que quieres imprimir.' }));
    let t;
    const apply = async () => {
      const v = readFields(form);
      try {
        if (b.type === 'image') {
          if (v.file) b.file = v.file;
          if (!b.file) throw new Error('Elige una imagen.');
          b.params = { ...v, file: undefined, text: await imageTool({ ...v, file: b.file }) };
        } else b.params = v;
        BLOCKS.regen(b, cfg.codepage);
        cardErr(i); commit();
        if (b.type === 'image') { replaceCard(i); return; }
        $('cards').children[i].querySelector('.card__sum').textContent = summary(b);
      } catch (err) { cardErr(i, err.message); }
    };
    form.addEventListener('input', () => { clearTimeout(t); t = setTimeout(apply, 250); });
    form.addEventListener('change', (e) => { if (e.target.type !== 'text' && e.target.type !== 'number') { clearTimeout(t); apply(); } });
    box.append(form);
    return box;
  }
  if (b.type === 'drawer') return el('div', { className: 'card__body only-sel' }, note('Manda la señal para abrir el cajón de dinero conectado a la impresora.'));
  if (b.type === 'setup') return el('div', { className: 'card__body only-sel' }, note('Los prepara tu sistema antes de imprimir. Normalmente no hace falta cambiarlos; para verlos en detalle usa el modo ESC/POS.'));
  return null;
}
// Miniatura de una imagen con los colores del ticket.
function thumb(b) {
  const r = ESCPOS.layout(b.raw, { ...cfg, codepage: cfg.codepage }, libs), bm = r.ops.filter((o) => o.type === 'bmp');
  // Recortada a la imagen: sin el papel en blanco de los lados.
  const x0 = Math.min(...bm.map((o) => o.x)), x1 = Math.max(...bm.map((o) => o.x + o.w));
  const y0 = Math.min(...bm.map((o) => o.y)), y1 = Math.max(...bm.map((o) => o.y + o.h));
  const c = el('canvas', { className: 'thumb', width: Math.max(1, x1 - x0 + 16), height: Math.max(1, y1 - y0 + 16) });
  c.setAttribute('aria-label', 'Vista de la imagen'); c.setAttribute('role', 'img');
  const x = c.getContext('2d'), rgb = cfg.ink.match(/\w\w/g).map((h) => parseInt(h, 16));
  x.fillStyle = cfg.paper; x.fillRect(0, 0, c.width, c.height);
  for (const o of bm) {
    const img = new ImageData(o.w, o.h);
    o.data.forEach((v, k) => v && img.data.set([...rgb, 255], k * 4));
    const off = new OffscreenCanvas(o.w, o.h); off.getContext('2d').putImageData(img, 0, 0);
    x.drawImage(off, o.x - x0 + 8, o.y - y0 + 8);
  }
  return c;
}

// Mueve el bloque junto con los ajustes ocultos que lo preparan (los que tiene justo antes):
// intercambia ese grupo con el del bloque visible vecino, así bajar y volver a subir deja el ticket igual.
function move(i, d) {
  const j = nextVisible(i, d);
  if (j < 0) return;
  const group = (v) => { let a = v; while (a > 0 && !visible(a - 1)) a--; return [a, v + 1]; };
  const [a, b] = d < 0 ? [group(j), group(i)] : [group(i), group(j)]; // a queda arriba de b
  const g1 = model.slice(a[0], a[1]), g2 = model.slice(b[0], b[1]);
  model.splice(a[0], b[1] - a[0], ...g2, ...g1);
  const target = d < 0 ? a[0] + g2.length - 1 : a[0] + g2.length + g1.length - 1;
  selIdx = target; commit(); renderCards();
  $('cards').children[target].querySelector(`.card__tools .icon-btn:nth-child(${d < 0 ? 1 : 2})`)?.focus();
}
function remove(i) {
  const [b] = model.splice(i, 1);
  selIdx = Math.min(i, model.length - 1); commit(); renderCards();
  const [title] = BLOCK_INFO[b.type] || ['Bloque'];
  toast(`Quitaste: ${title}`, ['Deshacer', () => { model.splice(i, 0, b); selIdx = i; commit(); renderCards(); }]);
}
function insertBlock2(at, b, then) {
  model.splice(at, 0, b); selIdx = at; commit(); renderCards();
  const card = $('cards').children[at];
  card.scrollIntoView({ block: 'nearest' });
  then?.(card);
}
// Paleta: agrega debajo del bloque seleccionado; si no hay, antes del avance y corte del final.
$('adder').append(...ADD.map(([type, label, hint]) => {
  const b = el('button', { type: 'button', title: hint }, icon(BLOCK_INFO[type][1]), el('span', { textContent: label }));
  b.onclick = () => addBlock(type);
  return b;
}));
function addBlock(type) {
  let at = selIdx >= 0 ? selIdx + 1 : model.length;
  if (selIdx < 0) while (at > 0 && ['feed', 'cut', 'drawer', 'setup'].includes(model[at - 1].type)) at--;
  const cp = cfg.codepage;
  const make = {
    text: () => BLOCKS.make('text', { text: '' }), cols: () => BLOCKS.make('cols', { left: 'Producto', right: '$0.00', fill: '.' }),
    sep: () => BLOCKS.make('sep', { ch: '-' }), feed: () => BLOCKS.make('feed', { n: 2 }, cp),
    barcode: () => BLOCKS.make('barcode', { type: 'CODE128', data: '12345678', height: 80, width: 2, hri: 'below', centered: true }, cp),
    qr: () => BLOCKS.make('qr', { data: 'https://ejemplo.mx', size: 6, level: 'M', centered: true }, cp),
    image: () => BLOCKS.make('image', { width: Math.min(cfg.width, 384), mode: 'thr', centered: true }, cp),
    cut: () => BLOCKS.make('cut', { partial: true }, cp), drawer: () => BLOCKS.make('drawer', {}, cp),
  }[type]();
  insertBlock2(at, make, (card) => {
    const first = card.querySelector('.run, input:not([type=file]):not([type=checkbox]), select');
    if (type === 'image') card.querySelector('input[type=file]')?.click();
    else if (first) { first.focus(); first.select?.(); }
    else card.focus();
  });
}

// Copiar como…: para pegar el ticket en tu propio código
const hx = (v) => v.toString(16).padStart(2, '0');
const rows = (arr, per) => Array.from({ length: Math.ceil(arr.length / per) }, (_, k) => arr.slice(k * per, k * per + per));
const FORMATS = {
  text: ['Texto ESC/POS', () => (editing && cfg.editMode === 'pro' ? $('src').value : ESCPOS.toText(cur.bytes, cfg.codepage))],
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
  $('insertMenu').hidden = true; $('insertBtn').setAttribute('aria-expanded', false);
}
$('copyBtn').onclick = () => {
  const open = $('copyMenu').hidden;
  closeMenus();
  $('copyMenu').hidden = !open; $('copyBtn').setAttribute('aria-expanded', open);
  if (open) $('copyMenu').querySelector('button').focus();
};
$('copyMenu').onclick = (e) => { const b = e.target.closest('[data-fmt]'); if (b) { closeMenus(); copyAs(b.dataset.fmt); $('copyBtn').focus(); } };
$('copyMenu').addEventListener('keydown', (e) => menuKeys(e, $('copyMenu')));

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
  loadMode(); render();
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
  if (!e.target.closest('#printPop, #printBtn, #copyMenu, #copyBtn, #insertMenu, #insertBtn')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (!$('printPop').hidden || !$('copyMenu').hidden || !$('insertMenu').hidden)) {
    const back = !$('insertMenu').hidden ? 'insertBtn' : !$('copyMenu').hidden ? 'copyBtn' : null;
    closeMenus(); if (back) $(back).focus(); return;
  }
  if (e.key === 'Escape' && !$('toolForm').hidden) return closeTool();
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
