#!/usr/bin/env node
// tools/probar-caja-confirmar.mjs — el asiento que nunca se escribía (29 nov 2026).
//
// EL AGUJERO. `caja_movimiento_por_pedido` es un trigger BEFORE y, para un pedido
// en efectivo SIN VENDEDOR, pone `NEW.estatus_caja := 'confirmado'` él mismo. Pero
// el trigger que escribe el asiento era `AFTER INSERT OR UPDATE **OF estatus_caja**`,
// y en Postgres ese `OF` mira LAS COLUMNAS QUE EL UPDATE NOMBRA, no las que acabaron
// cambiando. El UPDATE de `actualizar_estatus_pedido` no nombra `estatus_caja`.
//
// Resultado: un pedido de consumidor web, sin vendedor y en efectivo, queda marcado
// como dinero contado y NUNCA entra al libro de caja. Y no hay salida: al estar ya
// en 'confirmado', `confirmar_caja_pedido` responde «Pedido ya estaba confirmado».
//
// En el INSERT sí disparaba (ahí no hay lista de columnas), que es por lo que el
// mostrador siempre funcionó y nadie lo vio.
//
// Casos 1 y 2 dan RED contra el trigger viejo y GREEN tras la migración
// `20261129000000_caja_asiento_sin_of.sql`. Los demás tienen que seguir verdes
// ANTES y DESPUÉS: son lo que no se puede romper al arreglarlo, y el 4 es el que
// vigila el riesgo de la migración (el trigger ahora corre en cada UPDATE).
//
// Escribe en STAGING. Necesita `node tools/ver-en-staging.mjs`.
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STG = 'dkwatbsaidlfjqjnfyrk';
const cfgTxt = await (await fetch('http://localhost:8794/api/config.js')).text();
const { SUPABASE_URL, SUPABASE_ANON_KEY, ENTORNO } = JSON.parse(cfgTxt.replace(/^window\.__CP_CONFIG__ = /, '').replace(/;\s*$/, ''));
if (ENTORNO !== 'staging' || !SUPABASE_URL.includes(STG)) { console.error('No es staging: ' + SUPABASE_URL); process.exit(1); }
const H = { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' };
const rpc = async (n, b) => { const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${n}`, { method: 'POST', headers: H, body: JSON.stringify(b ?? {}) }); return { status: r.status, json: await r.json().catch(() => null) }; };
let fallos = 0; const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const dir = mkdtempSync(join(tmpdir(), 'caja-confirmar-'));
const sql = (q) => { const f = join(dir, 'q.sql'); writeFileSync(f, q); const out = execSync(`supabase db query --linked --project-ref ${STG} -o json --file "${f}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); const i = out.indexOf('{'); return i < 0 ? [] : (JSON.parse(out.slice(i)).rows || []); };
const uno = (q) => (sql(q)[0] || {});

// ── Esta prueba SABE decir si llegó al código que prueba (regla 31) ─────────
// Lo primero que imprime es la definición del trigger que está midiendo. Sin
// esto, un RED y un GREEN se parecen demasiado a «no se aplicó la migración».
const defTrg = uno(`select pg_get_triggerdef(t.oid) d from pg_trigger t
   join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'ordenes' and t.tgname = 'trg_caja_confirmar_pedido'`).d || '(no existe)';
const conOf = /UPDATE\s+OF\s+estatus_caja/i.test(defTrg);
console.log(`\n  trigger en staging: ${conOf ? 'CON «OF estatus_caja» (el viejo)' : 'sin «OF» (migrado)'}`);
console.log(`  ${defTrg}\n`);

const sufijo = String(Date.now()).slice(-6);
const ana = (await rpc('validar_vendedor_pin', { p_data: { telefono: '5500000001', pin: '1234' } })).json;
if (!ana?.token) { ok(false, 'sesión de Ana'); process.exit(1); }

const alta = async (nombre) => {
  const tel = '555' + String(Date.now()).slice(-7); await new Promise(r => setTimeout(r, 5));
  const a = (await rpc('registrar_o_actualizar_cliente', { p_data: { telefono: tel, nombre, tipo: 'Consumidor', tipoId: 1, direccion: 'Calle 1', cp: '03400', colonia: 'Álamos', municipio: 'Benito Juárez', estado: 'CDMX', coordenadas: '' } })).json;
  const ses = (await rpc('emitir_sesion_prueba', { p_telefono: tel })).json;
  return { tel, token: ses?.token, id: a?.idCliente, nombre };
};

const idProd = Number(uno(`insert into productos (sabor, presentacion, gramos, precio_consumidor, precio_tienda, precio_restaurante, precio_mostrador, precio_mayorista, tipo_venta, activo)
  values ('CAJA-${sufijo}', '100g', 100, 35, 25, 25, 35, 0, 1, true) returning id`).id);
const idLote = `LOTE-CJC-${sufijo}`;
sql(`insert into lotes_produccion (id_lote, fecha, kilos_totales, kilos_vendidos, estatus) values ('${idLote}', current_date, 100, 0, 'Activo')`);

const linea = (n) => ({ idProducto: String(idProd), sabor: 'CAJA-' + sufijo, presentacion: '100g', tipoVenta: 'Por Pieza', cantidad: n, gramos: 0, precio: 35, subtotal: 35 * n });
// SIN VENDEDOR: el camino del consumidor web. Es la diferencia entera con
// tools/probar-caja-asiento.mjs, que siempre pone el pedido por un vendedor.
const pedidoCli = async (c, n, total) => (await rpc('crear_pedido', { p_data: { tokenCliente: c.token, idCliente: c.id, nombre: c.nombre, telefono: c.tel, cp: '03400', colonia: 'Álamos', direccion: 'Calle 1', metodoEntrega: 'domicilio', tipoPagoId: 1, tipoPago: 'Efectivo', notas: '[caja-confirmar] prueba', idempotencyKey: 'cjc-' + c.tel + '-' + Math.random(), total, productos: [linea(n)] } })).json;
const pedidoVend = async (c, n, total) => (await rpc('crear_pedido', { p_data: { token: ana.token, idCliente: c.id, nombre: c.nombre, telefono: c.tel, tipoCliente: 'consumidor', canal: 'web', cp: '03400', colonia: 'Álamos', direccion: 'Calle 1', metodoEntrega: 'domicilio', tipoPagoId: 1, tipoPago: 'Efectivo', notas: '[caja-confirmar] prueba', idempotencyKey: 'cjc-v-' + c.tel + '-' + Math.random(), total, productos: [linea(n)] } })).json;
const estatus = (id, campos) => rpc('actualizar_estatus_pedido', { p_data: { token: ana.token, idOrden: String(id), actualizadoPor: 'probar-caja-confirmar', ...campos } });
const ventas = (id) => sql(`select id, tipo, monto, id_punto, id_caja_dia, id_mov_pareja from caja_movimientos where id_orden = ${id} and tipo like 'venta_%' order by id`);
const creados = [];

const idPuntoVenta = Number(uno(`select id from caja_puntos where codigo = 'punto_venta' limit 1`).id || 0);
if (!idPuntoVenta) { ok(false, 'falta caja_puntos.codigo = punto_venta en staging'); process.exit(1); }
let idCajaHoy = uno(`select id from caja_dias where id_punto = ${idPuntoVenta} and fecha = current_date and estatus = 'abierta'`).id;
if (!idCajaHoy) idCajaHoy = (await rpc('abrir_caja_dia', { p_data: { token: ana.token, idPunto: idPuntoVenta, actor: 'probar-caja-confirmar' } }))?.json?.idCajaDia;
idCajaHoy = Number(idCajaHoy);
ok(idCajaHoy > 0, `Fixture: caja del día ${idCajaHoy} abierta en punto_venta`);

// ── Caso 1: EL AGUJERO. Consumidor web, sin vendedor, efectivo ─────────────
console.log('\nCaso 1: consumidor web sin vendedor, pagado en efectivo → el dinero entra al libro');
const c1 = await alta('Caja Sin Vendedor');
const p1 = await pedidoCli(c1, 2, 70);
ok(p1?.ok === true, `C1 pedido creado (${p1?.consecutivo}, ${p1?.error || 'sin error'})`);
creados.push(p1?.idOrden);
const vend1 = uno(`select coalesce(id_vendedor::text, '(null)') v, coalesce(estatus_caja,'(null)') e from ordenes where id = ${p1.idOrden}`);
ok(vend1.v === '(null)', `C1 el pedido NO tiene vendedor, que es la condición del agujero (${vend1.v})`);
ok(Number(uno(`select count(*)::int n from caja_movimientos where id_orden = ${p1.idOrden}`).n) === 0,
   'C1 recién creado y sin pagar: 0 asientos');

await estatus(p1.idOrden, { estatusPago: 'Pagado' });
const cab1 = uno(`select estatus_caja, total from ordenes where id = ${p1.idOrden}`);
ok(cab1.estatus_caja === 'confirmado',
   `C1 el trigger BEFORE lo marca 'confirmado' él solo, sin que nadie lo confirme (${cab1.estatus_caja})`);
const v1 = ventas(p1.idOrden);
ok(v1.length === 1, `C1 EL DINERO ESTÁ EN EL LIBRO: 1 asiento venta_* (${v1.length})`);
ok(v1[0]?.tipo === 'venta_efectivo', `C1 tipo = venta_efectivo (${v1[0]?.tipo})`);
ok(Number(v1[0]?.monto) === Number(cab1.total), `C1 monto = total del pedido (${v1[0]?.monto} = ${cab1.total})`);
ok(Number(v1[0]?.id_caja_dia) === idCajaHoy, `C1 enganchado a la caja abierta de hoy (${v1[0]?.id_caja_dia} = ${idCajaHoy})`);

// ── Caso 2: y no había salida por otro lado ────────────────────────────────
// Este caso es la prueba de que el agujero era un callejón sin salida: una vez
// que el BEFORE lo dejó en 'confirmado', `confirmar_caja_pedido` lo rechaza, así
// que el asiento solo podía venir del trigger. Si alguien «arregla» esto
// permitiendo reconfirmar, este caso avisa de que cambió el camino.
console.log('\nCaso 2: confirmar_caja_pedido sigue siendo un callejón sin salida para ese pedido');
const rConf = await rpc('confirmar_caja_pedido', { p_data: { token: ana.token, idOrden: String(p1.idOrden), actor: 'probar-caja-confirmar' } });
ok(rConf?.json?.ok === false && /ya estaba confirmado/i.test(String(rConf?.json?.error)),
   `C2 responde «ya estaba confirmado» (${JSON.stringify(rConf.json)})`);
ok(ventas(p1.idOrden).length === 1, `C2 y no duplicó nada (${ventas(p1.idOrden).length})`);

// ── Caso 3: el camino del vendedor no se toca ──────────────────────────────
console.log('\nCaso 3: con vendedor sigue yendo a pendiente_entrega y confirmándose a mano');
const c3 = await alta('Caja Con Vendedor');
const p3 = await pedidoVend(c3, 3, 105);
creados.push(p3?.idOrden);
await estatus(p3.idOrden, { estatusPago: 'Pagado' });
ok(uno(`select estatus_caja e from ordenes where id = ${p3.idOrden}`).e === 'pendiente_entrega',
   `C3 con vendedor queda 'pendiente_entrega', no confirmado (${uno(`select estatus_caja e from ordenes where id = ${p3.idOrden}`).e})`);
ok(ventas(p3.idOrden).length === 0, `C3 y todavía sin asiento (${ventas(p3.idOrden).length})`);
const rC3 = await rpc('confirmar_caja_pedido', { p_data: { token: ana.token, idOrden: String(p3.idOrden), actor: 'probar-caja-confirmar' } });
ok(rC3?.json?.ok === true, `C3 confirmar_caja_pedido (${JSON.stringify(rC3.json)})`);
ok(ventas(p3.idOrden).length === 1 && Number(ventas(p3.idOrden)[0].monto) === 105,
   `C3 un asiento de 105 (${ventas(p3.idOrden).length}, ${ventas(p3.idOrden)[0]?.monto})`);

// ── Caso 4: EL RIESGO DE LA MIGRACIÓN ──────────────────────────────────────
// Quitar el `OF` hace que el trigger corra en CADA update de `ordenes`. Si la
// guarda de idempotencia no aguantara, cada cambio de estatus escribiría otro
// asiento y el libro se inflaría solo. Es el caso que hay que mirar al aplicar.
console.log('\nCaso 4 (el riesgo de la migración): muchos updates después, sigue habiendo UN asiento');
await estatus(p1.idOrden, { estatusPedido: 'En proceso' });
await estatus(p1.idOrden, { estatusPedido: 'En camino' });
await estatus(p1.idOrden, { estatusPedido: 'Entregado' });
sql(`update ordenes set notas = coalesce(notas,'') || ' .' where id = ${p1.idOrden}`);
sql(`update ordenes set estatus_caja = 'confirmado' where id = ${p1.idOrden}`);
ok(ventas(p1.idOrden).length === 1, `C4 tras 5 updates más: 1 asiento (${ventas(p1.idOrden).length})`);
ok(ventas(p3.idOrden).length === 1, `C4 y el del vendedor tampoco se duplicó (${ventas(p3.idOrden).length})`);

// ── Caso 5: un pedido que nunca se cobra no escribe nada, pase lo que pase ──
console.log('\nCaso 5: sin pagar no hay asiento, por muchos updates que reciba');
const c5 = await alta('Caja Nunca Pagado');
const p5 = await pedidoCli(c5, 1, 35);
creados.push(p5?.idOrden);
await estatus(p5.idOrden, { estatusPedido: 'En proceso' });
await estatus(p5.idOrden, { estatusPedido: 'En camino' });
sql(`update ordenes set notas = coalesce(notas,'') || ' .' where id = ${p5.idOrden}`);
ok(ventas(p5.idOrden).length === 0, `C5 0 asientos (${ventas(p5.idOrden).length})`);

// ── Caso 6: cancelarlo devuelve el dinero, como cualquier otro ─────────────
// El pedido del agujero nunca había llegado vivo hasta aquí: sin asiento
// positivo, `revertir_caja_al_cancelar` salía por su guarda del neto y no
// escribía nada. Ahora sí tiene que haber pareja.
console.log('\nCaso 6: cancelar el pedido del agujero devuelve el dinero, con su pareja');
const antes6 = ventas(p1.idOrden);
await estatus(p1.idOrden, { estatusPedido: 'Cancelado' });
const v6 = ventas(p1.idOrden);
const neto6 = v6.reduce((a, m) => a + Number(m.monto), 0);
ok(v6.length === 2, `C6 dos asientos: la venta y su devolución (${v6.length})`);
// El neto se pide JUNTO con «hay dos asientos»: con cero filas la suma también
// da cero, y un 0 sin denominador no es un resultado (regla 16). En la corrida
// RED esa línea sola cantaba verde al lado de tres rojas.
ok(v6.length === 2 && neto6 === 0, `C6 neto del pedido = 0 con los dos asientos (${v6.length} filas, neto ${neto6})`);
ok(antes6[0] && Number(v6[1]?.id_mov_pareja) === Number(antes6[0]?.id),
   `C6 el negativo va pareado con el original (${v6[1]?.id_mov_pareja} = ${antes6[0]?.id})`);
// Sin la guarda, la corrida RED revienta aquí y se salta su propia limpieza.
ok(!!antes6[0] && Number(uno(`select monto from caja_movimientos where id = ${antes6[0].id}`).monto) === Number(antes6[0].monto),
   'C6 el original queda intacto (ledger de solo-altas)');

// ── Limpieza ────────────────────────────────────────────────────────────────
for (const id of creados) { if (!id) continue; try { await estatus(id, { estatusPedido: 'Cancelado' }); } catch (_e) {} }
sql(`update lotes_produccion set estatus = 'Cerrado', fecha_cierre = now() where id_lote = '${idLote}'`);
sql(`update productos set activo = false where sabor = 'CAJA-${sufijo}'`);
console.log(`\n${fallos} fallo(s).`);
process.exit(fallos ? 1 : 0);
