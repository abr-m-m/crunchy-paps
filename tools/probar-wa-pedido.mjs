#!/usr/bin/env node
// tools/probar-wa-pedido.mjs — la herramienta que ESCRIBE. D6 del diseno.
//
// Es la primera que toca la base de verdad, asi que lo que vigila no es que
// "funcione": es el PAYLOAD que sale hacia crear_pedido. Ahi estan los dos fallos
// que importan, y los dos son silenciosos:
//
//   1. `tipoCliente` tiene que ser el de wa_identidad, pase lo que pase en la
//      entrada del modelo. Si alguien deja que lo ponga el modelo, una tienda
//      compra a precio de mayorista y se ve en la factura, no antes.
//   2. Cada producto tiene que llevar `caja`. cotizar_linea devuelve
//      `piezasPorCaja` y crear_pedido lee `caja`: NO son la misma clave. Sin la
//      traduccion, toda linea por caja viaja como "por pieza" y el pedido muere
//      en `precio_cambiado` — ningun tendero podria comprar por caja nunca.
//
// El payload se ESPIA. No hace falta una credencial de vendedor (que ademas dura
// 12 h y hoy no hay ninguna viva), y lo que se comprueba es exactamente lo que se
// quiere comprobar: lo que el agente manda, no lo que la base hace con ello.
//
// Los numeros del espia salen de la base por SQL via el CLI: no se inventa ni uno
// (regla 4, una prueba que copia el codigo solo demuestra que la copia funciona).
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  correrHerramienta, herramientasPara, usarTransporteDePrueba, detalleParaPedido,
} = require('../api/whatsapp.js');

