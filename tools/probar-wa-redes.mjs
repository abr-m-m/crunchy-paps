#!/usr/bin/env node
// ============================================================================
//  tools/probar-wa-redes.mjs — el agente del dueño lee Instagram.  SOLO LEE.
//
//    node C:\Proyectos\crunchy-paps\tools\probar-wa-redes.mjs           simulada
//    node C:\Proyectos\crunchy-paps\tools\probar-wa-redes.mjs --real    + la cuenta de verdad
//
//  La parte --real lee `.env.instagram` y NUNCA imprime el token.
//  Diseño: cambios/2026-12-26-instagram-en-el-agente.md
// ============================================================================
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
delete process.env.IG_TOKEN; delete process.env.IG_USER_ID;
const wa = require('../api/whatsapp.js');
const ig = require('../api/_instagram.js');
let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const DUENO = { esDueno: true, nivel: 'consumidor', nombre: 'Prueba', telefono: '5215500000000' };
const TIENDA = { esCliente: true, nivel: 'tienda', nombre: 'Tienda' };
const tiene = (id) => wa.herramientasPara(id).some((h) => h.name === 'redes');

console.log('\n1. Quien la tiene');
ok(!tiene(DUENO), 'sin llaves, ni el dueño: se puede desplegar antes de ponerlas');
ok(/De redes sociales NO hay datos/.test(wa.sistema(DUENO)), 'y el prompt dice que no hay datos');
process.env.IG_TOKEN = 'SECRETO-DE-MENTIRA'; process.env.IG_USER_ID = '111';
ok(tiene(DUENO), 'con llaves, el dueño si');
ok(!/redes sociales NO hay datos/i.test(wa.sistema(DUENO)) && /- redes: Instagram/.test(wa.sistema(DUENO)), 'y el prompt ya no lo niega');
ok(!tiene(TIENDA) && !/- redes:/.test(wa.sistema(TIENDA)), 'a una tienda no le llega ni se le menciona');

const pedidas = [];
const D = 86400;
let modo = {};
ig.usarFetchDePrueba(async (u, o) => {
  pedidas.push({ url: String(u), o });
  const q = u.searchParams, r = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
  if (modo.error) return r({ error: modo.error }, 400);
  if (u.pathname.endsWith('/insights')) {
    if (q.get('until') - q.get('since') > 30 * D) return r({ error: { code: 100, message: 'more than 30 days' } }, 400);
    const v = { views: 10, reach: 7, total_interactions: 3, accounts_engaged: 2, profile_views: 1, website_clicks: 0, likes: 2, comments: 1, saves: 0, shares: 0, ...modo.cifras };
    return r({ data: q.get('metric').split(',').map((n) => ({ name: n, total_value: { value: v[n] } })) });
  }
  if (u.pathname.endsWith('/media')) {
    if (modo.sinInsights && /insights/.test(q.get('fields'))) return r({ error: { code: 100, message: 'x' } }, 400);
    const m = (d, x) => ({ media_type: 'IMAGE', media_product_type: 'FEED', caption: 'a', timestamp: d, permalink: 'p', like_count: 1, comments_count: 0, ...x });
    // La primera es VIEJA y esta fijada. La segunda cae el 10 jul a las 23:30 de CDMX, que en UTC ya es 11.
    return r({ data: [m('2026-01-01T12:00:00+0000', { caption: 'fijada' }), m('2026-07-11T05:30:00+0000', { caption: 'noche' }), m('2026-07-05T12:00:00+0000')] });
  }
  if (/business_discovery/.test(q.get('fields'))) return r({ business_discovery: { username: 'otra', followers_count: 9, media_count: 1, media: { data: [] } } });
  return r({ username: 'crunchy.papsmx', followers_count: 278, media_count: 49 });
});
const AHORA = Date.parse('2026-07-13T03:00:00Z'); // 12 jul, 21:00 en CDMX
const pide = (x, a = AHORA) => ig.leerRedes({ cuenta: '', desde: '', hasta: '', ...x }, a);

console.log('\n2. Los dias son de la Ciudad de Mexico');
ok(wa.hoyEnMexico(new Date('2026-07-13T03:00:00Z')) === 'domingo 2026-07-12', 'el prompt sabe que dia es: ' + wa.hoyEnMexico(new Date('2026-07-13T03:00:00Z')));
ok(wa.sistema(DUENO).includes('Hoy es ' + wa.hoyEnMexico()), 'y se lo dice al agente del dueño');
const p = ig.periodo('', '', AHORA);
ok(p.hasta === '2026-07-12' && p.desde === '2026-06-15', `a las 21:00 del 12 de julio, hoy es ${p.hasta} y empieza ${p.desde}`);
const d10 = await pide({ desde: '2026-07-10', hasta: '2026-07-10' });
ok(d10.publicaciones_en_el_periodo === 1 && d10.mejores_del_periodo[0].fecha === '2026-07-10', 'una publicacion de las 23:30 cuenta en SU dia');
ok(d10.ultima_publicacion.texto === 'noche' && d10.ultima_publicacion.hace_dias === 2, 'la ultima se busca por fecha, no por la fijada');

