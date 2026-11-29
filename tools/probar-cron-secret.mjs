#!/usr/bin/env node
// tools/probar-cron-secret.mjs — la puerta de `api/recordatorios-pago.js`.
//
//   node tools/probar-cron-secret.mjs
//
// POR QUE EXISTE. El plan de seguridad (PLAN.md §P1) encontró dos cosas en ese
// endpoint y llevaban DOS MESES abiertas, en parte porque la nota las situaba
// en `index.html:8776`, un archivo que dejó de existir al partir el monolito:
// el hallazgo sobrevivió al archivo que lo describía. Esta prueba existe para
// que no vuelva a pasar — ahora el hallazgo vive en algo que se ejecuta.
//
//   1. FALLABA ABIERTO. El guard era `if (CRON_SECRET) { …validar… }`: sin esa
//      variable, el guard entero se saltaba y el endpoint quedaba SIN
//      autenticación, con la llave `service_role` —que ignora la RLS de las 54
//      tablas— y Twilio detrás, o sea con capacidad de mandar SMS que se cobran.
//   2. EL SECRETO VIAJABA EN LA DIRECCIÓN (`?secret=…`), así que quedaba
//      escrito en los registros de Vercel, en el historial y en cualquier
//      intermediario.
//
// CÓMO PRUEBA, y por qué así: no mira el texto del archivo —una aserción sobre
// la FORMA no es una aserción sobre la propiedad que importa (regla 53)—, sino
// que LLAMA AL HANDLER con peticiones de mentira y mira qué contesta. La señal
// de que alguien pasó la puerta es un **500 «Faltan variables de Supabase»**:
// sin variables de entorno el handler no puede trabajar, y llegar hasta ese
// error significa que el guard lo dejó entrar. Un 401 significa que no.
//
// Y se recarga el módulo en cada caso (`delete require.cache`) porque lee
// `process.env.CRON_SECRET` AL CARGARSE: sin eso, los casos se contaminan.
//
// SE HA VISTO FALLAR: contra el guard viejo fallan 4 de 13 —el caso sin
// secreto entra, y las tres vías por query también—. La evidencia, en
// `cambios/2026-11-28-cron-secret.md`.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const RUTA = '../api/recordatorios-pago.js';

