// ============================================================================
//  Crunchy Paps — Radar de Instagram
//  Vercel Serverless Function · repo: /api/ig-radar.js
//
//  Diseño: cambios/2026-12-27-la-semana-de-instagram.md (y 2026-11-13-radar-instagram.md)
//
//  Cada dia lee unas cuantas cuentas publicas y mide que revento contra lo normal de su PROPIA
//  cuenta. Los viernes propone la semana siguiente. NO produce ni publica nada: el token es de lectura.
//
//  NOTA: `npm run validar` NO mira esta carpeta. La red es `node tools/probar-ig-calculo.mjs`
//  y `node tools/probar-ig-semana.mjs`.
// ============================================================================
const instagram = require('./_instagram.js');
const semana = require('./_semana.js');
const { mediana, analizarCuenta, UMBRAL_RAZON, UMBRAL_TASA } = require('./_calculo.js');
const { ver, decodifica } = require('./_ver.js');

// ── El modelo ───────────────────────────────────────────────────────────────
// UNA llamada a la semana: lee lo que revento y escribe las siete propuestas. El «desmontaje»
// aparte que tenia este archivo se fundio aqui: eran dos lecturas de lo mismo.
const MODELO = 'claude-opus-5-5';
const MAX_SALIDA = 16000;

// El cliente se construye AL USARLO, no al cargar el modulo: sin ANTHROPIC_API_KEY el
// constructor lanza, y eso tumbaria las pruebas que no tocan la red.
let _anthropic = null;
function anthropic() {
  if (!_anthropic) {
    const Anthropic = require('@anthropic-ai/sdk');
    _anthropic = new Anthropic();
  }
  return _anthropic;
}
async function llamarReal(contenido, esquema) {
  return anthropic().beta.messages.create({
    model: MODELO, max_tokens: MAX_SALIDA,
    messages: [{ role: 'user', content: contenido }],
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: esquema } },
  }, { timeout: INTENTO, maxRetries: 0 });
}
let llamar = llamarReal;

// Lo que tarda un intento, a lo mas. Con menos que esto por delante no se empieza el segundo: Vercel corta a los 300 s.
const INTENTO = 125000;

/** Dos intentos como mucho: al segundo se le dice que estuvo mal en el primero. */
async function proponer(d, { imagenes = [], hasta = Infinity } = {}) {
  const uso = { modelo: MODELO, entrada: 0, salida: 0, cacheLeido: 0, cacheEscrito: 0 };
  let queja = '';
  for (let i = 0; i < 2; i++) {
    if (i && Date.now() + INTENTO > hasta) throw new Error('el modelo fallo el primer intento y no quedaba tiempo para otro');
    const texto = semana.encargo(d) + queja;
    const r = await llamar(imagenes.length ? [...imagenes, { type: 'text', text: texto }] : texto, semana.esquema(d));
    const u = r.usage || {};
    uso.entrada += u.input_tokens || 0; uso.salida += u.output_tokens || 0;
    uso.cacheLeido += u.cache_read_input_tokens || 0; uso.cacheEscrito += u.cache_creation_input_tokens || 0;
    // stop_reason se mira ANTES de leer: una negativa o un corte no traen la semana entera.
    if (r.stop_reason !== 'end_turn') { queja = ''; console.error('radar: el modelo paro con', r.stop_reason); continue; }
    try {
      const t = r.content.filter((b) => b.type === 'text').pop();
      return { ...semana.revisar(JSON.parse(t.text), d), uso };
    } catch (e) {
      console.error('radar: propuesta rechazada:', e.message);
      queja = `\n\nTu intento anterior se rechazo por esto: ${e.message}. Escribe la semana completa otra vez, corregida.`;
    }
  }
  throw new Error('el modelo no entrego una semana valida en dos intentos');
}

