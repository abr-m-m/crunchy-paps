#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-club.mjs — el agente y el Crunchy Club
//  node tools/probar-wa-club.mjs           (contra STAGING, nunca producción)
//
//  EL CASO QUE LO ORIGINÓ, y que esta prueba reproduce entero: el 10 dic Diego
//  escribió al agente, preguntó por sus puntos y recibió «no tengo información
//  sobre Crunchy Club». Cuando dijo «tenía puntos y ahora veo 0, ¿qué pasó?»,
//  el agente escaló y nadie le contestó en tres días.
//
//  La respuesta estaba en el ledger: +1, +1, un ajuste de −2 por el reinicio
//  del Club, +595 por el PED-00073 y −595 cuando ese pedido se canceló. Aquí se
//  le construye ese mismo historial a un cliente de prueba y se comprueba que
//  `wa_club` devuelve lo que hacía falta para contestarle.
//
//  LO QUE MÁS VIGILA, porque es lo que puede hacer daño de verdad:
//
//   - Que `wa_club` NO sea pública. Una función nueva concede EXECUTE a PUBLIC
//     por omisión (regla 42), y esta lee los puntos de cualquier cliente por
//     id. Se prueba con la llave pública, no leyendo el GRANT: dos cerraduras
//     distintas (regla 41).
//
//   - Que `mis_puntos` siga devolviendo lo mismo que antes. Su cuerpo se movió
//     a `puntos_de_cliente` para no tener dos verdades; si en la mudanza se
//     perdió una clave, la pantalla del Club se queda sin ella. Ya pasó una vez
//     en esta misma sesión: la primera versión copió el cuerpo del ARCHIVO de
//     migración en vez del objeto vivo y perdió `retos` y `premio`.
//
//   - Que el saldo salga del ledger y no de otro sitio: se compara contra una
//     suma hecha aparte, en SQL (regla 58).
//
//  Diseño: cambios/2026-12-13-cuatro-huecos-del-agente.md (H3)
// ============================================================================

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// Acepta una ruta por argumento para poder verla fallar contra el código viejo
// (regla 54):  git show HEAD:api/whatsapp.js > viejo.cjs
//              node tools/probar-wa-club.mjs viejo.cjs
const { herramientasPara, sistema } = require(process.argv[2]
  ? require('node:path').resolve(process.argv[2])
  : '../api/whatsapp.js');

const STG  = 'dkwatbsaidlfjqjnfyrk';
const PROD = 'xbyzarzyxiugrucyjwfn';

