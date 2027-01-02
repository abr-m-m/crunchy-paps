// ============================================================================
//  api/_instagram.js — lo que el agente del dueño lee de Instagram. SOLO LEE.
//
//  El guion bajo es a proposito: Vercel no convierte en endpoint un archivo que
//  empieza asi, asi que esto no se puede llamar desde internet.
//
//  Medido contra la cuenta real el 26 dic 2026, y de ahi sale la forma:
//   · Meta rechaza mas de 30 dias por consulta (error 100): se parte en tramos.
//   · EL ALCANCE NO SE SUMA. 10 jul = 270, 11 jul = 61, los dos juntos = 309 y no
//     331: son personas unicas. Con mas de un tramo no se da, en vez de darlo mal.
//   · En jun 2025 `views` vale 0 con 69 personas alcanzadas: ese 0 es «no se
//     media», no «nadie lo vio». Se entrega como null.
//   · Las estadisticas llegan a 2 años; las publicaciones, a todas.
//
//  Diseño: cambios/2026-12-26-instagram-en-el-agente.md
// ============================================================================
const DIA = 86400000;
const TRAMO = 30;
const MAX_DIAS = 366;
const SUMABLES = { views: 'vistas', total_interactions: 'interacciones', profile_views: 'visitas_al_perfil',
  website_clicks: 'toques_al_enlace', likes: 'me_gusta', comments: 'comentarios', saves: 'guardados', shares: 'compartidos' };
const UNICAS = { reach: 'personas_alcanzadas', accounts_engaged: 'personas_que_interactuaron' };

let pedirHTTP = (...a) => fetch(...a);
function usarFetchDePrueba(f) { pedirHTTP = f || ((...a) => fetch(...a)); }

function conectado() { return !!(process.env.IG_TOKEN && process.env.IG_USER_ID); }

class ErrorIG extends Error {
  constructor(e, status) { super(String((e && e.message) || `HTTP ${status}`)); this.codigo = e && e.code; this.sub = e && e.error_subcode; }
}

// EL FRENO (27 dic 2026). Meta dice en cada lectura de una cuenta ajena que tanto del limite por hora va usado, en
// llamadas y en tiempo: manda el mayor. Al 60 % paran las lecturas automaticas y lo que queda es para lo que
// pregunte el dueño, que no se frena. Una medida de hace rato no cuenta: el limite es de la ultima hora.
const FRENO = 60;
let medida = null;
function medir(r) {
  try {
    const u = JSON.parse(r.headers.get('x-app-usage'));
    const pct = Math.max(...['call_count', 'total_time', 'total_cputime'].map((k) => Number(u[k]) || 0));
    medida = { pct, en: Date.now() };
  } catch { /* no todas las respuestas lo traen */ }
}
const usoDeMeta = () => (medida && Date.now() - medida.en < 300000 ? medida.pct : null);
const hayQueFrenar = () => (usoDeMeta() || 0) >= FRENO;

// El token va en la CABECERA, nunca en la URL: una URL acaba en los registros.
async function graph(ruta, params) {
  const u = new URL(`https://graph.facebook.com/${process.env.IG_GRAPH_VERSION || 'v25.0'}/${ruta}`);
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
  const r = await pedirHTTP(u, { headers: { Authorization: `Bearer ${process.env.IG_TOKEN}` }, signal: AbortSignal.timeout(9000) });
  medir(r);
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.error) throw new ErrorIG(j && j.error, r.status);
  return j;
}

// El dia es el de la Ciudad de Mexico (sin horario de verano: -06:00 todo el año).
const diaCDMX = (ms) => new Date(ms - 6 * 3600000).toISOString().slice(0, 10);
const inicio = (dia) => Date.parse(`${dia}T00:00:00-06:00`);
const esDia = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(inicio(v));

function periodo(desde, hasta, ahora) {
  const hoy = diaCDMX(ahora);
  const h = esDia(hasta) && hasta < hoy ? hasta : hoy;
  let d = esDia(desde) ? desde : diaCDMX(inicio(h) - 27 * DIA);
  if (d > h) d = h;
  const recortado = inicio(h) - inicio(d) >= MAX_DIAS * DIA;
  if (recortado) d = diaCDMX(inicio(h) - (MAX_DIAS - 1) * DIA);
  return { desde: d, hasta: h, recortado };
}

