# PRN Studio

Visor de tickets **ESC/POS** (`.prn`) e **impresora virtual** para macOS y Windows. Muestra los tickets tal como los imprimiría una
**Bixolon SRP-350plusIII** (80 mm, 180 dpi, 42 columnas), sin gastar papel.

- Abre archivos `.prn` (botón, arrastrar y soltar o doble clic en Finder).
- Funciona como **impresora de red virtual** (RAW / JetDirect, puerto 9100). Cada ticket que se le manda se guarda como `.prn`
  y se abre al instante en el visor.
- **Cola de tickets**: lista todos los tickets recibidos (los más nuevos arriba), con su primera línea, hora, tamaño
  y largo en cm. Se actualiza sola, se navega con ↑/↓ y Supr manda un ticket a la papelera.
- **Editor ESC/POS**: modifica el ticket como texto legible con vista previa en vivo, cópialo como hex, C#, JavaScript o
  Python para llevarlo a tu código y guárdalo como `.prn`.
- **Imprime en impresoras reales**: envía los bytes tal cual (RAW) a cualquier impresora instalada o a una impresora de red por IP.
- Exporta el ticket a PNG.

## Instalación

El instalador del sistema actual se genera con `npm run dist` en la carpeta `instaladores/` (ver [Desarrollo](#desarrollo)). Pesan más de 100 MB, así que
no se guardan en el repositorio; publícalos en [Releases](../../releases).

| Sistema | Archivo |
|---|---|
| macOS Intel | `PRN-Studio-<versión>-macOS-Intel.dmg`: ábrelo y arrastra **PRN Studio** a Aplicaciones |
| Windows x64 | `PRN-Studio-<versión>-Windows-Setup.exe`: asistente de instalación |

Ninguno de los dos está firmado:
- **macOS:** la primera vez, haz **clic derecho → Abrir**.
- **Windows:** si aparece SmartScreen, elige **Más información → Ejecutar de todas formas**.

Para que los `.prn` se abran siempre con la app:
- **macOS:** clic derecho sobre un `.prn` → **Obtener información** → **Abrir con: PRN Studio** → **Cambiar todo…**
- **Windows:** el instalador registra la extensión `.prn`. Si no queda como predeterminada, usa clic derecho → **Abrir con → Elegir otra aplicación**.

## Interfaz

- **Cola** (izquierda): tickets de `~/Documents/Tickets PRN/`. Clic o ↑/↓ para verlos; el icono de papelera (o Supr) los manda a la
  papelera del sistema, así que se pueden recuperar. El icono de carpeta abre la carpeta.
  Se oculta con el botón de la esquina superior izquierda (Cmd/Ctrl+B) para dar más espacio al ticket.
- **Visor** (centro): el ticket con su primera línea, hora, tamaño y largo. Zoom con − / + o **Ajustar** para verlo completo.
- **Ajustes** (derecha): se muestran u ocultan con el botón de la esquina superior derecha. El indicador de la barra superior
  muestra si la impresora virtual está recibiendo.

## Editar un ticket

**Nuevo** (Cmd/Ctrl+N) crea un ticket desde cero y abre el editor con una plantilla mínima (inicializar, tabla de caracteres, título, avance y corte). El texto de ejemplo queda seleccionado para que empieces a escribir; al guardarlo se pide el nombre del archivo.

**Editar** (Cmd/Ctrl+E) abre el editor junto a la vista previa, que se actualiza mientras editas. Tiene dos modos, y puedes cambiar entre ellos cuando quieras sin perder nada.

**Haz clic en cualquier parte del ticket** (el título, un precio, el código QR…) para ir directo a ella en el editor: en Modo Fácil se selecciona su tarjeta con el cursor en la letra tocada; en Modo ESC/POS se seleccionan sus comandos en el texto. Al pasar el ratón se marca el bloque, y el seleccionado queda recuadrado en el ticket (la marca no sale en el PNG ni al imprimir).

### Modo Fácil (sin saber ESC/POS)

El ticket aparece como una lista de bloques, en el orden en que se imprimen: **Texto**, **Producto y precio**, **Línea**, **Espacio**, **Código de barras**, **Código QR**, **Imagen**, **Corte** y **Cajón**.

- Haz clic en un bloque para cambiarlo. Los textos se escriben directo en la tarjeta y se ven con su estilo (negrita, tamaño, alineación).
- **Enter** crea el renglón siguiente; **Borrar** en un renglón vacío lo quita; **↑ / ↓** pasan de un bloque a otro.
- Las flechas de cada tarjeta suben o bajan el bloque y la papelera lo quita (con **Deshacer**).
- **Agregar al ticket** pone el bloque nuevo debajo del seleccionado.
- Si una letra no existe en la tabla de caracteres de la impresora, se avisa en la tarjeta antes de imprimir.
- Los ajustes técnicos (reiniciar, tabla de caracteres, interlineado…) están ocultos, pero se conservan. Se pueden ver con *Mostrar ajustes técnicos de la impresora*.
- Abrir un ticket y guardarlo sin cambios produce los mismos bytes. Al editar un bloque solo se regenera ese bloque.

### Modo ESC/POS

El ticket como texto con los comandos a la vista. El ancho del editor se ajusta arrastrando su borde derecho (o con ← / → al tenerlo seleccionado; doble clic lo restablece), y nunca tapa el ticket: el visor conserva al menos el ancho del ticket al 100 %.

```text
{ESC}@{ESC}a{1}{GS}!{17}MI TIENDA{GS}!{0}{LF}
{ESC}a{0}Café americano{HT}2,50{LF}
{ESC}d{3}{GS}V{66}{0}
```

- **Texto normal:** se escribe tal cual, con la tabla de caracteres activa (Ajustes → Caracteres, o `{ESC}t{n}` dentro del ticket).
- **Controles:** por nombre entre llaves, como `{ESC}`, `{GS}`, `{FS}`, `{LF}`, `{HT}` o `{NUL}`.
- **Bytes sueltos:** en decimal `{27}` o en hexadecimal `{x1B}`. La llave `{` se escribe `{{`.
- **Imágenes y datos binarios largos:** aparecen como `{hex:…}`.
- **Enter:** agrega `{LF}` (salto de línea en el papel). Después de un comando solo ordena el texto, y **Mayús+Enter** nunca agrega `{LF}`.
- **Errores:** se marcan con su número de línea, y la vista previa se queda con la última versión válida.

La conversión es exacta: abrir un ticket y guardarlo sin cambios produce los mismos bytes.

Herramientas de la barra del editor:
- **Formato:** alinear la línea del cursor (izquierda, centro, derecha; la siguiente vuelve a la alineación anterior),
  negrita, subrayado, invertido, fuente B y tamaño (2× alto, 2× ancho, 2×, 3×, 4×). Envuelven el texto seleccionado.
- **Insertar**, con un formulario para cada herramienta que recuerda los últimos valores:
  - **Línea separadora** y **Producto y precio**: ocupan el ancho exacto del papel (42 columnas en fuente A, 56 en B).
  - **Código de barras:** CODE128, EAN13, EAN8, UPC, CODE39 o ITF, con alto, grosor y número legible. Valida el contenido.
  - **Código QR:** texto o dirección, tamaño y nivel de corrección.
  - **Imagen o logotipo:** PNG, JPG… convertido a puntos, por umbral (logotipos) o tramado (fotos), al ancho que elijas.
  - **Avanzar papel**, **Avanzar y cortar**, **Abrir cajón de dinero**, **Inicializar impresora** y **Tabla de caracteres**.
- **Copiar:** el ticket como texto ESC/POS, hexadecimal, `byte[]` de C#, `Uint8Array` de JavaScript o `bytes` de Python.
- **Guardar como** (Cmd/Ctrl+S) y **Descartar los cambios**.

## Imprimir en una impresora real

**Imprimir** (Cmd/Ctrl+P) envía los bytes ESC/POS del ticket, con tus cambios incluidos, sin convertirlos (RAW):

| Destino | Cómo se envía |
|---|---|
| Impresora instalada (macOS) | `lp -o raw` a la cola de CUPS |
| Impresora instalada (Windows) | API de la cola de impresión (winspool) con datos RAW, vía PowerShell |
| Impresora de red | Directo a `IP:puerto` (normalmente 9100) |

Elige una impresora térmica compatible con ESC/POS. Una impresora normal imprimiría los comandos como texto o basura.

En Windows la impresora debe usar un driver clásico, como el de Bixolon o *Generic / Text Only*. Las impresoras con drivers modernos
(v4, como *Microsoft Print to PDF*) no aceptan datos RAW y la app mostrará el error. Algunos antivirus bloquean el PowerShell que usa
la app para imprimir; si **Imprimir** falla en una impresora instalada, prueba con **Impresora de red** (IP y puerto) si la impresora
está conectada por red.

## Impresora virtual

Viene activada en el puerto **9100**. La configuración está en el panel de **Ajustes** a la derecha, en **Impresora virtual**. Los tickets recibidos se guardan en
`~/Documents/Tickets PRN/` (en Windows, `Documentos\Tickets PRN`) (botón **Abrir carpeta de tickets**).

La app sigue recibiendo tickets aunque cierres la ventana:
- **macOS:** cuando llega un ticket, la ventana se vuelve a abrir. Para detenerla del todo usa **Cmd+Q**.
- **Windows:** por defecto, cerrar o minimizar oculta la ventana en la **bandeja del sistema** y la impresora sigue activa. Haz clic en el icono para reabrirla; para cerrar la aplicación usa clic derecho → **Cerrar por completo**, **Archivo → Salir** o **Ctrl+Q**.

En **Ajustes → Impresora virtual**, la opción **Minimizar a la bandeja al cerrar o minimizar** permite activar o desactivar este comportamiento en Windows y se conserva entre sesiones. Al desactivarla, minimizar deja la app en la barra de tareas y cerrar termina la aplicación.

**Iniciar con el sistema** (en la misma sección) abre la app minimizada al iniciar sesión, para que la impresora esté siempre lista:
- **macOS:** usa un LaunchAgent (`~/Library/LaunchAgents/local.prnviewer.plist`). Si mueves la app de carpeta, desactiva y vuelve a activar la opción.
- **Windows:** usa el inicio automático de Windows.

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
   - Nombre: `PRN Studio`
   - Usar: el driver **Bixolon SRP-350plusIII**
3. Imprime en "PRN Studio" y el ticket aparecerá en la app.

### Imprimir desde el mismo PC con Windows

**Apps que envían ESC/POS directamente a una impresora de red** (sistemas POS, tu propio código): configura como impresora la IP
`127.0.0.1` y el puerto `9100`. No hace falta nada más.

**Imprimir cualquier documento a través del driver de Bixolon** (Word, PDF, el navegador…):

1. Instala el driver de Windows de la **Bixolon SRP-350plusIII** desde la web de Bixolon. No hace falta tener la impresora conectada.
2. Abre **Configuración → Bluetooth y dispositivos → Impresoras y escáneres → Agregar dispositivo**. Espera unos segundos y elige
   **Agregar manualmente** (o *La impresora que deseo no está en la lista*).
3. Elige **Agregar una impresora por medio de una dirección TCP/IP o un nombre de host** y completa:
   - Tipo de dispositivo: **Dispositivo TCP/IP**
   - Nombre de host o dirección IP: `127.0.0.1`
   - Desmarca **Consultar la impresora y seleccionar automáticamente el controlador que se debe usar**
4. Si aparece *Se requiere información adicional acerca del puerto*, deja **Generic Network Card** y continúa.
5. En el controlador elige **BIXOLON → SRP-350plusIII** (si no aparece, **Usar disco…** y busca la carpeta del driver).
   Nómbrala `PRN Studio` y no la compartas.
6. Ajusta la impresora para que no se quede "sin conexión" ni parta los tickets. En **Impresoras y escáneres → PRN Studio →
   Propiedades de impresora**:
   - **Puertos → Configurar puerto:** protocolo **Raw**, número de puerto `9100` y **desmarca Estado SNMP habilitado**.
   - **Puertos:** desmarca **Habilitar compatibilidad bidireccional**.
   - **Opciones avanzadas:** marca **Iniciar la impresión cuando la última página haya sido puesta en la cola**. Así el ticket
     llega de una vez: si Windows hace una pausa de más de 2 s a mitad de un ticket, la app lo recibiría como dos.
7. Con PRN Studio abierta, pulsa **Imprimir página de prueba**: el ticket aparece en la app.

> No elijas la impresora "PRN Studio" en el botón **Imprimir** de la app: el ticket volvería a la propia app como uno nuevo.

### Imprimir desde otro equipo de la red


1. En la app, activa **Aceptar desde otros equipos de la red**. Permite las conexiones entrantes cuando el firewall lo pregunte (en
   Windows, marca **Redes privadas**; si cerraste el aviso, permítelo en **Firewall de Windows Defender → Permitir una aplicación**).
2. Busca la IP del equipo que tiene la app: en macOS, **Ajustes del Sistema → Red**; en Windows, **Configuración → Red e Internet → Propiedades**.
3. En el equipo que imprime (Windows), sigue los pasos de la sección anterior, pero escribe esa IP en vez de `127.0.0.1`.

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
- Tema claro, oscuro o igual que el sistema. El ticket conserva sus colores de papel y tinta en ambos.
- Tabla de caracteres por defecto.
- Ajustar a la ventana o zoom manual.
- Tipografía y colores de papel y tinta.
- Líneas de corte y regla de columnas.

## Desarrollo

Requiere Node.js **22.12.0 o superior** (requisito de Electron 45) y npm. Cada equipo debe instalar sus propias dependencias: no copies `node_modules/` entre Windows y macOS.

```bash
npm ci                          # instala las versiones fijadas en package-lock.json
npm start                       # abre la app
npm start -- ruta/ticket.prn    # abre la app con un ticket
npm test                        # intérprete y comportamiento de bandeja; genera ejemplos/ejemplo.prn
npm run dist                    # genera el instalador del sistema actual (x64)
npm run dist:win                # en Windows: instaladores/PRN-Studio-<versión>-Windows-Setup.exe
npm run dist:mac                # en macOS: instaladores/PRN-Studio-<versión>-macOS-Intel.dmg
```

En **PowerShell**, si la política de ejecución bloquea `npm.ps1`, usa `npm.cmd ci`, `npm.cmd start`, `npm.cmd test` y `npm.cmd run dist`. No hace falta cambiar la política del sistema.

`npm start` elimina `ELECTRON_RUN_AS_NODE` solo del entorno del proceso de la app, para que también funcione desde terminales que heredan esa variable. En la primera ejecución Electron puede descargar su binario; el primer build también descarga las herramientas de empaquetado. Se necesita conexión a Internet.

Los scripts generan cada instalador en su sistema de destino: **Windows x64 en Windows** y **macOS Intel en macOS**, ambos con arquitectura `x64` explícita. Así se evita que Windows intente generar un DMG o depender de herramientas de otro sistema. Consulta las [limitaciones de builds entre plataformas de electron-builder](https://www.electron.build/v26/docs/features/multi-platform-build/). Para Apple Silicon haría falta añadir un destino `arm64` y un nombre de artefacto distinto; `dist:mac` conserva el destino Intel del proyecto original.

Los archivos intermedios quedan en `dist/`; únicamente los instaladores producidos en esa ejecución se copian a `instaladores/`. Los comandos no publican releases. La configuración actual genera instaladores sin firma.

La app usa JavaScript para su lógica e impresión RAW mediante PowerShell en Windows y `lp` en macOS; no requiere instalar Python ni Visual Studio Build Tools para las dependencias actuales. Si se agregan módulos nativos, habrá que revisar la compilación para cada sistema y arquitectura.

| Archivo | Qué hace |
|---|---|
| `escpos.js` | Intérprete ESC/POS → operaciones de dibujo, y conversión exacta bytes ⇄ texto editable (sin dependencias de UI; se prueba con Node) |
| `renderer.js` | Dibuja el ticket en un canvas, la cola y los ajustes |
| `styles.css` | Estilos de la interfaz (paleta blanca con acento azul, Funnel Sans/Display y DM Mono, incluidas localmente) |
| `main.js` | Ventana de Electron, apertura de archivos, impresora virtual (servidor TCP), cola, impresión RAW y guardar |
| `preload.js` | Puente seguro entre la ventana y el proceso principal |
| `test.js` | Autoprueba y generador del ticket de ejemplo |
| `tests/tray.test.js` | Pruebas de bandeja, persistencia, salida, cierre de sesión, inicio automático, monitor de tickets e impresión RAW con Electron simulado |
| `build/icon.svg` / `icon.png` | Icono de la app (fuente SVG y PNG de 1024 px que usa electron-builder para macOS y Windows) |