// ── El aviso por WhatsApp ───────────────────────────────────────────────────
// `enviarWA` esta en api/whatsapp.js y NO se exporta de ahi. El spec de la
// tarea 6 lo previo: antes que tocar el agente de WhatsApp —que esta en
// produccion contestando a clientes— se COPIA la funcion. Son 20 lineas y el
// precio de duplicarlas es menor que el de arriesgar ese archivo.
const WA_TOKEN    = process.env.WA_TOKEN;
const WA_PHONE_ID = process.env.WA_PHONE_ID;
const WA_GRAPH    = process.env.WA_GRAPH_VERSION || 'v25.0';

function normalizarDestino(telefono) {
  const d = String(telefono || '').replace(/\D/g, '');
  if (d.length === 13 && d.startsWith('521')) return '52' + d.slice(3);
  return d;
}

async function enviarWA(telefono, texto) {
  if (!WA_TOKEN || !WA_PHONE_ID) {
    console.error('radar: sin WA_TOKEN o WA_PHONE_ID, no se avisa');
    return false;
  }
  const destino = normalizarDestino(telefono);
  const r = await fetch(`https://graph.facebook.com/${WA_GRAPH}/${WA_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + WA_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: destino,
      type: 'text',
      text: { body: String(texto).slice(0, 4000) },
    }),
  });
  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    console.error('radar: envio fallo', r.status, detalle.slice(0, 500));
    return false;
  }
  // Meta acusa que ACEPTO el mensaje, no que lo entrego. No se promete mas.
  return true;
}

// OJO: WhatsApp solo entrega texto libre a quien escribio en las ultimas 24 h. Este aviso es un
// extra; lo seguro es preguntarle al agente o abrir /radar.
function textoAviso(lunes, propuestas) {
  const dias = (propuestas || []).filter((p) => p.dia);
  if (!lunes || !dias.length) return null;
  return [`La semana de Instagram del ${semana.enLetra(lunes)} ya esta propuesta:`,
    ...dias.map((p) => `${semana.enLetra(p.dia).split(' ')[0]}: ${p.tema}`),
    'Dime cual si y cual no, o mirala completa en https://crunchypaps.mx/radar'].join('\n');
}

// ── Supabase ────────────────────────────────────────────────────────────────
async function supaReal(path, method, body) {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { method,
    headers: { apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch { /* sin cuerpo */ }
  return { ok: r.ok, status: r.status, data };
}
let supa = supaReal;
// Los dos ganchos de prueba se cierran en Vercel: abiertos en produccion serian una puerta.
function usarDePrueba({ transporte, modelo } = {}) {
  if (process.env.VERCEL) throw new Error('esto no se sustituye en produccion');
  supa = transporte || supaReal; llamar = modelo || llamarReal;
}
async function pedir(path, method, body) {
  const r = await supa(path, method || 'GET', body);
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
  return r.data;
}

// ── El barrido: unas cuantas al dia ─────────────────────────────────────────
// Meta corta por APP: unas 200 lecturas de cuentas ajenas por hora, y antes si tardan. El 26 dic se llego al tope
// con unas 100 en minutos. Quince al dia (Abraham, 27 dic: «leamos más de 7») dan la vuelta a la lista en tres dias, y
// el viernes queda lugar para las imagenes. Si un dia va lento, lo para el freno de api/_instagram.js.
const POR_DIA = 15;
async function barrer(ahora) {
  const cuentas = await pedir('ig_cuentas?select=usuario,grupo&activa=is.true&grupo=neq.propia'
    + `&estado=in.(ok,por_comprobar,sin_datos)&order=revisada_en.asc.nullsfirst,usuario.asc&limit=${POR_DIA}`);
  const out = { leidas: 0, fallidas: [], cortado: false, frenado: false };
  for (const c of cuentas) {
    if (instagram.hayQueFrenar()) { out.frenado = true; break; } // las que faltan van mañana, como en `cortado`
    let estado = 'ok';
    try {
      const { medianaVistas, medios } = analizarCuenta((await instagram.leerCuenta(c.usuario)).filter((m) => m.vistas > 0));
      if (medios.length < 5) estado = 'sin_datos';
      else await pedir('ig_medios', 'POST', medios.map((m) => ({ usuario: c.usuario, id_medio: m.id, tipo: m.tipo,
        publicado_en: m.publicado, vistas: m.vistas, me_gusta: m.meGusta, comentarios: m.comentarios, texto: m.texto,
        enlace: m.enlace, razon: Math.round(m.razon * 100) / 100, mediana: medianaVistas, sospecha_pago: m.sospechaPago })));
      out.leidas++;
    } catch (e) {
      if (instagram.esLimite(e)) { out.cortado = true; break; } // las que faltan siguen siendo las mas viejas: van mañana
      if (e.codigo === 190) throw new Error('el token de Instagram dejo de servir: hay que generar otro');
      out.fallidas.push(`${c.usuario}: ${e.message}`.slice(0, 120));
      // Un tropiezo de red no condena a una cuenta: solo cambia de estado si Meta dice que no se lee.
      estado = instagram.noSeLee(e) ? 'no_es_negocio' : null;
    }
    await pedir(`ig_cuentas?usuario=eq.${encodeURIComponent(c.usuario)}`, 'PATCH',
      { revisada_en: new Date(ahora).toISOString(), ...(estado ? { estado } : {}) });
  }
  return out;
}

async function armarSemana(lunes, ahora, hasta = Infinity) {
  const hace = (d) => new Date(ahora - d * 86400000).toISOString();
  const campos = 'select=usuario,id_medio,publicado_en,vistas,texto,enlace,razon,sospecha_pago,leido_en';
  const [cuentas, altas, recientes, productos, pasadas, propias] = await Promise.all([
    pedir('ig_cuentas?select=usuario,grupo,activa'),
    pedir(`ig_medios?${campos}&leido_en=gte.${hace(10)}&publicado_en=gte.${hace(30)}&razon=gte.3&order=razon.desc&limit=500`),
    pedir(`ig_medios?${campos}&leido_en=gte.${hace(10)}&publicado_en=gte.${hace(9)}&razon=gte.1&order=vistas.desc&limit=500`),
    pedir('productos?select=sabor&activo=is.true'),
    pedir('ig_propuestas?select=dia,tema,decision,nota&order=lunes.desc,id.asc&limit=45'),
    instagram.loPropio(ahora),
  ]);
  const grupo = Object.fromEntries(cuentas.map((c) => [c.usuario, c.grupo]));
  // Una cuenta que el dueño quito deja de contar desde ya, aunque se haya leido esta semana.
  const vivas = new Set(cuentas.filter((c) => c.activa).map((c) => c.usuario));
  const mat = semana.material([...altas, ...recientes].filter((f) => vivas.has(f.usuario)).map((f) => ({ ...f, grupo: grupo[f.usuario] })), ahora);
  // Con tres referencias saldria una semana inventada con cara de investigada. Mejor ninguna.
  if (mat.length < 8) throw new Error(`solo hay ${mat.length} referencias recientes: falta barrido`);
  const d = { hoy: semana.diaCDMX(ahora), lunes, material: mat, propias, pasadas,
    sabores: [...new Set(productos.map((p) => p.sabor).filter(Boolean))].sort() };
  // Ver las referencias es un extra: si falla, la semana sale con el texto y las cifras, como antes.
  let vio = { imagenes: [], portadas: 0, tomas: 0 };
  try { vio = await ver(mat); } catch (e) { console.error('radar: no se vieron las referencias:', e.message); }
  const r = await proponer(d, { imagenes: vio.imagenes, hasta });
  const g = await pedir('rpc/ig_semana_guardar', 'POST', { p_data: { lunes, desde: semana.diaCDMX(ahora - 30 * 86400000),
    lectura: r.lectura, propuestas: r.propuestas, uso: r.uso, tokens: r.uso.entrada + r.uso.salida,
    destacados: mat.filter((m) => m.ref[0] === 'R').map((m) => ({ usuario: m.cuenta, grupo: m.sector, razon: m.veces_lo_suyo,
      vistas: m.vistas, texto: m.texto, enlace: m.enlace })) } });
  if (!g || g.ok !== true) throw new Error('no se guardo la semana: ' + (g && g.error));
  return { ...r, referencias: mat.length, portadas: vio.portadas, tomas: vio.tomas, costoUsd: g.costoUsd };
}

// ── El endpoint ─────────────────────────────────────────────────────────────
// Lo llama el cron de Vercel cada dia. `?dry=1` dice que tocaria hoy sin leer Meta, sin modelo y sin escribir.
function autorizado(headers, secreto) {
  if (!secreto) return false; // sin secreto configurado NO se abre
  return String((headers && headers.authorization) || '') === 'Bearer ' + secreto;
}

module.exports = async (req, res) => {
  if (!autorizado(req && req.headers, process.env.CRON_SECRET)) return res.status(403).json({ ok: false, error: 'no_autorizado' });
  const ahora = Date.now(), t0 = ahora;
  const lunes = semana.lunesQueToca(semana.diaCDMX(ahora));
  let barrido = null, propuesta = null, avisado = false, error = null;
  try {
    const [fila] = await pedir('agentes?select=activo,avisar_a&clave=eq.radar');
    if (!fila) return res.status(503).json({ ok: false, error: 'no_registrado' });
    if (fila.activo === false) return res.status(200).json({ ok: true, apagado: true });
    const falta = !!lunes && !(await pedir(`ig_propuestas?select=id&lunes=eq.${lunes}&limit=1`)).length;
    if (((req && req.query) || {}).dry === '1') return res.status(200).json({ ok: true, seco: true, lunes, falta });
    if (!instagram.conectado()) throw new Error('faltan las llaves de Instagram');
    // Un barrido que falla no deja sin semana: se propone con lo leido los dias anteriores.
    try { barrido = await barrer(ahora); } catch (e) { error = 'barrido: ' + e.message; console.error('radar:', error); }
    if (falta) {
      propuesta = await armarSemana(lunes, ahora, t0 + 290000);
      const texto = textoAviso(lunes, propuesta.propuestas);
      for (const t of (Array.isArray(fila.avisar_a) ? fila.avisar_a.filter(Boolean) : [])) if (await enviarWA(t, texto)) avisado = true;
    }
  } catch (e) {
    error = [error, (e && e.message) || String(e)].filter(Boolean).join(' · ');
    console.error('radar:', error);
  }
  const u = propuesta && propuesta.uso;
  const hallazgos = { barrido, decodificador: await decodifica(), usoDeMeta: instagram.usoDeMeta(), lunes: propuesta ? lunes : null, referencias: propuesta ? propuesta.referencias : null,
    portadas: propuesta ? propuesta.portadas : null, tomas: propuesta ? propuesta.tomas : null };
  const reg = await supa('rpc/agente_registrar_corrida', 'POST', { p_data: { agente: 'radar', duracion_ms: Date.now() - t0, ok: !error,
    cuantos: propuesta ? propuesta.propuestas.length : 0, hallazgos, aviso_enviado: avisado,
    tokens: u ? u.entrada + u.salida : null, costo_usd: propuesta ? propuesta.costoUsd : null, error } });
  if (!reg.ok) console.error('radar: no se pudo registrar la corrida', reg.status);
  return res.status(error ? 500 : 200).json({ ok: !error, error, avisado, ...hallazgos });
};

Object.assign(module.exports, { mediana, analizarCuenta, proponer, armarSemana, barrer, usarDePrueba, autorizado,
  normalizarDestino, textoAviso, MODELO, UMBRAL_RAZON, UMBRAL_TASA });
