#!/usr/bin/env node
// tools/probar-candado-otp.mjs — el candado del código de seis dígitos, contra STAGING.
//
//   node tools/probar-candado-otp.mjs
//
// POR QUÉ EXISTE. El mapa de trabajo tenía la pieza «Fuerza bruta al código de
// seis dígitos» en pendiente, con esta nota: «NO está comprobado que haya
// límite de intentos por teléfono ni por IP […] HAY QUE MIRARLO». Al mirarlo
// (6 dic 2026) resultó que los dos candados YA ESTABAN PUESTOS:
//
//   · al PEDIR código, `registrar_envio_otp` en Postgres: 60 s entre envíos,
//     3 cada 15 min y 6 por hora POR TELÉFONO, y 60 por hora EN TOTAL —ese
//     último es el que acota la factura de Twilio (regla 45: un tope por
//     usuario no protege la factura);
//   · al VERIFICARLO, `MAX_INTENTOS = 5` por código, contados en la BASE
//     (`otp_codigos.intentos`) y no en memoria, que era el fallo viejo.
//
// Lo que NO existía era la prueba. Un candado que nadie ha visto morder es una
// afirmación, no una defensa: si mañana alguien sube `MAX_INTENTOS`, quita el
// `PATCH` del contador o afloja la función de Postgres, hoy no se enteraría
// nadie. Esta prueba es la que se entera.
//
// CÓMO PRUEBA, Y POR QUÉ ASÍ. Llama al handler de `api/sheets.js` EN PROCESO,
// con peticiones de mentira, como hacen `probar-cron-secret` y
// `probar-imagen-reto`. No lee el texto del archivo: una aserción sobre la
// FORMA no es una aserción sobre la propiedad que importa (regla 53). Y mira
// la RESPUESTA de cada llamada, no solo que no truene (regla 13).
//
// NO SE MANDA NI UN SMS. Con `OTP_FIJO` puesto y la base apuntando a staging,
// el endpoint devuelve el código en la respuesta y no llama a Twilio. Esa
// variable lleva DOS cerraduras en el código (regla 41): tiene que existir Y
// la base no puede ser la de producción, así que esta prueba es incapaz de
// apagar la verificación de un cliente real.
//
// SE HA VISTO FALLAR, que es lo que la hace una prueba (regla 54). Dos de los
// casos traen su propio ROJO dentro: el B4 borra el contador de intentos y
// enseña que entonces el código correcto SÍ entra —el mundo sin candado—, y el
// A2b borra la fila del envío y enseña que entonces el segundo envío SÍ pasa.
// Si algún día el candado desaparece, esos dos casos son los que cambian de
// color.
//
// ESCRIBE EN STAGING: filas en `envios_otp` y `otp_codigos` con teléfonos de
// prueba, y las borra al terminar, pase lo que pase (bloque `finally`).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const STG = 'dkwatbsaidlfjqjnfyrk';
const PROD = 'xbyzarzyxiugrucyjwfn';

