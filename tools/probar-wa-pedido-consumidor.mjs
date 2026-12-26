#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-pedido-consumidor.mjs — el consumidor pide por WhatsApp
//  node tools/probar-wa-pedido-consumidor.mjs        (contra STAGING, nunca produccion)
//
//  EL CASO. Desde el 14 nov el agente levanta pedidos, pero solo de tienda,
//  restaurante y mayorista. Diego (10 dic), Javier (11 dic) y Jocelyn (14 dic)
//  llegaron queriendo comprar, recibieron precio y fecha, y se fueron sin
//  pedido. El 20 dic Abraham le pregunto si podia tomar pedidos de sus clientes
//  y contesto que no tenia herramienta.
//
//  POR QUE NO BASTABA ABRIR LA PUERTA, que es lo que esta prueba vigila: un
//  consumidor nuevo NO EXISTE en `clientes`. Sin direccion el pedido nace sin
//  saber a donde se lleva; sin `id_cliente` nace sin atribucion y SIN PUNTOS. Se
//  comprueban las dos cosas MIRANDO LA FILA (regla 58: con un metodo distinto
//  del que la escribio), no creyendole al `ok:true` que devuelve el RPC.
//
//  Y VIGILA DOS COSAS MAS, que son las que pueden hacer dano:
//   - Que `wa_crear_pedido` NO sea alcanzable con la llave publica. Se prueba
//     llamandola, no leyendo el GRANT: RLS y GRANT son cerraduras distintas
//     (regla 41) y una funcion nueva concede EXECUTE a PUBLIC (regla 42).
//   - Que a una TIENDA no se le mande direccion. `registrar_o_actualizar_cliente`
//     sobreescribe con lo que llegue, asi que mandarsela le cambiaria su
//     direccion de entrega — y eso se descubre el dia del reparto.
//
//  Para verla en ROJO contra el codigo viejo (regla 54):
//    git show HEAD:api/whatsapp.js > /tmp/viejo.cjs
//    node tools/probar-wa-pedido-consumidor.mjs /tmp/viejo.cjs
//  (y la parte del servidor, volviendo a aplicar wa_crear_pedido v1 a staging)
//
//  Diseno: cambios/2026-12-22-el-agente-toma-pedidos.md
// ============================================================================

