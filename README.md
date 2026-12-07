# Visor PRN

Visor de tickets **ESC/POS** (`.prn`) e **impresora virtual** para macOS. Muestra los tickets tal como los imprimiría una
**Bixolon SRP-350plusIII** (80 mm, 180 dpi, 42 columnas), sin gastar papel.

- Abre archivos `.prn` (botón, arrastrar y soltar o doble clic en Finder).
- Funciona como **impresora de red virtual** (RAW / JetDirect, puerto 9100). Cada ticket que se le manda se guarda como `.prn`
  y se abre al instante en el visor.
- Exporta el ticket a PNG.

## Instalación

Descarga el `.dmg` de [Releases](../../releases) (o genéralo, ver abajo), ábrelo y arrastra **Visor PRN** a Aplicaciones.

La app no está firmada por Apple. La primera vez, haz **clic derecho → Abrir**.

Para que los `.prn` se abran siempre con la app: clic derecho sobre un `.prn` → **Obtener información** → **Abrir con: Visor PRN**
→ **Cambiar todo…**

## Impresora virtual

Viene activada en el puerto **9100**. La configuración está en el panel izquierdo, en **Impresora virtual**. Los tickets recibidos se guardan en
`~/Documents/Tickets PRN/` (botón **Abrir carpeta de tickets**).

En macOS la app sigue recibiendo tickets aunque cierres la ventana. Cuando llega uno, la ventana se vuelve a abrir. Para detenerla del todo usa **Cmd+Q**.

Se considera un ticket cada conexión, o cada ráfaga de datos seguida de 2 s sin recibir nada. A las consultas de estado `DLE EOT`
responde "en línea, sin errores", para que los drivers no marquen la impresora como desconectada.

### Imprimir desde la misma Mac

**Apps que envían ESC/POS directamente a una impresora de red** (sistemas POS, tu propio código): configura como impresora la IP
`127.0.0.1` y el puerto `9100`.

**Imprimir cualquier documento a través del driver de Bixolon**, como si fuera la impresora real (requiere tener instalado el driver
de Bixolon para macOS):

1. Abre **Ajustes del Sistema → Impresoras y escáneres → Añadir impresora** y ve a la pestaña **IP**.
2. Completa los campos:
   - Dirección: `127.0.0.1`
   - Protocolo: **HP Jetdirect – Socket**
   - Nombre: `Visor PRN`
   - Usar: el driver **Bixolon SRP-350plusIII**
3. Imprime en "Visor PRN" y el ticket aparecerá en la app.

### Imprimir desde un PC con Windows u otro equipo de la red

1. En la app, activa **Aceptar desde otros equipos de la red**. Si macOS lo pregunta, permite las conexiones entrantes en el firewall.
2. Busca la IP de la Mac en **Ajustes del Sistema → Red**.
3. En Windows, ve a **Impresoras → Agregar impresora → Puerto TCP/IP estándar**. Escribe la IP de la Mac y el puerto `9100` (protocolo RAW), y elige el
   driver Bixolon SRP-350plusIII.

> Si otra app ya usa el puerto 9100, el estado mostrará el error. Cierra esa app o cambia el puerto.

## Qué interpreta

| Soporta | No soporta (se avisa en el panel "Comandos no soportados") |
|---|---|
| Fuentes A (12×24) y B (9×17), negrita, subrayado, invertido | Modo página |
| Tamaños `ESC !` / `GS !`, alineación, tabuladores, interlineado, márgenes | Rotación 90° e impresión al revés |
| Tablas PC437, PC850, PC858 (€), WPC1252 (`ESC t`) | PDF417 y otros códigos 2D salvo QR |
| Códigos de barras UPC, EAN, CODE39/93/128, ITF, Codabar con HRI | Logos guardados en la memoria de la impresora (`FS p`) |
| QR (`GS ( k`) | Caracteres definidos por el usuario |
| Imágenes `GS v 0`, `ESC *`, `GS ( L` / `GS 8 L` | |
| Cortes de papel | |

## Ajustes de visualización

Se guardan automáticamente:

- Modelo o ancho en puntos, dpi y margen del papel.
- Tabla de caracteres por defecto.
- Ajustar a la ventana o zoom manual.
- Tipografía y colores de papel y tinta.
- Líneas de corte y regla de columnas.

## Desarrollo

Requiere Node.js 18 o superior.

```bash
npm install
npm start                       # abre la app
npm start -- ruta/ticket.prn    # abre la app con un ticket
npm test                        # autoprueba del intérprete; genera ejemplos/ejemplo.prn
npm run dist                    # genera dist/Visor PRN-1.0.0.dmg (macOS Intel x64)
```

Para Apple Silicon o un binario universal, cambia `--x64` por `--arm64` o `--universal` en el script `dist` de `package.json`.

| Archivo | Qué hace |
|---|---|
| `escpos.js` | Intérprete ESC/POS → lista de operaciones de dibujo (sin dependencias de UI; se prueba con Node) |
| `renderer.js` | Dibuja el ticket en un canvas y gestiona los ajustes |
| `main.js` | Ventana de Electron, apertura de archivos e impresora virtual (servidor TCP) |
| `preload.js` | Puente seguro entre la ventana y el proceso principal |
| `test.js` | Autoprueba y generador del ticket de ejemplo |
