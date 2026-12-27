// tools/probar-ig-token.mjs — ¿el token de Instagram sirve, y que deja leer?
//
// Lee .env.instagram (ignorado por git), hace llamadas de SOLO LECTURA a Meta y
// dice que contesto cada una. NUNCA imprime el token: tampoco en los errores.
//
// Uso:  node tools/probar-ig-token.mjs [cuenta-ajena]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ruta = fileURLToPath(new URL('../.env.instagram', import.meta.url));
let crudo;
try {
  crudo = readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '');
} catch {
  console.error('No encuentro .env.instagram');
  process.exit(1);
}
const env = Object.fromEntries(
  crudo.split(/\r?\n/).map((l) => l.match(/^\s*(IG_\w+)\s*=\s*(.*?)\s*$/)).filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, '')]));
const { IG_TOKEN, IG_USER_ID } = env;
if (!IG_TOKEN) {
  console.error('IG_TOKEN esta vacio: falta pegarlo en .env.instagram y guardar.');
  process.exit(1);
}
const V = process.env.IG_GRAPH_VERSION || 'v25.0';
const limpio = (t) => String(t).split(IG_TOKEN).join('[token]');

async function pedir(camino, params = {}) {
  const u = new URL(`https://graph.facebook.com/${V}/${camino}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  try {
    // El token va en la cabecera y no en la direccion: una URL acaba en registros.
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + IG_TOKEN }, signal: AbortSignal.timeout(15000) });
    const j = await r.json();
    return j.error ? { error: limpio(`(${j.error.code}) ${j.error.message}`) } : { datos: j };
  } catch (e) {
    return { error: limpio(e.message) };
  }
}

const ajena = process.argv[2] || 'papassabritas';
const pruebas = [
  ['Permisos del token', 'me/permissions', {},
    (d) => d.data.filter((p) => p.status === 'granted').map((p) => p.permission).join(', ')],
  ['Tu cuenta', IG_USER_ID, { fields: 'username,followers_count,media_count' },
    (d) => `@${d.username} · ${d.followers_count} seguidores · ${d.media_count} publicaciones`],
  ['Tus publicaciones', `${IG_USER_ID}/media`, { fields: 'media_type,timestamp,like_count,comments_count', limit: '3' },
    (d) => `${d.data.length} leidas; la ultima, ${d.data[0]?.timestamp ?? 'ninguna'}`],
  ['Tus estadisticas de ayer', `${IG_USER_ID}/insights`, { metric: 'views,reach', period: 'day', metric_type: 'total_value' },
    (d) => d.data.map((m) => `${m.name}: ${m.total_value?.value}`).join(' · ') || 'sin datos'],
  [`Cuenta ajena @${ajena} (para el radar)`, IG_USER_ID,
    { fields: `business_discovery.username(${ajena}){followers_count,media_count,media.limit(1){timestamp,like_count,view_count}}` },
    (d) => `${d.business_discovery.followers_count} seguidores`],
];
const res = await Promise.all(pruebas.map(([, c, p]) => pedir(c, p)));
let bien = 0;
pruebas.forEach(([nombre, , , leer], i) => {
  const r = res[i];
  let texto;
  if (r.error) texto = 'NO   ' + r.error;
  else { bien++; texto = 'SI   ' + leer(r.datos); }
  console.log(`${nombre}\n  ${texto}`);
});
console.log(`\n${bien} de ${pruebas.length} lecturas funcionan.`);
// exitCode y no exit(): en Windows, salir con conexiones cerrandose revienta node.
process.exitCode = bien === pruebas.length ? 0 : 1;