function tramos(p) {
  const fin = inicio(p.hasta) + DIA, out = [];
  for (let a = inicio(p.desde); a < fin; a += TRAMO * DIA) out.push([a / 1000, Math.min(a + TRAMO * DIA, fin) / 1000]);
  return out;
}

async function cifras(p) {
  const metric = [...Object.keys(SUMABLES), ...Object.keys(UNICAS)].join(',');
  const partes = await Promise.all(tramos(p).map(async ([since, until]) => {
    const j = await graph(`${process.env.IG_USER_ID}/insights`, { metric, period: 'day', metric_type: 'total_value', since, until });
    return Object.fromEntries((j.data || []).map((x) => [x.name, x.total_value && x.total_value.value]));
  }));
  const out = {}, notas = [];
  for (const [k, n] of Object.entries(SUMABLES)) {
    const v = partes.map((x) => x[k]).filter((x) => typeof x === 'number');
    out[n] = v.length === partes.length ? v.reduce((a, b) => a + b, 0) : null;
  }
  const ciegos = partes.filter((x) => x.views === 0 && x.reach > 0).length;
  if (ciegos) {
    if (ciegos === partes.length) out.vistas = null;
    notas.push(ciegos === partes.length
      ? 'En esas fechas Instagram todavia no contaba las vistas: NO es que fueran cero.'
      : 'En una parte de esas fechas Instagram todavia no contaba las vistas: el total de vistas esta incompleto.');
  }
  for (const [k, n] of Object.entries(UNICAS)) out[n] = partes.length === 1 && typeof partes[0][k] === 'number' ? partes[0][k] : null;
  if (partes.length > 1) notas.push('Las personas alcanzadas son unicas y no se suman: Instagram solo las da en periodos de hasta 30 dias. Si las quiere, consulta un mes.');
  return { out, notas };
}

