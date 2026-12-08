/* Modo Fácil: el ticket como lista de bloques (texto, línea, código, imagen, corte…).
   Sin pérdida: cada bloque guarda sus bytes originales y el estado de la impresora con que empezaba;
   solo se regenera lo que el usuario cambia. Si se mueven bloques, se agregan los comandos necesarios
   para que cada uno se imprima igual que antes (ESC/POS arrastra negrita, alineación… de un renglón al otro). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./escpos'), require('./tools'));
  else root.BLOCKS = factory(root.ESCPOS, root.TOOLS);
})(typeof self !== 'undefined' ? self : this, function (ESCPOS, TOOLS) {
  const STYLE = ['align', 'bold', 'under', 'inv', 'w', 'h', 'font'];
  const TRACK = [...STYLE, 'cp', 'bh', 'bw', 'hri'];
  const reset = (cp) => ({ align: 0, bold: 0, under: 0, inv: 0, w: 1, h: 1, font: 0, cp, bh: 162, bw: 3, hri: 0 });
  const same = (a, b, props) => props.every((p) => a[p] === b[p]);

  // Efecto de un comando en el estado que seguimos (el resto no cambia nada que se vea en estos bloques).
  function apply(s, b, i, start) {
    const c = b[i], k = b[i + 1], n = b[i + 2] || 0;
    if (c === 0x1b) switch (k) {
      case 0x40: return reset(start);
      case 0x21: return { ...s, font: n & 1, bold: (n >> 3) & 1, h: n & 16 ? 2 : 1, w: n & 32 ? 2 : 1, under: (n >> 7) & 1 };
      case 0x45: case 0x47: return { ...s, bold: n & 1 };
      case 0x2d: return { ...s, under: n % 48 ? 1 : 0 };
      case 0x61: return { ...s, align: Math.min(2, n % 48) };
      case 0x4d: return { ...s, font: (n % 48) & 1 };
      case 0x74: return ESCPOS.ESC_T[n] ? { ...s, cp: ESCPOS.ESC_T[n] } : s;
    }
    if (c === 0x1d) switch (k) {
      case 0x21: return { ...s, w: ((n >> 4) & 7) + 1, h: (n & 7) + 1 };
      case 0x42: return { ...s, inv: n & 1 };
      case 0x68: return { ...s, bh: n };
      case 0x77: return { ...s, bw: n };
      case 0x48: return { ...s, hri: (n % 48) & 3 };
    }
    return s;
  }
  const isCmd = (c) => c === 0x1b || c === 0x1d || c === 0x1c || c === 0x10;
  function simulate(s, bytes, start) {
    for (let i = 0; i < bytes.length;) {
      if (isCmd(bytes[i])) { s = apply(s, bytes, i, start); i = ESCPOS.cmdEnd(bytes, i); } else i++;
    }
    return s;
  }

  // Comandos para pasar del estado `from` a `to` (solo las propiedades pedidas).
  function transition(from, to, props) {
    const out = [];
    const has = (p) => props.includes(p) && to[p] != null && from[p] !== to[p];
    if (has('align')) out.push(0x1b, 0x61, to.align);
    if (has('font')) out.push(0x1b, 0x4d, to.font);
    if (has('bold')) out.push(0x1b, 0x45, to.bold);
    if (has('under')) out.push(0x1b, 0x2d, to.under);
    if (has('inv')) out.push(0x1d, 0x42, to.inv);
    if (has('w') || has('h')) out.push(0x1d, 0x21, ((to.w - 1) << 4) | (to.h - 1));
    if (has('cp') && TOOLS.CODEPAGE_N[to.cp] !== undefined) out.push(0x1b, 0x74, TOOLS.CODEPAGE_N[to.cp]);
    if (has('bh')) out.push(0x1d, 0x68, to.bh);
    if (has('bw')) out.push(0x1d, 0x77, to.bw);
    if (has('hri')) out.push(0x1d, 0x48, to.hri);
    const st = { ...from };
    for (const p of props) if (to[p] != null) st[p] = to[p];
    return { bytes: out, st };
  }

  const STYLE_CMDS = { 0x1b: [0x21, 0x45, 0x47, 0x2d, 0x61, 0x4d], 0x1d: [0x21, 0x42, 0x68, 0x77, 0x48] };
  const isStyle = (c, k) => !!STYLE_CMDS[c]?.includes(k);
  // Qué hace cada comando que no es de estilo.
  function classify(b, i) {
    const c = b[i], k = String.fromCharCode(b[i + 1]);
    if (c === 0x1b) return { d: 'feed', J: 'feed', '*': 'bitline', i: 'cut', m: 'cut', p: 'drawer', $: 'pos', '\\': 'pos' }[k] || 'setup';
    if (c === 0x1d) {
      if (k === '(' || k === '8') {
        const kind = String.fromCharCode(b[i + 2]), fn = b[i + (k === '8' ? 8 : 6)];
        if (kind === 'k') return fn === 81 ? 'qr' : 'store';
        if (kind === 'L') return fn === 50 || fn === 51 ? 'image' : fn === 112 || fn === 67 || fn === 83 ? 'store' : 'setup';
        return 'setup';
      }
      return { k: 'barcode', v: 'image', V: 'cut', '/': 'image' }[k] || 'setup';
    }
    if (c === 0x1c && k === 'p') return 'image';
    return 'setup';
  }

  const decodeCache = {};
  function decode(byte, cp) {
    const t = (decodeCache[cp] ||= []);
    if (t[byte] === undefined) {
      const s = byte === 0x09 ? '\t' : ESCPOS.toText(Uint8Array.of(byte), cp);
      t[byte] = s === '{{' ? '{' : s.length === 1 ? s : null; // null: byte sin carácter imprimible
    }
    return t[byte];
  }
  const cols = (width, font, w) => Math.max(1, Math.floor(width / (font ? 9 : 12) / (w || 1)));

  /* ---------- bytes → bloques ---------- */
  function parse(bytes, { cp, width = 512 }) {
    const blocks = [], n = bytes.length;
    let s = reset(cp), i = 0, pend = null, line = null;
    const start = (at, extra) => { // el bloque empieza donde empezaron los comandos pendientes
      const o = pend ? { a: pend.a, st0: pend.st, locked: pend.locked } : { a: at, st0: s };
      pend = null;
      const b = { ...extra, a: o.a, st0: o.st0 };
      if (o.locked) b.locked = true;
      blocks.push(b);
      return b;
    };
    const endLine = () => { line = null; };
    while (i < n) {
      const c = bytes[i];
      if (c === 0x0a) {
        if (line) { line.z = i + 1; line.lf = true; endLine(); }
        else {
          const prev = blocks.at(-1);
          if (!pend && prev && prev.type === 'feed' && prev.lf && prev.z === i) { prev.n++; prev.z = i + 1; }
          else start(i, { type: 'feed', lf: true, n: 1, z: i + 1 });
        }
        i++; continue;
      }
      if (isCmd(c) && i + 1 < n) {
        const z = ESCPOS.cmdEnd(bytes, i), k = bytes[i + 1], s2 = apply(s, bytes, i, cp);
        if (c !== 0x10 && isStyle(c, k)) {
          if (line) line.z = z; else if (!pend) pend = { a: i, st: s };
          s = s2; i = z; continue;
        }
        const kind = c === 0x10 ? 'setup' : classify(bytes, i);
        if (line && (kind === 'setup' || kind === 'pos')) { line.locked = true; line.z = z; s = s2; i = z; continue; }
        if (line) endLine();
        if (kind === 'store' || kind === 'pos') { // se imprimen con lo que sigue (QR, imagen guardada, texto en posición)
          if (!pend) pend = { a: i, st: s };
          if (kind === 'pos') pend.locked = true;
          s = s2; i = z; continue;
        }
        if (kind === 'setup') {
          const prev = blocks.at(-1);
          if (!pend && prev && prev.type === 'setup' && prev.z === i) prev.z = z;
          else start(i, { type: 'setup', z });
          s = s2; i = z; continue;
        }
        let end = z;
        if (kind === 'bitline') { // ESC * forma un renglón de imagen hasta el LF
          let j = z; if (bytes[j] === 0x0d) j++;
          if (bytes[j] === 0x0a) end = j + 1;
          const prev = blocks.at(-1);
          if (!pend && prev && prev.type === 'image' && prev.bit && prev.z === i) { prev.z = end; s = s2; i = end; continue; }
        }
        const b = start(i, { type: kind === 'bitline' ? 'image' : kind, z: end, at: i, st: s });
        if (kind === 'bitline') b.bit = true;
        s = s2; i = end; continue;
      }
      // Texto (también HT); CR no se ve y se queda dentro del renglón.
      if (!line) {
        if (c < 0x20 && c !== 0x09 && c !== 0x0d) { // NUL, FF, CAN…: sin efecto visible
          const prev = blocks.at(-1);
          if (!pend && prev && prev.type === 'setup' && prev.z === i) prev.z = i + 1; else start(i, { type: 'setup', z: i + 1 });
          i++; continue;
        }
        line = start(i, { type: 'text', runs: [], lf: false, z: i });
      }
      if (c === 0x0d) { line.z = i + 1; i++; continue; }
      const ch = c < 0x20 && c !== 0x09 ? null : decode(c, s.cp);
      if (ch === null) line.locked = true;
      const st = { cp: s.cp }; for (const p of STYLE) st[p] = s[p];
      const last = line.runs.at(-1);
      if (last && same(last.st, st, [...STYLE, 'cp'])) last.text += ch ?? '�';
      else line.runs.push({ text: ch ?? '�', st });
      line.z = i + 1; i++;
    }
    if (pend) start(n, { type: 'setup', z: n });

    for (const b of blocks) {
      b.raw = bytes.slice(b.a, b.z);
      if (b.type === 'barcode') readBarcode(b, bytes);
      if (b.type === 'qr') readQr(b);
      if (b.type === 'feed' && !b.lf) b.n = bytes[b.at + 1] === 0x64 ? Math.max(1, bytes[b.at + 2]) : Math.max(1, Math.round(bytes[b.at + 2] / 30));
      if (b.type === 'cut') { const k = bytes[b.at + 1], m = bytes[b.at + 2]; b.partial = k !== 0x56 || [1, 49, 66].includes(m); }
      if (b.type === 'text' && !b.locked) recognize(b, width);
      delete b.a; delete b.z; delete b.at; delete b.st;
    }
    return blocks;
  }

  const BC_TYPES = { 0: 'UPC', 65: 'UPC', 2: 'EAN13', 67: 'EAN13', 3: 'EAN8', 68: 'EAN8', 4: 'CODE39', 69: 'CODE39', 5: 'ITF', 70: 'ITF', 73: 'CODE128' };
  function readBarcode(b, bytes) {
    const i = b.at, m = bytes[i + 2];
    let data;
    if (m <= 6) { let e = i + 3; while (e < bytes.length && bytes[e]) e++; data = bytes.slice(i + 3, e); }
    else data = bytes.slice(i + 4, i + 4 + bytes[i + 3]);
    let txt = String.fromCharCode(...data), type = BC_TYPES[m];
    if (type === 'CODE128') { if (txt.startsWith('{B') && !txt.slice(2).includes('{')) txt = txt.slice(2); else type = null; }
    b.params = { type, data: txt, height: b.st.bh, width: b.st.bw, hri: ['none', 'above', 'below', 'both'][b.st.hri], centered: b.st.align === 1 };
    if (!type) b.locked = true; // CODE93, Codabar, CODE128 con otros juegos: solo en modo ESC/POS
  }
  function readQr(b) {
    const r = b.raw, p = { data: '', size: 3, level: 'L', centered: b.st0.align === 1 };
    for (let i = 0; i < r.length;) {
      if (r[i] === 0x1d && r[i + 1] === 0x28 && r[i + 2] === 0x6b) {
        const len = r[i + 3] | (r[i + 4] << 8), fn = r[i + 6];
        if (fn === 67) p.size = r[i + 7];
        if (fn === 69) p.level = 'LMQH'[r[i + 7] - 48] || 'L';
        if (fn === 80) p.data = [...r.slice(i + 8, i + 5 + len)].map((v) => decode(v, b.st0.cp) ?? '').join('');
      }
      if (r[i] === 0x1b && r[i + 1] === 0x61) p.centered = r[i + 2] % 48 === 1;
      i = isCmd(r[i]) ? ESCPOS.cmdEnd(r, i) : i + 1;
    }
    b.params = p;
  }
  // Renglones conocidos: línea separadora y "producto … precio" a todo lo ancho.
  function recognize(b, width) {
    if (b.runs.length !== 1) return;
    const { text, st } = b.runs[0], full = cols(width, st.font, st.w);
    let m = /^([-=*_.~])\1{7,}$/.exec(text);
    if (m) { b.type = 'sep'; b.params = { ch: m[1] }; return; }
    m = /^(\S(?:.*?\S)?) (?:(\.+) | +)(\S(?:.*\S)?)$/.exec(text);
    if (m && [...text].length === full && !m[3].includes('  ')) b.type = 'cols', b.params = { left: m[1], right: m[3], fill: m[2] ? '.' : ' ' };
  }

  /* ---------- bloques → bytes ---------- */
  const enc = (text, cp) => [...ESCPOS.toBytes(TOOLS.esc(text).replace(/\t/g, '{HT}'), cp)];
  // Bloques de texto editados: se generan con el estado actual para que se vean como en la tarjeta.
  function genText(b, s, ctx) {
    const out = [];
    let runs = b.runs;
    const st0 = runs[0]?.st || { ...reset(s.cp), cp: null };
    if (b.type === 'sep') runs = [{ text: b.params.ch.repeat(cols(ctx.width, st0.font, st0.w)), st: st0 }];
    if (b.type === 'cols') {
      const t = TOOLS.twoColumns(b.params.left, b.params.right, cols(ctx.width, st0.font, st0.w), b.params.fill);
      runs = [{ text: t.replace(/\{LF\}\n$/, '').replace(/\{\{/g, '{'), st: st0 }]; // twoColumns devuelve texto escapado
    }
    for (const r of runs) {
      const t = transition(s, { ...r.st, cp: r.st.cp ?? s.cp }, [...STYLE, 'cp']);
      out.push(...t.bytes, ...enc(r.text, t.st.cp));
      s = t.st;
    }
    if (b.lf !== false) out.push(0x0a);
    return { bytes: out, st: s };
  }
  const TEXTLIKE = new Set(['text', 'sep', 'cols']);

  // ranges (opcional): se llena con [inicio, fin) en bytes de cada bloque, para saber qué bloque dibujó cada parte del ticket.
  function build(blocks, ctx, ranges) {
    const out = [];
    let s = reset(ctx.cp);
    for (const b of blocks) {
      const from = out.length;
      if (TEXTLIKE.has(b.type) && b.dirty) {
        const r = genText(b, s, ctx);
        out.push(...r.bytes); s = r.st;
      } else {
        if (b.st0) { const t = transition(s, b.st0, TRACK); out.push(...t.bytes); s = { ...b.st0 }; }
        out.push(...b.raw);
        s = simulate(s, b.raw, ctx.cp);
      }
      ranges?.push([from, out.length]);
    }
    return Uint8Array.from(out);
  }

  /* ---------- bloques nuevos o editados (los que no son texto se regeneran al momento) ---------- */
  const NORMAL = (cp = null) => ({ align: 0, bold: 0, under: 0, inv: 0, w: 1, h: 1, font: 0, cp });
  function make(type, p = {}, cp = 'cp437') {
    if (type === 'text') return { type, dirty: true, lf: true, runs: [{ text: p.text ?? '', st: { ...NORMAL(), ...p.st } }] };
    if (type === 'sep') return { type, dirty: true, lf: true, params: { ch: p.ch || '-' }, runs: [{ text: '', st: NORMAL() }] };
    if (type === 'cols') return { type, dirty: true, lf: true, params: { left: p.left ?? '', right: p.right ?? '', fill: p.fill ?? '.' }, runs: [{ text: '', st: NORMAL() }] };
    const b = { type, params: { ...p } };
    regen(b, cp);
    return b;
  }
  // Regenera los bytes de un bloque que no es de texto a partir de sus parámetros (lanza Error si no son válidos).
  function regen(b, cp = 'cp437') {
    const p = b.params || {};
    let txt;
    if (b.type === 'feed') txt = TOOLS.feed(p.n ?? b.n ?? 1), b.n = Number(p.n ?? b.n), b.lf = false;
    else if (b.type === 'cut') txt = `{GS}V{${p.partial ? 66 : 65}}{0}\n`, b.partial = !!p.partial;
    else if (b.type === 'drawer') txt = '{ESC}p{0}{25}{250}\n';
    else if (b.type === 'barcode') txt = TOOLS.barcode(p);
    else if (b.type === 'qr') txt = TOOLS.qr(p, cp);
    else if (b.type === 'image') { // ya convertido (raster) por quien llama; sin imagen todavía, no imprime nada
      if (!p.text) { b.raw = new Uint8Array(0); b.st0 = null; return; }
      txt = p.text;
    }
    else return;
    // Sin centrar: alinear a la izquierda explícitamente, para no heredar la alineación del renglón anterior.
    if (['barcode', 'qr', 'image'].includes(b.type) && !p.centered) txt = '{ESC}a{0}' + txt;
    b.raw = ESCPOS.toBytes(txt, cp);
    b.st0 = null; // se imprime igual en cualquier estado: no hace falta preparar nada
    delete b.locked;
  }
  // Marca un bloque de texto como editado: a partir de ahora se genera desde sus campos.
  const touch = (b) => { b.dirty = true; };

  return { parse, build, make, regen, touch, cols, reset, TRACK, STYLE };
});
