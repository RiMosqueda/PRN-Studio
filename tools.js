/* Generadores de las herramientas del editor: devuelven texto ESC/POS editable ({ESC}, {GS}…).
   Sin DOM, para probarlos con node (test.js). Los errores son mensajes para el usuario. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./escpos'));
  else root.TOOLS = factory(root.ESCPOS);
})(typeof self !== 'undefined' ? self : this, function (ESCPOS) {
  const esc = (s) => String(s).replace(/\{/g, '{{');
  const fail = (msg) => { throw new Error(msg); };
  const byteLen = (s, cp) => ESCPOS.toBytes(esc(s), cp).length;
  const center = (on, body) => (on ? `{ESC}a{1}${body}{ESC}a{0}` : body);
  const int = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) fail(`${name}: escribe un número entre ${min} y ${max}.`);
    return n;
  };

  const CODEPAGE_N = { cp437: 0, cp850: 2, cp858: 19, cp1252: 16 }; // valor de ESC t

  /* Columnas de texto que caben en el papel: fuente A = 12 puntos, fuente B = 9. */
  const columns = (width, fontB) => Math.floor(width / (fontB ? 9 : 12));

  function separator(ch, cols) {
    if ([...String(ch)].length !== 1) fail('Usa un solo carácter para la línea.');
    return esc(String(ch).repeat(cols)) + '{LF}\n';
  }

  // Texto a la izquierda y a la derecha de la misma línea; si no cabe, se recorta la izquierda.
  function twoColumns(left, right, cols, fill = ' ') {
    left = [...String(left)]; right = [...String(right)];
    if (right.length >= cols) fail(`El texto de la derecha no cabe en ${cols} columnas.`);
    const room = cols - right.length - 1;
    if (left.length > room) left = left.slice(0, room);
    const gap = cols - left.length - right.length;
    return esc(left.join('') + (gap > 1 ? ' ' + fill.repeat(gap - 2) + ' ' : ' '.repeat(gap)) + right.join('')) + '{LF}\n';
  }

  const BARCODES = {
    CODE128: { m: 73, test: /^[\x20-\x7e]{1,253}$/, hint: 'letras, números y signos sin acentos' },
    EAN13: { m: 67, test: /^\d{12,13}$/, hint: '12 o 13 dígitos' },
    EAN8: { m: 68, test: /^\d{7,8}$/, hint: '7 u 8 dígitos' },
    UPC: { m: 65, test: /^\d{11,12}$/, hint: '11 o 12 dígitos' },
    CODE39: { m: 69, test: /^[0-9A-Z $%+\-./]{1,255}$/, hint: 'mayúsculas, números y - . $ / + % espacio' },
    ITF: { m: 70, test: /^(\d\d){1,127}$/, hint: 'una cantidad par de dígitos' },
  };
  const HRI = { none: 0, above: 1, below: 2, both: 3 };

  function barcode({ type = 'CODE128', data = '', height = 80, width = 2, hri = 'below', centered = true }) {
    const b = BARCODES[type] || fail('Tipo de código de barras desconocido.');
    if (!b.test.test(data)) fail(`${type} acepta ${b.hint}.`);
    height = int(height, 1, 255, 'Alto'); width = int(width, 2, 6, 'Grosor');
    const body = type === 'CODE128' ? `{{B${esc(data)}` : esc(data); // CODE128: conjunto B
    const n = data.length + (type === 'CODE128' ? 2 : 0);
    return center(centered, `{GS}H{${HRI[hri] ?? 2}}{GS}h{${height}}{GS}w{${width}}{GS}k{${b.m}}{${n}}${body}`) + '\n';
  }

  function qr({ data = '', size = 6, level = 'M', centered = true }, cp) {
    if (!data) fail('Escribe el texto o la dirección del QR.');
    size = int(size, 1, 16, 'Tamaño');
    const e = { L: 48, M: 49, Q: 50, H: 51 }[level] ?? 49;
    const len = byteLen(data, cp) + 3;
    if (len > 7092) fail('El texto es demasiado largo para un QR.');
    return center(centered,
      `{GS}(k{4}{0}{49}{65}{50}{0}` + // modelo 2
      `{GS}(k{3}{0}{49}{67}{${size}}` +
      `{GS}(k{3}{0}{49}{69}{${e}}` +
      `{GS}(k{${len & 255}}{${len >> 8}}{49}{80}{48}${esc(data)}` +
      `{GS}(k{3}{0}{49}{81}{48}`) + '\n';
  }

  /* Imagen en gris (0 = negro … 255 = blanco), w múltiplo de 8 → GS v 0.
     dither: tramado Floyd–Steinberg (fotos); si no, umbral al 50 % (logotipos). */
  function raster(gray, w, h, { dither = false, centered = true } = {}) {
    if (w % 8) fail('El ancho de la imagen debe ser múltiplo de 8.');
    // shortcut: GS v 0 admite hasta 2303 puntos de alto en la mayoría de modelos; partir en bloques si hace falta más.
    if (h < 1 || h > 2303) fail('La imagen queda demasiado alta: reduce el ancho (máximo 2303 puntos de alto).');
    const g = Float32Array.from(gray), out = new Uint8Array((w / 8) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, old = g[i], black = old < 128;
      if (black) out[y * (w / 8) + (x >> 3)] |= 0x80 >> (x & 7);
      if (!dither) continue;
      const err = old - (black ? 0 : 255);
      if (x + 1 < w) g[i + 1] += err * 7 / 16;
      if (y + 1 < h) {
        if (x > 0) g[i + w - 1] += err * 3 / 16;
        g[i + w] += err * 5 / 16;
        if (x + 1 < w) g[i + w + 1] += err / 16;
      }
    }
    const hex = Array.from(out, (v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');
    const xb = w / 8;
    return center(centered, `{GS}v0{0}{${xb & 255}}{${xb >> 8}}{${h & 255}}{${h >> 8}}{hex:${hex}}`) + '\n';
  }

  const feed = (n) => `{ESC}d{${int(n, 1, 255, 'Líneas')}}\n`;
  const cut = (partial) => `{ESC}d{3}{GS}V{${partial ? 66 : 65}}{0}\n`;
  const codepage = (cp) => `{ESC}t{${CODEPAGE_N[cp] ?? 0}}`;

  return { esc, columns, separator, twoColumns, barcode, qr, raster, feed, cut, codepage, BARCODES, CODEPAGE_N };
});
