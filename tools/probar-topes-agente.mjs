// ============================================================================
//  Crunchy Paps — ¿los topes del agente MUERDEN?
//  node tools/probar-topes-agente.mjs      (contra STAGING, nunca producción)
//
//  Abraham, 8 dic 2026: «necesito saber que efectivamente tiene límites de
//  gasto». Esto lo comprueba en vez de afirmarlo.
//
//  EL GASTO DEL AGENTE ES UNA MULTIPLICACIÓN: mensajes × lo que cuesta cada
//  respuesta. El segundo factor lo acotan el prompt y `max_vueltas`. El PRIMERO
//  lo acota `wa_entrante`, y es el único que impide una factura sin fondo
//  (regla 45: un tope por usuario no protege la factura; el global sí).
//
//  Cada caso lleva su CONTROL EN ROJO (regla 54): si borrando las huellas el
//  tope deja de morder, es que estaba mordiendo de verdad.
// ============================================================================

import { execFileSync } from 'node:child_process';

const STG  = 'dkwatbsaidlfjqjnfyrk';
const PROD = 'xbyzarzyxiugrucyjwfn';

const out = execFileSync('supabase',
  ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const j = JSON.parse(out.slice(out.search(/[[{]/)));
const lista = Array.isArray(j) ? j : (j.keys || j.data || []);
const LLAVE = lista.find(k => k.type === 'secret' || String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
if (!LLAVE) { console.error('El CLI no devolvió la llave secreta de staging.'); process.exit(1); }

const URL = `https://${STG}.supabase.co`;
if (URL.includes(PROD)) { console.error('ESTO APUNTA A PRODUCCIÓN. Fuera.'); process.exit(1); }

const cab = { apikey: LLAVE, Authorization: `Bearer ${LLAVE}`, 'Content-Type': 'application/json' };
const rpc  = (f, b) => fetch(`${URL}/rest/v1/rpc/${f}`, { method: 'POST', headers: cab, body: JSON.stringify(b) }).then(r => r.json());
const rest = (p, m, b) => fetch(`${URL}/rest/v1/${p}`, { method: m, headers: cab, body: b ? JSON.stringify(b) : undefined })
  .then(async r => ({ ok: r.ok, status: r.status, data: await r.text() }));

// Teléfonos de prueba con marca de tiempo: dos corridas a la vez no se pisan
// (la lección de las sesiones en paralelo: un temporal de nombre fijo es una
// global entre procesos).
const sello = String(Date.now()).slice(-6);
const TEL_A = `55${sello}01`.slice(0, 10).padEnd(10, '0');
const TEL_B = `55${sello}02`.slice(0, 10).padEnd(10, '0');

let ok = 0, fallos = 0;
const di = (bien, t) => { if (bien) { ok++; console.log('  ok   ' + t); } else { fallos++; console.log('  FALLA ' + t); } };
const limpiar = async () => {
  for (const t of [TEL_A, TEL_B]) await rest(`wa_mensajes?telefono=eq.${t}`, 'DELETE');
};

const entrar = (tel, topeNum, topeGlobal) => rpc('wa_entrante', {
  p_telefono: tel, p_texto: 'prueba de topes', p_tope_numero: topeNum, p_tope_global: topeGlobal,
});

try {
  await limpiar();

  console.log('\nA. El tope POR NÚMERO muerde (tope 3)');
  let ultimo;
  for (let i = 1; i <= 3; i++) {
    ultimo = await entrar(TEL_A, 3, 100000);
    di(ultimo.permitido === true, `A${i}: el mensaje ${i} pasa (cuenta ${ultimo.cuenta})`);
  }
  ultimo = await entrar(TEL_A, 3, 100000);
  di(ultimo.permitido === false && ultimo.motivo === 'numero',
     `A4: el CUARTO se rechaza con motivo «numero» (dijo «${ultimo.motivo}»)`);

  console.log('\nB. El rechazado TAMBIÉN cuenta — si no, se pasaría el tope en cada mensaje');
  const antes = JSON.parse((await rest(`wa_mensajes?telefono=eq.${TEL_A}&select=id`, 'GET')).data).length;
  await entrar(TEL_A, 3, 100000);
  const despues = JSON.parse((await rest(`wa_mensajes?telefono=eq.${TEL_A}&select=id`, 'GET')).data).length;
  di(despues === antes + 1, `B1: el rechazado queda registrado igual (${antes} → ${despues})`);

  console.log('\nC. ROJO — sin las huellas, el mismo número vuelve a pasar');
  await rest(`wa_mensajes?telefono=eq.${TEL_A}`, 'DELETE');
  const tras = await entrar(TEL_A, 3, 100000);
  di(tras.permitido === true, 'C1: borradas las filas, el tope deja de morder (la prueba SÍ puede fallar)');

  console.log('\nD. El tope GLOBAL muerde a un número limpio — es el que protege la factura');
  const global = JSON.parse((await rest('wa_mensajes?direccion=eq.entra&select=id', 'GET')).data).length;
  const limpio = await entrar(TEL_B, 100000, 1);     // tope global de 1: ya hay mas
  di(limpio.permitido === false && limpio.motivo === 'global',
     `D1: un número SIN historial se rechaza por el global (hay ${global}, motivo «${limpio.motivo}»)`);

  console.log('\nE. El tope del número manda sobre el global');
  await rest(`wa_mensajes?telefono=eq.${TEL_A}`, 'DELETE');
  for (let i = 0; i < 3; i++) await entrar(TEL_A, 3, 100000);
  const dos = await entrar(TEL_A, 3, 1);            // los DOS topes pasados a la vez
  di(dos.permitido === false && dos.motivo === 'numero',
     `E1: con los dos pasados, dice «numero» y no «global» (dijo «${dos.motivo}»)`);

  console.log('\nF. Cerrado por omisión: un teléfono que no es un teléfono no entra');
  const malo = await entrar('no-soy-un-telefono', 100000, 100000);
  di(malo.permitido === false && malo.motivo === 'telefono_invalido',
     `F1: se rechaza con «telefono_invalido» (dijo «${malo.motivo}»)`);

  console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : 'HAY FALLOS'} — ${ok} ok, ${fallos} fallos\n`);
} finally {
  await limpiar();
}
process.exit(fallos === 0 ? 0 : 1);
