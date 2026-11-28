#!/usr/bin/env node
// tools/probar-visita-sin-senal.mjs — Frente C, pieza «Modo sin señal».
//
// Prueba contra STAGING las dos cosas que la migración 20261128000000 añade a
// `registrar_visita`, y que son las que hacen seguro ENCOLAR una visita:
//
//   1. IDEMPOTENCIA. `visitas` es solo-INSERT, así que sin llave una visita
//      reintentada serían dos: subiría `num_visitas`, movería el descanso de 6
//      días de `ruta_del_dia` y contaría doble en el avance del día.
//   2. `ocurrioEn`. La visita se fecha cuando OCURRIÓ, no cuando llegó, porque
//      de `creada_en` depende lo anterior. Con la ventana acotada —nada del
//      futuro, nada de hace más de 48 h— y RECHAZANDO fuera de ella en vez de
//      arreglarlo en silencio (regla 11).
//
// SE HA VISTO EN ROJO. Se devolvió a staging el cuerpo viejo de la función y
// esta prueba falló en las cinco comprobaciones nuevas; con el cuerpo nuevo
// pasan las once. La evidencia, en `cambios/2026-11-28-modo-sin-senal.md`.
//
// Necesita `node tools/ver-en-staging.mjs`. Uso: node tools/probar-visita-sin-senal.mjs
const cfgTxt = await (await fetch('http://localhost:8794/api/config.js')).text();
const { SUPABASE_URL, SUPABASE_ANON_KEY, ENTORNO } = JSON.parse(cfgTxt.replace(/^window\.__CP_CONFIG__ = /, '').replace(/;\s*$/, ''));
if (ENTORNO !== 'staging') { console.error('No es staging'); process.exit(1); }
const H = { apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' };
const rpc = async (n, b) => {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${n}`, { method: 'POST', headers: H, body: JSON.stringify(b ?? {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
let fallos = 0, pasos = 0;
const ok = (c, m) => { pasos++; console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

const ana = (await rpc('validar_vendedor_pin', { p_data: { telefono: '5500000001', pin: '1234' } })).json;
ok(!!ana?.token, 'sesión de Ana (tiene prospección)');
if (!ana?.token) { console.error('\nSin sesión no se puede probar nada: la premisa, no el código (regla 13).'); process.exit(1); }

const LAT = 19.3990, LNG = -99.1120;
const sufijo = String(Date.now()).slice(-7);
const crear = async () => (await rpc('crear_prospecto', { p_data: {
  token: ana.token, nombre_negocio: 'Sin señal ' + sufijo, tipo_negocio: 'Tienda / Abarrotes',
  codigo_postal: '08300', colonia: 'Santa Anita', latitud: LAT, longitud: LNG } })).json;
const reg = (b) => rpc('registrar_visita', { p_data: { token: ana.token, lat: LAT, lng: LNG, ...b } });
const hist = async (id) => (await rpc('obtener_visitas', { p_data: { token: ana.token, idProspecto: id } })).json;

const p = await crear();
ok(!!p?.id, `prospecto de prueba ${p?.id}`);

console.log('\n── 1. La misma visita mandada dos veces se registra UNA ──');
{
  const llave = 'prueba-cola-' + sufijo + '-a';
  const antes = await hist(p.id);
  const v1 = (await reg({ idProspecto: p.id, resultado: 'interesado', idempotencyKey: llave })).json;
  ok(v1?.ok === true && !!v1.idVisita, `primera vez: entra, visita ${v1?.idVisita}`);
  ok(v1?.duplicado !== true, 'y NO se declara duplicada');

  const v2 = (await reg({ idProspecto: p.id, resultado: 'interesado', idempotencyKey: llave })).json;
  ok(v2?.ok === true, 'segunda vez: contesta ok, no un error — reintentar es normal, no un fallo');
  ok(v2?.duplicado === true, 'y SE DECLARA duplicada, para que la cola la saque sin dudar');
  ok(v2?.idVisita === v1?.idVisita, `con la MISMA visita (${v1?.idVisita} = ${v2?.idVisita}), no una nueva`);

  const h = await hist(p.id);
  ok(h?.visitas?.length === (antes?.visitas?.length ?? 0) + 1,
    `el historial creció 1, no 2: ${antes?.visitas?.length} → ${h?.visitas?.length}`);
  ok(h?.prospecto?.numVisitas === (antes?.prospecto?.numVisitas ?? 0) + 1,
    `y el contador del prospecto también: ${antes?.prospecto?.numVisitas} → ${h?.prospecto?.numVisitas}`);
}

console.log('\n── 2. La visita se fecha cuando OCURRIÓ, no cuando llegó ──');
{
  const hace3h = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const v = (await reg({ idProspecto: p.id, resultado: 'caro', idempotencyKey: 'prueba-cola-' + sufijo + '-b',
                         ocurrioEn: hace3h.toISOString() })).json;
  ok(v?.ok === true, 'una visita de hace 3 h se acepta');
  const h = await hist(p.id);
  const mia = (h?.visitas || []).find(x => x.id === v?.idVisita);
  const dif = mia ? Math.abs(new Date(mia.creadaEn || mia.creada_en).getTime() - hace3h.getTime()) : Infinity;
  ok(dif < 60000, `y queda fechada a esa hora, no a la de ahora (desvío ${Math.round(dif / 1000)} s)`);
}

console.log('\n── 3. Fuera de la ventana se RECHAZA, no se arregla en silencio ──');
{
  const futuro = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const f = (await reg({ idProspecto: p.id, resultado: 'caro', ocurrioEn: futuro })).json;
  ok(f?.ok === false && f?.error === 'fecha_en_el_futuro', `una visita del futuro → ${f?.error}`);

  const viejo = new Date(Date.now() - 60 * 60 * 60 * 1000).toISOString();
  const w = (await reg({ idProspecto: p.id, resultado: 'caro', ocurrioEn: viejo })).json;
  ok(w?.ok === false && w?.error === 'visita_demasiado_vieja', `una de hace 60 h → ${w?.error}`);

  const basura = (await reg({ idProspecto: p.id, resultado: 'caro', ocurrioEn: 'ayer por la tarde' })).json;
  ok(basura?.ok === false && /Fecha de la visita/i.test(basura?.error || ''), `una fecha que no es fecha → ${basura?.error}`);
}

console.log('\n── 4. Sin llave y sin fecha, todo sigue como antes ──');
{
  // Lo que no se puede romper: la visita de siempre, la que se registra con red
  // y no pasa por la cola. Es la que usa el vendedor el 99 % de los días.
  const antes = await hist(p.id);
  const v = (await reg({ idProspecto: p.id, resultado: 'no_estaba' })).json;
  ok(v?.ok === true && v.distanciaMetros === 0 && v.fueraDelPunto === false,
    `visita normal, en el punto: ${JSON.stringify({ d: v?.distanciaMetros, f: v?.fueraDelPunto })}`);
  const h = await hist(p.id);
  ok(h?.visitas?.length === (antes?.visitas?.length ?? 0) + 1, 'y entra una, como siempre');
}

console.log(`\n${fallos === 0 ? 'TODO BIEN' : 'HAY FALLOS'}: ${pasos - fallos} de ${pasos} comprobaciones.\n`);
process.exit(fallos === 0 ? 0 : 1);
