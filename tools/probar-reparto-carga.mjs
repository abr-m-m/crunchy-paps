#!/usr/bin/env node
// tools/probar-reparto-carga.mjs — Reparto, Entrega 1 (la carga y el cierre) contra STAGING.
// Diseño: cambios/2026-12-23-el-que-entrega.md. Prueba abrir_reparto, cargar_pedidos,
// devolver_pedido, cerrar_reparto y reparto_estado: idempotencia, alcance, el candado de
// «quien entrega no se liquida a sí mismo», el cuadre del efectivo y el reparto cerrado.
// Necesita `node tools/ver-en-staging.mjs`. Uso: node tools/probar-reparto-carga.mjs
const cfgTxt = await (await fetch('http://localhost:8794/api/config.js')).text();
const { SUPABASE_URL, SUPABASE_ANON_KEY, ENTORNO } = JSON.parse(cfgTxt.replace(/^window\.__CP_CONFIG__ = /, '').replace(/;\s*$/, ''));
if (ENTORNO !== 'staging') { console.error('No es staging'); process.exit(1); }
const H = { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' };
const SIN_CONEXION = ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'];
const conReintento = async (fn) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 4 || !SIN_CONEXION.includes(e?.cause?.code)) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); } } };
const rpc = async (n, b) => { const r = await conReintento(() => fetch(`${SUPABASE_URL}/rest/v1/rpc/${n}`, { method: 'POST', headers: H, body: JSON.stringify(b ?? {}) })); return { status: r.status, json: await r.json().catch(() => null) }; };
let fallos = 0; const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

const login = async (tel) => (await rpc('validar_vendedor_pin', { p_data: { telefono: tel, pin: '1234' } })).json;
const ana = await login('5500000001'), carla = await login('5500000003');
const idCarla = carla?.vendedor?.id;
ok(!!(ana?.token && carla?.token && idCarla), `sesiones de Ana (dueña) y Carla (vendedora, id ${idCarla})`);

const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const hoyIso = hoy + 'T18:00:00.000Z';
// Cada corrida abre su PROPIO dia de reparto: así no hereda el reparto que dejó la anterior
// (un `yaEstaba: true` heredado hace pasar por bueno un abrir_reparto que no abrió nada).
const dia = new Date(Date.now() + 86400000 * (2 + (Date.now() % 300))).toISOString().slice(0, 10);

// --- Datos: dos pedidos de consumidor de Carla para hoy, uno en la planta y otro lejos.
// Con presentación de papa: `kg_de_linea` devuelve 0 para bebidas y para Granel sin gramos,
// y entonces `kgCargados` saldría 0 sin que nada esté roto (regla 53: la aserción mediría la forma).
const prod = (await (await fetch(`${SUPABASE_URL}/rest/v1/productos?select=id,sabor,presentacion,precio_consumidor&presentacion=in.(100g,250g,500g,1kg)&activo=is.true&limit=1&order=id`, { headers: H })).json())[0];
const pc = Number(prod.precio_consumidor);
const linea = [{ idProducto: String(prod.id), sabor: prod.sabor, presentacion: prod.presentacion, tipoVenta: 'Por Pieza', cantidad: 1, gramos: 0, precio: pc, subtotal: pc }];
const tel = '557' + String(Date.now()).slice(-7);
// El precio lo decide el SERVIDOR (regla 10): staging tiene promociones vivas, así que el
// precio del catálogo puede no ser el que se cobra. Si responde `precio_cambiado`, se
// reintenta con el total que ÉL dice — nunca recalculando aquí la regla de precio.
const crear = async (k, total, extra) => (await rpc('crear_pedido', { p_data: { token: carla?.token, canal: 'vendedor', tipoCliente: 'consumidor', nombre: 'Consumidor Carga ' + k, telefono: tel, cp: '03400', colonia: 'Álamos', direccion: 'Calle ' + k, fechaEntrega: hoyIso, metodoEntrega: 'coordinar', tipoPagoId: 1, tipoPago: 'Efectivo', total, productos: [{ ...linea[0], precio: total, subtotal: total }], idempotencyKey: 'carga-' + tel + k, ...extra } })).json;
const mk = async (k, extra) => {
  let total = pc, r = await crear(k, total, extra);
  if (r?.error === 'precio_cambiado' && r?.totalCorrecto != null) { total = Number(r.totalCorrecto); r = await crear(k, total, extra); }
  return { ...r, totalFinal: total };
};
const pA = await mk('A', { coordenadas: '19.3909758,-99.1249345' });
const pB = await mk('B', { coordenadas: '19.4000,-99.1400' });
ok(!!(pA?.ok && pB?.ok), `dos pedidos de ${prod.presentacion}: ${pA?.consecutivo} y ${pB?.consecutivo}`);
const idA = pA?.idOrden ?? pA?.id, idB = pB?.idOrden ?? pB?.id;

