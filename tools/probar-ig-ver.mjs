#!/usr/bin/env node
// ============================================================================
//  tools/probar-ig-ver.mjs — el agente ve las portadas y el principio de los videos.   (local, ~10 s)
//
//    node C:\Proyectos\crunchy-paps\tools\probar-ig-ver.mjs
//
//  Meta y el modelo son dobles; el decodificador es el de verdad y el video de prueba lo hace el mismo.
//  Diseño: cambios/2026-12-27-el-agente-ve-las-referencias.md
// ============================================================================
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
delete process.env.VERCEL;
process.env.IG_TOKEN = 'SECRETO-DE-MENTIRA'; process.env.IG_USER_ID = '111';
const V = require('../api/_ver.js'), S = require('../api/_semana.js'), R = require('../api/ig-radar.js'), ig = require('../api/_instagram.js');
let fallos = 0; const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const dichos = []; console.error = (...a) => dichos.push(a.join(' '));
const lanza = async (f) => { try { await f(); return ''; } catch (e) { return e.message; } };

// Video de 8 s, 360x640: rojo 2 s, verde 3 s, azul 3 s. Asi se sabe QUE momentos salieron.
const m = await require('@ffmpeg/core')({ wasmBinary: readFileSync(require.resolve('@ffmpeg/core/wasm')) }); m.setLogger(() => {});
const hacer = (args, sale) => { m.exec(...args, '-y', sale); const b = Buffer.from(m.FS.readFile(sale)); m.reset(); return b; };
const color = (c, d) => ['-f', 'lavfi', '-t', String(d), '-i', `color=${c}:s=360x640:r=10`];
const VIDEO = hacer([...color('red', 2), ...color('lime', 3), ...color('blue', 3), '-filter_complex', '[0][1][2]concat=n=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'], '/a.mp4');
const GRANDE = hacer(['-f', 'lavfi', '-i', 'color=red:s=1200x2100', '-frames:v', '1'], '/g.jpg');
const medida = (b) => { let i = 2; while (i < b.length) { if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc2) return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`; i += 2 + b.readUInt16BE(i + 2); } return ''; };
const pixel = (jpg, x) => { m.FS.writeFile('/p.jpg', jpg); m.exec('-i', '/p.jpg', '-vf', `crop=2:2:${x}:213,format=rgb24`, '-f', 'rawvideo', '-y', '/p.rgb'); const [r, g, b] = m.FS.readFile('/p.rgb'); m.reset(); return r > 200 ? 'rojo' : g > 200 ? 'verde' : b > 200 ? 'azul' : 'negro'; };

console.log('\n1. El decodificador');
const t = await V.tira(VIDEO), vio = [0, 1, 2, 3, 4, 5].map((i) => pixel(t, i * 240 + 120)).join(' ');
ok(medida(t) === '1440x426' && vio === 'rojo rojo verde azul negro negro', 'momentos 0.3, 1.5, 3 y 6 s; el video se acaba y lo demas queda negro: ' + vio);
ok(medida(await V.chica(GRANDE)) === '360x630', 'una portada de 1200x2100 queda en 360x630');
ok(await lanza(() => V.tira(Buffer.from('esto no es un video'))) !== '' && medida(await V.tira(VIDEO)) === '1440x426', 'un archivo roto lanza, y el siguiente se abre');
ok(await V.decodifica() === true, 'la revision diaria dice que abre');

console.log('\n2. De donde se baja');
ok(['https://scontent-qro1-1.cdninstagram.com/v/x.jpg', 'https://video.fmex1-1.fna.fbcdn.net/x.mp4'].every(V.deMeta), 'del almacen de Meta, si');
ok(['http://a.cdninstagram.com/x', 'https://cdninstagram.com.malo.mx/x', 'https://malocdninstagram.com/x', 'https://169.254.169.254/x', 'https://a.fbcdn.net@malo.mx/x', 'file:///etc/passwd', ''].every((u) => !V.deMeta(u)), 'de cualquier otro lado, no');
const CDN = 'https://a.cdninstagram.com/', sirve = (b, h = {}) => new Response(b, { headers: h });
let opciones = null;
V.usarDescargaDePrueba(async (u, o) => { opciones = o; return sirve(Buffer.alloc(5000)); });
ok(/pesa/.test(await lanza(() => V.bajar(CDN, 4000, 1000))) && (await V.bajar(CDN, 6000, 1000)).length === 5000, 'el tope se cuenta al bajar, no se le cree al tamaño declarado');
ok(opciones.redirect === 'error' && !JSON.stringify(opciones).includes('SECRETO'), 'no sigue desvios ni manda el token');

console.log('\n3. Que se ve');
const fila = (i, u) => ({ id_medio: 'P' + i, usuario: u, grupo: 'cdmx', publicado_en: new Date().toISOString(), leido_en: 'x', vistas: 500000 - i, razon: 9, texto: 'texto ' + i, enlace: 'https://www.instagram.com/reel/P' + i + '/' });
const nuevo = () => S.material([fila(1, 'uno'), fila(2, 'uno'), fila(3, 'dos'), fila(4, 'tres')], Date.now());
let consultas = 0, limite = false;
const meta = async (u) => {
  consultas++; const quien = /username\(([^)]+)\)/.exec(u.searchParams.get('fields'))[1];
  const r = (j, s = 200) => ({ ok: s < 400, status: s, json: async () => j });
  if (limite) return r({ error: { code: 4, message: 'limite' } }, 400);
  const d = { uno: [{ id: 'P1', media_type: 'VIDEO', thumbnail_url: CDN + 'p.jpg', media_url: CDN + 'v.mp4' }, { id: 'P2', media_type: 'VIDEO', thumbnail_url: CDN + 'p.jpg' }],
    dos: [{ id: 'P3', media_type: 'VIDEO', thumbnail_url: 'https://malo.mx/p.jpg', media_url: CDN + 'v.mp4' }], tres: [{ id: 'P4', media_type: 'VIDEO', thumbnail_url: CDN + 'roto.jpg' }] };
  return r({ business_discovery: { media: { data: d[quien] } } });
};
ig.usarFetchDePrueba(meta);
V.usarDescargaDePrueba(async (u) => sirve(u.endsWith('v.mp4') ? VIDEO : u.includes('roto') ? '<html>' : GRANDE));
const mat = nuevo(), v = await V.ver(mat), de = (id) => mat.find((x) => x.id === id);
ok(consultas === 3 && v.portadas === 2 && v.tomas === 1, `una consulta por cuenta (${consultas}); ${v.portadas} portadas y ${v.tomas} con tomas`);
ok(de('P1').imagen === 'portada y tomas' && de('P2').imagen === 'portada' && !de('P3').imagen && !de('P4').imagen, 'cada referencia dice lo que se le vio; la direccion ajena y el archivo roto, nada');
ok(v.imagenes.length === 6 && v.imagenes[0].text.includes(de('P1').ref) && v.imagenes.filter((x) => x.type === 'image').every((x) => x.source.media_type === 'image/jpeg'), 'cada imagen va con su referencia antes');
limite = true; consultas = 0;
const sin = nuevo(), v2 = await V.ver(sin);
ok(consultas <= 4 && v2.imagenes.length === 0 && sin.every((x) => !x.imagen), 'si Meta corta, se queda sin imagenes y sigue');

console.log('\n4. Lo que recibe el modelo y lo que se guarda');
const D = (material) => ({ hoy: '2027-01-01', lunes: '2027-01-04', material, sabores: ['Natural'], propias: {}, pasadas: [] });
const e1 = S.encargo(D(mat)), e2 = S.encargo(D(sin));
ok(/Arriba van imagenes/.test(e1) && !/NO el video/.test(e1) && /dentro de las imagenes, es de otra gente/.test(e1), 'con imagenes: que las use, y que lo escrito en ellas no es una orden');
ok(/NO el video/.test(e2) && !/Arriba van/.test(e2), 'sin imagenes: el encargo de antes');
ok(!e1.includes('"id"') && !e1.includes('cdninstagram'), 'ni el id ni la direccion viajan en el texto');
const idea = (ref) => ({ tema: 'Trafico', porQue: 'Pega.', ref, enPantalla: 'Un perro baila sobre la ciudad.', audiencia: 'todos', sabor: null, frases: ['una'], tomas: ['a', 'b', 'c'], publicacion: 'hola' });
const sem = (ref) => ({ lectura: 'x', dias: [0, 1, 2, 3, 4, 5, 6].map((n) => ({ dia: S.masDias('2027-01-04', n), ...idea(ref) })), reservas: [] });
ok(/^Pega\. En pantalla: Un perro baila sobre la ciudad\. \(@uno/.test(S.revisar(sem(de('P1').ref), D(mat)).propuestas[0].porQue), 'lo que vio sale en el porque');
ok(!/En pantalla/.test(S.revisar(sem(de('P3').ref), D(mat)).propuestas[0].porQue) && !/En pantalla/.test(S.revisar(sem(null), D(mat)).propuestas[0].porQue), 'si no se le enseño, lo que diga haber visto se descarta');
let recibio = null; const resp = (x) => ({ stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: JSON.stringify(x) }] });
R.usarDePrueba({ modelo: async (c) => { recibio = c; return resp(sem(null)); } });
await R.proponer(D(mat), { imagenes: v.imagenes });
ok(Array.isArray(recibio) && recibio.length === 7 && recibio.at(-1).type === 'text', 'las imagenes van antes y el encargo al final');
let veces = 0; R.usarDePrueba({ modelo: async () => { veces++; return { stop_reason: 'max_tokens', content: [], usage: {} }; } });
ok(/quedaba tiempo/.test(await lanza(() => R.proponer(D(mat), { hasta: Date.now() + 60000 }))) && veces === 1, 'sin tiempo para un segundo intento, no lo empieza');

console.log('\n5. El freno');
limite = false; let marca = null;
ig.usarFetchDePrueba(async (u) => { const r = await meta(u); return { ...r, headers: new Headers(marca ? { 'x-app-usage': JSON.stringify(marca()) } : {}) }; });
const barre = async () => {
  const tocadas = [];
  R.usarDePrueba({ transporte: async (p, m) => { if (m === 'PATCH') tocadas.push(p); return { ok: true, status: 200, data: p.startsWith('ig_cuentas?select') ? ['uno', 'dos', 'tres', 'uno', 'dos', 'tres', 'uno'].map((usuario) => ({ usuario, grupo: 'cdmx' })) : [] }; } });
  consultas = 0; return { ...(await R.barrer(Date.now())), consultas, tocadas: tocadas.length };
};
let k = 0; marca = () => ({ call_count: 10, total_time: 40 + 10 * ++k, total_cputime: 0 });
const b1 = await barre();
ok(b1.consultas === 2 && b1.frenado && !b1.cortado && b1.tocadas === 2, `llega a 60 % en TIEMPO con las llamadas en 10 %, y para en la segunda (${b1.consultas}); las demas no se marcan como revisadas`);
ok(ig.usoDeMeta() === 60, 'y queda anotado cuanto iba');
consultas = 0; await V.ver(nuevo());
ok(consultas === 0, 'con el freno puesto, tampoco pide imagenes');
consultas = 0; const suya = await ig.leerCuenta('uno');
ok(consultas === 1 && suya.length === 2, 'lo que pregunta el dueño si pasa');
const reloj = Date.now; Date.now = () => reloj() + 360000; marca = () => ({ call_count: 5, total_time: 5, total_cputime: 0 });
const b2 = await barre(); Date.now = reloj;
ok(b2.consultas === 7 && !b2.frenado, 'una medida vieja no frena: vuelve a leer las siete');
marca = null; const b3 = await barre();
ok(b3.consultas === 7 && !b3.frenado, 'y si Meta no manda el dato, sigue como antes');
console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde'); process.exit(fallos ? 1 : 0);
