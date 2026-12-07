/* global ESCPOS, JsBarcode, qrcode */
const DEF = { width: 512, dpi: 180, margin: 28, codepage: 'cp437', fit: true, zoom: 1.5, font: '"Courier New", monospace',
  heavy: false, paper: '#fffdf6', ink: '#1b1b1b', cuts: true, ruler: false, vprinter: true, vport: 9100, vlan: false };
let cfg = { ...DEF, ...JSON.parse(localStorage.getItem('cfg') || '{}') };
let bytes = null, fileName = '';
const $ = (id) => document.getElementById(id);
const canvas = document.createElement('canvas');

for (const [v, label] of Object.entries(ESCPOS.CODEPAGES)) $('codepage').add(new Option(label, v));

function syncForm() {
  for (const k of Object.keys(DEF)) $(k)[typeof DEF[k] === 'boolean' ? 'checked' : 'value'] = cfg[k];
  const p = `${cfg.width},${cfg.dpi},${cfg.margin}`;
  $('preset').value = [...$('preset').options].some((o) => o.value === p) ? p : '';
  $('zoom').disabled = cfg.fit;
}
function save() { localStorage.setItem('cfg', JSON.stringify(cfg)); syncForm(); render(); printer(); }

// Impresora virtual (solo dentro de Electron)
async function printer() {
  if (!window.prn) return;
  $('vstatus').textContent = await window.prn.setPrinter({ port: cfg.vprinter ? cfg.vport : 0, lan: cfg.vlan });
}
if (window.prn) {
  $('vbox').hidden = false;
  $('vjobs').onclick = () => window.prn.openJobs();
  // El estado de inicio lo guarda el sistema operativo, no localStorage.
  window.prn.login().then((on) => { $('login').checked = on; });
  $('login').onchange = async (e) => { e.target.checked = await window.prn.login(e.target.checked).catch(() => !e.target.checked); };
  printer();
}

for (const k of Object.keys(DEF)) {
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
$('reset').onclick = () => { cfg = { ...DEF }; save(); };

async function load(file) {
  bytes = new Uint8Array(await file.arrayBuffer());
  fileName = file.name;
  $('file').textContent = `${file.name} — ${bytes.length.toLocaleString()} bytes`;
  $('png').disabled = false;
  render();
}
$('open').onclick = () => $('input').click();
$('input').onchange = (e) => e.target.files[0] && load(e.target.files[0]);
const main = $('main');
main.ondragover = (e) => { e.preventDefault(); main.classList.add('drag'); };
main.ondragleave = () => main.classList.remove('drag');
main.ondrop = (e) => { e.preventDefault(); main.classList.remove('drag'); if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]); };

$('png').onclick = () => canvas.toBlob((blob) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName.replace(/\.[^.]*$/, '') + '.png';
  a.click();
});

function render() {
  if (!bytes) return;
  const r = ESCPOS.layout(bytes, cfg, { JsBarcode, qrcode });
  const top = cfg.ruler ? 26 : 0, pad = 20, W = r.width + 2 * cfg.margin, H = r.height + top + 2 * pad;
  const zoom = cfg.fit ? Math.min((main.clientWidth - 60) / W, (main.clientHeight - 60) / H) : cfg.zoom; // 60 = padding de <main>
  let k = zoom * devicePixelRatio;
  // shortcut: Chromium limita el canvas a ~32k px de alto; tickets muy largos se ven con menos zoom. Partir en varios canvas si molesta.
  if (H * k > 32000) k = 32000 / H;
  canvas.width = Math.ceil(W * k); canvas.height = Math.ceil(H * k);
  canvas.style.width = canvas.width / devicePixelRatio + 'px';
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.scale(k, k);
  ctx.fillStyle = cfg.paper; ctx.fillRect(0, 0, W, H);
  ctx.translate(cfg.margin, pad + top);
  ctx.textBaseline = 'top';

  if (cfg.ruler) {
    ctx.fillStyle = '#c33'; ctx.font = `10px sans-serif`;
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

  main.replaceChildren(canvas);
  $('log').replaceChildren(...(r.log.length ? r.log : [['Ninguno', 0]]).map(([m, n]) => {
    const li = document.createElement('li'); li.textContent = n > 1 ? `${m} (×${n})` : m; return li;
  }));
}

window.prn?.onOpen((f) => load(new File([f.data], f.name))); // archivo abierto desde Finder
window.addEventListener('resize', () => cfg.fit && render());
syncForm();
