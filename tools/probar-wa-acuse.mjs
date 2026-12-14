#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-acuse.mjs — el filtro que cuenta los acuses, contra STAGING
//  node tools/probar-wa-acuse.mjs          (nunca contra producción)
//
//  `probar-wa-callar.mjs` prueba la DECISIÓN de acusar, que es pura. Esto
//  prueba la otra mitad, la que no se puede probar sin base: que la consulta
//  con la que `acusesDeEsteSilencio` cuenta existe de verdad en PostgREST.
//
//  POR QUÉ MERECE UNA PRUEBA PROPIA: si ese filtro estuviera mal escrito, la
//  lectura devolvería un error, `acusesDeEsteSilencio` daría null, y null
//  significa «no se sabe», que por diseño manda acusar. O sea: el agente
//  repetiría la misma frase en CADA mensaje del silencio — justo el
//  comportamiento que esta entrega existe para evitar. Y no fallaría ruidoso:
//  fallaría portándose mal.
//
//  Lo que de verdad se comprueba es el SELLO: cada acuse lleva estampado el
//  `callado_hasta` al que pertenece, así que dos silencios distintos del mismo
//  teléfono no se mezclan aunque alguien cambie `callar_horas` en medio.
//
//  Diseño: cambios/2026-11-18-wa-callar-al-escalar.md (D7, 13 dic 2026)
// ============================================================================

import { execFileSync } from 'node:child_process';

const STG  = 'dkwatbsaidlfjqjnfyrk';
const PROD = 'xbyzarzyxiugrucyjwfn';

const out = execFileSync('supabase',
  ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const j = JSON.parse(out.slice(out.search(/[[{]/)));
const lista = Array.isArray(j) ? j : (j.keys || j.data || []);
const LLAVE = lista.find((k) => k.type === 'secret' || String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
if (!LLAVE) { console.error('El CLI no devolvió la llave secreta de staging.'); process.exit(1); }

const URL = `https://${STG}.supabase.co/rest/v1/`;
if (URL.includes(PROD)) { console.error('ESTO APUNTA A PRODUCCIÓN. Fuera.'); process.exit(1); }
const cab = { apikey: LLAVE, Authorization: `Bearer ${LLAVE}`, 'Content-Type': 'application/json' };

// Teléfono con marca de tiempo: dos corridas a la vez no se pisan.
const sello   = String(Date.now()).slice(-6);
const TEL     = `55${sello}77`;
const HASTA_A = new Date(Date.now() +  8 * 3600 * 1000).toISOString();
const HASTA_B = new Date(Date.now() +  9 * 3600 * 1000).toISOString();
const HASTA_C = new Date(Date.now() + 20 * 3600 * 1000).toISOString();

let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

// La misma consulta que hace api/whatsapp.js, letra por letra. Si se cambia
// allí y no aquí, esta prueba deja de medir lo que cree medir (regla 63).
async function contar(telefono, hasta) {
  const desde = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
  const u = URL + 'wa_mensajes?select=id'
    + `&telefono=eq.${encodeURIComponent(telefono)}&direccion=eq.sale`
    + `&fecha=gte.${encodeURIComponent(desde)}`
    + '&herramientas->>tipo=eq.acuse'
    + `&herramientas->>hasta=eq.${encodeURIComponent(hasta)}`;
  const r = await fetch(u, { headers: cab });
  const d = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, n: Array.isArray(d) ? d.length : null, d };
}

console.log('\nTres filas: dos acuses de silencios distintos y una salida normal');
const filas = [
  { telefono: TEL, direccion: 'sale', texto: 'acuse del silencio A', herramientas: { tipo: 'acuse', hasta: HASTA_A } },
  { telefono: TEL, direccion: 'sale', texto: 'acuse del silencio B', herramientas: { tipo: 'acuse', hasta: HASTA_B } },
  { telefono: TEL, direccion: 'sale', texto: 'respuesta normal',     herramientas: null },
];
const ins = await fetch(URL + 'wa_mensajes', { method: 'POST', headers: cab, body: JSON.stringify(filas) });
ok(ins.ok, `se escribieron (${ins.status})`);

console.log('\nEl filtro existe y separa por sello');
const a = await contar(TEL, HASTA_A);
ok(a.ok, `PostgREST lo acepta (${a.status})${a.ok ? '' : ' ' + JSON.stringify(a.d).slice(0, 300)}`);
ok(a.n === 1, `1 acuse para el silencio A, no la salida normal de al lado (dio ${a.n})`);
ok((await contar(TEL, HASTA_B)).n === 1, 'y 1 para el B, sin mezclarse con el A');

console.log('\nEl control en rojo: un silencio que no ocurrió cuenta CERO');
// Sin esto, un filtro que ignorara el sello y contara todos los acuses del
// teléfono también daría 1 arriba y parecería correcto.
ok((await contar(TEL, HASTA_C)).n === 0, `un callado_hasta distinto da 0 (dio ${(await contar(TEL, HASTA_C)).n})`);

console.log('\nY otro teléfono no ve nada de este');
ok((await contar(`55${sello}88`, HASTA_A)).n === 0, 'el filtro por teléfono también muerde');

await fetch(URL + `wa_mensajes?telefono=eq.${encodeURIComponent(TEL)}`, { method: 'DELETE', headers: cab });
ok((await contar(TEL, HASTA_A)).n === 0, 'la prueba se limpia sola');

console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