const out = execFileSync('supabase',
  ['projects', 'api-keys', '--project-ref', STG, '--reveal', '--output-format', 'json'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const j = JSON.parse(out.slice(out.search(/[[{]/)));
const llaves = Array.isArray(j) ? j : (j.keys || j.data || []);
const SECRETA = llaves.find((k) => k.type === 'secret' || String(k.api_key || '').startsWith('sb_secret_'))?.api_key;
// OJO: la `anon` LEGACY está apagada desde el 18 sep 2026, así que sirve para
// cualquier cosa menos para esta prueba: con ella TODO da 401 y «rechazada por
// permisos» sería indistinguible de «llave muerta». Aquí se exige la
// publishable, y el control en rojo de abajo comprueba que esa llave sí abre
// algo público antes de creerse los rechazos.
const PUBLICA = llaves.find((k) => k.type === 'publishable'
  || String(k.api_key || '').startsWith('sb_publishable_'))?.api_key;
if (!SECRETA) { console.error('El CLI no devolvió la llave secreta de staging.'); process.exit(1); }

const URL = `https://${STG}.supabase.co/rest/v1/`;
if (URL.includes(PROD)) { console.error('ESTO APUNTA A PRODUCCIÓN. Fuera.'); process.exit(1); }
const cab = (k) => ({ apikey: k, Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' });
const rpc = (f, b, k) => fetch(URL + 'rpc/' + f, { method: 'POST', headers: cab(k || SECRETA), body: JSON.stringify(b || {}) })
  .then(async (r) => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => null) }));

let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

// ── 1. A quién se le ofrece la herramienta ──────────────────────────────────
console.log('\nA quien se le ofrece `club`');
const nombres = (id) => herramientasPara(id).map((t) => t.name);
ok(nombres({ nivel: 'consumidor', idCliente: 1, esCliente: true }).includes('club'), 'consumidor: si');
ok(nombres({ nivel: 'tienda', idCliente: 1, esCliente: true }).includes('club'), 'tienda: si');
ok(nombres({ nivel: 'restaurante', idCliente: 1, esCliente: true }).includes('club'), 'restaurante: si');
ok(nombres({ nivel: 'consumidor', esCliente: false }).includes('club'),
  'alguien que NO es cliente: si, para que pueda preguntar que es antes de comprar');
// ESTA SOLA NO PRUEBA NADA, y conviene saberlo: contra un código sin Club
// también pasa, porque `club` no está en ninguna lista. Significa algo
// únicamente al lado de las cuatro de arriba, que ahí sí se ponen en rojo.
ok(!nombres({ nivel: 'mayorista', idCliente: 1, esCliente: true }).includes('club'),
  'MAYORISTA: no, porque no entra al Club');

console.log('\nY el prompt le dice al mayorista por que, en vez de dejarlo sin respuesta');
{
  const pMay = sistema({ nivel: 'mayorista', idCliente: 1, esCliente: true, nombre: 'X' });
  const pCon = sistema({ nivel: 'consumidor', idCliente: 1, esCliente: true, nombre: 'X' });
  ok(/mayoreo NO acumula puntos/i.test(pMay), 'al mayorista se le explica que su nivel no acumula');
  ok(!/herramienta club/i.test(pMay), 'y no se le menciona una herramienta que no tiene');
  ok(/club/i.test(pCon), 'al consumidor si se le menciona');
  ok(/no digas NADA de memoria/i.test(pCon), 'y se le prohibe contestar de memoria');
  ok(/MIRALO con\s+club antes de pasarlo/i.test(pCon.replace(/\s+/g, ' ')),
    'y se le dice que mire ANTES de escalar: es justo lo que fallo con Diego');
}

console.log('\nEl modelo no puede pedir los puntos de otro');
{
  const t = herramientasPara({ nivel: 'consumidor', idCliente: 1, esCliente: true }).find((x) => x.name === 'club');
  ok(t && Object.keys(t.input_schema.properties || {}).length === 0,
    'la herramienta `club` no acepta NINGUN argumento');
  ok(t && t.input_schema.additionalProperties === false, 'y no admite colarle uno');
}

// ── 2. Las dos cerraduras ───────────────────────────────────────────────────
console.log('\nLa llave publica NO puede leer los puntos de nadie');
if (!PUBLICA) {
  ok(false, 'no se pudo obtener la llave publica de staging: esta comprobacion NO corrio');
} else {
  const a = await rpc('wa_club', { p_id_cliente: 1228 }, PUBLICA);
  ok(!a.ok, `wa_club con la llave publica es rechazada (${a.status})`);
  const b = await rpc('puntos_de_cliente', { p_id_cliente: 1228 }, PUBLICA);
  ok(!b.ok, `puntos_de_cliente con la llave publica es rechazada (${b.status})`);
  // El control en rojo: la misma llave SI puede llamar a algo publico, asi que
  // los rechazos de arriba son del permiso y no de la llave o la URL.
  const c = await rpc('get_rutas', {}, PUBLICA);
  ok(c.ok, `y la misma llave SI llama a get_rutas (${c.status}): el rechazo es del permiso, no de la llave`);
}

// ── 3. El caso de Diego, reconstruido ───────────────────────────────────────
console.log('\nEl caso de Diego: 595 puntos que desaparecieron al cancelarse su pedido');
const sello = String(Date.now()).slice(-7);
const TEL = `55${sello}9`.slice(0, 10).padEnd(10, '0');
let idCliente = null;
try {
  const ins = await fetch(URL + 'clientes', {
    method: 'POST', headers: { ...cab(SECRETA), Prefer: 'return=representation' },
    body: JSON.stringify({ nombre: `PRUEBA club ${sello}`, telefono: TEL }),
  });
  const d = await ins.json();
  idCliente = Array.isArray(d) && d[0] ? d[0].id : null;
  ok(!!idCliente, `cliente de prueba creado (id ${idCliente})`);

  // TODAS las filas del lote llevan LAS MISMAS CLAVES, `consecutivo: null`
  // incluido. PostgREST rechaza con 400 un lote cuyos objetos no coinciden en
  // claves, y el error no dice eso: dice «All object keys must match». La
  // primera versión dejaba el ajuste sin `consecutivo` y los cinco asientos se
  // perdían en silencio — la prueba seguía corriendo y seis aserciones se
  // ponían en rojo por una razón que no era la suya.
  const movs = [
    { id_cliente: idCliente, tipo: 'generacion', puntos: 1,    nota: 'Puntos por pedido PED-PRUEBA1 (pagado)', consecutivo: 'PED-PRUEBA1' },
    { id_cliente: idCliente, tipo: 'generacion', puntos: 1,    nota: 'Puntos por pedido PED-PRUEBA1 (pagado)', consecutivo: 'PED-PRUEBA1' },
    { id_cliente: idCliente, tipo: 'ajuste',     puntos: -2,   nota: 'Reinicio del Crunchy Club con las reglas nuevas', consecutivo: null },
    { id_cliente: idCliente, tipo: 'generacion', puntos: 595,  nota: 'Puntos por pedido PED-PRUEBA2 (pagado)', consecutivo: 'PED-PRUEBA2' },
    { id_cliente: idCliente, tipo: 'reversion',  puntos: -595, nota: 'Reversión por cancelación de PED-PRUEBA2', consecutivo: 'PED-PRUEBA2' },
  ];
  const im = await fetch(URL + 'lealtad_movimientos', { method: 'POST', headers: cab(SECRETA), body: JSON.stringify(movs) });
  ok(im.ok, `los 5 asientos escritos (${im.status})${im.ok ? '' : ' ' + (await im.text()).slice(0, 200)}`);
  // Si los asientos no se escribieron, lo que sigue mediría un cliente vacío y
  // sus rojos dirían una cosa por otra. Mejor parar aquí y que el error sea uno.
  if (!im.ok) { console.log('\n  sin asientos no hay caso que comprobar: se para aqui'); throw new Error('no se pudieron escribir los asientos'); }

  const r = await rpc('wa_club', { p_id_cliente: idCliente });
  ok(r.ok && r.data && r.data.ok === true, 'wa_club contesta');
  const c = r.data || {};

  ok(Number(c.saldo) === 0, `el saldo es 0, como el que Diego veia (dio ${c.saldo})`);
  ok(c.esCliente === true, 'y se reconoce como cliente');

  const rev = (c.movimientos || []).find((m) => m.tipo === 'reversion');
  ok(!!rev, 'el movimiento que EXPLICA el cero viene en la lista');
  ok(rev && Number(rev.puntos) === -595, `con los 595 puntos (dio ${rev && rev.puntos})`);
  ok(rev && rev.consecutivo === 'PED-PRUEBA2',
    'y con el FOLIO del pedido que se cancelo: sin el, la respuesta no sirve de nada');
  ok(rev && /cancelaci/i.test(rev.nota || ''), 'y la nota dice que fue una cancelacion');

  // Lo que hace falta para contestar: que la generacion y su reversion se puedan
  // emparejar por folio. Si no, el agente ve un -595 suelto y no sabe de donde sale.
  const gen = (c.movimientos || []).find((m) => m.tipo === 'generacion' && m.consecutivo === 'PED-PRUEBA2');
  ok(!!gen && Number(gen.puntos) === 595,
    'y la generacion original esta, con el mismo folio: el par se puede emparejar');

  console.log('\nLas reglas vienen de donde las lee la app, no del prompt');
  ok(c.reglas && c.reglas.generacion && Number(c.reglas.generacion.puntos_por_peso) > 0,
    `puntos por peso: ${c.reglas && c.reglas.generacion && c.reglas.generacion.puntos_por_peso}`);
  ok(c.reglas && c.reglas.redencion && Number(c.reglas.redencion.valor_punto_mxn) > 0,
    `valor del punto: ${c.reglas && c.reglas.redencion && c.reglas.redencion.valor_punto_mxn}`);
  const cfg = await rpc('get_lealtad_config', {});
  ok(JSON.stringify(c.reglas) === JSON.stringify(cfg.data),
    'y son EXACTAMENTE las de get_lealtad_config, no una copia que puede envejecer');

  console.log('\nEl saldo sale del ledger, comprobado por otro camino');
  const suma = await fetch(URL + `lealtad_movimientos?select=puntos&id_cliente=eq.${idCliente}`, { headers: cab(SECRETA) })
    .then((x) => x.json());
  const total = (suma || []).reduce((a, m) => a + Number(m.puntos), 0);
  ok(total === Number(c.saldo), `la suma cruda del ledger da ${total} y wa_club dice ${c.saldo}`);

  console.log('\nSin cliente: las reglas si, el saldo no');
  const sinCliente = await rpc('wa_club', { p_id_cliente: null });
  ok(sinCliente.ok && sinCliente.data && sinCliente.data.esCliente === false, 'esCliente: false');
  ok(sinCliente.data && sinCliente.data.reglas, 'trae las reglas igual');
  ok(sinCliente.data && sinCliente.data.saldo === undefined, 'y NO trae saldo: no hay de quien');

  console.log('\nLos movimientos se cortan a 10, y se dice cuantos hay');
  ok((c.movimientos || []).length === 5, `este cliente tiene 5 y vienen los 5 (dio ${(c.movimientos || []).length})`);
  ok(c.movimientos_total === 5, `movimientos_total los cuenta (dio ${c.movimientos_total})`);
  const muchos = await rpc('wa_club', { p_id_cliente: 1228 });
  if (muchos.ok && muchos.data && muchos.data.esCliente) {
    ok((muchos.data.movimientos || []).length <= 10,
      `un cliente con ${muchos.data.movimientos_total} movimientos recibe como mucho 10 (dio ${(muchos.data.movimientos || []).length})`);
    ok(muchos.data.movimientos_total > 10,
      'y el total dice la verdad, para que el agente pueda ofrecer el resto');
  }

  console.log('\nmis_puntos NO perdio nada en la mudanza');
  // La app lee saldo, movimientos, pendientes, por_vencer y retos; y cada
  // movimiento trae `premio`. Si falta una, una pantalla se queda en blanco.
  const pc = await rpc('puntos_de_cliente', { p_id_cliente: 1228 });
  const claves = pc.ok && pc.data ? Object.keys(pc.data).sort() : [];
  for (const k of ['ok', 'saldo', 'movimientos', 'pendientes', 'por_vencer', 'retos']) {
    ok(claves.includes(k), `la respuesta sigue trayendo \`${k}\``);
  }
  const m0 = pc.ok && pc.data && (pc.data.movimientos || [])[0];
  ok(m0 && Object.prototype.hasOwnProperty.call(m0, 'premio'),
    'y cada movimiento sigue trayendo `premio`');
} finally {
  if (idCliente) {
    await fetch(URL + `lealtad_movimientos?id_cliente=eq.${idCliente}`, { method: 'DELETE', headers: cab(SECRETA) });
    await fetch(URL + `clientes?id=eq.${idCliente}`, { method: 'DELETE', headers: cab(SECRETA) });
    console.log('\n  (cliente de prueba y sus asientos, borrados)');
  }
}

console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
