// ============================================================================
//  api/_ver.js — la portada de cada referencia y, si Meta entrega el video, seis momentos de su principio.
//
//  Nada se guarda: se baja, se mira y se suelta. Todo es un extra: lo que falle se queda sin imagen.
//  Medido el 27 dic 2026: Meta da la portada siempre y el archivo del video en 22 de 49.
//  El decodificador es ffmpeg en WebAssembly: abre un archivo ajeno sin alcanzar el sistema.
//
//  Diseño: cambios/2026-12-27-el-agente-ve-las-referencias.md
// ============================================================================
const instagram = require('./_instagram.js');

const CUENTAS = 20;            // consultas a Meta: el limite por hora es de toda la app
const VIDEOS = 8;
const PRESUPUESTO = 45000;     // ms para todo esto; despues falta que el modelo escriba
const MOMENTOS = [0.3, 1.5, 3, 6, 10, 15];
const MB = 1024 * 1024;

let bajarHTTP = (...a) => fetch(...a);
function usarDescargaDePrueba(f) {
  if (process.env.VERCEL) throw new Error('esto no se sustituye en produccion');
  bajarHTTP = f || ((...a) => fetch(...a));
}

// Solo el almacen de Meta, y sin seguir desvios: la direccion viene de fuera.
function deMeta(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(x.hostname);
  } catch { return false; }
}

async function bajar(u, tope, ms) {
  if (!deMeta(u)) throw new Error('direccion que no es de Meta');
  const r = await bajarHTTP(u, { redirect: 'error', signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (Number(r.headers.get('content-length')) > tope) throw new Error('pesa demasiado');
  const partes = []; let n = 0;
  for await (const p of r.body) {
    n += p.length;
    if (n > tope) throw new Error('pesa demasiado'); // se corta aqui: el tamaño declarado puede mentir o faltar
    partes.push(p);
  }
  return Buffer.concat(partes);
}

function tipoDe(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// El decodificador pesa 35 MB: se carga la primera vez que hay un video, no al arrancar.
let _nucleo = null;
async function nucleo() {
  if (!_nucleo) {
    const wasmBinary = require('node:fs').readFileSync(require.resolve('@ffmpeg/core/wasm'));
    _nucleo = await require('@ffmpeg/core')({ wasmBinary });
    _nucleo.setLogger(() => {});
  }
  return _nucleo;
}

/** Pasa un archivo ajeno por el decodificador y devuelve un JPEG. */
async function convertir(entrada, antes, filtro) {
  const m = await nucleo();
  try {
    m.FS.writeFile('/entra', entrada);
    m.setTimeout(9000);
    const sale = m.exec(...antes, '-i', '/entra', '-an', '-vf', filtro, '-fps_mode', 'vfr', '-frames:v', '1', '-q:v', '4', '-y', '/sale.jpg');
    if (sale !== 0) throw new Error('el archivo no se pudo abrir');
    const b = Buffer.from(m.FS.readFile('/sale.jpg'));
    if (tipoDe(b) !== 'image/jpeg') throw new Error('no salio imagen');
    return b;
  } catch (e) {
    _nucleo = null; // un decodificador que trono no se reutiliza
    throw e;
  } finally {
    for (const f of ['/entra', '/sale.jpg']) try { m.FS.unlink(f); } catch { /* no llego a existir */ }
    try { m.reset(); } catch { /* ya no sirve */ }
  }
}

// Las portadas llegan de hasta 4096 px y se cobran por tamaño: sin achicarlas la semana costaba el triple.
const chica = (b) => convertir(b, [], 'scale=360:640:force_original_aspect_ratio=decrease');

/** Seis momentos en una sola tira: una imagen por video cuesta mucho menos que seis. */
function tira(video) {
  const toma = MOMENTOS.map((t) => `lt(prev_selected_t,${t})*gte(t,${t})`).join('+');
  return convertir(video, ['-t', '16'],
    `select='if(isnan(prev_selected_t),gte(t,${MOMENTOS[0]}),${toma})',scale=240:426:force_original_aspect_ratio=decrease,pad=240:426:(ow-iw)/2:(oh-ih)/2,tile=${MOMENTOS.length}x1`);
}

// Sin el decodificador la semana sale igual, pero a ciegas y sin que nadie se entere. Por eso se prueba cada dia.
const PUNTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
async function decodifica() {
  try { return tipoDe(await chica(PUNTO)) === 'image/jpeg'; }
  catch (e) { console.error('radar: el decodificador no abre:', e.message); return false; }
}

async function enTandas(lista, n, f) {
  const cola = [...lista];
  await Promise.all(Array.from({ length: n }, async () => { while (cola.length) await f(cola.shift()); }));
}

/** Marca en cada referencia lo que se vio (`imagen`) y devuelve los bloques para el modelo, en el mismo orden. */
async function ver(material) {
  const hasta = Date.now() + PRESUPUESTO, queda = () => hasta - Date.now();
  const urls = {}, crudas = {}, vistas = {};
  let cortado = false;
  await enTandas([...new Set(material.map((m) => m.cuenta))].slice(0, CUENTAS), 4, async (cuenta) => {
    if (cortado || instagram.hayQueFrenar() || queda() < 25000) return;
    try { for (const x of await instagram.leerImagenes(cuenta)) urls[x.id] = x; }
    catch (e) {
      if (instagram.esLimite(e) || e.codigo === 190) cortado = true;
      console.error('radar: sin imagenes de', cuenta, e.codigo || '', e.message);
    }
  });
  await enTandas(material.filter((m) => urls[m.id] && urls[m.id].portada), 6, async (m) => {
    if (queda() < 15000) return;
    try {
      const b = await bajar(urls[m.id].portada, 4 * MB, 8000);
      if (tipoDe(b)) crudas[m.ref] = b;
    } catch (e) { console.error('radar: sin portada', m.ref, e.message); }
  });
  for (const m of material) {
    if (!crudas[m.ref] || queda() < 12000) continue;
    try { vistas[m.ref] = { portada: await chica(crudas[m.ref]) }; } catch (e) { console.error('radar: sin portada', m.ref, e.message); }
  }
  // Los videos de uno en uno: el decodificador es uno solo y cada archivo ocupa memoria.
  let tomas = 0;
  for (const m of material) {
    if (tomas >= VIDEOS || queda() < 12000) break;
    if (!vistas[m.ref] || !urls[m.id].video) continue;
    try {
      vistas[m.ref].tomas = await tira(await bajar(urls[m.id].video, 40 * MB, Math.min(12000, queda())));
      tomas++;
    } catch (e) { console.error('radar: sin tomas', m.ref, e.message); }
  }
  const imagenes = [], pon = (texto, b) => imagenes.push({ type: 'text', text: texto },
    { type: 'image', source: { type: 'base64', media_type: tipoDe(b), data: b.toString('base64') } });
  for (const m of material) {
    const v = vistas[m.ref];
    if (!v) continue;
    m.imagen = v.tomas ? 'portada y tomas' : 'portada';
    pon(`Referencia ${m.ref}, portada:`, v.portada);
    if (v.tomas) pon(`Referencia ${m.ref}, tomas de los primeros segundos:`, v.tomas);
  }
  return { imagenes, portadas: Object.keys(vistas).length, tomas };
}

module.exports = { ver, decodifica, chica, tira, bajar, deMeta, tipoDe, usarDescargaDePrueba };
