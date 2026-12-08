// Intérprete ESC/POS → lista de operaciones de dibujo (texto por celda y bitmaps 1-bit).
// Unidades: puntos de impresora (dots). Pensado para Bixolon SRP-350plusIII (180 dpi, 512 dots).
(function (root) {
  'use strict';

  const HI = {
    cp437: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
    cp850: 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
  };
  HI.cp858 = HI.cp850.slice(0, 0x55) + '€' + HI.cp850.slice(0x56); // 0xD5: ı → €
  const ESC_T = { 0: 'cp437', 2: 'cp850', 16: 'cp1252', 19: 'cp858' };
  const CODEPAGES = { cp437: 'PC437 (USA)', cp850: 'PC850 (Multilingüe)', cp858: 'PC858 (Euro)', cp1252: 'WPC1252 (Windows Latin)' };

  function table(cp) {
    if (!HI[cp] && cp === 'cp1252') HI.cp1252 = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 128 }, (_, i) => i + 128));
    return HI[cp] || HI.cp437;
  }

  const BARCODES = { 0: 'UPC', 1: 'UPCE', 2: 'EAN13', 3: 'EAN8', 4: 'CODE39', 5: 'ITF', 6: 'codabar',
    65: 'UPC', 66: 'UPCE', 67: 'EAN13', 68: 'EAN8', 69: 'CODE39', 70: 'ITF', 71: 'codabar', 72: 'CODE93', 73: 'CODE128' };
  const QR_EC = { 48: 'L', 49: 'M', 50: 'Q', 51: 'H' };

  function bitmap(w, h, get) {
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = get(x, y) ? 1 : 0;
    return { type: 'bmp', w, h, data };
  }
  // Raster por filas (GS v 0, GS ( L): MSB = punto de la izquierda.
  function raster(src, off, w, h, sx, sy) {
    const wb = Math.ceil(w / 8);
    return bitmap(w * sx, h * sy, (x, y) => {
      x = Math.floor(x / sx); y = Math.floor(y / sy);
      return src[off + y * wb + (x >> 3)] & (0x80 >> (x & 7));
    });
  }

  /**
   * @param {Uint8Array} bytes  contenido del .prn
   * @param {{width:number, dpi:number, codepage:string}} cfg
   * @param {{JsBarcode?:Function, qrcode?:Function}} libs
   * @returns {{width:number, height:number, ops:object[], log:[string, number][]}}
   */
  function layout(bytes, cfg, libs = {}) {
    const W = cfg.width, ops = [], log = new Map();
    const warn = (m) => log.set(m, (log.get(m) || 0) + 1);
    let s, y = 0, line = [], lx = 0, gfx = null, at = 0; // at: byte donde empieza el comando o carácter actual (src de cada trazo)
    const qr = { size: 3, ec: 'M', data: null };

    const reset = () => {
      s = { fontB: false, bold: false, ul: 0, sx: 1, sy: 1, inv: false, align: 0, ls: Math.round(cfg.dpi / 6),
        margin: 0, area: W, cs: 0, cp: cfg.codepage, hriPos: 0, hriFont: 0, bh: 162, bw: 3, tabs: null };
      line = []; lx = 0;
    };
    reset();
    const font = (b) => (b ? { w: 9, h: 17 } : { w: 12, h: 24 });
    const alignOff = (w) => Math.max(0, s.align === 1 ? Math.floor((s.area - w) / 2) : s.align === 2 ? s.area - w : 0);

    function flush(feed) {
      const lh = line.reduce((m, it) => Math.max(m, it.h), 0);
      const lw = line.reduce((m, it) => Math.max(m, it.x + it.w), 0);
      const dx = s.margin + alignOff(lw);
      for (const it of line) ops.push({ ...it, x: it.x + dx, y: y + lh - it.h });
      y += Math.max(lh, feed ?? s.ls);
      line = []; lx = 0;
    }
    function addChar(c) {
      const f = font(s.fontB), w = f.w * s.sx;
      if (lx + w > s.area && line.length) flush();
      line.push({ type: 'text', src: at, c, x: lx, w, h: f.h * s.sy, sx: s.sx, sy: s.sy, bold: s.bold, ul: s.ul, inv: s.inv });
      lx += (f.w + s.cs) * s.sx;
    }
    function block(bmp) {
      if (line.length) flush();
      ops.push({ ...bmp, src: at, x: s.margin + alignOff(bmp.w), y });
      y += bmp.h;
    }
    function textLine(str) {
      if (line.length) flush();
      for (const c of str) addChar(c);
      flush();
    }
    function hri(x0, bw, text) {
      const f = font(s.hriFont & 1);
      let x = x0 + Math.floor((bw - text.length * f.w) / 2);
      for (const c of text) { ops.push({ type: 'text', src: at, c, x, y, w: f.w, h: f.h, sx: 1, sy: 1, bold: false, ul: 0, inv: false }); x += f.w; }
      y += f.h;
    }
    function barcode(fmt, raw) {
      let text = String.fromCharCode(...raw);
      if (fmt === 'CODE128') {
        // shortcut: se ignoran los cambios de juego {A/{B/{C y se deja que JsBarcode elija; el ancho puede diferir ligeramente del real.
        text = text.replace(/\{[ABC]/g, '').replace(/\{\{/g, '{');
      }
      const o = {};
      try { libs.JsBarcode(o, text, { format: fmt }); } catch (e) { /* datos inválidos */ }
      const bits = (o.encodings || []).map((e) => e.data).join('');
      if (!bits) { warn(`Código de barras ${fmt} inválido: "${text}"`); return textLine(`[${fmt}: ${text}]`); }
      if (line.length) flush();
      const bw = bits.length * s.bw, x0 = s.margin + alignOff(bw);
      if (s.hriPos & 1) hri(x0, bw, text);
      ops.push({ ...bitmap(bw, s.bh, (x) => bits[Math.floor(x / s.bw)] === '1'), src: at, x: x0, y });
      y += s.bh;
      if (s.hriPos & 2) hri(x0, bw, text);
    }
    function printQr() {
      if (!qr.data) return;
      const q = libs.qrcode(0, qr.ec);
      q.addData(qr.data); q.make();
      const n = q.getModuleCount(), z = qr.size;
      block(bitmap(n * z, n * z, (x, yy) => q.isDark(Math.floor(yy / z), Math.floor(x / z))));
    }
    function graphics(p) { // GS ( L / GS 8 L, p empieza en "m"
      const fn = p[1];
      if (fn === 112) {
        const bx = p[3], by = p[4], c = p[5], w = p[6] | (p[7] << 8), h = p[8] | (p[9] << 8);
        if (c === 49) gfx = raster(p, 10, w, h, bx === 2 ? 2 : 1, by === 2 ? 2 : 1);
        else warn('Gráficos en color ≠ 1 ignorados');
      } else if (fn === 50 || fn === 2) {
        if (gfx) block(gfx);
        gfx = null;
      } else if (fn === 69 || fn === 85) {
        warn('Imagen NV/descargada guardada en la impresora (no disponible en el archivo)');
        textLine('[Imagen guardada en impresora]');
      }
    }

    let i = 0;
    const n = bytes.length;
    const b = (k) => bytes[i + k] ?? 0;
    while (i < n) {
      at = i;
      const c = bytes[i];
      if (c >= 0x20) {
        addChar(c < 0x80 ? String.fromCharCode(c) : table(s.cp)[c - 0x80]);
        i++;
      } else if (c === 0x0A) { flush(); i++; }
      else if (c === 0x0C) { flush(); i++; }
      else if (c === 0x09) {
        const unit = (font(s.fontB).w + s.cs) * s.sx;
        const stops = s.tabs || Array.from({ length: 32 }, (_, k) => (k + 1) * 8);
        const next = stops.map((t) => t * unit).find((t) => t > lx);
        if (next !== undefined && next <= s.area) lx = next;
        i++;
      } else if (c === 0x10) { // DLE: consultas de estado en tiempo real
        i += b(1) === 0x14 ? 5 : b(1) === 0x04 || b(1) === 0x05 ? 3 : 1;
      } else if (c === 0x1B) { // ESC
        const cmd = String.fromCharCode(b(1)), p = b(2);
        switch (cmd) {
          case '@': reset(); i += 2; break;
          case '!': s.fontB = !!(p & 1); s.bold = !!(p & 8); s.sy = p & 16 ? 2 : 1; s.sx = p & 32 ? 2 : 1; s.ul = p & 128 ? 1 : 0; i += 3; break;
          case ' ': s.cs = p; i += 3; break;
          case '$': lx = p | (b(3) << 8); i += 4; break;
          case '\\': lx = Math.max(0, lx + ((p | (b(3) << 8)) << 16 >> 16)); i += 4; break;
          case '-': s.ul = p & 3; i += 3; break;
          case 'E': s.bold = !!(p & 1); i += 3; break;
          case 'G': s.bold = !!(p & 1); i += 3; break;
          case 'M': s.fontB = !!(p & 1); i += 3; break;
          case 'a': s.align = p & 3; i += 3; break;
          case '2': s.ls = Math.round(cfg.dpi / 6); i += 2; break;
          case '3': s.ls = p; i += 3; break;
          case 'J': flush(p); i += 3; break;
          case 'd': flush(p * s.ls); i += 3; break;
          case 't': if (ESC_T[p]) s.cp = ESC_T[p]; else warn(`Tabla de caracteres ESC t ${p} no soportada`); i += 3; break;
          case 'D': {
            const t = []; i += 2;
            while (i < n && bytes[i] !== 0) t.push(bytes[i++]);
            s.tabs = t.length ? t : null; i++; break;
          }
          case '*': {
            const m = p, cols = b(3) | (b(4) << 8), k = m >= 32 ? 24 : 8, bpc = k / 8, off = i + 5;
            const sx = m & 1 ? 1 : 2, sy = m >= 32 ? 1 : 3; // densidades a 180 dpi
            const bmp = bitmap(cols * sx, k * sy, (x, yy) => {
              x = Math.floor(x / sx); yy = Math.floor(yy / sy);
              return bytes[off + x * bpc + (yy >> 3)] & (0x80 >> (yy & 7));
            });
            line.push({ ...bmp, src: at, x: lx }); lx += bmp.w;
            i = off + cols * bpc; break;
          }
          case '&': { // definir caracteres de usuario: se omite
            const h = p; let pos = i + 5;
            for (let k = b(3); k <= b(4); k++) pos += 1 + bytes[pos] * h;
            warn('Caracteres definidos por usuario (ESC &) ignorados'); i = pos; break;
          }
          case 'i': case 'm': flush(0); ops.push({ type: 'cut', src: at, y }); i += 2; break;
          case 'p': i += 5; break; // abrir cajón
          case 'c': i += 4; break;
          case 'T': case 'R': case '%': case '?': case '=': case 'r': case 'U': case 'e': case 'u': case 'C': i += 3; break;
          case 'V': case '{': if (p & 1) warn(cmd === 'V' ? 'Rotación 90° no soportada' : 'Impresión invertida no soportada'); i += 3; break;
          case 'W': warn('Modo página no soportado'); i += 10; break;
          case 'L': warn('Modo página no soportado'); i += 2; break;
          case 'S': case 'v': case '<': i += 2; break;
          default: warn(`ESC 0x${b(1).toString(16)} desconocido`); i += 2;
        }
      } else if (c === 0x1C) { // FS
        const cmd = String.fromCharCode(b(1));
        if (cmd === 'p') { warn('Logo NV (FS p) guardado en la impresora'); textLine(`[Logo NV #${b(2)}]`); i += 4; }
        else if (cmd === 'q') {
          let pos = i + 3;
          for (let k = 0; k < b(2); k++) pos += 4 + (bytes[pos] | (bytes[pos + 1] << 8)) * (bytes[pos + 2] | (bytes[pos + 3] << 8)) * 8;
          i = pos;
        } else if (cmd === '.' || cmd === '&') i += 2;
        else if ('!-CSW'.includes(cmd)) i += cmd === 'S' ? 4 : 3;
        else { warn(`FS 0x${b(1).toString(16)} desconocido`); i += 2; }
      } else if (c === 0x1D) { // GS
        const cmd = String.fromCharCode(b(1)), p = b(2);
        switch (cmd) {
          case '!': s.sx = ((p >> 4) & 7) + 1; s.sy = (p & 7) + 1; i += 3; break;
          case 'B': s.inv = !!(p & 1); i += 3; break;
          case 'V': flush(0); ops.push({ type: 'cut', src: at, y }); i += p === 65 || p === 66 ? 4 : 3; break;
          case 'L': s.margin = p | (b(3) << 8); i += 4; break;
          case 'W': s.area = Math.min(W, p | (b(3) << 8)); i += 4; break;
          case 'H': s.hriPos = p & 3; i += 3; break;
          case 'h': s.bh = p || 1; i += 3; break;
          case 'w': s.bw = Math.max(1, p); i += 3; break;
          case 'f': s.hriFont = p; i += 3; break;
          case 'k': {
            let data;
            if (p <= 6) { let e = i + 3; while (e < n && bytes[e] !== 0) e++; data = bytes.subarray(i + 3, e); i = e + 1; }
            else { data = bytes.subarray(i + 4, i + 4 + b(3)); i += 4 + b(3); }
            if (BARCODES[p] && libs.JsBarcode) barcode(BARCODES[p], data);
            else { warn(`Código de barras tipo ${p} no soportado`); textLine(`[Código de barras ${p}]`); }
            break;
          }
          case 'v': { // GS v 0 m xL xH yL yH
            const m = b(3) & 3, wb = b(4) | (b(5) << 8), h = b(6) | (b(7) << 8);
            block(raster(bytes, i + 8, wb * 8, h, m & 1 ? 2 : 1, m & 2 ? 2 : 1));
            i += 8 + wb * h; break;
          }
          case '(': {
            const len = b(3) | (b(4) << 8), par = bytes.subarray(i + 5, i + 5 + len), sub = String.fromCharCode(p);
            if (sub === 'L') graphics(par);
            else if (sub === 'k' && par[0] === 49) { // QR
              const fn = par[1];
              if (fn === 67) qr.size = par[2] || 3;
              else if (fn === 69) qr.ec = QR_EC[par[2]] || 'M';
              else if (fn === 80) qr.data = String.fromCharCode(...par.subarray(3));
              else if (fn === 81 && libs.qrcode) printQr();
            } else if (sub === 'k') { if (par[1] === 81) { warn('Código 2D no soportado (solo QR)'); textLine('[Código 2D]'); } }
            i += 5 + len; break;
          }
          case '8': { // GS 8 L p1..p4
            const len = b(3) | (b(4) << 8) | (b(5) << 16) | (b(6) << 24);
            if (p === 0x4C) graphics(bytes.subarray(i + 7, i + 7 + len));
            i += 7 + len; break;
          }
          case '*': warn('Imagen descargada (GS *) no soportada'); i += 4 + p * b(3) * 8; break;
          case '/': textLine('[Imagen descargada]'); i += 3; break;
          case 'P': case '$': case '\\': i += 4; break;
          case 'b': case 'a': case 'r': case 'I': case 'T': case 'E': case 'C': i += 3; break;
          default: warn(`GS 0x${b(1).toString(16)} desconocido`); i += 2;
        }
      } else i++; // CR, CAN y demás controles: sin efecto visual
    }
    if (line.length) flush();
    return { width: W, height: y, ops, log: [...log] };
  }

  /* ---------- Texto ESC/POS editable, ida y vuelta sin pérdida ----------
     Texto normal tal cual; controles como {ESC} {GS} {LF}; bytes como {27} o {x1B}; "{" se escribe "{{";
     datos binarios largos como {hex:1B40...}. Los saltos de línea del texto son solo visuales (se ignoran). */
  const CTRL = ['NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'HT', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI',
    'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US'];
  const NAMES = Object.fromEntries(CTRL.map((s, i) => [s, i]));
  // Parámetros de longitud fija tras ESC/GS/FS + letra; se muestran como números.
  const ARGS = {
    0x1b: { '@': 0, '!': 1, ' ': 1, '$': 2, '\\': 2, '-': 1, E: 1, G: 1, M: 1, a: 1, 2: 0, 3: 1, J: 1, d: 1, t: 1, R: 1, '%': 1,
      '?': 1, '=': 1, r: 1, U: 1, e: 1, u: 1, C: 1, T: 1, V: 1, '{': 1, W: 8, L: 0, S: 0, v: 0, '<': 0, i: 0, m: 0, p: 3, c: 2 },
    0x1d: { '!': 1, B: 1, L: 2, W: 2, H: 1, h: 1, w: 1, f: 1, '/': 1, P: 2, $: 2, '\\': 2, b: 1, a: 1, r: 1, I: 1, T: 1, E: 1, C: 1 },
    0x1c: { p: 2, '.': 0, '&': 0, '!': 1, '-': 1, C: 1, S: 2, W: 1 },
  };
  const isText = (ch) => ch === ' ' || /[\p{L}\p{N}\p{P}\p{S}]/u.test(ch);
  // La tabla de caracteres cambia con ESC t n y vuelve a la inicial con ESC @; mismo criterio en ambos sentidos.
  function nextCp(tail, cp, start) {
    const L = tail.length;
    if (L >= 3 && tail[L - 3] === 0x1b && tail[L - 2] === 0x74 && ESC_T[tail[L - 1]]) return ESC_T[tail[L - 1]];
    if (L >= 2 && tail[L - 2] === 0x1b && tail[L - 1] === 0x40) return start;
    return cp;
  }

  function toText(bytes, cp) {
    const n = bytes.length, cps = new Array(n);
    for (let j = 0, cur = cp; j < n; j++) { cps[j] = cur; cur = nextCp(bytes.subarray(Math.max(0, j - 2), j + 1), cur, cp); }
    let out = '', i = 0;
    const chr = (j) => {
      const b = bytes[j];
      if (b === 0x7b) return '{{';
      if (b >= 0x20 && b < 0x7f) return String.fromCharCode(b);
      if (b >= 0x80 && isText(table(cps[j])[b - 0x80])) return table(cps[j])[b - 0x80];
      return b < 0x20 ? `{${CTRL[b]}}` : `{${b}}`;
    };
    const num = (k) => { let s = ''; for (const e = Math.min(n, i + k); i < e; i++) s += `{${bytes[i]}}`; return s; };
    const data = (len) => { // datos variables: hex si son binarios y largos, si no texto
      const end = Math.min(n, i + Math.max(0, len)), seg = bytes.subarray(i, end);
      const bin = seg.reduce((a, b) => a + (b < 0x20 || b > 0x7e ? 1 : 0), 0);
      if (seg.length > 32 && bin > seg.length * 0.3) {
        i = end;
        let h = '';
        for (let k = 0; k < seg.length; k += 32) h += '\n' + [...seg.subarray(k, k + 32)].map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');
        return `{hex:${h}\n}\n`;
      }
      let s = '';
      while (i < end) s += chr(i++);
      return s;
    };
    while (i < n) {
      const b = bytes[i];
      if ((b === 0x1b || b === 0x1d || b === 0x1c) && i + 1 < n) {
        const k = String.fromCharCode(bytes[i + 1]);
        out += `{${CTRL[b]}}` + chr(i + 1);
        i += 2;
        const fixed = ARGS[b][k];
        if (fixed !== undefined) out += num(fixed);
        else if (b === 0x1d && k === 'V') out += num(bytes[i] === 65 || bytes[i] === 66 ? 2 : 1);
        else if (b === 0x1b && k === 'D') { while (i < n && bytes[i] !== 0) out += num(1); out += num(1); }
        else if (b === 0x1b && k === '*') { const m = bytes[i], cols = bytes[i + 1] | (bytes[i + 2] << 8); out += num(3) + data(cols * (m >= 32 ? 3 : 1)); }
        else if (b === 0x1b && k === '&') {
          const y = bytes[i], c1 = bytes[i + 1], c2 = bytes[i + 2];
          out += num(3);
          for (let c = c1; c <= c2 && i < n; c++) { const x = bytes[i]; out += num(1) + data(x * y); }
        } else if (b === 0x1d && k === 'k') {
          const m = bytes[i];
          out += num(1);
          if (m <= 6) { let e = i; while (e < n && bytes[e] !== 0) e++; out += data(e - i) + num(1); }
          else { const len = bytes[i]; out += num(1) + data(len); }
        } else if (b === 0x1d && k === 'v') {
          const wb = bytes[i + 2] | (bytes[i + 3] << 8), h = bytes[i + 4] | (bytes[i + 5] << 8);
          out += chr(i++) + num(5) + data(wb * h);
        } else if (b === 0x1d && k === '(') {
          const len = bytes[i + 1] | (bytes[i + 2] << 8);
          out += chr(i++) + num(2) + num(Math.min(3, len)) + data(len - 3);
        } else if (b === 0x1d && k === '8') {
          const len = bytes[i + 1] | (bytes[i + 2] << 8) | (bytes[i + 3] << 16) | (bytes[i + 4] << 24);
          out += chr(i++) + num(4) + num(Math.min(3, len)) + data(len - 3);
        } else if (b === 0x1d && k === '*') { const x = bytes[i], y = bytes[i + 1]; out += num(2) + data(x * y * 8); }
        else if (b === 0x1c && k === 'q') {
          const imgs = bytes[i];
          out += num(1);
          for (let q = 0; q < imgs && i < n; q++) { const x = bytes[i] | (bytes[i + 1] << 8), y = bytes[i + 2] | (bytes[i + 3] << 8); out += num(4) + data(x * y * 8); }
        }
        // Comando desconocido: lo que sigue se muestra tal cual (sigue siendo sin pérdida).
        if ((b === 0x1d && k === 'V') || (b === 0x1b && (k === 'd' || k === 'J'))) out += '\n';
      } else if (b === 0x10 && [0x04, 0x05, 0x14].includes(bytes[i + 1])) {
        out += '{DLE}' + chr(i + 1);
        i += 2;
        out += num(bytes[i - 1] === 0x14 ? 3 : 1);
      } else {
        out += chr(i++);
        if (b === 0x0a) out += '\n';
      }
    }
    return out;
  }

  function toBytes(text, cp) {
    const out = [], rev = {};
    let cur = cp, i = 0, line = 1;
    const revOf = (c) => (rev[c] ??= new Map([...table(c)].map((ch, k) => [ch, k + 0x80])));
    const err = (m) => { throw new Error(`Línea ${line}: ${m}`); };
    const push = (b) => { out.push(b); cur = nextCp(out.slice(-3), cur, cp); };
    while (i < text.length) {
      const c = text[i];
      if (c === '\n') { line++; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '{') {
        if (text[i + 1] === '{') { push(0x7b); i += 2; continue; }
        const e = text.indexOf('}', i);
        if (e < 0) err('falta cerrar la llave "}"');
        const raw = text.slice(i + 1, e), tok = raw.trim();
        if (/^hex:/i.test(tok)) {
          const h = tok.slice(4).replace(/\s+/g, '');
          if (!/^([0-9a-f]{2})*$/i.test(h)) err('bloque {hex:…} con caracteres que no son hexadecimales');
          for (let k = 0; k < h.length; k += 2) push(parseInt(h.slice(k, k + 2), 16));
        } else if (/^\d+$/.test(tok)) {
          if (+tok > 255) err(`{${tok}} es mayor que 255`);
          push(+tok);
        } else if (/^x[0-9a-f]{2}$/i.test(tok)) push(parseInt(tok.slice(1), 16));
        else if (tok.toUpperCase() in NAMES) push(NAMES[tok.toUpperCase()]);
        else err(`no conozco {${tok}}`);
        line += (raw.match(/\n/g) || []).length;
        i = e + 1;
        continue;
      }
      const code = c.codePointAt(0);
      if (code >= 0x20 && code < 0x7f) push(code);
      else {
        const b = revOf(cur).get(c);
        if (b === undefined) err(`"${c}" no existe en la tabla ${CODEPAGES[cur] || cur}; usa {número} o cambia la tabla`);
        push(b);
      }
      i += c.length;
    }
    return Uint8Array.from(out);
  }

  /* Fin del comando que empieza en i (ESC/GS/FS/DLE): mismas longitudes que toText. Si no es comando, i + 1. */
  function cmdEnd(bytes, i) {
    const n = bytes.length, b = bytes[i];
    if (b === 0x10 && [0x04, 0x05, 0x14].includes(bytes[i + 1])) return Math.min(n, i + 2 + (bytes[i + 1] === 0x14 ? 3 : 1));
    if (!(b === 0x1b || b === 0x1d || b === 0x1c) || i + 1 >= n) return i + 1;
    const k = String.fromCharCode(bytes[i + 1]), at = (o) => bytes[j + o] || 0;
    let j = i + 2;
    const fixed = ARGS[b][k];
    if (fixed !== undefined) j += fixed;
    else if (b === 0x1d && k === 'V') j += at(0) === 65 || at(0) === 66 ? 2 : 1;
    else if (b === 0x1b && k === 'D') { while (j < n && bytes[j] !== 0) j++; j++; }
    else if (b === 0x1b && k === '*') j += 3 + (at(1) | (at(2) << 8)) * (at(0) >= 32 ? 3 : 1);
    else if (b === 0x1b && k === '&') { const y = at(0), c1 = at(1), c2 = at(2); j += 3; for (let c = c1; c <= c2 && j < n; c++) j += 1 + bytes[j] * y; }
    else if (b === 0x1d && k === 'k') { if (at(0) <= 6) { j++; while (j < n && bytes[j] !== 0) j++; j++; } else j += 2 + at(1); }
    else if (b === 0x1d && k === 'v') j += 6 + (at(2) | (at(3) << 8)) * (at(4) | (at(5) << 8)); // GS v 0 m xL xH yL yH
    else if (b === 0x1d && k === '(') j += 3 + (at(1) | (at(2) << 8));
    else if (b === 0x1d && k === '8') j += 5 + (at(1) | (at(2) << 8) | (at(3) << 16) | (at(4) << 24));
    else if (b === 0x1d && k === '*') j += 2 + at(0) * at(1) * 8;
    else if (b === 0x1c && k === 'q') { const imgs = at(0); j++; for (let q = 0; q < imgs && j < n; q++) j += 4 + ((bytes[j] | (bytes[j + 1] << 8)) * (bytes[j + 2] | (bytes[j + 3] << 8)) * 8); }
    return Math.min(n, j);
  }

  const api = { layout, toText, toBytes, cmdEnd, CODEPAGES, ESC_T };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ESCPOS = api;
})(this);