// --- RED: antes de abrir nada, nada funciona.
const sinReparto = await rpc('cerrar_reparto', { p_data: { token: ana?.token, idReparto: 999999999, efectivoDeclarado: 0 } });
ok(sinReparto.json?.ok === false && /no encontrado/i.test(sinReparto.json?.error || ''), 'cerrar un reparto que no existe: «Reparto no encontrado»');
const cargaSinReparto = await rpc('cargar_pedidos', { p_data: { token: ana?.token, idReparto: 999999999, ids: [idA] } });
ok(cargaSinReparto.json?.ok === false, 'cargar en un reparto que no existe: rechazado');

// --- Abrir, y abrir otra vez (idempotente).
const ab1 = await rpc('abrir_reparto', { p_data: { token: ana?.token, idVendedor: idCarla, fecha: dia } });
const idRep = ab1.json?.idReparto;
ok(ab1.json?.ok === true && !!idRep && ab1.json?.yaEstaba === false, `abrir el reparto de Carla: id ${idRep}`);
const ab2 = await rpc('abrir_reparto', { p_data: { token: carla?.token, fecha: dia } });
ok(ab2.json?.ok === true && ab2.json?.idReparto === idRep && ab2.json?.yaEstaba === true, 'abrirlo otra vez devuelve EL MISMO, con yaEstaba: true');
const ajeno = await rpc('abrir_reparto', { p_data: { token: carla?.token, idVendedor: 1, fecha: dia } });
ok(ajeno.json?.ok === false && /dueño/i.test(ajeno.json?.error || ''), 'una vendedora no abre el reparto de otra persona');

// --- Cargar.
const c1 = await rpc('cargar_pedidos', { p_data: { token: carla?.token, idReparto: idRep, ids: [idA, idB] } });
ok(c1.json?.ok === true && c1.json?.cargados === 2 && (c1.json?.rechazados || []).length === 0, `cargar los dos: cargados = ${c1.json?.cargados}`);
ok(Number(c1.json?.cifras?.pedidosCargados) === 2, `las cifras los cuentan: pedidosCargados = ${c1.json?.cifras?.pedidosCargados}`);
ok(Number(c1.json?.cifras?.kgCargados) > 0, `y los kg salen de kg_de_linea: ${c1.json?.cifras?.kgCargados} kg`);
const c2 = await rpc('cargar_pedidos', { p_data: { token: carla?.token, idReparto: idRep, ids: [idA, idB] } });
ok(c2.json?.ok === true && c2.json?.cargados === 0 && (c2.json?.rechazados || []).length === 0, 'cargarlos otra vez: 0 cargados y NINGÚN rechazo (idempotente, no es un error)');

// --- Devolver uno.
const dev = await rpc('devolver_pedido', { p_data: { token: carla?.token, id: idB } });
ok(dev.json?.ok === true && Number(dev.json?.cifras?.pedidosDevueltos) === 1, `devolver el pedido B: devueltos = ${dev.json?.cifras?.pedidosDevueltos}`);

// --- Entregar el otro, con ubicación (el hecho de entrega).
// Un pedido de vendedor nace 'Pendiente' y `salir_a_ruta` exige 'En proceso': confirmar primero.
await rpc('actualizar_estatus_pedido', { p_data: { token: ana?.token, idOrden: idA, estatusPedido: 'En proceso' } });
const salida = await rpc('salir_a_ruta', { p_data: { token: carla?.token, ids: [idA] } });
ok(Number(salida.json?.cambiados) === 1, `salir a ruta con el pedido A: cambiados = ${salida.json?.cambiados}`);
const ent = await rpc('entregar_pedido', { p_data: { token: carla?.token, id: idA, lat: 19.3909758, lng: -99.1249345 } });
ok(ent.json?.ok === true, `entregar el pedido A con ubicación (a ${ent.json?.distanciaM} m)` + (ent.json?.ok ? '' : ' -> ' + JSON.stringify(ent.json).slice(0, 120)));