const STG = 'dkwatbsaidlfjqjnfyrk';
const dir = mkdtempSync(join(tmpdir(), 'wa-pedido-'));
const sql = (q) => {
  const f = join(dir, 'q.sql');
  writeFileSync(f, q);
  const out = execSync(`supabase db query --linked --project-ref ${STG} -o json --file "${f}"`,
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const i = out.indexOf('{');
  return i < 0 ? [] : (JSON.parse(out.slice(i)).rows || []);
};

let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

const P = sql(`
  select id, sabor, presentacion, precio_consumidor, precio_tienda, precio_caja_12
    from productos
   where activo and not coalesce(descontinuado, false)
     and presentacion <> 'Granel' and coalesce(tipo_venta, 1) <> 2
     and coalesce(precio_caja_12, 0) > 0
     and coalesce(precio_consumidor, 0) > 0 and coalesce(precio_tienda, 0) > 0
     and precio_consumidor <> precio_tienda
     -- Una promocion viva GANA al precio de caja (es mas barata), asi que un
     -- SKU en promocion no sirve para comprobar la caja: se mediria la promo.
     -- Se lo preguntamos al servidor, no lo deducimos de la tabla.
     and (cotizar_linea(id, 'tienda', 12, 12)->>'idPromocion') is null
   order by id limit 1`)[0];
if (!P) {
  console.error('Staging no tiene un producto con caja de 12 y precios de consumidor y tienda\n'
    + 'distintos. Sin eso el caso de D6 no distingue nada: parar en vez de dar verde.');
  process.exit(1);
}
console.log(`\nProducto: ${P.id} — ${P.sabor} ${P.presentacion} · tienda ${P.precio_tienda} · caja12 ${P.precio_caja_12}`);

// El guion del espia: lo que cotizar_linea devuelve de verdad.
const guion = new Map();
for (const [nivel, cant, caja] of [['tienda', 72, 12], ['mayorista', 72, 12], ['consumidor', 72, 12]]) {
  guion.set(`${nivel}|${cant}|${caja}`, sql(`select cotizar_linea(${P.id}, '${nivel}', ${cant}, ${caja}) as c`)[0].c);
}

let visto = [];
let respuesta = { ok: true, consecutivo: 'PED-09999' };
usarTransporteDePrueba(async (path, method, body) => {
  visto.push({ path, body });
  if (path === 'rpc/cotizar_linea') {
    const k = `${body.p_nivel}|${body.p_cantidad}|${body.p_caja}`;
    if (!guion.has(k)) return { ok: false, status: 404, data: { sin_guion: k } };
    return { ok: true, status: 200, data: guion.get(k) };
  }
  if (path === 'rpc/wa_crear_pedido') return { ok: true, status: 200, data: respuesta };
  return { ok: false, status: 404, data: null };
});

const TIENDA = {
  nivel: 'tienda', esCliente: true, aprobadoB2B: true, nombre: 'Tienda Lupita',
  idCliente: 42, telefono: '5215500000002', idMensaje: 'wamid.ABC123',
};
const CONSUMIDOR = {
  nivel: 'consumidor', esCliente: true, aprobadoB2B: true, nombre: 'Ana',
  idCliente: 28, telefono: '5215500000001', idMensaje: 'wamid.XYZ789',
};
// Abraham. `wa_identidad` lo resuelve como consumidor -no esta en `clientes`
// como tienda-, asi que desde el 22 dic cumple la puerta de `puedePedir`: lo
// unico que lo deja fuera es `esDueno`.
const DUENO = {
  nivel: 'consumidor', esCliente: false, aprobadoB2B: false, nombre: 'Abraham',
  esDueno: true, esVendedor: true, rol: 'Administrador', telefono: '5215512345678', idMensaje: 'wamid.DUE1',
};
const PEDIDO = { lineas: [{ idProducto: P.id, cantidad: 72, caja: 12 }], fechaEntrega: '2026-11-20', notas: '' };
const pedir = async (id, entrada) => {
  visto = [];
  const txt = await correrHerramienta('crear_pedido', entrada, id);
  return { txt, enviado: (visto.find((v) => v.path === 'rpc/wa_crear_pedido') || {}).body };
};

// ── 1. La herramienta solo existe para quien puede pedir ────────────────────
console.log('\n1. crear_pedido no le llega al modelo si quien escribe no puede pedir');
// 22 dic 2026: el consumidor PASO a poder pedir. 26 dic: el dueño tambien la tiene,
// pero solo para el pedido de un CLIENTE; a su nombre lo rechaza el codigo (abajo).
for (const [id, debe] of [[TIENDA, true], [CONSUMIDOR, true], [DUENO, true]]) {
  const tiene = herramientasPara(id).some((h) => h.name === 'crear_pedido');
  // El dueño tambien es `nivel: consumidor`, asi que la etiqueta lleva el nombre:
  // «consumidor: no la tiene» al lado de «consumidor: la tiene» no se entiende.
  ok(tiene === debe, `${id.nombre} (${id.nivel}${id.esDueno ? ', dueño' : ''}): ${tiene ? 'la tiene' : 'no la tiene'} (esperado ${debe ? 'si' : 'no'})`);
}
// Ana tiene aprobado_b2b = true y NO es tienda. Ese es el caso real del 14 nov:
// el nivel decide el precio, el flag no decide nada.
ok(CONSUMIDOR.aprobadoB2B === true, 'y el consumidor de la prueba trae aprobado_b2b = true, como el real');

console.log('\n   El dueño, sin decir para que cliente es: el codigo lo rechaza');
const colada = await pedir(DUENO, PEDIDO);
ok(/falta el telefono del CLIENTE/i.test(colada.txt), `al dueño le dijo: "${colada.txt.slice(0, 60)}..."`);
ok(colada.enviado === undefined, 'y no mando NADA al servidor');
// Esconder la herramienta no basta: el codigo que CORRE tiene que decir lo
// mismo que la lista, o queda un boton invisible que sigue funcionando.
const coladaC = await pedir(CONSUMIDOR, PEDIDO);
ok(coladaC.enviado !== undefined, 'y al consumidor SI se lo deja: la puerta se abrio el 22 dic');

// ── 2. El payload: caja ─────────────────────────────────────────────────────
console.log('\n2. Cada producto viaja con `caja`, que es la clave que crear_pedido lee');
const buena = await pedir(TIENDA, PEDIDO);
ok(buena.enviado !== undefined, 'llamo a wa_crear_pedido');
const prod = buena.enviado.p_data.productos[0];
ok(Number(prod.caja) === 12, `caja = ${prod.caja} (cotizar_linea lo llama piezasPorCaja: ${prod.piezasPorCaja})`);
ok(Number(prod.cantidad) === 72, `cantidad = ${prod.cantidad} piezas, no 6 cajas`);
ok(Number(buena.enviado.p_data.total) === Number(guion.get('tienda|72|12').subtotal),
  `total ${buena.enviado.p_data.total} = el del servidor ${guion.get('tienda|72|12').subtotal}`);
ok(Number(buena.enviado.p_data.total) === Number(P.precio_caja_12) * 6,
  `y es precio de CAJA (6 x ${P.precio_caja_12}), no 72 por pieza (${Number(P.precio_tienda) * 72})`);

// ── 3. El payload: lo que NO lleva. ESTE ES D6 ──────────────────
// Desde wa_crear_pedido el nivel lo resuelve el SERVIDOR, desde el telefono, y
// pisa lo que venga. Asi que lo que se comprueba aqui ya no es que este archivo
// acierte el nivel: es que ni siquiera lo mande. Lo que no se envia no se puede
// enviar mal, y eso es mas fuerte que acertarlo.
console.log('\n3. D6: el nivel ya no sale de aqui, lo pone el servidor');
ok(buena.enviado.p_telefono === '5215500000002',
  `el telefono va aparte, en p_telefono: ${buena.enviado.p_telefono}`);
for (const k of ['tipoCliente', 'token', 'idCliente', 'canal', 'telefono', 'idVendedor']) {
  ok(buena.enviado.p_data[k] === undefined, `  p_data no lleva ${k}: lo pone el servidor`);
}

console.log('\n   Y la entrada del modelo no se cuela en el payload');
const mentira = { ...PEDIDO, tipoCliente: 'mayorista', nivel: 'mayorista', total: 1, token: 'robado' };
const m = await pedir(TIENDA, mentira);
ok(m.enviado.p_data.tipoCliente === undefined && m.enviado.p_data.token === undefined,
  'con tipoCliente y token en la entrada, ninguno llego al payload');
ok(m.enviado.p_data.total === buena.enviado.p_data.total,
  `y el total no cambio (${m.enviado.p_data.total}): el "total: 1" de la entrada se ignoro`);
const cot = visto.filter((v) => v.path === 'rpc/cotizar_linea');
ok(cot.length === 1 && cot[0].body.p_nivel === 'tienda',
  `y cotizo con p_nivel = "${cot[0] && cot[0].body.p_nivel}", el de la identidad`);

// ── 4. El resto del payload ─────────────────────────────────
console.log('\n4. Lo demas del payload');
const d = buena.enviado.p_data;
ok(d.idempotencyKey === 'wa-5215500000002-wamid.ABC123',
  `clave idempotente con el id del mensaje de Meta: ${d.idempotencyKey}`);
ok(String(d.notas).startsWith('[wa]'), `notas marcadas: "${d.notas}"`);
ok(d.tipoInterno === undefined, 'sin tipoInterno: un pedido del agente es una venta real');

console.log('\n   La clave idempotente cambia con el mensaje, no con el reloj');
const otro = await pedir({ ...TIENDA, idMensaje: 'wamid.OTRO' }, PEDIDO);
ok(otro.enviado.p_data.idempotencyKey !== d.idempotencyKey, 'otro mensaje, otra clave');
const igual = await pedir(TIENDA, PEDIDO);
ok(igual.enviado.p_data.idempotencyKey === d.idempotencyKey,
  'el MISMO mensaje da la MISMA clave (si Meta reintenta, no se duplica el pedido)');

// ── 5. Lo que contesta cuando el servidor dice que no ───────────────────────
console.log('\n5. Cuando el servidor dice que no, NO se da por hecho');
const casos = [
  [{ ok: false, error: 'precio_cambiado', totalCorrecto: 1950 }, /precio cambio/i, 'precio_cambiado'],
  [{ ok: false, error: 'sesion_requerida' }, /NO le digas que quedo hecho/, 'sesion_requerida'],
  [{ ok: false, error: 'producto_no_encontrado' }, /NO le digas que quedo hecho/, 'producto_no_encontrado'],
  [{ ok: true, duplicado: true, consecutivo: 'PED-00080' }, /ya estaba creado/i, 'duplicado'],
];
for (const [resp, espera, etq] of casos) {
  respuesta = resp;
  const { txt } = await pedir(TIENDA, PEDIDO);
  ok(espera.test(txt), `${etq} -> "${txt.slice(0, 72)}..."`);
  if (etq === 'precio_cambiado') {
    // El total cotizado sale del precio de caja del producto que eligio la
    // prueba, no de un 1800 escrito a mano: con precios de caja cargados
    // (23 dic 2026) ese numero cambia con el catalogo.
    const cotizado = Number(guion.get('tienda|72|12').subtotal);
    ok(/1950/.test(txt) && txt.includes(String(cotizado)),
      `  y le da los DOS numeros (1950 y ${cotizado}), para que el cliente decida`);
  }
}
respuesta = { ok: true, consecutivo: 'PED-09999' };

console.log('\n6. Cuando sale bien, avisa de que queda pendiente');
const fin = await pedir(TIENDA, PEDIDO);
ok(/PED-09999/.test(fin.txt), 'da el folio');
ok(/PENDIENTE/.test(fin.txt), 'y dice que queda pendiente de que Abraham confirme');

console.log('\n7. Una fecha que no es AAAA-MM-DD no llega al servidor');
for (const f of ['', 'el jueves', '20-11-2026', '2026-11-20T10:00']) {
  const r = await pedir(TIENDA, { ...PEDIDO, fechaEntrega: f });
  ok(/AAAA-MM-DD/.test(r.txt) && r.enviado === undefined, `"${f}" -> rechazada sin llamar al servidor`);
}

console.log('\n8. detalleParaPedido no pierde lo que ya traia el detalle');
const antes = { idProducto: '1', sabor: 'Natural', cantidad: 72, piezasPorCaja: 12, subtotal: 1800 };
const despues = detalleParaPedido([antes])[0];
ok(despues.caja === 12 && despues.sabor === 'Natural' && despues.subtotal === 1800,
  'anade caja y conserva el resto');
ok(detalleParaPedido([{ ...antes, piezasPorCaja: null }])[0].caja === 0,
  'y sin caja manda 0, no null (crear_pedido hace ~ contra 3|6|12)');

console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