// Las llaves salen del CLI, como en probar-imagen-reto.mjs. --reveal o vienen
// recortadas y Supabase contesta «Invalid API key».
const out = execFileSync('supabase',
  ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const j = JSON.parse(out.slice(out.search(/[[{]/)));
const lista = Array.isArray(j) ? j : (j.keys || j.data || []);
const secreta = lista.find(k => k.type === 'secret' || String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
if (!secreta) { console.error('El CLI no devolvió la llave secreta de staging.'); process.exit(1); }

process.env.SUPABASE_URL = `https://${STG}.supabase.co`;
process.env.SUPABASE_SERVICE_ROLE_KEY = secreta;
process.env.OTP_FIJO = '424242';            // el código que devolverá el endpoint
if (process.env.SUPABASE_URL.includes(PROD)) { console.error('ESTO APUNTA A PRODUCCIÓN. Fuera.'); process.exit(1); }

const handler = require('../api/sheets.js');

let fallos = 0, pasos = 0;
const ok = (c, m, visto) => {
  pasos++;
  console.log((c ? '  ok    ' : '  FALLA ') + m + (c || visto === undefined ? '' : `  → ${JSON.stringify(visto)}`));
  if (!c) fallos++;
};

// Llamada al endpoint, como la haría el navegador.
const pedir = (body) => new Promise((resolve) => {
  const res = {
    _s: 200,
    setHeader() {}, status(s) { this._s = s; return this; },
    json(o) { resolve({ status: this._s, json: o }); },
    end() { resolve({ status: this._s, json: null }); },
  };
  handler({ method: 'POST', body, headers: {}, on() {} }, res);
});

const enviar   = (telefono) => pedir({ accion: 'enviar_otp', telefono });
const verificar = (telefono, codigo) => pedir({ accion: 'verificar_otp', telefono, codigo });

// REST con service_role para preparar el estado y limpiar. Preparar el estado
// NO es copiar la lógica que se mide (regla 63): aquí solo se antedatan filas
// para no tener que esperar quince minutos de reloj; quien decide sigue siendo
// la función de Postgres.
const rest = async (path, method, body) => {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: secreta, Authorization: `Bearer ${secreta}`,
      'Content-Type': 'application/json', Prefer: 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  try { return { status: r.status, data: JSON.parse(t) }; } catch { return { status: r.status, data: t }; }
};
const rpc = async (nombre, body) => {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${nombre}`, {
    method: 'POST',
    headers: { apikey: secreta, Authorization: `Bearer ${secreta}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { _texto: t.slice(0, 200) }; }
};

// Teléfonos de prueba: 55 + 8 dígitos al azar, uno por bloque, para no chocar
// con otra corrida ni con un número real de staging.
const tel = (n) => '55' + String(Date.now()).slice(-6) + String(n).padStart(2, '0');
const TEL_A = tel(1);     // bloque de envíos
const TEL_B = tel(2);     // bloque de verificación
const TEL_C = tel(3);     // el teléfono limpio del tope global
const TEL_D = tel(4);     // el de los 15 minutos
const PREFIJO_GLOBAL = '9' + String(Date.now()).slice(-6);   // los 60 del tope global
const usados = [TEL_A, TEL_B, TEL_C, TEL_D];

try {
  console.log('\n══ A. Pedir el código: el candado del envío ══');

  const a1 = await enviar(TEL_A);
  ok(a1.json?.ok === true && a1.json?.pruebas === true && a1.json?.codigo === '424242',
     'A1 · el primer envío pasa y devuelve el código de pruebas (no se manda SMS)', a1.json);

  const a2 = await enviar(TEL_A);
  ok(a2.json?.ok === false && /Espera|segundos/i.test(a2.json?.error || ''),
     'A2 · el segundo envío inmediato NO pasa: hay 60 s entre uno y otro', a2.json);

  // ROJO a propósito: sin la fila del envío, el mismo segundo envío pasa. Esto
  // es el mundo sin candado, y es lo que esta prueba distingue.
  await rest(`envios_otp?telefono=eq.${TEL_A.slice(-10)}`, 'DELETE');
  const a2b = await enviar(TEL_A);
  ok(a2b.json?.ok === true,
     'A2b · ROJO de control: borrada la huella del envío, el segundo SÍ pasa', a2b.json);

  // A3 · tres en quince minutos. Se antedatan dos envíos de hace 5 min; con el
  // que acaba de ocurrir son tres, así que el siguiente tiene que caer.
  const hace5 = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  await rest('envios_otp', 'POST', [
    { telefono: TEL_D.slice(-10), canal: 'sms', creado: hace5 },
    { telefono: TEL_D.slice(-10), canal: 'sms', creado: hace5 },
    { telefono: TEL_D.slice(-10), canal: 'sms', creado: hace5 },
  ]);
  const a3 = await rpc('registrar_envio_otp', { p_telefono: TEL_D, p_canal: 'sms' });
  ok(a3?.ok === false && a3?.motivo === 'telefono_15min',
     'A3 · con tres códigos pedidos en 15 min, el cuarto cae por teléfono', a3);

  console.log('\n══ B. Adivinar el código: el candado de los intentos ══');

  const b0 = await enviar(TEL_B);
  ok(b0.json?.ok === true, 'B0 · hay un código vivo para este teléfono', b0.json);

  const malos = [];
  for (let i = 0; i < 5; i++) malos.push(await verificar(TEL_B, '000000'));
  ok(malos.length === 5 && malos.every(r => r.json?.ok === false && /incorrecto/i.test(r.json?.error || '')),
     'B1 · los cinco primeros intentos fallan uno por uno, como deben', malos.map(r => r.json?.error));

  const b2 = await verificar(TEL_B, '000000');
  ok(b2.json?.ok === false && /Demasiados intentos/i.test(b2.json?.error || ''),
     'B2 · el sexto ya no se evalúa: «Demasiados intentos»', b2.json);

  // LA PROPIEDAD QUE IMPORTA: agotados los intentos, ni el código BUENO entra.
  // Si esto se pusiera en verde por el camino equivocado —porque el código
  // bueno no era ese— el caso B4 de abajo lo cazaría: ahí el mismo código
  // entra en cuanto se borra el contador.
  const b3 = await verificar(TEL_B, '424242');
  ok(b3.json?.ok !== true && /Demasiados intentos/i.test(b3.json?.error || ''),
     'B3 · agotados los cinco, el código CORRECTO tampoco entra', b3.json);

  // ROJO a propósito: se pone el contador a cero —que es justo lo que hacía el
  // contador viejo en memoria cada vez que la instancia arrancaba en frío— y el
  // código correcto entra. Lo que cierra la puerta es el contador, y se ve.
  await rest(`otp_codigos?telefono=eq.${TEL_B.slice(-10)}&usado=eq.false`, 'PATCH', { intentos: 0 });
  const b4 = await verificar(TEL_B, '424242');
  ok(b4.json?.ok === true && b4.json?.verificado === true,
     'B4 · ROJO de control: con el contador a cero, el código correcto SÍ entra', b4.json);

  console.log('\n══ C. El tope global: el que protege la factura ══');

  // Regla 45: limitar por teléfono no estorba a quien manda UNA vez a mil
  // números distintos. El tope global es el que sí. Se antedatan 60 envíos de
  // 60 teléfonos distintos, dentro de la última hora, y se mira si un teléfono
  // LIMPIO —que no ha pedido nada— puede pedir código.
  const hace10 = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const falsos = Array.from({ length: 60 }, (_, i) => ({
    telefono: (PREFIJO_GLOBAL + String(i).padStart(3, '0')).slice(-10), canal: 'sms', creado: hace10,
  }));
  const ins = await rest('envios_otp', 'POST', falsos);
  ok(Array.isArray(ins.data) && ins.data.length === 60, 'C0 · preparados 60 envíos de 60 teléfonos distintos', ins.status);

  const c1 = await rpc('registrar_envio_otp', { p_telefono: TEL_C, p_canal: 'sms' });
  ok(c1?.ok === false && c1?.motivo === 'global',
     'C1 · un teléfono limpio ya no puede pedir código: el tope global muerde', c1);

  ok(!/global|hora|60/i.test(c1?.error || ''),
     'C2 · y el mensaje no le dice a quien ataca con qué topó', c1?.error);

  // Quitadas las 60 huellas, el mismo teléfono limpio vuelve a poder: el tope
  // es por hora, no un apagado permanente.
  await rest(`envios_otp?telefono=like.${PREFIJO_GLOBAL.slice(-7)}*`, 'DELETE');
  const resto = await rest(`envios_otp?select=telefono&creado=gte.${new Date(Date.now() - 3600 * 1000).toISOString()}`, 'GET');
  const quedan = Array.isArray(resto.data) ? resto.data.length : -1;
  const c3 = await rpc('registrar_envio_otp', { p_telefono: TEL_C, p_canal: 'sms' });
  ok(c3?.ok === true, `C3 · retiradas las 60, el mismo teléfono vuelve a poder (quedan ${quedan} en la hora)`, c3);
} finally {
  // Limpieza, pase lo que pase: dejar 60 envíos puestos bloquearía el OTP de
  // staging durante una hora para cualquiera que lo esté usando.
  for (const t of usados) {
    await rest(`envios_otp?telefono=eq.${t.slice(-10)}`, 'DELETE');
    await rest(`otp_codigos?telefono=eq.${t.slice(-10)}`, 'DELETE');
  }
  await rest(`envios_otp?telefono=like.${PREFIJO_GLOBAL.slice(-7)}*`, 'DELETE');
  console.log('\n  (limpieza hecha: fuera los teléfonos de prueba de envios_otp y otp_codigos)');
}

console.log(`\n${fallos === 0 ? 'TODO VERDE' : 'HAY FALLOS'} — ${pasos - fallos}/${pasos}\n`);
process.exit(fallos === 0 ? 0 : 1);
