#!/usr/bin/env node
// tools/probar-historia-2025.mjs — la app de 2025 y las tres reglas de clientes. STAGING.
// Diseño: cambios/2026-12-26-historia-app-2025.md. Necesita la carga ya hecha
// (historico/pedidos-2025/cargar.py staging). Crea sus clientes y los borra.
import { writeFileSync, mkdtempSync } from 'node:fs';
import { exec, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const REF = 'dkwatbsaidlfjqjnfyrk', dir = mkdtempSync(join(tmpdir(), 'h25-')); let nq = 0;
const sql = async (q) => { const f = join(dir, `q${nq++}.sql`); writeFileSync(f, q);
  const { stdout } = await promisify(exec)(`supabase db query --linked --project-ref ${REF} -o json --file "${f}"`);
  return JSON.parse(stdout.slice(stdout.indexOf('{'))).rows || []; };
const kout = execFileSync('supabase', ['projects', 'api-keys', '--project-ref', REF, '--reveal', '--output-format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const kj = JSON.parse(kout.slice(kout.search(/[[{]/))), ks = Array.isArray(kj) ? kj : (kj.keys || kj.data || []);
const PUB = ks.find((k) => String(k.api_key || '').startsWith('sb_publishable_')).api_key;
const rpc = async (n, b, perfil) => { const r = await fetch(`https://${REF}.supabase.co/rest/v1/${n}`, { method: b ? 'POST' : 'GET', headers: { apikey: PUB, authorization: `Bearer ${PUB}`, 'content-type': 'application/json', ...(perfil ? { 'accept-profile': perfil } : {}) }, body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json().catch(() => null) }; };
let fallos = 0; const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };
const IDS = '990001,990002,990003,990004,990005', TELS = "'5588000001','5588000002','5588000003','5588000004','5588000005'";
const limpiar = () => sql(`delete from historico.app_clientes where id in (${IDS}); delete from public.clientes where telefono in (${TELS}); select 1 x`);
await limpiar();
try {
  await sql(`insert into public.clientes (telefono,nombre,tipo,tipo_id,direccion,cp,colonia) values
      ('5588000001','Completa Zutanez','Consumidor',1,'Calle Buena 1','03400','Alamos'), ('5588000004','Filomena Quetzalli Perez','Consumidor',1,null,null,null);
    insert into historico.app_clientes (id,nombre,tipo,telefono,direccion,cp,vendedor,fecha_alta) values
      (990001,'OTRO NOMBRE','Consumidor','5588000001','Direccion Vieja','99999','Nadie','2025-03-01'),
      (990002,'Regla Dos','Consumidor','55 8800 0002',null,null,'Nadie','2025-03-02'),
      (990003,'Tiendita Tres','Tienda Tradicional','5588000003','Av 3',null,'Nadie','2025-03-03'),
      (990004,'Filomena Quetzalli','Consumidor',null,null,null,'Nadie','2025-03-04'), (990005,'Xochipilli Inexistente','Consumidor',null,null,null,null,null); select 1 x`);
  const [[v], [t], ana, carla] = await Promise.all([ sql('select historico.vincular_clientes_2025() r'),
    sql(`select round(sum(venta) filter (where anio=2025)) a25, round(sum(venta) filter (where anio=2026)) a26, count(*) n,
      bool_and(vendedor_excel ilike '%local%' and anio=2026) filter (where origen_cliente<>'excel') solo26,
      count(*) filter (where origen_cliente='sin identificar' and cliente is not null) inventados, count(distinct id) u from bi.h_app_ventas`),
    rpc('rpc/validar_vendedor_pin', { p_data: { telefono: '5500000001', pin: '1234' } }), rpc('rpc/validar_vendedor_pin', { p_data: { telefono: '5500000003', pin: '1234' } }) ]);
  console.log('\nLa historia'); ok(t.n == 1538 && t.u == 1538, `1,538 ordenes, ninguna duplicada por los cruces (${t.n})`);
  ok(t.a25 == 88404 && t.a26 == 50033, `cuadra con el Excel: 2025 $${t.a25} · 2026 $${t.a26}`);
  ok(t.solo26 === true, 'vendedor y cliente solo se invierten en 2026 y en lo capturado como Local'); ok(t.inventados == 0, 'lo no identificado queda vacio, no se inventa');
  const f = Object.fromEntries((await sql(`select a.id, a.vinculo, c.nombre, c.direccion, c.cp, c.aprobado_b2b ap, c.tipo_id, c.telefono, c.fecha_creacion::date::text alta, c.acepta_promos p from historico.app_clientes a left join public.clientes c on c.id=a.id_cliente where a.id in (${IDS})`)).map((x) => [x.id, x]));
  console.log('\nRegla 1: mantener'); ok(f[990001].vinculo === 'telefono' && f[990001].nombre === 'Completa Zutanez' && f[990001].direccion === 'Calle Buena 1' && f[990001].cp === '03400', 'se enlaza y su ficha NO cambia');
  console.log('\nRegla 2: registrar'); ok(f[990002].vinculo === 'alta' && f[990002].telefono === '5588000002' && f[990002].alta === '2025-03-02', 'nace con su telefono y su fecha de 2025');
  ok(f[990002].p === false, 'sin permiso para promociones'); ok(f[990003].ap === false && f[990003].tipo_id == 3, 'una tienda nace SIN aprobar');
  const [r2] = await sql('select historico.vincular_clientes_2025() r'); ok(r2.r.registrados === 0 && r2.r.mantenidos === 0, 'correrla otra vez no hace nada');
  console.log('\nRegla 3: cotejar'); ok(f[990004].vinculo === null, 'sin telefono no se enlaza solo, aunque el nombre coincida');
  const TA = ana.j.token, TC = carla.j.token, pend = async (tk) => (await rpc('rpc/clientes_2025_por_cotejar', { p_data: { token: tk } })).j;
  const p = await pend(TA); if (!p.ok) console.log('   respondio:', JSON.stringify(p).slice(0, 400));
  const x = p.pendientes?.find((q) => q.idApp === 990004);
  ok(!!x && x.candidatos.length === 1 && x.candidatos[0].faltan === true, 'el dueño ve la pareja, y que le faltan datos'); ok(!p.pendientes.some((q) => q.idApp === 990005), 'quien no se parece a nadie no sale');
  ok(!JSON.stringify(p).includes('5588000004'), 'solo la terminacion del telefono'); const cid = x?.candidatos[0].id;
  const d = (tk, o) => rpc('rpc/cotejar_cliente_2025', { p_data: { token: tk, idApp: 990004, idCliente: cid, ...o } });
  ok((await pend(TC)).ok === false && (await pend('nada')).ok === false && (await d(TC, { esElMismo: true })).j.ok === false, 'ni una vendedora ni un extraño');
  await d(TA, { esElMismo: false }); ok(!(await pend(TA)).pendientes.some((q) => q.idApp === 990004), '«No es» no se vuelve a preguntar');
  ok((await d(TA, { esElMismo: true })).j.ok === true && (await d(TA, { esElMismo: true })).j.ok === false, '«Si es» enlaza, y una sola vez');
  ok((await rpc('app_clientes?select=*', null, 'historico')).s >= 400, 'la llave publica no alcanza el esquema historico');
} finally { await limpiar(); }
console.log(fallos ? `\n${fallos} FALLAN` : '\nTodo en verde'); process.exit(fallos ? 1 : 0);