// --- El estado que ve la pantalla.
const est = await rpc('reparto_estado', { p_data: { token: ana?.token, fecha: dia } });
const mio = (est.json?.repartos || []).find(r => Number(r.id) === Number(idRep));
ok(est.json?.ok === true && !!mio, `reparto_estado lo devuelve a la dueña (día ${dia})`);
ok(Number(mio?.cifras?.pedidosEntregados) === 1 && Number(mio?.cifras?.conEvidencia) === 1,
   `entregados = ${mio?.cifras?.pedidosEntregados}, con evidencia = ${mio?.cifras?.conEvidencia} (el OTIF solo cuenta estos)`);
const espera = Number(mio?.cifras?.efectivoEsperado);
ok(espera === Number(pA?.totalFinal),
   `el esperado es lo ENTREGADO en efectivo: ${espera} = el pedido A (${pA?.totalFinal}), no los dos cargados`);
ok(Number(mio?.cifras?.efectivoEnCaja) === 0,
   `y la caja aun no registro el cobro (${mio?.cifras?.efectivoEnCaja}): la diferencia entre los dos numeros dice que falta REGISTRAR, no que falte dinero`);
const estCarla = await rpc('reparto_estado', { p_data: { token: carla?.token, idVendedor: 1 } });
ok(estCarla.json?.ok === false, 'una vendedora no ve el reparto de otra persona');

// --- El candado del cierre: quien entrega no se liquida a sí mismo.
const cierreCarla = await rpc('cerrar_reparto', { p_data: { token: carla?.token, idReparto: idRep, efectivoDeclarado: espera } });
ok(cierreCarla.json?.ok === false && /quien lo trae/i.test(cierreCarla.json?.error || ''),
   'Carla NO puede cerrar su propio reparto: «la liquidación la recibe quien se queda el dinero»');
const negativo = await rpc('cerrar_reparto', { p_data: { token: ana?.token, idReparto: idRep, efectivoDeclarado: -5 } });
ok(negativo.json?.ok === false, 'un efectivo contado negativo se rechaza');
const sinContar = await rpc('cerrar_reparto', { p_data: { token: ana?.token, idReparto: idRep } });
ok(sinContar.json?.ok === false && /contado/i.test(sinContar.json?.error || ''), 'cerrar sin contar el efectivo se rechaza');

// --- Cerrar con un faltante de 10, y que la diferencia quede escrita.
const cie = await rpc('cerrar_reparto', { p_data: { token: ana?.token, idReparto: idRep, efectivoDeclarado: espera - 10, notas: 'prueba: faltan 10' } });
ok(cie.json?.ok === true && Number(cie.json?.diferencia) === -10 && cie.json?.cuadra === false,
   `cerrar con 10 de menos: diferencia = ${cie.json?.diferencia}, cuadra = ${cie.json?.cuadra}`);
const cie2 = await rpc('cerrar_reparto', { p_data: { token: ana?.token, idReparto: idRep, efectivoDeclarado: espera } });
ok(cie2.json?.ok === false && /cerrado/i.test(cie2.json?.error || ''), 'cerrarlo dos veces: «Ya estaba cerrado» (la diferencia no se pisa)');
const c3 = await rpc('cargar_pedidos', { p_data: { token: carla?.token, idReparto: idRep, ids: [idA] } });
ok(c3.json?.ok === false && /cerrado/i.test(c3.json?.error || ''), 'no se puede cargar en un reparto cerrado');

// --- Y que se pueda abrir el siguiente del mismo día (el índice único es solo del abierto).
const ab3 = await rpc('abrir_reparto', { p_data: { token: ana?.token, idVendedor: idCarla, fecha: dia } });
ok(ab3.json?.ok === true && ab3.json?.idReparto !== idRep, `tras cerrar, se abre otra salida el mismo día: id ${ab3.json?.idReparto}`);

// --- El candado de la llave pública sobre la función interna.
const cifras = await rpc('reparto_cifras', { p_id: idRep });
ok(cifras.status >= 400 || cifras.json?.code === '42501',
   `anon NO puede llamar reparto_cifras (status ${cifras.status})`);

console.log(fallos ? `\n${fallos} FALLA(S)` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