console.log('\n3. Lo que no se puede sumar');
const mes = await pide({ desde: '2026-06-13', hasta: '2026-07-12' }), dos = await pide({ desde: '2026-05-01', hasta: '2026-07-12' });
ok(mes.cifras_del_periodo.personas_alcanzadas === 7 && mes.cifras_del_periodo.vistas === 10, '30 dias: una consulta, con alcance');
ok(dos.cifras_del_periodo.vistas === 30 && dos.cifras_del_periodo.personas_alcanzadas === null && /no se suman/.test(dos.nota), '73 dias: tres tramos, vistas sumadas y alcance en null con aviso');
modo = { cifras: { views: 0 } };
ok((await pide({})).cifras_del_periodo.vistas === null, 'vistas 0 con alcance > 0: no se sabe, no es cero');
modo = { cifras: { views: 0, reach: 0 } };
ok((await pide({})).cifras_del_periodo.vistas === 0, 'y un cero de verdad sigue siendo cero');
modo = {};
ok((await pide({ desde: '2020-01-01', hasta: '2026-07-12' })).nota.includes('recorto'), 'un periodo enorme se recorta y se dice');

console.log('\n4. Los fallos se dicen, no se rellenan');
modo = { sinInsights: true }; ok((await pide({})).publicaciones_en_el_periodo === 2, 'si una publicacion no admite estadisticas, la lista no se pierde');
for (const [e, re, m] of [[{ code: 190, message: 'x' }, /otro token/, 'token muerto'], [{ code: 4, message: 'x' }, /limite/, 'limite de Meta'],
  [{ code: 110, error_subcode: 2207013, message: 'x' }, /No encuentro @otra/, 'cuenta que no existe']]) {
  modo = { error: e }; const r = await pide({ cuenta: 'otra' }); ok(r.ok === false && re.test(r.error), `${m}: ${r.error}`);
}
modo = {};
const n = pedidas.length;
ok((await pide({ cuenta: 'x){id}' })).ok === false && pedidas.length === n, 'un usuario con parentesis no llega a Meta');
ok((await pide({ cuenta: 'https://www.instagram.com/Otra/?hl=es' })).cuenta === '@otra', 'un enlace pegado si se entiende');
ok(/dueño/.test(await wa.correrHerramienta('redes', { cuenta: '', desde: '', hasta: '' }, TIENDA)) && pedidas.length === n + 1, 'forzada por una tienda, se niega sin llamar a Meta');
ok(pedidas.every((x) => !x.url.includes('SECRETO') && !x.o.method), 'el token no va en ninguna URL y todo es GET');

if (process.argv.includes('--real')) {
  console.log('\n5. La cuenta de verdad');
  ig.usarFetchDePrueba(null);
  const t = readFileSync(new URL('../.env.instagram', import.meta.url), 'utf8');
  for (const k of ['IG_TOKEN', 'IG_USER_ID']) process.env[k] = (t.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1].trim();
  const leer = async (x) => { const s = await wa.correrHerramienta('redes', { cuenta: '', desde: '', hasta: '', ...x }, DUENO); try { return JSON.parse(s); } catch { return { error: s }; } };
  const [hoy, jul, ene, aj, no] = await Promise.all([leer({}), leer({ desde: '2026-07-01', hasta: '2026-07-30' }), leer({ desde: '2026-01-01', hasta: '2026-12-26' }), leer({ cuenta: 'papassabritas' }), leer({ cuenta: 'cuenta_que_no_existe_zz9' })]);
  ok(hoy.seguidores_hoy > 0 && hoy.ultima_publicacion, `hoy: ${JSON.stringify(hoy)}`);
  // UNA y no dos: la que Meta fecha el 1 jul 05:45 UTC salio el 30 de junio a las 23:45 de aqui.
  ok(jul.cifras_del_periodo?.personas_alcanzadas > 0 && jul.publicaciones_en_el_periodo === 1, `julio: ${JSON.stringify(jul.cifras_del_periodo)}`);
  ok(ene.cifras_del_periodo?.vistas > jul.cifras_del_periodo?.vistas, `2026: ${JSON.stringify(ene.cifras_del_periodo)} · ${ene.publicaciones_en_el_periodo} publicaciones`);
  ok(aj.seguidores_hoy > 1000 && aj.es_tuya === false, `ajena: ${aj.cuenta} ${aj.seguidores_hoy}`);
  ok(/No encuentro/.test(no.error), no.error);
}
console.log(fallos ? `\n${fallos} FALLAN` : '\nTodo en verde');
process.exitCode = fallos ? 1 : 0;
