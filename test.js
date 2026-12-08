// Autoprueba del intérprete + genera ejemplos/ejemplo.prn para probar la app.
const assert = require('assert');
const fs = require('fs');
const { layout, toText, toBytes } = require('./escpos');
const libs = { JsBarcode: require('jsbarcode'), qrcode: require('qrcode-generator') };

const ESC = 0x1b, GS = 0x1d, LF = 0x0a;
const cp850 = { 'ñ': 0xa4, 'á': 0xa0, 'é': 0x82, '€': 0xd5 }; // € solo en PC858
const t = (s) => [...s].map((c) => cp850[c] ?? c.charCodeAt(0));

const qrData = t('https://ejemplo.com/ticket/123');
const img = []; // raster 64x32 de un patrón de tablero
for (let y = 0; y < 32; y++) for (let x = 0; x < 8; x++) img.push(((y >> 3) + x) % 2 ? 0xff : 0x00);

const bytes = Uint8Array.from([
  ESC, 0x40, ESC, 0x74, 19, // init, PC858
  ESC, 0x61, 1, GS, 0x21, 0x11, ...t('MI TIENDA'), LF,
  GS, 0x21, 0, ...t('Calle Pequeña 12'), LF,
  ESC, 0x61, 0, ...t('-'.repeat(42)), LF,
  ...t('Café americano'), 0x09, 0x09, 0x09, ...t('2,50 €'), LF,
  ESC, 0x45, 1, ...t('TOTAL'), ESC, 0x45, 0, 0x09, 0x09, 0x09, 0x09, ...t('2,50 €'), LF,
  ESC, 0x2d, 1, ...t('subrayado'), ESC, 0x2d, 0, ' '.charCodeAt(0), GS, 0x42, 1, ...t(' invertido '), GS, 0x42, 0, LF,
  ESC, 0x4d, 1, ...t('Fuente B: 56 columnas en 80mm '.padEnd(56, '.')), ESC, 0x4d, 0, LF,
  ESC, 0x61, 1,
  GS, 0x48, 2, GS, 0x68, 60, GS, 0x77, 2, GS, 0x6b, 73, 10, ...t('{B12345678'),
  GS, 0x28, 0x6b, 3, 0, 49, 67, 5,
  GS, 0x28, 0x6b, qrData.length + 3, 0, 49, 80, 48, ...qrData,
  GS, 0x28, 0x6b, 3, 0, 49, 81, 48,
  GS, 0x76, 0x30, 0, 8, 0, 32, 0, ...img,
  ...t('¡Gracias por su compra!'), LF,
  ESC, 0x64, 3, GS, 0x56, 66, 0,
]);

const r = layout(bytes, { width: 512, dpi: 180, codepage: 'cp437' }, libs);
const text = r.ops.filter((o) => o.type === 'text').map((o) => o.c).join('');
assert.deepStrictEqual(r.log, [], 'sin comandos desconocidos');
assert(text.includes('MI TIENDA') && text.includes('Pequeña') && text.includes('2,50 €'), 'texto y PC858');
assert(text.includes('12345678'), 'HRI del código de barras sin {B');
const title = r.ops.find((o) => o.c === 'M');
assert.strictEqual(title.w, 24); assert.strictEqual(title.h, 48); // GS ! 0x11 = doble ancho y alto
assert.strictEqual(title.x, Math.floor((512 - 9 * 24) / 2)); // centrado
assert(r.ops.some((o) => o.c === '2' && o.x === 4 * 8 * 12), 'tabulador en columna 32');
assert.strictEqual(r.ops.filter((o) => o.type === 'bmp').length, 3, 'barcode + QR + raster');
assert.strictEqual(r.ops.at(-1).type, 'cut');
assert(r.ops.filter((o) => o.c === '.').every((o) => o.w === 9), 'fuente B 9 dots');

for (const cp of ['cp437', 'cp850', 'cp858', 'cp1252']) layout(Uint8Array.from({ length: 256 }, (_, k) => k), { width: 512, dpi: 180, codepage: cp }, libs);

// Texto ESC/POS editable: ida y vuelta sin pérdida
const src = toText(bytes, 'cp437');
assert.deepStrictEqual(toBytes(src, 'cp437'), bytes, 'ida y vuelta del ejemplo');
assert(src.includes('{ESC}a{1}') && src.includes('Calle Pequeña 12{LF}') && src.includes('{GS}V{66}{0}') && src.includes('{hex:'), 'texto legible');
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (const cp of ['cp437', 'cp850', 'cp858', 'cp1252']) {
  for (let k = 0; k < 200; k++) {
    const b = Uint8Array.from({ length: 1 + Math.floor(rnd() * 300) }, () => Math.floor(rnd() * 256));
    assert.deepStrictEqual(toBytes(toText(b, cp), cp), b, `ida y vuelta aleatoria ${cp}`);
  }
}
assert.deepStrictEqual(toBytes('{ESC}@{ESC}t{19}Total 5€{LF}', 'cp437'), Uint8Array.from([27, 64, 27, 116, 19, ...t('Total 5€'), 10]), 'ESC t cambia la tabla');
assert.throws(() => toBytes('hola {FOO}', 'cp437'), /no conozco \{FOO\}/);
assert.throws(() => toBytes('a\nb €', 'cp437'), /Línea 2/);

fs.mkdirSync(__dirname + '/ejemplos', { recursive: true });
fs.writeFileSync(__dirname + '/ejemplos/ejemplo.prn', bytes);
console.log(`OK — ${r.ops.length} ops, alto ${r.height} dots. Generado ejemplos/ejemplo.prn`);