let fallos = 0, pasos = 0;
const ok = (c, m) => { pasos++; console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

// Carga el endpoint con el entorno que se le diga, desde cero.
function cargar(secreto, conSupabase) {
  if (secreto === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = secreto;
  // Sin variables de Supabase a propósito: quien pase la puerta choca con un
  // 500 reconocible en vez de salir a la red.
  if (conSupabase) {
    process.env.SUPABASE_URL = 'https://de-mentira.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'llave-de-mentira';
  } else {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
  delete require.cache[require.resolve(RUTA)];
  return require(RUTA);
}

// Sustituye `fetch` y apunta a donde llamo el endpoint. `respuesta` decide que
// contesta `sesion_es_dueno`; todo lo demas devuelve error, para que el handler
// se pare en cuanto pase la puerta.
function espiarFetch(respuesta) {
  const llamadas = [];
  globalThis.fetch = async (u) => {
    const url = String(u);
    llamadas.push(url);
    if (url.includes('sesion_es_dueno')) {
      if (respuesta === 'revienta') throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => respuesta, text: async () => JSON.stringify(respuesta) };
    }
    return { ok: false, status: 500, json: async () => ({}), text: async () => '{}' };
  };
  return llamadas;
}
// La senal de haber pasado la puerta sigue siendo un 500 por variables que
// faltan: con las de Supabase puestas, el handler llega un paso mas lejos y se
// para en las de Twilio. Mirar si llamo a otra URL NO sirve aqui, y eso lo dijo
// la propia prueba: fallaba diciendo que no habia entrado cuando si habia
// entrado (regla 3, una prueba que mide el instante equivocado acusa al codigo
// de su propio error).
const entro = (r) => r.code === 500 && /Faltan variables/i.test((r.cuerpo && r.cuerpo.error) || '');

// Un req/res de mentira con lo justo que el handler toca.
async function llamar(handler, { headers = {}, url = '/api/recordatorios-pago', metodo = 'GET' } = {}) {
  const res = {
    code: 0, cuerpo: null, cabeceras: {},
    setHeader(k, v) { this.cabeceras[k] = v; },
    status(c) { this.code = c; return this; },
    json(o) { this.cuerpo = o; return this; },
    end() { return this; },
  };
  await handler({ method: metodo, url, headers }, res);
  return res;
}

const SECRETO = 'un-secreto-de-prueba-largo-123';
const paso = (r) => r.code === 500 && /Faltan variables/i.test(r.cuerpo?.error || '');

console.log('\n=== 1. Sin secreto configurado, la puerta NO se abre sola ===');
{
  // El fallo de verdad: una variable borrada en Vercel abría el endpoint.
  const h = cargar(undefined);
  const sinNada = await llamar(h);
  ok(sinNada.code === 401, `sin CRON_SECRET y sin credencial → ${sinNada.code} (debe ser 401, no un 500 de «ya pasé»)`);
  const conBearer = await llamar(h, { headers: { authorization: 'Bearer lo-que-sea' } });
  ok(conBearer.code === 401, `sin CRON_SECRET, con un Bearer cualquiera → ${conBearer.code}`);
  const conQuery = await llamar(h, { url: '/api/recordatorios-pago?secret=lo-que-sea' });
  ok(conQuery.code === 401, `sin CRON_SECRET, con ?secret= → ${conQuery.code}`);

  // Una variable presente pero VACÍA es lo mismo que no tenerla.
  const hv = cargar('   ');
  const vacio = await llamar(hv, { headers: { authorization: 'Bearer    ' } });
  ok(vacio.code === 401, `CRON_SECRET en blanco → ${vacio.code}`);
}

console.log('\n=== 2. Con secreto, solo entra la CABECERA ===');
{
  const h = cargar(SECRETO);

  const bien = await llamar(h, { headers: { authorization: 'Bearer ' + SECRETO } });
  ok(paso(bien), `Bearer correcto → ${bien.code} «${bien.cuerpo?.error}» (500 de variables = pasó la puerta)`);

  const may = await llamar(h, { headers: { Authorization: 'bearer ' + SECRETO } });
  ok(paso(may), 'la cabecera se lee con cualquier mayúscula y «bearer» en minúscula');

  const espacios = await llamar(h, { headers: { authorization: '  Bearer   ' + SECRETO + '  ' } });
  ok(paso(espacios), 'los espacios de sobra no estorban');

  const mal = await llamar(h, { headers: { authorization: 'Bearer otro-secreto-distinto' } });
  ok(mal.code === 401, `Bearer equivocado → ${mal.code}`);

  const corto = await llamar(h, { headers: { authorization: 'Bearer ' + SECRETO.slice(0, 5) } });
  ok(corto.code === 401, 'un prefijo correcto tampoco entra (la comparación es de tiempo constante y no revienta con largos distintos)');

  const nada = await llamar(h);
  ok(nada.code === 401, `sin credencial → ${nada.code}`);
}

console.log('\n=== 3. La dirección ya NO es una puerta ===');
{
  const h = cargar(SECRETO);
  // Esto es el hallazgo 2: aunque el secreto sea el bueno, por la query no entra.
  const q = await llamar(h, { url: `/api/recordatorios-pago?secret=${encodeURIComponent(SECRETO)}` });
  ok(q.code === 401, `?secret= con el secreto CORRECTO → ${q.code} (antes entraba, y quedaba escrito en los registros)`);

  const qf = await llamar(h, { url: `/api/recordatorios-pago?force=1&secret=${encodeURIComponent(SECRETO)}&dry=1` });
  ok(qf.code === 401, 'ni mezclado con otros parámetros');

  // Y lo que importa que siga funcionando: el cron, que llama SIN query.
  const cron = await llamar(h, { headers: { authorization: 'Bearer ' + SECRETO } });
  ok(paso(cron), 'el cron de Vercel, que llama sin query y con Bearer, sigue entrando');
}

console.log('=== 4. La sesion del dueno abre, y nada mas ===');
{
  // 28 nov 2026: se quito la contrasena compartida y entra la sesion que ya
  // tiene. Lo que NO se quito es la puerta, y esto lo vigila.
  const fetchReal = globalThis.fetch;

  let h = cargar(SECRETO, true);
  let ll = espiarFetch(true);                       // sesion_es_dueno dice: si
  let r = await llamar(h, { headers: { authorization: 'Bearer token-de-sesion-del-dueno' } });
  ok(entro(r), 'con una sesion de dueno valida, entra (sin teclear ninguna contrasena): ' + (r.cuerpo && r.cuerpo.error));
  ok(ll.some((u) => u.includes('sesion_es_dueno')), 'y lo pregunta a la base, no se lo cree del cliente');

  h = cargar(SECRETO, true);
  ll = espiarFetch(false);                          // no es el dueno
  r = await llamar(h, { headers: { authorization: 'Bearer token-de-alguien-mas' } });
  ok(r.code === 401, 'una sesion que NO es del dueno -> ' + r.code);

  h = cargar(SECRETO, true);
  ll = espiarFetch(null);                           // respuesta rara
  r = await llamar(h, { headers: { authorization: 'Bearer token-raro' } });
  ok(r.code === 401, 'una respuesta que no es `true` tampoco abre');

  // LO QUE MAS IMPORTA DE ESTA SECCION: si no se puede preguntar, NO se abre.
  // Un error de red no es un permiso, y es justo donde un `try/catch` perezoso
  // convierte una caida en una puerta abierta.
  h = cargar(SECRETO, true);
  ll = espiarFetch('revienta');
  r = await llamar(h, { headers: { authorization: 'Bearer token-de-sesion-del-dueno' } });
  ok(r.code === 401, 'si la base no contesta, se CIERRA - un error de red no es un permiso');

  // Y el cron sigue entrando sin preguntarle nada a la base.
  h = cargar(SECRETO, true);
  ll = espiarFetch(false);
  r = await llamar(h, { headers: { authorization: 'Bearer ' + SECRETO } });
  ok(entro(r) && !ll.some((u) => u.includes('sesion_es_dueno')),
    'el cron entra con su secreto y NI SIQUIERA pregunta a la base (se comprueba primero, es gratis)');

  globalThis.fetch = fetchReal;
}


console.log(`\n${fallos === 0 ? 'TODO BIEN' : 'HAY FALLOS'}: ${pasos - fallos} de ${pasos} comprobaciones.\n`);
process.exit(fallos === 0 ? 0 : 1);