import { writeFileSync, mkdtempSync } from 'node:fs';
import { execSync, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mod = require(process.argv[2] ? resolve(process.argv[2]) : '../api/whatsapp.js');
const { herramientasPara, correrHerramienta, usarTransporteDePrueba } = mod;
// Respaldos para la corrida en ROJO: contra el codigo de antes del 22 dic esta
// funcion no existe y la herramienta tampoco. Sin esto la prueba revienta en la
// primera asercion y las demas no se llegan a ver caer.
const pideConDireccion = mod.pideConDireccion || (() => false);
const SIN_HERRAMIENTA = { input_schema: { required: [], properties: {} } };
const pedidoDe = (id) => herramientasPara(id).find((t) => t.name === 'crear_pedido') || SIN_HERRAMIENTA;

const STG = 'dkwatbsaidlfjqjnfyrk';
const PROD = 'xbyzarzyxiugrucyjwfn';
const URL = `https://${STG}.supabase.co/rest/v1/`;
if (URL.includes(PROD)) { console.error('ESTO APUNTA A PRODUCCION. Fuera.'); process.exit(1); }

const dir = mkdtempSync(join(tmpdir(), 'wa-pedcons-'));
const sql = (q) => {
  const f = join(dir, 'q.sql');
  writeFileSync(f, q);
  const out = execSync(`supabase db query --linked --project-ref ${STG} -o json --file "${f}"`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const i = out.indexOf('{');
  return i < 0 ? [] : (JSON.parse(out.slice(i)).rows || []);
};

const kout = execFileSync('supabase',
  ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const kj = JSON.parse(kout.slice(kout.search(/[[{]/)));
const llaves = Array.isArray(kj) ? kj : (kj.keys || kj.data || []);
const SECRETA = llaves.find((k) => k.type === 'secret' || String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
// La `anon` LEGACY esta apagada desde el 18 sep 2026: con ella TODO da 401 y
// «rechazada por permisos» no se distingue de «llave muerta». Se exige la
// publishable, y abajo hay un control que comprueba que esa llave SI abre algo
// publico antes de creerse ningun rechazo.
const PUBLICA = llaves.find((k) => k.type === 'publishable'
  || String(k.api_key || '').startsWith('sb_publishable_'))?.api_key;
if (!SECRETA || !PUBLICA) { console.error('El CLI no devolvio las dos llaves de staging.'); process.exit(1); }

const cab = (k) => ({ apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' });
const rpc = (f, b, k) => fetch(URL + 'rpc/' + f, { method: 'POST', headers: cab(k || SECRETA), body: JSON.stringify(b || {}) })
  .then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => null) }));

let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

// ── El decorado ─────────────────────────────────────────────────────────────
const TEL = '5215500000777';          // 10 digitos reales: 5500000777
const TEL10 = '5500000777';
const CP_CDMX = '06700';              // Roma Norte
const CP_FUERA = '64000';             // Monterrey
// `ordenes` no tiene columna telefono: el pedido se ata al cliente por
// id_cliente y nada mas. Para contar lo que escribe ESTA prueba hace falta una
// marca propia, asi que viaja en las notas.
const MARCA = '[wa] prueba ' + TEL10;

const previo = sql(`select count(*) n from clientes
  where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10) = '${TEL10}'`)[0].n;
if (Number(previo) !== 0) {
  console.error(`El telefono de prueba ${TEL10} YA existe en clientes de staging.\n`
    + 'La prueba crearia encima de alguien real: parar en vez de dar verde.');
  process.exit(1);
}

const P = sql(`select id, sabor, presentacion from productos
   where activo and not coalesce(descontinuado,false)
     and presentacion <> 'Granel' and coalesce(tipo_venta,1) <> 2
     and coalesce(precio_consumidor,0) > 0
   order by id limit 1`)[0];
if (!P) { console.error('Staging no tiene un producto de pieza con precio de consumidor.'); process.exit(1); }

// El total NO se calcula aqui: lo da la funcion que decide (regla 4 y 63).
const COT = sql(`select cotizar_linea(${P.id}, 'consumidor', 3, 0) as c`)[0].c;
const TOTAL = Number(COT.subtotal);
// current_date de la base, que esta en America/Mexico_City desde el 18 sep 2026.
const FECHA = sql("select (current_date + 1)::text f")[0].f;
console.log(`\nProducto ${P.id} — ${P.sabor} ${P.presentacion} · 3 piezas = $${TOTAL} · entrega ${FECHA}`);

const pdata = (extra) => ({
  metodoEntrega: 'domicilio', fechaEntrega: FECHA, tipoPagoId: 1, tipoPago: 'Efectivo',
  notas: MARCA, total: TOTAL,
  productos: [{ idProducto: String(P.id), sabor: P.sabor, presentacion: P.presentacion,
                tipoVenta: 'Por Pieza', cantidad: 3, gramos: 0, caja: 0 }],
  ...extra,
});

// ── 1. A quien se le ofrece la herramienta ──────────────────────────────────
console.log('\n1. A quien le llega `crear_pedido`');
const nombres = (id) => herramientasPara(id).map((t) => t.name);
ok(nombres({ nivel: 'consumidor', esCliente: true, idCliente: 9 }).includes('crear_pedido'),
  'consumidor que ya es cliente: SI (antes del 22 dic, no)');
ok(nombres({ nivel: 'consumidor', esCliente: false }).includes('crear_pedido'),
  'alguien que escribe por primera vez: SI — es el caso de Jocelyn');
ok(nombres({ nivel: 'tienda', esCliente: true, idCliente: 9 }).includes('crear_pedido'),
  'tienda: sigue teniendola');
// 26 dic 2026: el dueño SI la tiene, pero solo para el pedido de un cliente.
ok(pedidoDe({ nivel: 'consumidor', esDueno: true, esVendedor: true }).input_schema.required.includes('paraTelefono'),
  'EL DUENO: solo para otro, con el telefono del cliente obligatorio');

console.log('\n   Y al consumidor se le piden cuatro datos mas que a la tienda');
{
  const tc = pedidoDe({ nivel: 'consumidor', esCliente: false });
  const tt = pedidoDe({ nivel: 'tienda', esCliente: true, idCliente: 9 });
  for (const campo of ['nombre', 'direccion', 'colonia', 'cp']) {
    ok(tc.input_schema.required.includes(campo), `consumidor: \`${campo}\` es obligatorio`);
    ok(!tt.input_schema.required.includes(campo), `tienda: \`${campo}\` NO se le pide`);
    ok(!(campo in (tt.input_schema.properties || {})), `tienda: ni siquiera existe \`${campo}\``);
  }
  ok(pideConDireccion({ nivel: 'consumidor' }) && !pideConDireccion({ nivel: 'tienda' }),
    'y el helper distingue a los dos');
}

// ── 2. El payload: lo que viaja y lo que NO ─────────────────────────────────
console.log('\n2. El payload que sale hacia el servidor');
{
  let visto = [];
  usarTransporteDePrueba(async (path, method, body) => {
    visto.push({ path, body });
    if (path === 'rpc/cotizar_linea') return { ok: true, status: 200, data: COT };
    return { ok: true, status: 200, data: { ok: true, consecutivo: 'PED-09999' } };
  });
  const pedir = async (id, entrada) => {
    visto = [];
    const txt = await correrHerramienta('crear_pedido', entrada, id);
    return { txt, enviado: (visto.find((v) => v.path === 'rpc/wa_crear_pedido') || {}).body };
  };
  // Mismo motivo que arriba: contra el codigo viejo no sale payload, y sin este
  // respaldo la prueba revienta en vez de ponerse en rojo.
  const pd = (x) => (x && x.enviado && x.enviado.p_data) || {};
  const base = { lineas: [{ idProducto: P.id, cantidad: 3, caja: 0 }], fechaEntrega: FECHA, notas: '' };

  const cons = await pedir({ nivel: 'consumidor', esCliente: false, telefono: TEL, idMensaje: 'wamid.C1' },
    { ...base, nombre: '  Jocelyn  ', direccion: 'Colima 123, int 4', colonia: 'Roma Norte', cp: ' 06700 ' });
  ok(cons.enviado !== undefined, 'el consumidor llama a wa_crear_pedido');
  ok(pd(cons).nombreCliente === 'Jocelyn', `nombre recortado: "${pd(cons).nombreCliente}"`);
  ok(pd(cons).direccion === 'Colima 123, int 4', 'la direccion viaja');
  ok(pd(cons).colonia === 'Roma Norte', 'la colonia viaja');
  ok(pd(cons).cp === '06700', `el CP sale limpio de digitos: "${pd(cons).cp}"`);
  ok(pd(cons).tipoCliente === undefined,
    'y NO manda tipoCliente: el nivel lo resuelve el servidor desde el telefono (D6)');

  const tnd = await pedir({ nivel: 'tienda', esCliente: true, idCliente: 9, telefono: '5215500000002', idMensaje: 'wamid.T1' }, base);
  ok(tnd.enviado !== undefined, 'la tienda tambien llama');
  for (const campo of ['direccion', 'colonia', 'cp', 'nombreCliente']) {
    ok(pd(tnd)[campo] === undefined,
      `y su payload NO trae \`${campo}\`: mandarlo le PISARIA su direccion de entrega`);
  }
  usarTransporteDePrueba(null);
}

// ── 3. El servidor ──────────────────────────────────────────────────────────
console.log('\n3. La llave publica no alcanza wa_crear_pedido (reglas 41 y 42)');
{
  const control = await rpc('get_rutas', {}, PUBLICA);
  ok(control.status === 200, `control: la llave publica SI abre get_rutas (${control.status}) — si esto falla, lo de abajo no prueba nada`);
  const r = await rpc('wa_crear_pedido', { p_telefono: TEL, p_data: pdata({}) }, PUBLICA);
  ok(r.status === 401 || r.status === 403 || r.status === 404,
    `con la llave publica: ${r.status} (rechazada)`);
  ok(sql(`select count(*) n from ordenes where notas = '${MARCA}'`)[0].n == 0,
    'y no escribio ningun pedido');
}

console.log('\n4. Sin datos de entrega, el servidor NO crea nada');
{
  const r = await rpc('wa_crear_pedido', { p_telefono: TEL, p_data: pdata({}) });
  ok(r.data && r.data.ok === false && r.data.error === 'faltan_datos_entrega',
    `respondio: ${JSON.stringify(r.data)}`);
  ok(sql(`select count(*) n from clientes where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10)='${TEL10}'`)[0].n == 0,
    'y NO dio de alta al cliente: el alta va despues de la validacion, no antes');
}

console.log('\n5. Fuera de CDMX tampoco, aunque los datos esten completos');
{
  const r = await rpc('wa_crear_pedido', { p_telefono: TEL, p_data: pdata({
    nombreCliente: 'Jocelyn', direccion: 'Morones Prieto 100', colonia: 'Centro', cp: CP_FUERA }) });
  ok(r.data && r.data.ok === false && r.data.error === 'fuera_de_zona',
    `CP ${CP_FUERA} (Monterrey): ${JSON.stringify(r.data)}`);
  ok(sql(`select count(*) n from clientes where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10)='${TEL10}'`)[0].n == 0,
    'y sigue sin dar de alta a nadie');
}

console.log('\n6. Con todo en regla: pedido creado, cliente dado de alta y atribuido');
let consec = null;
{
  const r = await rpc('wa_crear_pedido', { p_telefono: TEL, p_data: pdata({
    nombreCliente: 'Jocelyn Prueba', direccion: 'Colima 123, int 4', colonia: 'Roma Norte',
    cp: CP_CDMX, estado: 'Ciudad de Mexico',
    idempotencyKey: 'wa-prueba-' + TEL10 + '-1' }) });
  ok(r.data && r.data.ok === true, `respondio: ${JSON.stringify(r.data).slice(0, 160)}`);
  consec = r.data && r.data.consecutivo;

  // Y ahora se MIRA la fila, que es lo unico que prueba algo (regla 14).
  const o = sql(`select o.consecutivo, o.canal, o.metodo_entrega, o.envio, o.total, o.estatus_pedido,
                        o.direccion, o.colonia, o.cp, o.estado, o.id_cliente, o.id_vendedor, o.nombre_cliente,
                        c.tipo_id, c.tipo, c.nombre as cli_nombre, c.direccion as cli_dir, c.cp as cli_cp,
                        v.nombre as vendedor
                   from ordenes o
                   left join clientes c on c.id = o.id_cliente
                   left join vendedores v on v.id = o.id_vendedor
                  where o.consecutivo = '${String(consec).replace(/[^A-Z0-9-]/g, '')}'`)[0];
  ok(!!o, 'la orden existe en la base');
  if (o) {
    ok(o.canal === 'whatsapp', `canal = ${o.canal}`);
    ok(o.metodo_entrega === 'domicilio', `metodo_entrega = ${o.metodo_entrega}`);
    ok(Number(o.envio) === 0, `envio = ${o.envio} — el domicilio no cobra los $80 de paqueteria`);
    ok(Number(o.total) === TOTAL, `total = ${o.total}, el mismo que cotizo el servidor`);
    ok(o.estatus_pedido === 'Pendiente', `nace ${o.estatus_pedido}, para que alguien lo confirme`);
    ok(o.direccion === 'Colima 123, int 4', `direccion guardada: ${o.direccion}`);
    ok(o.colonia === 'Roma Norte' && o.cp === CP_CDMX, `colonia y cp: ${o.colonia} / ${o.cp}`);
    ok(o.id_cliente !== null, 'ESTO es lo que faltaba: el pedido tiene id_cliente, asi que dara puntos');
    ok(Number(o.tipo_id) === 1 && /consumidor/i.test(String(o.tipo)), `el cliente nacio Consumidor (tipo_id ${o.tipo_id})`);
    ok(o.cli_dir === 'Colima 123, int 4' && o.cli_cp === CP_CDMX, 'y con su direccion, para la proxima vez');
    ok(/Agente WhatsApp/i.test(String(o.vendedor)), `vendedor = ${o.vendedor}`);
  }
  // La credencial efimera no sobrevive (es lo que hace seguro a wa_crear_pedido).
  ok(sql("select count(*) n from sesiones_vendedor where user_agent = 'wa-agente' and expira_en > now()")[0].n == 0,
    'y no quedo viva ninguna sesion de vendedor del agente');
}

console.log('\n7. El mismo mensaje dos veces no crea dos pedidos');
{
  const r = await rpc('wa_crear_pedido', { p_telefono: TEL, p_data: pdata({
    nombreCliente: 'Jocelyn Prueba', direccion: 'Colima 123, int 4', colonia: 'Roma Norte',
    cp: CP_CDMX, idempotencyKey: 'wa-prueba-' + TEL10 + '-1' }) });
  ok(r.data && r.data.duplicado === true, `respondio duplicado: ${JSON.stringify(r.data)}`);
  ok(sql(`select count(*) n from ordenes where notas = '${MARCA}'`)[0].n == 1,
    'sigue habiendo UN pedido');
}

// ── Limpieza ────────────────────────────────────────────────────────────────
console.log('\nLimpieza');
{
  const borrado = sql(`
    with o as (
      select id from ordenes where notas = '${MARCA}'),
    d as (delete from ordenes_detalle where id_orden in (select id from o) returning 1),
    m as (delete from lealtad_movimientos where id_cliente in
        (select id from clientes where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10)='${TEL10}') returning 1),
    x as (delete from ordenes where id in (select id from o) returning 1)
    select (select count(*) from d) lineas, (select count(*) from x) pedidos, (select count(*) from m) puntos`)[0];
  sql(`delete from clientes where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10)='${TEL10}'`);
  const queda = sql(`select
      (select count(*) from clientes where right(regexp_replace(coalesce(telefono,''),'[^0-9]','','g'),10)='${TEL10}') c,
      (select count(*) from ordenes where notas = '${MARCA}') o`)[0];
  console.log(`  borrado: ${borrado.pedidos} pedido(s), ${borrado.lineas} linea(s), ${borrado.puntos} asiento(s)`);
  ok(queda.c == 0 && queda.o == 0, 'staging queda como estaba');
}

console.log(fallos ? `\n${fallos} FALLAN\n` : '\nTodo en verde\n');
process.exit(fallos ? 1 : 0);
