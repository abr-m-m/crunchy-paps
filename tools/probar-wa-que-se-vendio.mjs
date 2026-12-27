#!/usr/bin/env node
// tools/probar-wa-que-se-vendio.mjs - que se vendio y mes a mes, y el hueco que el servidor apunta solo.
// Contra STAGING, nunca produccion. Solo lee: los huecos van a un doble.
// Diseño: cambios/2026-12-27-que-se-vendio.md
import { mkdtempSync, writeFileSync } from 'node:fs';
import { exec, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { apuntarSiFalta, correrHerramienta, usarTransporteDePrueba } =
  require(process.argv[2] ? resolve(process.argv[2]) : '../api/whatsapp.js');

const STG = 'dkwatbsaidlfjqjnfyrk';
const dir = mkdtempSync(join(tmpdir(), 'wa-prod-'));
let nq = 0;
const sql = async (q) => {
  const f = join(dir, `q${nq++}.sql`); writeFileSync(f, q);
  const { stdout } = await promisify(exec)(`supabase db query --linked --project-ref ${STG} -o json --file "${f}"`);
  return JSON.parse(stdout.slice(stdout.indexOf('{'))).rows || [];
};
const kout = execFileSync('supabase', ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const kj = JSON.parse(kout.slice(kout.search(/[[{]/)));
const llaves = Array.isArray(kj) ? kj : (kj.keys || kj.data || []);
const SECRETA = llaves.find((k) => String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
if (!SECRETA) { console.error('Falta la llave de staging'); process.exit(1); }
const pedir = async (path, method, body) => {
  const r = await fetch(`https://${STG}.supabase.co/rest/v1/${path}`, { method, body: JSON.stringify(body || {}),
    headers: { apikey: SECRETA, Authorization: `Bearer ${SECRETA}`, 'Content-Type': 'application/json' } });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
};
usarTransporteDePrueba(pedir);
let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

const [dueno] = await sql(`select telefono from vendedores where activo and lower(trim(rol)) in ('admin','administrador') order by id limit 1`);
const yo = { esDueno: true, telefono: dueno.telefono, nombre: 'PRUEBA' };
const pide = async (tema, desde, hasta) => {
  const t = await correrHerramienta('negocio', { tema, desde, hasta }, yo);
  try { return JSON.parse(t); } catch { console.error(tema, t); process.exit(1); }
};
const suma = (l, k) => l.reduce((a, x) => a + Number(x[k] || 0), 0);
const real = (d, h) => `from bi.ordenes_con_historia o where coalesce(o.tipo_interno,'')='' and o.estatus_pedido<>'Cancelado'
  and (o.fecha_orden at time zone 'America/Mexico_City')::date between '${d}' and '${h}'`;
const MARZO = real('2026-03-01', '2026-03-31');

console.log('\n1. Las cifras, contra una cuenta aparte');
const [todo, mar, vacio, hist, ajeno, vta, [a], [m], [v]] = await Promise.all([
  pide('productos', '', ''), pide('productos', '2026-03-01', '2026-03-31'), pide('productos', '2024-01-01', '2024-02-01'),
  pide('historia', '', ''),
  pedir('rpc/wa_negocio', 'POST', { p_telefono: '5500000999', p_tema: 'productos', p_desde: null, p_hasta: null }),
  pedir('rpc/wa_ventas', 'POST', { p_desde: '2026-03-01', p_hasta: '2026-03-31' }),
  sql(`select count(*)::int n, sum(coalesce(subtotal,0)-coalesce(descuento,0))::float s ${real('2000-01-01', '2100-01-01')}`),
  sql(`select count(*)::int n, sum(coalesce(subtotal,0)-coalesce(descuento,0))::float s,
        (select sum(case when d.tipo_venta='A granel' then d.gramos_vendidos when d.presentacion='1kg' then d.cantidad*1000
                         when d.presentacion in ('50g','100g','250g','500g') then d.cantidad*replace(d.presentacion,'g','')::numeric end)::float/1000
           from bi.detalle_con_historia d where d.id_orden in (select o.id ${MARZO})) kg ${MARZO}`),
  sql(`select has_function_privilege('anon','public.wa_negocio(text,text,date,date)','execute') a,
              has_function_privilege('authenticated','public.wa_negocio(text,text,date,date)','execute') b`),
]);
ok(todo.pedidos === a.n && Math.abs(todo.neto - a.s) < 0.01, `todo: ${todo.pedidos} pedidos y $${todo.neto}`);
ok(Math.abs(suma(todo.porMes, 'neto') - todo.neto) < 0.5 && suma(todo.porMes, 'pedidos') === todo.pedidos, 'los meses suman el total');
ok(mar.pedidos === m.n && Math.abs(mar.neto - m.s) < 0.01 && mar.porMes.length === 1 && Math.abs(mar.porMes[0].kg - m.kg) < 0.06,
  `marzo 2026: $${mar.neto} y ${mar.porMes[0].kg} kg`);
ok(vta.ok && Math.abs(Number(vta.data.neto) - mar.neto) < 0.01, `es la misma cifra que da la herramienta ventas: $${vta.data?.neto}`);
ok(!todo.porProducto.some((x) => x.producto === 'Natural' || x.producto === 'Adobada'), 'Natural y Naturales son un solo producto');
ok(vacio.pedidos === 0 && vacio.porMes.length === 0, 'un periodo sin ventas contesta cero, no un error');
ok(hist.hasta < '2026-06-01' && /NO porque dejara de haber ventas/.test(hist.nota), `la historia dice hasta donde llega: ${hist.hasta}`);
ok(!v.a && !v.b && ajeno.data?.error === 'solo_dueno', 'ni la llave publica ni quien no es dueño la ven');

console.log('\n2. El hueco que no se apunto');
const huecos = []; let falla = false;
usarTransporteDePrueba(async (p, me, b) => {
  huecos.push(b.p_data);
  return falla ? { ok: false, status: 500 } : { ok: true, status: 200, data: { ok: true } };
});
const caso = async (texto, { usadas = [], id = yo, q = 'Qué se vendió?', hilo = [] } = {}) => {
  huecos.length = 0;
  const r = await apuntarSiFalta(id, q, texto, usadas, hilo);
  return { r, n: huecos.length, h: huecos[0] };
};
const REALES = [
  'Los gastos no los puedo sumar, no tengo herramienta para consultarlos.',
  'Todo bien.\n\nCon las herramientas que tengo no puedo ver qué sabores se vendieron.\n\nTe puedo apuntar la consulta.',
  'No tengo ninguna herramienta para crear pedidos a nombre de un cliente.',
  'Yo no puedo hacer eso desde aquí.',
];
for (const t of REALES) {
  const c = await caso(t);
  ok(c.n === 1 && c.r.startsWith(t) && /Ya quedó apuntado/.test(c.r), `se apunta: «${c.h?.queFalta}»`);
}
for (const t of ['No hubo ventas en octubre.', 'Tengo doce herramientas: ventas, negocio y redes.',
  'Ese sabor no existe en el catálogo.', 'No puedo leer la foto, mándala otra vez.']) {
  ok((await caso(t)).n === 0, `no se apunta: «${t}»`);
}
ok((await caso(REALES[0], { usadas: ['registrar_hueco'] })).n === 0, 'si el agente ya lo apunto, no se repite');
ok((await caso(REALES[0], { id: { esDueno: false } })).n === 0, 'a un cliente no se le habla de herramientas');
const si = await caso(REALES[1], { q: 'Sí', hilo: [{ role: 'user', content: 'x' },
  { role: 'assistant', content: 'Si quieres, reviso las ventas de junio y julio para ver qué se vendió.' }] });
ok(/junio y julio/.test(si.h?.pregunta || ''), `un «Sí» se guarda con su contexto: ${si.h?.pregunta}`);
falla = true;
ok((await caso(REALES[0])).r === REALES[0], 'si no se pudo guardar, no dice que si');

console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exitCode = fallos ? 1 : 0;
