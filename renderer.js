/* global ESCPOS, JsBarcode, qrcode */
const DEF = { width: 512, dpi: 180, margin: 28, codepage: 'cp437', fit: true, zoom: 1.5, font: '"Courier New", monospace',
  heavy: false, paper: '#fffdf6', ink: '#1b1b1b', cuts: true, ruler: false, vprinter: true, vport: 9100, vlan: false, panel: true };
let cfg = { ...DEF, ...JSON.parse(localStorage.getItem('cfg') || '{}') };
let cur = null; // { name, path, bytes } del ticket en pantalla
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
  $('panelBtn').setAttribute('aria-pressed', cfg.panel);
  $('panelBtn').setAttribute('aria-label', cfg.panel ? 'Ocultar ajustes' : 'Mostrar ajustes');
}
function save() { localStorage.setItem('cfg', JSON.stringify(cfg)); syncForm(); render(); printer(); }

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
$('reset').onclick = () => { cfg = { ...DEF, panel: cfg.panel }; save(); };
$('panelBtn').onclick = () => { cfg.panel = !cfg.panel; save(); };

/* ---------- Zoom ---------- */
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
$('zoomIn').onclick = () => { cfg.zoom = STEPS.find((s) => s > shownZoom + 0.005) ?? 4; cfg.fit = false; save(); };
$('zoomOut').onclick = () => { cfg.zoom = [...STEPS].reverse().find((s) => s < shownZoom - 0.005) ?? 0.25; cfg.fit = false; save(); };
$('fitBtn').onclick = () => { cfg.fit = !cfg.fit; if (!cfg.fit) cfg.zoom = Math.round(shownZoom * 100) / 100; save(); };
window.addEventListener('resize', () => cfg.fit && render());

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
  $('chip').onclick = () => { cfg.panel = true; save(); $('vprinter').focus(); };
  $('vjobs').onclick = () => api.openJobs();
  // El inicio con el sistema lo guarda el sistema operativo, no localStorage.
  api.login().then((on) => { $('login').checked = on; });
  $('login').onchange = async (e) => { e.target.checked = await api.login(e.target.checked).catch(() => !e.target.checked); };
}

/* ---------- Abrir archivos ---------- */
function show(name, bytes, path = null) {
  cur = { name, bytes, path };
  $('png').disabled = false;
  render();
  markSelected();
}
async function loadFile(file) { show(file.name, new Uint8Array(await file.arrayBuffer())); }
for (const id of ['open', 'open2']) $(id).onclick = () => $('input').click();
$('input').onchange = (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; };
document.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drag'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) stage.classList.remove('drag'); });
document.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('drag'); if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); });
api?.onOpen((f) => show(f.name, new Uint8Array(f.data), f.path)); // Finder, doble clic o ticket recibido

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
  if (cur?.path && paths.includes(cur.path)) { cur = null; $('png').disabled = true; $('docName').textContent = 'Sin ticket abierto'; $('docMeta').textContent = ''; render(); }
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

syncForm();
render();
printer();
refreshJobs();
