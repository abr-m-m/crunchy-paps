#!/usr/bin/env node
// Promociones por CAJA (20270101000000). cambios/2027-01-01-promocion-por-caja.md
//
//   node tools/probar-promocion-caja.mjs            solo STAGING; necesita `node tools/ver-en-staging.mjs`
//
// Todo entra por las puertas de verdad: `guardar_promocion` con sesión de dueño y `crear_pedido` con sesión de cliente.
// Y lo que más importa: la app y el servidor tienen que dar el MISMO precio. Para eso se corren las funciones reales
// de `src/app.js` (leídas del archivo, no copiadas) contra lo que cobra `cotizar_linea`.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STG = 'dkwatbsaidlfjqjnfyrk';
const cfgTxt = await (await fetch('http://localhost:8794/api/config.js')).text();
const { SUPABASE_URL, SUPABASE_ANON_KEY, ENTORNO } = JSON.parse(cfgTxt.replace(/^window\.__CP_CONFIG__ = /, '').replace(/;\s*$/, ''));
if (ENTORNO !== 'staging' || !SUPABASE_URL.includes(STG)) { console.error('No es staging: ' + SUPABASE_URL); process.exit(1); }
const H = { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' };
const crudo = (n, b) => fetch(`${SUPABASE_URL}/rest/v1/rpc/${n}`, { method: 'POST', headers: H, body: JSON.stringify(b ?? {}) });
const rpc = async (n, b) => (await crudo(n, b)).json().catch(() => null);
let fallos = 0, n = 0;
const ok = (c, m) => { n++; if (!c) fallos++; console.log((c ? '  ok    ' : '  FALLA ') + m); };
const dir = mkdtempSync(join(tmpdir(), 'promo-caja-'));
const sql = (q) => {
  const f = join(dir, 'q.sql'); writeFileSync(f, q);
  const o = execFileSync('supabase', ['db', 'query', '--linked', '--project-ref', STG, '-o', 'json', '--file', f], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const i = o.indexOf('{'); return i < 0 ? [] : (JSON.parse(o.slice(i)).rows || []);
};

// ── Datos de prueba ─────────────────────────────────────────────────────────
const suf = String(Date.now()).slice(-6), SAB = 'PCAJA-' + suf;
const duena = await rpc('validar_vendedor_pin', { p_data: { telefono: '5500000001', pin: '1234' } });
const carla = await rpc('validar_vendedor_pin', { p_data: { telefono: '5500000003', pin: '1234' } });
if (!duena?.token || !carla?.token) { console.error('sin sesiones de prueba'); process.exit(1); }
const filas = sql(`insert into productos (sabor, presentacion, gramos, precio_consumidor, precio_tienda, precio_restaurante, precio_mostrador, precio_mayorista, tipo_venta, activo, precio_caja_3, precio_caja_6, precio_caja_12) values
  ('${SAB}', '100g', 100, 35, 26, 28, 35, 25, 1, true, 74, 148, 296),
  ('${SAB}', '250g', 250, 80, 62, 66, 80, 60, 1, true, 177, 353, 707),
  ('${SAB}', '500g', 500, 150, 115, 120, 150, 110, 1, true, null, null, null) returning id, presentacion`);
const id = (p) => Number(filas.find(f => f.presentacion === p).id);
const P100 = id('100g'), P250 = id('250g'), P500 = id('500g');
const alta = async (nombre, tipo, tipoId) => {
  const tel = '553' + String(Date.now()).slice(-7); await new Promise(r => setTimeout(r, 8));
  const a = await rpc('registrar_o_actualizar_cliente', { p_data: { telefono: tel, nombre, tipo, tipoId, direccion: 'Calle 1', cp: '03400', colonia: 'Álamos', municipio: 'Benito Juárez', estado: 'CDMX', coordenadas: '' } });
  return { tel, id: a?.idCliente, nombre, tipoId };
};
const tienda = await alta('Pcaja tienda', 'Tienda', 3), mayor = await alta('Pcaja mayorista', 'Mayorista', 4), consu = await alta('Pcaja consumidor', 'Consumidor', 1);
sql(`update clientes set aprobado_b2b = true, tipo_id = case id when ${tienda.id} then 3 when ${mayor.id} then 4 else 1 end where id in (${tienda.id}, ${mayor.id}, ${consu.id}) returning id`);
for (const c of [tienda, mayor, consu]) c.token = (await rpc('emitir_sesion_prueba', { p_telefono: c.tel }))?.token;

const HOY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const MAS = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const guardar = (p, t = duena.token) => rpc('guardar_promocion', { p_data: { token: t, promocion: p } });
const base = { tipo: 'porcentaje', publico: 'tiendas', desde: HOY, hasta: MAS, esGancho: false };
const pedir = (c, lineas, total) => rpc('crear_pedido', { p_data: { tokenCliente: c.token, idCliente: c.id, nombre: c.nombre, telefono: c.tel, cp: '03400', colonia: 'Álamos', direccion: 'Calle 1', metodoEntrega: 'coordinar', tipoPagoId: 1, tipoPago: 'Efectivo', notas: '[pcaja] prueba', idempotencyKey: 'pcaja-' + c.tel + '-' + Math.random(), total,
  productos: lineas.map(([p, cant, caja]) => ({ idProducto: String(p), sabor: SAB, presentacion: '100g', tipoVenta: 'Por Pieza', cantidad: cant, gramos: 0, precio: 1, subtotal: 1, caja: caja || 0 })) } });
// Lo que cobraría: se manda un total imposible y el servidor dice el correcto. No crea el pedido.
const cobra = async (c, l) => { const r = await pedir(c, l, 999999); return r?.error === 'precio_cambiado' ? Number(r.totalCorrecto) : JSON.stringify(r); };

// ── La app de verdad ────────────────────────────────────────────────────────
const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const trozo = (ini) => { const i = src.indexOf(ini); if (i < 0) throw new Error('no está en app.js: ' + ini); return src.slice(i, src.indexOf('\n}', i) + 2); };
const app = new Function('nivel', 'respuesta', `
  let _promoPorProducto = {}, _promoPorCaja = {}, _promocionesVivas = [];
  const esVendedor = false, tipoCliente = nivel, clienteToken = null; const window = {};
  const supabaseCall = async () => respuesta;
  const getPrecio = (p) => Number(nivel === 'tienda' ? p.precio_tienda : nivel === 'mayorista' ? p.precio_mayorista : p.precio_consumidor);
  ${trozo('async function cargarPromociones()')}
  ${trozo('function getPrecioConDescuento(prod)')}
  ${trozo('function precioCaja(prod, n)')}
  return cargarPromociones().then(() => ({ pieza: (p) => getPrecioConDescuento(p).precio, caja: precioCaja }));`);
const PRODS = [
  { id: P100, precio_consumidor: 35, precio_tienda: 26, precio_mayorista: 25, precio_caja_3: 74, precio_caja_6: 148, precio_caja_12: 296 },
  { id: P250, precio_consumidor: 80, precio_tienda: 62, precio_mayorista: 60, precio_caja_3: 177, precio_caja_6: 353, precio_caja_12: 707 }];
// Compara la app con el servidor en las 16 combinaciones de producto, nivel y tamaño.
const parejas = async (cuando) => {
  const combos = ['tienda', 'mayorista'].flatMap(nv => PRODS.flatMap(p => [0, 3, 6, 12].map(c => ({ nv, p, c }))));
  const srv = sql(combos.map(({ nv, p, c }, i) => `select ${i} i, (cotizar_linea(${p.id}, '${nv}', ${c || 1}, ${c})->>'subtotal')::numeric s`).join(' union all ') + ' order by 1');
  const malas = [];
  for (const nv of ['tienda', 'mayorista']) {
    const a = await app(nv, await rpc('catalogo_promociones', { p_data: { nivel: nv } }));
    combos.forEach((x, i) => { if (x.nv !== nv) return; const v = x.c ? a.caja(x.p, x.c) : a.pieza(x.p); if (Math.abs(v - Number(srv[i].s)) > 0.005) malas.push(`${nv} ${x.p.id} caja ${x.c}: app ${v}, servidor ${srv[i].s}`); });
  }
  ok(srv.length === 16 && !malas.length, `app = servidor en 16 combinaciones, ${cuando}${malas.length ? ' → ' + malas.slice(0, 3).join(' | ') : ''}`);
};

try {
  console.log('\nA. Sin promociones, todo como estaba');
  ok(await cobra(tienda, [[P100, 12, 12]]) === 296 && await cobra(tienda, [[P100, 12, 0]]) === 312, 'caja de 12 a $296 y 12 sueltas a $312');
  await parejas('sin promociones');

  console.log('\nB. 5 % en caja de 12');
  const r1 = await guardar({ ...base, nombre: 'Caja 12 ' + suf, valor: 5, items: [{ sabor: SAB }], cajas: [12], limitePorCliente: 1 });
  ok(r1?.ok, 'se guarda: ' + JSON.stringify(r1).slice(0, 120));
  ok(r1?.margen?.length === 2 && r1.margen.every(m => m.piezas === 12) && r1.margen.some(m => Number(m.precioLista) === 296 && Number(m.precioPromo) === 281), 'el margen sale por caja (296 → 281) y el de 500 g, sin precio de caja, no entra');
  ok(await cobra(tienda, [[P100, 12, 12]]) === 281, 'la caja de 12 cuesta $281');
  ok(await cobra(tienda, [[P100, 24, 12]]) === 562, 'dos cajas, $562');
  ok(await cobra(tienda, [[P100, 6, 6]]) === 148 && await cobra(tienda, [[P100, 12, 0]]) === 312, 'la de 6 y las piezas sueltas no se mueven');
  ok(await cobra(mayor, [[P100, 12, 12]]) === 296, 'el mayorista no entra');
  ok(await cobra(consu, [[P100, 12, 12]]) === 420, 'un consumidor que mande «caja» a mano paga 12 × $35');
  await parejas('con promoción por caja');

  console.log('\nC. Pedido de verdad, tope y cancelación');
  const malo = await pedir(tienda, [[P100, 12, 12]], 296);
  ok(malo?.error === 'precio_cambiado' && Number(malo.totalCorrecto) === 281, 'mandar $296 se rechaza y dice $281');
  const ped = await pedir(tienda, [[P100, 12, 12]], 281);
  ok(ped?.ok, 'con $281 entra: ' + (ped?.consecutivo || JSON.stringify(ped)));
  const d = sql(`select d.cantidad, d.piezas_por_caja, d.precio_unitario, d.subtotal, d.descuento, d.id_promocion, o.total from ordenes_detalle d join ordenes o on o.id = d.id_orden where d.id_orden = ${Number(ped?.idOrden) || 0}`)[0] || {};
  ok(Number(d.cantidad) === 12 && d.piezas_por_caja === 12 && Number(d.subtotal) === 281 && Number(d.descuento) === 31 && Number(d.precio_unitario) === 23.42 && Number(d.id_promocion) === Number(r1.id) && Number(d.total) === 281, 'guardado: 12 pz, caja de 12, $281, $31 menos que sueltas, con su promoción');
  ok(await cobra(tienda, [[P100, 12, 12]]) === 296, 'agotado su único pedido, la caja vuelve a $296');
  const cat2 = await rpc('catalogo_promociones', { p_data: { nivel: 'tienda', tokenCliente: tienda.token } });
  ok(cat2?.ok && !cat2.cajas.some(x => x.idProducto === P100), 'y su catálogo deja de enseñarla');
  await rpc('actualizar_estatus_pedido', { p_data: { token: duena.token, idOrden: String(ped?.idOrden), actualizadoPor: 'pcaja', estatusPedido: 'Cancelado' } });
  ok(await cobra(tienda, [[P100, 12, 12]]) === 281, 'al cancelar, el tope se libera');

  console.log('\nD. Editar el pedido no le cambia el precio');
  const p2 = await pedir(tienda, [[P100, 12, 12]], 281);
  const l2 = sql(`select id from ordenes_detalle where id_orden = ${Number(p2?.idOrden) || 0}`)[0];
  const editar = async (lineas) => (await rpc('editar_pedido', { p_data: { token: duena.token, idOrden: String(p2?.idOrden), actualizadoPor: 'pcaja', modo: 'cotizar', lineas } }))?.cotizacion?.total;
  ok(Number(await editar([{ id: l2?.id, cajas: 2 }])) === 562, 'pasar de una a dos cajas cotiza $562');
  ok(Number(await editar([{ id: l2?.id, cajas: 1 }, { idProducto: String(P250), caja: 12, cajas: 1 }])) === 281 + 672, 'agregar una caja de 250 g la cotiza con la promoción: $953');
  await rpc('actualizar_estatus_pedido', { p_data: { token: duena.token, idOrden: String(p2?.idOrden), actualizadoPor: 'pcaja', estatusPedido: 'Cancelado' } });

  console.log('\nE. Dos promociones a la vez: gana la más barata');
  const r2 = await guardar({ ...base, nombre: 'Pieza ' + suf, valor: 10, items: [{ sabor: SAB }] });
  ok(r2?.ok && await cobra(tienda, [[P100, 12, 12]]) === 276, '10 % por pieza (12 × $23 = $276) le gana a la caja con 5 % ($281)');
  ok(await cobra(tienda, [[P100, 1, 0]]) === 23, 'y la pieza suelta cuesta $23');
  await parejas('cuando la pieza en promoción es más barata que la caja');
  const r3 = await guardar({ id: r1.id, valor: 10 });
  ok(r3?.ok && await cobra(tienda, [[P100, 12, 12]]) === 266, 'con 10 % también en la caja, gana la caja: $266. Y editar sin mandar «cajas» la conserva');
  await parejas('con las dos al 10 %');
  const cat = await rpc('catalogo_promociones', { p_data: { nivel: 'tienda' } });
  ok(cat.promociones.some(x => x.id === r1.id && JSON.stringify(x.cajas) === '[12]') && cat.promociones.some(x => x.id === r2.id && x.cajas === null), 'el catálogo dice cuál es por caja');
  ok((await rpc('catalogo_promociones', { p_data: { nivel: 'consumidor' } })).cajas.length === 0, 'al consumidor no le llega ninguna de caja');

  console.log('\nF. Lo que no se deja guardar');
  const no = async (p, err, m, t) => { const r = await guardar({ ...base, nombre: 'No ' + suf + Math.random(), valor: 5, items: [{ sabor: SAB }], ...p }, t); ok(r?.ok === false && r.error === err, `${m}: ${r?.mensaje || r?.error}`); };
  await no({ cajas: [12], publico: 'todos' }, 'cajas', 'por caja para todos');
  await no({ cajas: [5] }, 'cajas', 'caja de 5');
  await no({ cajas: ['x'] }, 'cajas', 'caja «x»');
  await no({ cajas: [6, 12], tipo: 'precio_fijo', valor: 250 }, 'cajas', 'precio fijo en dos tamaños');
  await no({ cajas: [12], tipo: 'paquete', items: [{ idProducto: P100 }, { idProducto: P250 }] }, 'cajas', 'paquete por caja');
  await no({ cajas: [12], items: [{ idProducto: P500 }] }, 'sin_caja', 'producto sin precio de caja');
  await no({ cajas: [12] }, 'solo_dueno', 'una vendedora', carla.token);
  const real = sql(`select id, precio_caja_12 c, round(costo_sku(id, current_date) * 12, 2) k from productos where activo and precio_caja_12 > 0 and costo_sku(id, current_date) is not null and sabor not like 'PCAJA%' order by id limit 1`)[0];
  const pct = Math.ceil((1 - Number(real.k) / 0.9 / Number(real.c)) * 100);   // deja ~10 % de margen: bajo el piso de 15
  await no({ cajas: [12], valor: pct, items: [{ idProducto: Number(real.id) }] }, 'margen_bajo', `producto real con ${pct} % (caja $${real.c}, cuesta $${real.k})`);

  console.log('\nG. Precio fijo, volver a pieza y la clave');
  const r4 = await guardar({ id: r1.id, tipo: 'precio_fijo', valor: 250 });
  ok(r4?.ok && await cobra(tienda, [[P100, 24, 12]]) === 500, 'precio fijo de $250 por caja: dos cajas, $500');
  const r5 = await guardar({ id: r1.id, tipo: 'porcentaje', valor: 20, cajas: [] });
  ok(r5?.ok && await cobra(tienda, [[P100, 1, 0]]) === 21, 'vaciar las cajas la vuelve por pieza (20 % de $26 → $21)');
  const [a, m] = HOY.split('-').map(Number), sig = new Date(Date.UTC(a, m, 3)).toISOString().slice(0, 10);
  const r6 = await guardar({ ...base, nombre: 'Mes que viene ' + suf, valor: 5, items: [{ sabor: SAB }], cajas: [12], desde: sig, hasta: sig });
  ok(r6?.clave?.startsWith('CP' + sig.slice(2, 4) + sig.slice(5, 7)), `una promoción del mes que viene lleva la clave de ese mes: ${r6?.clave}`);

  console.log('\nH. El Excel del mes');
  const fila = (x) => ({ Nombre: 'Excel ' + suf, 'Vigencia desde': HOY, 'Vigencia hasta': MAS, SKU: SAB, '% Descuento': 7, Canal: 'tienda', 'Segmentación': 'todos', Caja: '', ...x });
  const imp = (fs, probar = true) => rpc('promociones_importar', { p_data: { token: duena.token, filas: fs, probar } });
  const e1 = await imp([fila({ Caja: '6 y 12' })]);
  ok(e1?.ok && e1.ensayo && JSON.stringify(e1.promociones[0].cajas) === '[6,12]' && e1.promociones[0].skus === 2, 'ensayo «6 y 12»: dos productos y no escribe');
  ok(sql(`select count(*)::int c from promociones where nombre = 'Excel ${suf}'`)[0].c === 0, 'de verdad no escribió');
  ok(/caja «5»/.test(JSON.stringify(await imp([fila({ Caja: 5 })]))), 'caja de 5: lo dice');
  ok(/solo para el canal tienda/.test(JSON.stringify(await imp([fila({ Caja: 12, Canal: 'consumidor' })]))), 'caja para consumidor: lo dice');
  ok(/no dicen lo mismo/.test(JSON.stringify(await imp([fila({ Caja: 12 }), fila({ Caja: 6, SKU: '100g' })]))), 'dos filas con cajas distintas: lo dice');
  const e2 = await imp([fila({ Caja: 12 })], false);
  ok(e2?.ok && JSON.stringify(sql(`select cajas from promociones where nombre = 'Excel ${suf}'`)[0]?.cajas) === '[12]', 'aplicado: queda por caja de 12');
  const e3 = await imp([fila({})], false);
  ok(e3?.ok && sql(`select cajas from promociones where nombre = 'Excel ${suf}'`)[0]?.cajas === null, 'la misma hoja con la celda vacía la regresa a por pieza');

  console.log('\nI. Puertas');
  for (const [f, b] of [['promociones_que_aplican', { p_id_producto: P100, p_nivel: 'tienda', p_fecha: HOY, p_id_cliente: null }], ['promocion_mejor_caja', { p_id_producto: P100, p_nivel: 'tienda', p_caja: 12, p_fecha: HOY }],
    ['promocion_de_linea', { p_id_producto: P100, p_nivel: 'tienda', p_cantidad: 12, p_caja: 12, p_unit: 24, p_sub: 296 }], ['promocion_mejor', { p_id_producto: P100, p_nivel: 'tienda', p_fecha: HOY }], ['promocion_margen', { p_promocion: r1.id }]]) {
    const r = await crudo(f, b); ok(r.status === 401 || r.status === 403, `${f} cerrada a la llave pública (${r.status})`);
  }
} finally {
  // Lo de esta corrida, por su nombre. Las promociones se borran por la puerta de la app, que se niega si ya tuvieron
  // pedidos: esas solo quedan apagadas. Los productos, de baja.
  for (const { id } of sql(`update promociones set activa = false where nombre like '%${suf}%' returning id`)) await rpc('borrar_promocion', { p_data: { token: duena.token, id } });
  sql(`update productos set activo = false where sabor = '${SAB}' returning id`);
}
console.log(`\n${fallos ? 'FALLAN ' + fallos : 'OK'}: ${n} comprobaciones`);
process.exit(fallos ? 1 : 0);
