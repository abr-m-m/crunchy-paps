#!/usr/bin/env node
// ============================================================================
//  tools/probar-ig-cuentas.mjs — el dueño maneja por WhatsApp la lista de cuentas.   (STAGING)
//
//    node C:\\Proyectos\\crunchy-paps\\tools\\probar-ig-cuentas.mjs
//
//  Instagram es un doble; la base es la de staging DE VERDAD y queda como estaba.
//  Diseño: cambios/2026-12-27-cuentas-de-instagram.md
// ============================================================================
import { writeFileSync, mkdtempSync } from 'node:fs';
import { exec, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
delete process.env.VERCEL;
process.env.IG_TOKEN = 'SECRETO-DE-MENTIRA'; process.env.IG_USER_ID = '111';
const ig = require('../api/_instagram.js'), wa = require('../api/whatsapp.js'), R = require('../api/ig-radar.js');
let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const callado = async (f) => { const e = console.error; console.error = () => {}; try { return await f(); } finally { console.error = e; } };

console.log('\n1. De lo que escribe, el usuario');
ok(['@Tal.Cual', 'tal.cual', 'https://www.instagram.com/tal.cual/', 'instagram.com/tal.cual?igsh=x', 'https://m.instagram.com/tal.cual/reels/'].every((x) => ig.usuarioDe(x) === 'tal.cual'), '@, nombre o enlace del perfil');
ok(['https://www.instagram.com/reel/DhNv/', 'instagram.com/p/abc', '', 'dos palabras', 'x){followers_count}', 'https://instagram.com/'].every((x) => ig.usuarioDe(x) === null), 'el enlace de un video, o algo raro, no pasa');

const STG = 'dkwatbsaidlfjqjnfyrk', URL = `https://${STG}.supabase.co/rest/v1/`;
const dir = mkdtempSync(join(tmpdir(), 'ig-semana-')); let nq = 0;
const sql = async (q) => {
  const a = join(dir, `q${nq++}.sql`); writeFileSync(a, q);
  const { stdout } = await promisify(exec)(`supabase db query --linked --project-ref ${STG} -o json --file "${a}"`);
  return JSON.parse(stdout.slice(stdout.indexOf('{'))).rows || [];
};
const kout = execFileSync('supabase', ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const kj = JSON.parse(kout.slice(kout.search(/[[{]/))), llaves = Array.isArray(kj) ? kj : (kj.keys || kj.data || []);
const llave = (t, pre) => llaves.find((k) => k.type === t || String(k.api_key || '').startsWith(pre))?.api_key;
const SECRETA = llave('secret', 'sb_secret_'), PUBLICA = llave('publishable', 'sb_publishable_');
const pedir = async (path, method = 'GET', body, k = SECRETA) => {
  const r = await fetch(URL + path, { method, headers: { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
};

// ── Dobles ──────────────────────────────────────────────────────────────────
let visto = [], modo = () => null, videos = 6;
ig.usarFetchDePrueba(async (u) => {
  const r = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
  const m = /username\(([^)]+)\)/.exec(u.searchParams.get('fields') || '');
  visto.push(m && m[1]); const e = modo(m && m[1]);
  if (e === 'red') throw new Error('se cayo la red');
  if (e) return r({ error: e }, 400);
  return r({ business_discovery: { followers_count: 9, media: { data: Array.from({ length: videos }, (_, i) => ({ id: 'P' + i, media_type: 'VIDEO',
    media_product_type: 'REELS', caption: 'PRUEBA', timestamp: new Date().toISOString(), permalink: 'https://x/' + i, like_count: 5, comments_count: 1, view_count: i ? 1000 : 9000 })) } } });
});
const antes = await sql(`select jsonb_agg(to_jsonb(c)) c from ig_cuentas c`);
const [q] = await sql(`select (select telefono from vendedores where activo and lower(trim(rol)) in ('admin','administrador') order by id limit 1) d,
  (select telefono from vendedores where activo and lower(trim(rol)) not in ('admin','administrador') and telefono is not null order by id limit 1) v`);
wa.usarTransporteDePrueba((a, b, c) => pedir(a, b, c));
const DU = { esDueno: true, nivel: 'consumidor', nombre: 'Prueba', telefono: q.d };
const usa = (accion, cuentas = [], id = DU) => callado(() => wa.correrHerramienta('cuentas_redes', { accion, cuentas }, id));
const res = async (...a) => JSON.parse(await usa(...a)).resultado;
const fila = async (u) => (await sql(`select grupo, estado, activa, revisada_en from ig_cuentas where usuario = '${u}'`))[0];
const c = (usuario, tema = 'cdmx') => ({ usuario, tema });
try {
  console.log('\n2. Ver');
  const v = JSON.parse(await usa('ver'));
  const [n0] = await sql(`select count(*)::int n from ig_cuentas where activa and estado = 'ok' and grupo <> 'propia'`);
  ok(v.cuantas === n0.n && v.cuentas.length === n0.n && !JSON.stringify(v).includes('crunchy.papsmx'), `las ${n0.n} que se leen, sin la propia`);
  ok(v.cuentas.find((x) => x.usuario === 'cdmxsecreta')?.vistasNormales > 100000 && v.noSePuedenLeer.includes('mafer.gonzy'), 'con lo normal de cada una, y aparte las que no se pueden leer');

  console.log('\n3. Agregar');
  const [a1] = await res('agregar', [c('https://www.instagram.com/Prueba.Uno/')]);
  const f1 = await fila('prueba.uno');
  ok(a1.hecho && a1.vistasNormales === 1000 && !a1.yaEstaba && a1.cuentasEnLaLista === n0.n + 1, 'se comprueba con Meta y entra: ' + JSON.stringify(a1));
  ok(f1.activa && f1.estado === 'ok' && f1.grupo === 'cdmx' && f1.revisada_en === null, 'queda la primera de la fila para mañana');
  const [a2] = await res('agregar', [c('@prueba.uno', 'humor')]);
  ok(a2.yaEstaba && a2.cuentasEnLaLista === n0.n + 1 && (await fila('prueba.uno')).grupo === 'humor', 'repetirla no la duplica y corrige el tema');
  modo = (u) => ({ 'prueba.personal': { code: 100, error_subcode: 2207013, message: 'Invalid user id' }, 'prueba.red': 'red' }[u] || null);
  const tres = await res('agregar', [c('prueba.personal'), c('prueba.red'), c('https://instagram.com/reel/abc'), c('prueba.dos', 'comida')]);
  ok(!tres[0].hecho && /personal/.test(tres[0].porque) && !tres[1].hecho && /no contesto/.test(tres[1].porque) && /enlace de un video/.test(tres[2].porque) && tres[3].hecho, 'de cuatro, entra la buena y las otras tres dicen por que no');
  ok(!(await fila('prueba.personal')) && !(await fila('prueba.red')), 'y las que fallaron no dejan fila');
  modo = () => ({ code: 4, message: 'Application request limit reached' }); visto = [];
  const lim = await res('agregar', [c('prueba.tres'), c('prueba.cuatro')]);
  ok(visto.length === 1 && lim.every((x) => !x.hecho && /limite/.test(x.porque)), 'si Meta corta, no insiste con las demas');
  modo = () => null; videos = 3;
  ok(/casi no tiene videos/.test((await res('agregar', [c('prueba.pobre')]))[0].porque) && !(await fila('prueba.pobre')), 'con tres videos no entra');
  videos = 6;
  ok(/la cuenta del negocio/.test((await res('agregar', [c('crunchy.papsmx')]))[0].porque) && (await fila('crunchy.papsmx')).grupo === 'propia', 'la propia no se toca');
  const seis = JSON.parse(await usa('quitar', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((x) => c('no.' + x))));
  ok(seis.resultado.length === 5 && seis.faltaron[0] === 'no.a6', 'de seis, avisa cual falto');

  console.log('\n4. Quitar');
  const [b1] = await res('quitar', [c('prueba.uno')]);
  ok(b1.hecho && (await fila('prueba.uno')).activa === false, 'sale de la lista sin borrarse');
  ok(/no esta en la lista/.test((await res('quitar', [c('prueba.uno')]))[0].porque), 'quitarla otra vez no finge');
  ok(!(await res('quitar', [c('crunchy.papsmx')]))[0].hecho, 'la propia no se puede quitar');
  const [b2] = await res('agregar', [c('prueba.uno', 'comida')]);
  ok(b2.hecho && (await fila('prueba.uno')).activa, 'y se puede regresar');

  console.log('\n5. Lo quitado deja de contar en la semana desde ya');
  let refs = null;
  R.usarDePrueba({ transporte: pedir, modelo: async (t) => { refs = t; return { stop_reason: 'refusal', content: [], usage: {} }; } });
  ig.usarFetchDePrueba(async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }));
  await callado(() => R.armarSemana('2099-01-05', Date.now()).catch(() => 0));
  const con = (refs.match(/"cuenta": "motorpasionmexico"/g) || []).length;
  await sql(`update ig_cuentas set activa = false where usuario = 'motorpasionmexico'`); refs = null;
  await callado(() => R.armarSemana('2099-01-05', Date.now()).catch(() => 0));
  ok(con > 0 && refs && !/"cuenta": "motorpasionmexico"/.test(refs), `motorpasionmexico daba ${con} referencias; quitada, cero`);

  console.log('\n6. El tope de 70');
  await sql(`insert into ig_cuentas (usuario, grupo, estado) select 'relleno.' || i, 'local', 'ok' from generate_series(1, 70) i`);
  const ll = await pedir('rpc/ig_cuenta_poner', 'POST', { p_telefono: q.d, p_usuario: 'prueba.llena', p_grupo: 'cdmx' });
  ok(ll.data.error === 'lista_llena' && !(await fila('prueba.llena')), 'llena, dice que no');

  console.log('\n7. Cerrada a los demas');
  ok(wa.herramientasPara(DU).some((h) => h.name === 'cuentas_redes') && /- cuentas_redes:/.test(wa.sistema(DU)), 'el dueño la tiene');
  const TI = { esCliente: true, nivel: 'tienda', nombre: 'T', telefono: '5500000999' };
  ok(!wa.herramientasPara(TI).some((h) => h.name === 'cuentas_redes') && !/cuentas_redes/.test(wa.sistema(TI)) && /Solo|solo/.test(await usa('ver', [], TI)), 'una tienda ni la ve ni la usa');
  const cuerpos = [['ig_cuentas_ver', {}], ['ig_cuenta_poner', { p_usuario: 'prueba.intruso', p_grupo: 'cdmx' }], ['ig_cuenta_quitar', { p_usuario: 'cdmxsecreta' }]];
  const ven = await Promise.all(cuerpos.map(([f, b]) => pedir('rpc/' + f, 'POST', { p_telefono: q.v, ...b })));
  ok(q.v && ven.every((x) => x.data && x.data.error === 'solo_dueno'), 'un vendedor no, aunque llame directo');
  const pub = await Promise.all(cuerpos.map(([f, b]) => pedir('rpc/' + f, 'POST', { p_telefono: q.d, ...b }, PUBLICA)));
  ok(pub.every((x) => x.status === 401 || x.status === 403), 'con la llave publica, ninguna: ' + pub.map((x) => x.status));
} finally {
  const j = JSON.stringify(antes[0].c).replace(/'/g, "''");
  await sql(`with x as (select * from jsonb_populate_recordset(null::ig_cuentas, '${j}'::jsonb)), b as (delete from ig_cuentas c where not exists (select 1 from x where x.usuario = c.usuario) returning 1)
    update ig_cuentas c set grupo = x.grupo, estado = x.estado, activa = x.activa, nota = x.nota, revisada_en = x.revisada_en from x where x.usuario = c.usuario`);
  const [d] = await sql(`select count(*)::int n, count(*) filter (where activa)::int a from ig_cuentas`);
  ok(d.n === antes[0].c.length && d.a === antes[0].c.filter((x) => x.activa).length, `la lista quedo como estaba (${d.n})`);
}
console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