const TIPO = (m) => (m.media_product_type === 'REELS' ? 'reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'carrusel' : m.media_type === 'VIDEO' ? 'video' : 'foto');
function publicacion(m) {
  const ins = Object.fromEntries(((m.insights && m.insights.data) || []).map((x) => [x.name, x.values && x.values[0] && x.values[0].value]));
  const o = { fecha: diaCDMX(Date.parse(m.timestamp)), tipo: TIPO(m),
    texto: String(m.caption || '').replace(/\s+/g, ' ').trim().slice(0, 90), enlace: m.permalink };
  const pon = (k, v) => { if (typeof v === 'number') o[k] = v; };
  pon('vistas', ins.views !== undefined ? ins.views : m.view_count);
  pon('personas', ins.reach); pon('me_gusta', m.like_count); pon('comentarios', m.comments_count);
  pon('guardados', ins.saved); pon('compartidos', ins.shares);
  return o;
}

const CAMPOS = 'media_type,media_product_type,caption,timestamp,permalink,like_count,comments_count';
async function publicaciones(desde) {
  const lista = []; let after = '';
  for (let i = 0; i < 4; i++) {
    const base = after ? { limit: '50', after } : { limit: '50' };
    let j;
    // Si una sola publicacion no admite estadisticas, Meta tira la pagina entera:
    // se vuelve a pedir sin ellas antes que perder la lista.
    try { j = await graph(`${process.env.IG_USER_ID}/media`, { ...base, fields: `${CAMPOS},insights.metric(views,reach,saved,shares)` }); }
    catch (e) { if (e.codigo !== 100) throw e; j = await graph(`${process.env.IG_USER_ID}/media`, { ...base, fields: CAMPOS }); }
    lista.push(...(j.data || []));
    const ult = lista[lista.length - 1];
    after = j.paging && j.paging.next && j.paging.cursors && j.paging.cursors.after;
    if (!after || !ult || Date.parse(ult.timestamp) < inicio(desde)) break;
  }
  return lista;
}

const enPeriodo = (m, p) => { const t = Date.parse(m.timestamp); return t >= inicio(p.desde) && t < inicio(p.hasta) + DIA; };
const mejores = (ms, n) => ms.map(publicacion)
  .sort((a, b) => ((b.vistas || 0) - (a.vistas || 0)) || ((b.me_gusta || 0) - (a.me_gusta || 0))).slice(0, n);
// Una publicacion FIJADA sale primero aunque sea vieja: la ultima se busca por fecha.
const ultima = (ms, ahora) => {
  if (!ms.length) return null;
  const m = ms.reduce((a, b) => (Date.parse(b.timestamp) > Date.parse(a.timestamp) ? b : a));
  const u = publicacion(m);
  return { ...u, hace_dias: Math.round((inicio(diaCDMX(ahora)) - inicio(u.fecha)) / DIA) };
};

async function propia(p, ahora) {
  const [perfil, c, ms] = await Promise.all([
    graph(process.env.IG_USER_ID, { fields: 'username,followers_count,media_count' }), cifras(p), publicaciones(p.desde)]);
  const dentro = ms.filter((m) => enPeriodo(m, p));
  const notas = [...c.notas];
  if (p.recortado) notas.push('El periodo se recorto a un año.');
  notas.push('Los seguidores son los de HOY: Instagram no da los de otra fecha.');
  return { ok: true, cuenta: '@' + perfil.username, es_tuya: true, seguidores_hoy: perfil.followers_count,
    publicaciones_en_total: perfil.media_count, desde: p.desde, hasta: p.hasta, cifras_del_periodo: c.out,
    publicaciones_en_el_periodo: dentro.length, mejores_del_periodo: mejores(dentro, 8),
    ultima_publicacion: ultima(ms, ahora), nota: notas.join(' ') };
}

async function ajena(usuario, p, ahora) {
  const j = await graph(process.env.IG_USER_ID, {
    fields: `business_discovery.username(${usuario}){username,followers_count,media_count,media.limit(50){${CAMPOS},view_count}}` });
  const b = j.business_discovery, ms = (b.media && b.media.data) || [];
  const dentro = ms.filter((m) => enPeriodo(m, p));
  const incompleta = ms.length === 50 && ms.every((m) => Date.parse(m.timestamp) >= inicio(p.desde));
  return { ok: true, cuenta: '@' + b.username, es_tuya: false, seguidores_hoy: b.followers_count,
    publicaciones_en_total: b.media_count, desde: p.desde, hasta: p.hasta,
    publicaciones_en_el_periodo: dentro.length, mejores_del_periodo: mejores(dentro, 5), ultima_publicacion: ultima(ms, ahora),
    nota: 'De una cuenta ajena solo se ve lo publico: no hay alcance, guardados ni visitas al perfil.'
      + (incompleta ? ' Solo se leyeron sus 50 publicaciones mas recientes: el conteo es un minimo.' : '') };
}

/** De «@tal», «tal» o el enlace del perfil, el usuario. El enlace de UN video no dice de quien es: null. */
function usuarioDe(texto) {
  const u = String(texto || '').trim().toLowerCase()
    .replace(/^(https?:\/\/)?((www|m)\.)?instagram\.com\//, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  return /^[a-z0-9._]{1,30}$/.test(u) && !['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'share', 'www.instagram.com', 'instagram.com'].includes(u) ? u : null;
}

/** Devuelve SIEMPRE un objeto; el fallo va en `error` con lo que hay que decir. */
async function leerRedes(entrada, ahora = Date.now()) {
  const e = entrada || {};
  if (!conectado()) return { ok: false, error: 'Instagram no esta conectado en este servidor.' };
  // El usuario entra dentro de una expresion de campos de Meta: lista blanca.
  const usuario = String(e.cuenta || '').trim() ? usuarioDe(e.cuenta) : '';
  if (usuario === null) return { ok: false, error: 'Ese usuario de Instagram no es valido. Pidele el @ exacto.' };
  const p = periodo(e.desde, e.hasta, ahora);
  try {
    return usuario && usuario !== 'crunchy.papsmx' ? await ajena(usuario, p, ahora) : await propia(p, ahora);
  } catch (err) {
    console.error('ig: lectura fallo', err.codigo || '', err.sub || '', err.message);
    if (err.sub === 2207013) return { ok: false, error: `No encuentro @${usuario}: no existe, o no es cuenta profesional y Meta no la deja leer.` };
    if (err.codigo === 190) return { ok: false, error: 'La conexion con Instagram dejo de servir: hay que generar otro token en Meta.' };
    if ([4, 17, 32, 613].includes(err.codigo)) return { ok: false, error: 'Instagram puso un limite de consultas por ahora. Que lo intente en una hora.' };
    if (/since param is not valid/.test(err.message)) return { ok: false, error: 'Instagram solo guarda estadisticas de los ultimos dos años.' };
    return { ok: false, error: 'No pude leer Instagram. Dilo asi en vez de dar un numero.' };
  }
}

// ── Para el barrido y la semana (api/ig-radar.js). Aqui el fallo SI se lanza: quien barre
// necesita distinguir «esta cuenta no se lee» de «Meta corto por hoy».
const esLimite = (e) => [4, 17, 32, 613].includes(e && e.codigo);
const noSeLee = (e) => !!e && (e.sub === 2207013 || e.codigo === 110);

async function leerCuenta(usuario) {
  if (!/^[a-z0-9._]{1,30}$/.test(usuario)) throw new Error('usuario no valido');
  const j = await graph(process.env.IG_USER_ID, {
    fields: `business_discovery.username(${usuario}){followers_count,media.limit(50){id,${CAMPOS},view_count}}` });
  const n = (v) => (typeof v === 'number' ? v : null);
  return ((j.business_discovery.media && j.business_discovery.media.data) || []).map((m) => ({
    id: m.id, tipo: TIPO(m), publicado: m.timestamp, vistas: n(m.view_count), meGusta: n(m.like_count),
    comentarios: n(m.comments_count), texto: String(m.caption || '').slice(0, 600), enlace: m.permalink }));
}

/** Las direcciones de portada y video de lo reciente de una cuenta. Caducan: se piden al momento de verlas. */
async function leerImagenes(usuario) {
  if (!/^[a-z0-9._]{1,30}$/.test(usuario)) throw new Error('usuario no valido');
  const j = await graph(process.env.IG_USER_ID, {
    fields: `business_discovery.username(${usuario}){media.limit(50){id,media_type,thumbnail_url,media_url}}` });
  return ((j.business_discovery.media && j.business_discovery.media.data) || []).map((m) => ({ id: m.id,
    portada: m.thumbnail_url || (m.media_type === 'VIDEO' ? null : m.media_url) || null,
    video: (m.media_type === 'VIDEO' && m.media_url) || null }));
}

/** Lo que le ha funcionado a la cuenta propia, sin limite de fecha: publica poco y su mejor reel es viejo. */
async function loPropio(ahora = Date.now()) {
  const ms = await publicaciones('2023-01-01');
  return { publicaciones: ms.length, mejores: mejores(ms, 8).map(({ enlace, ...x }) => x), ultima: ultima(ms, ahora) };
}

/**
 * Los comentarios de la cuenta propia, con cuantas respuestas tiene cada uno. Solo las 100 publicaciones mas recientes y
 * 50 comentarios por publicacion, que es lo que da Meta de una vez. `/ordered_comments` y no `/comments`: la
 * documentacion pide para este solo `instagram_basic`, que es el permiso que tenemos. Quien escribio no viene.
 */
async function comentariosPropios() {
  const j = await graph(`${process.env.IG_USER_ID}/media`, { fields: 'id,caption,permalink,comments_count', limit: '100' });
  const con = (j.data || []).filter((m) => m.comments_count > 0), out = [];
  for (let i = 0; i < con.length; i += 5) {
    out.push(...(await Promise.all(con.slice(i, i + 5).map(async (m) => ((await graph(`${m.id}/ordered_comments`,
      { fields: 'id,text,timestamp,replies{id}', limit: '50' })).data || []).filter((c) => c.id && c.text && c.timestamp).map((c) => ({
      id: String(c.id), idMedio: String(m.id), enlace: m.permalink || null, publicacion: String(m.caption || '').replace(/\s+/g, ' ').slice(0, 160),
      texto: String(c.text).slice(0, 1000), escrito: c.timestamp, respuestas: ((c.replies && c.replies.data) || []).length }))))).flat());
  }
  return out;
}

module.exports = { comentariosPropios, leerRedes, usuarioDe, conectado, periodo, tramos, usarFetchDePrueba, leerCuenta, leerImagenes, loPropio, esLimite, noSeLee, usoDeMeta, hayQueFrenar };
