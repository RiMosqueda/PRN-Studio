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
    let s, y = 0, line = [], lx = 0, gfx = null;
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
      line.push({ type: 'text', c, x: lx, w, h: f.h * s.sy, sx: s.sx, sy: s.sy, bold: s.bold, ul: s.ul, inv: s.inv });
      lx += (f.w + s.cs) * s.sx;
    }
    function block(bmp) {
      if (line.length) flush();
      ops.push({ ...bmp, x: s.margin + alignOff(bmp.w), y });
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
      for (const c of text) { ops.push({ type: 'text', c, x, y, w: f.w, h: f.h, sx: 1, sy: 1, bold: false, ul: 0, inv: false }); x += f.w; }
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
      ops.push({ ...bitmap(bw, s.bh, (x) => bits[Math.floor(x / s.bw)] === '1'), x: x0, y });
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
            line.push({ ...bmp, x: lx }); lx += bmp.w;
            i = off + cols * bpc; break;
          }
          case '&': { // definir caracteres de usuario: se omite
            const h = p; let pos = i + 5;
            for (let k = b(3); k <= b(4); k++) pos += 1 + bytes[pos] * h;
            warn('Caracteres definidos por usuario (ESC &) ignorados'); i = pos; break;
          }
          case 'i': case 'm': flush(0); ops.push({ type: 'cut', y }); i += 2; break;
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
          case 'V': flush(0); ops.push({ type: 'cut', y }); i += p === 65 || p === 66 ? 4 : 3; break;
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

  const api = { layout, CODEPAGES };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ESCPOS = api;
})(this);
