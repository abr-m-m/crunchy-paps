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
function cargar(secreto) {
  if (secreto === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = secreto;
  // Sin variables de Supabase a propósito: quien pase la puerta choca con un
  // 500 reconocible en vez de salir a la red.
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete require.cache[require.resolve(RUTA)];
  return require(RUTA);
}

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

console.log(`\n${fallos === 0 ? 'TODO BIEN' : 'HAY FALLOS'}: ${pasos - fallos} de ${pasos} comprobaciones.\n`);
process.exit(fallos === 0 ? 0 : 1);
