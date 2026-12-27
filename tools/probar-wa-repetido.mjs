#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-repetido.mjs — un mensaje se contesta UNA vez aunque Meta lo mande dos.   (STAGING)
//
//    node C:\Proyectos\crunchy-paps\tools\probar-wa-repetido.mjs
//
//  Entra por el webhook de verdad, firmado. WhatsApp y el modelo son dobles; la base es la de staging.
//  Causa y medida: cambios/2026-12-27-respuesta-doble.md
// ============================================================================
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const STG = 'dkwatbsaidlfjqjnfyrk', BASE = `https://${STG}.supabase.co`;
const kout = execFileSync('supabase', ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const kj = JSON.parse(kout.slice(kout.search(/[[{]/))), ks = Array.isArray(kj) ? kj : (kj.keys || kj.data || []);
const llave = (t, pre) => ks.find((k) => k.type === t || String(k.api_key || '').startsWith(pre))?.api_key;
const SECRETA = llave('secret', 'sb_secret_'), PUBLICA = llave('publishable', 'sb_publishable_');
delete process.env.VERCEL;
Object.assign(process.env, { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: SECRETA, WA_APP_SECRET: 'secreto-de-prueba',
  WA_TOKEN: 'x', WA_PHONE_ID: '1', ANTHROPIC_API_KEY: 'de-mentira' });
const real = globalThis.fetch, dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let enviados = [], piensa = 4000, caeIdentidad = false;
const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (u, o) => {
  const url = String((u && u.url) || u);
  if (url.includes('graph.facebook.com')) { enviados.push(JSON.parse(o.body).text.body); return j({ messages: [{ id: 'x' }] }); }
  if (url.includes('api.anthropic.com')) { await dormir(piensa); return j({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'PRUEBA' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }); }
  if (!url.startsWith(BASE)) throw new Error('salida no prevista: ' + new URL(url).host);
  if (caeIdentidad && url.includes('wa_identidad')) throw new Error('se cayo la base');
  return real(u, o);
};
const wa = createRequire(import.meta.url)('../api/whatsapp.js');
const TEL = '5215500000077', corrida = Date.now().toString(36);
const manda = async (idm, texto) => {
  const crudo = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: `prueba.${corrida}.${idm}`, from: TEL, type: 'text', text: { body: texto } }] } }] }] });
  const req = Object.assign(Readable.from([Buffer.from(crudo)]), { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'secreto-de-prueba').update(crudo).digest('hex') } });
  return new Promise((ok, mal) => { const res = { status: (s) => ({ json: (b) => ok({ s, ...b }), send: () => ok({ s }) }) }; wa(req, res).catch(mal); });
};
const db = async (p, m = 'GET', b, k = SECRETA) => { const r = await real(`${BASE}/rest/v1/${p}`, { method: m, headers: { apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }); return { s: r.status, d: await r.json().catch(() => null) }; };
let fallos = 0; const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const callado = async (f) => { const e = console.error; console.error = () => {}; try { return await f(); } finally { console.error = e; } };
const limpiar = () => Promise.all([db(`wa_mensajes_vistos?id_mensaje=like.prueba.*`, 'DELETE'), db(`wa_mensajes?telefono=eq.${TEL}`, 'DELETE'), db(`wa_conversaciones?telefono=eq.${TEL}`, 'DELETE')]);
const prospectos = async () => (await db('prospectos?select=id&contacto_telefono=like.*5500000077')).d;
const antes = await prospectos();
await limpiar();
try {
  const a = manda('uno', '¿Que cuentas vigilas?'); await dormir(2500);
  const b = await manda('uno', '¿Que cuentas vigilas?');
  const ra = await a, c = await manda('uno', '¿Que cuentas vigilas?');
  ok(enviados.length === 1 && ra.s === 200, `Meta lo manda tres veces y sale UNA respuesta (${enviados.length})`);
  ok(b.s === 503 && b.enCurso, 'mientras piensa, el reintento recibe 503: Meta lo guarda por si el primero se muere');
  ok(c.s === 200 && c.repetido, 'ya contestado, el reintento recibe 200 y no gasta nada');
  const filas = (await db(`wa_mensajes?telefono=eq.${TEL}&select=direccion`)).d;
  ok(filas.length === 2, `quedan un mensaje de entrada y uno de salida (${filas.length})`);
  enviados = []; piensa = 100;
  await manda('dos', '¿Que cuentas vigilas?');
  ok(enviados.length === 1, 'la misma pregunta escrita otra vez, con otro id, SI se contesta');
  enviados = []; caeIdentidad = true;
  const roto = await callado(() => manda('tres', 'Hola').catch((e) => e.message)); caeIdentidad = false;
  const luego = await manda('tres', 'Hola');
  ok(/se cayo/.test(roto) && luego.s === 200 && enviados.length === 1, 'si el primer intento truena, el reintento contesta');
  await db('wa_mensajes_vistos', 'POST', { id_mensaje: `prueba.${corrida}.muerto`, abierto_en: new Date(Date.now() - 100000).toISOString() });
  enviados = []; await manda('muerto', 'Hola');
  ok(enviados.length === 1, 'si el primero se murio hace mas de 90 s sin cerrar, tambien');
  const pub = await Promise.all([db('rpc/wa_mensaje_abrir', 'POST', { p_id: 'x' }, PUBLICA), db('rpc/wa_mensaje_cerrar', 'POST', { p_id: 'x', p_atendido: true }, PUBLICA), db('wa_mensajes_vistos?limit=1', 'GET', undefined, PUBLICA)]);
  ok(pub.every((x) => x.s === 401 || x.s === 403), 'cerrado con la llave publica: ' + pub.map((x) => x.s));
} finally {
  await limpiar();
  for (const p of await prospectos()) if (!antes.some((x) => x.id === p.id)) await db(`prospectos?id=eq.${p.id}`, 'DELETE');
  ok((await prospectos()).length === antes.length && !(await db(`wa_mensajes?telefono=eq.${TEL}&select=id`)).d.length, 'staging quedo como estaba');
}
console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde'); process.exit(fallos ? 1 : 0);
