// ============================================================================
//  Crunchy Paps — ¿la cuenta del gasto cobra las CUATRO cosas?
//  node tools/probar-costo-agente.mjs        (contra STAGING)
//
//  La formula vieja cobraba dos de cuatro: restaba el cache leido de la
//  entrada -cosa que solo valdria si la entrada lo incluyera, y no lo hace- y
//  se saltaba la escritura de cache entera.
//
//  Cada caso trae su numero CALCULADO A MANO en el comentario. Si la prueba
//  solo comparase la funcion contra si misma no probaria nada (regla 63).
// ============================================================================

import { execFileSync } from 'node:child_process';

const STG = 'dkwatbsaidlfjqjnfyrk';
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

const costo = (herr) => fetch(`${URL}/rest/v1/rpc/wa_costo`, {
  method: 'POST', headers: cab, body: JSON.stringify({ p_herr: herr }),
}).then(r => r.json());

let ok = 0, fallos = 0;
const casi = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-12;
const di = (bien, t) => { if (bien) { ok++; console.log('  ok   ' + t); } else { fallos++; console.log('  FALLA ' + t); } };

// Precios por millón: opus 4 / 20 / 0.20 / 5 · sonnet 2 / 10 / 0.10 / 2.5 · haiku 0.10 / 0.50 / 0.01 / 0.125
const REAL = { modelo: 'claude-sonnet-5-5', entrada: 2787, salida: 294, cacheLeido: 3665, cacheEscrito: 1616 };

console.log('\nA. El caso REAL del agente (media medida en producción)');
// 2787*2 + 294*10 + 3665*0.10 + 1616*2.5 = 5574 + 2940 + 366.5 + 4040 = 12920.5 → /1e6
const a = await costo(REAL);
di(casi(a, 0.0129205), `A1: sonnet da $0.0129205 (dio ${a})`);
// Lo que daba la formula vieja con ESTE mismo caso: 0.0033065. Si no subio, no se arreglo nada.
di(Number(a) > 0.0033065 * 3, `A2: es casi CUATRO veces lo que cobraba la vieja ($0.0033065)`);

console.log('\nB. Cada una de las cuatro cosas se cobra — se quita y el total baja lo justo');
const partes = [
  ['entrada',      2787 * 2    / 1e6],
  ['salida',       294  * 10   / 1e6],
  ['cacheLeido',   3665 * 0.10 / 1e6],
  ['cacheEscrito', 1616 * 2.5  / 1e6],
];
for (const [campo, vale] of partes) {
  const sin = { ...REAL, [campo]: 0 };
  const r = await costo(sin);
  di(casi(Number(a) - Number(r), vale),
     `B·${campo}: quitarlo baja exactamente $${vale.toFixed(7)} (bajó ${(Number(a) - Number(r)).toFixed(7)})`);
}

console.log('\nC. Cada modelo con su precio');
// haiku: 1000*0.10 + 100*0.50 + 1000*0.01 + 1000*0.125 = 100 + 50 + 10 + 125 = 285
const h = await costo({ modelo: 'claude-haiku-5-5', entrada: 1000, salida: 100, cacheLeido: 1000, cacheEscrito: 1000 });
di(casi(h, 0.000285), `C1: haiku da $0.000285 (dio ${h})`);
// opus: 1000*4 + 100*20 + 1000*0.20 + 1000*5 = 4000 + 2000 + 200 + 5000 = 11200
const o = await costo({ modelo: 'claude-opus-5-5', entrada: 1000, salida: 100, cacheLeido: 1000, cacheEscrito: 1000 });
di(casi(o, 0.0112), `C2: opus da $0.0112 (dio ${o})`);

console.log('\nD. Sin modelo cae a Opus — las filas de antes del 15 nov no traen modelo');
const sinModelo = await costo({ entrada: 1000, salida: 100, cacheLeido: 1000, cacheEscrito: 1000 });
di(casi(sinModelo, o), `D1: sin modelo cobra lo mismo que opus (dio ${sinModelo})`);

console.log('\nE. Lo que no se puede calcular vale cero, no un número inventado');
di(casi(await costo(null), 0), 'E1: null da 0');
di(casi(await costo({ salida: 500 }), 0), 'E2: sin el campo entrada da 0');
// Una fila vieja sin cacheEscrito no debe romper ni cobrar de mas por ese concepto.
const viejo = await costo({ modelo: 'claude-sonnet-5-5', entrada: 2787, salida: 294, cacheLeido: 3665 });
di(casi(viejo, 0.0129205 - 1616 * 2.5 / 1e6), `E3: sin cacheEscrito cobra las otras tres (dio ${viejo})`);

console.log(`\n${fallos === 0 ? 'TODO EN VERDE' : 'HAY FALLOS'} — ${ok} ok, ${fallos} fallos\n`);
process.exit(fallos === 0 ? 0 : 1);
