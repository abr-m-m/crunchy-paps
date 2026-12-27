#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-dueno-pedido-y-negocio.mjs — el dueño por WhatsApp: dicta el pedido de un
//  cliente y pregunta por el negocio.        (contra STAGING, nunca produccion)
//
//  Corre el `correrHerramienta` REAL con transporte REAL, y luego mira las filas
//  por SQL (regla 58). En ROJO contra el codigo viejo (regla 54):
//    git show HEAD:api/whatsapp.js > api/_viejo.cjs && node tools/probar-wa-dueno-pedido-y-negocio.mjs api/_viejo.cjs
//  Diseño: cambios/2026-12-26-el-agente-del-dueno.md
// ============================================================================
import { writeFileSync, mkdtempSync } from 'node:fs';
import { exec, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { herramientasPara, correrHerramienta, usarTransporteDePrueba } =
  require(process.argv[2] ? resolve(process.argv[2]) : '../api/whatsapp.js');

const STG = 'dkwatbsaidlfjqjnfyrk';
const URL = `https://${STG}.supabase.co/rest/v1/`;
const dir = mkdtempSync(join(tmpdir(), 'wa-dueno-'));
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
const llave = (tipo, pre) => llaves.find((k) => k.type === tipo || String(k.api_key || '').startsWith(pre))?.api_key;
const SECRETA = llave('secret', 'sb_secret_'), PUBLICA = llave('publishable', 'sb_publishable_');
if (!SECRETA || !PUBLICA) { console.error('Faltan llaves de staging'); process.exit(1); }
const pedir = async (path, method, body, k = SECRETA) => {
  const r = await fetch(URL + path, { method, headers: { apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
};
usarTransporteDePrueba((p, m, b) => pedir(p, m, b));
const rpc = (f, b, k) => pedir('rpc/' + f, 'POST', b, k);
let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

const T = { tienda: '5500000781', viejo: '5500000782', nuevo: '5500000783' };
const LISTA = Object.values(T).map((t) => `'${t}'`).join(',');
const ES_PRUEBA = `right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10) in (${LISTA})`;
const LIMPIA = `with c as (select id from clientes where ${ES_PRUEBA}), o as (select id from ordenes where id_cliente in (select id from c)),
  d as (delete from ordenes_detalle where id_orden in (select id from o) returning 1), l as (delete from lealtad_movimientos where id_cliente in (select id from c) returning 1),
  x as (delete from ordenes where id in (select id from o) returning 1) select (select count(*) from x) n`;
const limpiar = async () => { await sql(LIMPIA); await sql(`delete from clientes where ${ES_PRUEBA} and nombre like 'PRUEBA%'`); };

await limpiar();
try {
  const [[dueno], [P], [fecha]] = await Promise.all([
    sql(`select telefono from vendedores where activo and lower(trim(rol)) in ('admin','administrador') order by id limit 1`),
    // Un producto donde el nivel SE NOTA; si los dos precios fueran iguales, no probaria nada.
    sql(`select p.id, (cotizar_linea(p.id,'tienda',3,0)->>'subtotal')::numeric t, (cotizar_linea(p.id,'consumidor',3,0)->>'subtotal')::numeric c
           from productos p where p.activo and not coalesce(p.descontinuado,false) and p.presentacion <> 'Granel' and p.precio_tienda > 0
            and (cotizar_linea(p.id,'tienda',3,0)->>'subtotal')::numeric <> (cotizar_linea(p.id,'consumidor',3,0)->>'subtotal')::numeric
          order by p.id limit 1`),
    sql(`select (current_date + 1)::text f`),
  ]);
  await sql(`insert into clientes (telefono,nombre,tipo,tipo_id,aprobado_b2b,direccion,cp,colonia) values
    ('${T.tienda}','PRUEBA Tienda','Tienda / Abarrotes',3,true,'Av Tienda 1','03400','Alamos'),
    ('${T.viejo}','PRUEBA Viejo','Consumidor',1,true,'Calle Ficha 9','06700','Roma Norte')`);
  const TEL = '521' + dueno.telefono.replace(/\D/g, '').slice(-10);
  const yo = { ...(await rpc('wa_identidad', { p_telefono: TEL })).data, telefono: TEL, idMensaje: 'wamid.D' + Date.now() };
  console.log(`\n1. Quien es quien. Producto ${P.id}: 3 pzas = $${P.t} tienda, $${P.c} consumidor`);
  ok(yo.esDueno === true, 'staging lo reconoce como dueño');
  const H = herramientasPara(yo);
  ok(H.some((h) => h.name === 'crear_pedido'), 'le llega crear_pedido');
  ok(H.some((h) => h.name === 'negocio'), 'y le llega negocio');
  ok(!herramientasPara({ nivel: 'tienda', esCliente: true }).some((h) => h.name === 'negocio'), 'a una tienda NO le llega negocio');

  const lineas = [{ idProducto: P.id, cantidad: 3, caja: 0 }];
  const vacio = { nombre: '', direccion: '', colonia: '', cp: '' };
  const crear = (x) => correrHerramienta('crear_pedido', { lineas, fechaEntrega: fecha.f, notas: '', ...vacio, ...x }, yo);

  console.log('\n2. El precio es el del CLIENTE');
  const cot = async (t) => { try { return JSON.parse(await correrHerramienta('cotizar', { lineas, paraTelefono: t }, yo)).total; } catch { return null; } };
  const [ct, cy, cm] = await Promise.all([cot('55 0000 0781'), cot(''), correrHerramienta('cotizar', { lineas, paraTelefono: '123' }, yo)]);
  ok(Number(ct) === Number(P.t), `para la tienda, dictado con espacios: $${ct}`);
  ok(Number(cy) === Number(P.c), `sin cliente, el suyo: $${cy}`);
  ok(/No reconozco/.test(cm), 'un telefono malo NO cotiza en silencio con el nivel del dueño');

  console.log('\n3. Tres clientes dictados en UN mensaje');
  const rs = [];
  rs.push(await crear({ paraTelefono: '55 0000 0781' }));
  rs.push(await crear({ paraTelefono: T.viejo }));
  rs.push(await crear({ paraTelefono: T.nuevo, nombre: 'PRUEBA Nuevo', direccion: 'Colima 5', colonia: 'Roma Norte', cp: '06700' }));
  const rep = await crear({ paraTelefono: T.viejo });
  for (const r of rs) ok(/^Pedido PED-/.test(r), r.slice(0, 90));
  ok(/ya estaba creado/.test(rep), 'y repetir uno NO lo duplica');

  console.log('\n4. Lo que NO se puede');
  const [sin, malo, propio, colado, anonP, anonN, ajeno] = await Promise.all([
    crear({}), crear({ paraTelefono: '99' }), crear({ paraTelefono: dueno.telefono }),
    rpc('wa_crear_pedido', { p_telefono: T.tienda, p_data: { paraTelefono: T.viejo } }),
    rpc('wa_crear_pedido', { p_telefono: TEL, p_data: {} }, PUBLICA),
    rpc('wa_negocio', { p_telefono: TEL, p_tema: 'gastos' }, PUBLICA),
    rpc('wa_negocio', { p_telefono: T.tienda, p_tema: 'gastos' }),
  ]);
  ok(/falta el telefono/.test(sin), 'sin telefono no crea');
  ok(/No reconozco/.test(malo), 'con telefono invalido no crea');
  ok(/falta el telefono/.test(propio), 'con SU telefono no crea');
  ok(colado.data?.error === 'solo_el_dueno_pide_por_otro', `una tienda no pide por otro: ${colado.data?.error}`);
  ok([401, 403, 404].includes(anonP.status) && [401, 403, 404].includes(anonN.status), `llave publica fuera de las dos (${anonP.status}/${anonN.status})`);
  ok(ajeno.data?.error === 'solo_dueno', `wa_negocio rechaza a quien no es dueño: ${ajeno.data?.error}`);

  console.log('\n5. El negocio, por tema');
  const temas = ['produccion', 'equipo', 'clientes', 'gastos', 'caja', 'reparto', 'prospeccion', 'margen', 'insumos', 'historia', 'productos'];
  const neg = await Promise.all(temas.map((tema) => correrHerramienta('negocio', { tema, desde: '2026-01-01', hasta: '2026-12-31' }, yo)));
  const N = {};
  temas.forEach((t, i) => { try { N[t] = JSON.parse(neg[i]); } catch { N[t] = null; } ok(N[t]?.ok === true, `${t}: ${neg[i].length} caracteres`); });
  ok(!/pin_hash|telefono|direccion/i.test(neg.join('')), 'sin telefonos, PIN ni direcciones');

  // Las filas, por otro camino.
  const [filas, [v]] = await Promise.all([
    sql(`select right(c.telefono,10) tel, o.total, o.direccion, o.cp, o.notas, o.canal, o.estatus_pedido, c.direccion cdir
           from ordenes o join clientes c on c.id=o.id_cliente where right(regexp_replace(c.telefono,'[^0-9]','','g'),10) in (${LISTA})`),
    sql(`select (select coalesce(sum(monto),0) from gastos where fecha between '2026-01-01' and '2026-12-31' and coalesce(estatus,'')<>'rechazado') g,
                (select count(*) from prospectos) p, (select count(*) from insumos where activo) i,
                (select c.costo_unidad from insumos_costos c join insumos x on x.id=c.id_insumo where x.nombre='Papa' and vigente_desde<=current_date order by vigente_desde desc, c.id desc limit 1) papa, (select count(*) from clientes) c,
                (select count(*) from caja_dias where estatus='abierta' and fecha < current_date) k`),
  ]);
  console.log('\n6. Mirando las filas');
  const de = (t) => filas.find((f) => f.tel === t) || {};
  ok(filas.length === 3, `tres pedidos, uno por cliente (${filas.length})`);
  ok(Number(de(T.tienda).total) === Number(P.t), `la tienda paga precio de tienda: ${de(T.tienda).total}`);
  ok(de(T.viejo).direccion === 'Calle Ficha 9' && de(T.viejo).cp === '06700', `la direccion sale de su ficha: ${de(T.viejo).direccion}`);
  ok(de(T.viejo).cdir === 'Calle Ficha 9', 'y la ficha no se piso');
  ok(de(T.nuevo).direccion === 'Colima 5', 'el nuevo quedo dado de alta con su direccion');
  ok(filas.length > 0 && filas.every((f) => /Levantado por/.test(f.notas) && f.canal === 'whatsapp' && f.estatus_pedido === 'Pendiente'), 'los tres dicen quien los levanto y nacen Pendientes');
  const suma = (o) => Object.values(o || {}).reduce((a, b) => a + Number(b), 0);
  ok(Number(N.gastos?.total) === Number(v.g), `gastos cuadra con la tabla: ${N.gastos?.total}`);
  ok(suma(N.prospeccion?.prospectosPorEstatus) === Number(v.p), `prospectos cuadra: ${v.p}`);
  ok(suma(N.clientes?.porTipo) === Number(v.c), `clientes cuadra: ${v.c}`);
  ok((N.insumos?.costos || []).length === Number(v.i), `insumos activos cuadra: ${v.i}`);
  ok(Number((N.insumos?.costos || []).find((x) => x.insumo === 'Papa')?.costo) === Number(v.papa), `la papa, a su costo vigente: ${v.papa}`);
  ok(Number(N.caja?.cajasSinCerrar) === Number(v.k), `cajas sin cerrar cuadra: ${v.k}`);
} finally {
  await limpiar();
  const [q] = await sql(`select count(*) n from clientes where ${ES_PRUEBA}`);
  ok(Number(q.n) === 0, 'staging queda como estaba');
}
console.log(fallos ? `\n${fallos} FALLAN\n` : '\nTodo en verde\n');
process.exit(fallos ? 1 : 0);
