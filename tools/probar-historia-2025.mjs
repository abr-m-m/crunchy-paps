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
const IDS = '990001,990002,990003,990004,990005,990006,990007', TELS = "'5588000001','5588000002','5588000003','5588000004','5588000005','5588000006','5588000007'";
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
  console.log('\nLa historia'); ok(t.n == 1535 && t.u == 1535, `1,535 ordenes (1,538 menos los 3 inventarios, 2 ene 2027), ninguna duplicada por los cruces (${t.n})`);
  ok(t.a25 == 88404 && t.a26 == 47050, `cuadra con el Excel: 2025 $${t.a25} · 2026 $${t.a26}`);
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
  ok(!!x && x.candidatos.length === 1 && x.candidatos[0].faltan === true, 'el dueño ve la pareja, y que le faltan datos'); ok(p.pendientes.find((q) => q.idApp === 990005)?.candidatos.length === 0, 'quien no se parece a nadie sale sin candidatos');
  ok(!JSON.stringify(p).includes('5588000004'), 'solo la terminacion del telefono'); const cid = x?.candidatos[0].id;
  const d = (tk, o) => rpc('rpc/cotejar_cliente_2025', { p_data: { token: tk, idApp: 990004, idCliente: cid, ...o } });
  ok((await pend(TC)).ok === false && (await pend('nada')).ok === false && (await d(TC, { esElMismo: true })).j.ok === false, 'ni una vendedora ni un extraño');
  await d(TA, { esElMismo: false }); ok((await pend(TA)).pendientes.find((q) => q.idApp === 990004)?.candidatos.length === 0, '«No es» no se vuelve a preguntar');
  ok((await d(TA, { esElMismo: true })).j.ok === true && (await d(TA, { esElMismo: true })).j.ok === false, '«Si es» enlaza, y una sola vez');
  console.log('\nSin mezclar, y «tengo su numero»');
  await sql(`insert into historico.app_clientes (id,nombre,tipo) values (990006,'Zutano Numerado','Consumidor'), (990007,'Changarro Numerado','Tienda Tradicional') on conflict do nothing; select 1 x`);
  const p2 = (await pend(TA)).pendientes, uno = (i) => p2.find((q) => q.idApp === i);
  ok(uno(990006)?.esNegocio === false && uno(990007)?.esNegocio === true, 'cada uno dice si era consumidor o negocio');
  ok(uno(990005)?.candidatos.length === 0, 'y salen todos los que no tienen telefono, aunque no se parezcan a nadie');
  const c25 = async (tk, idApp, telefono, tipo, confirmar) => (await rpc('rpc/completar_cliente_2025', { p_data: { token: tk, idApp, telefono, tipo, confirmar } })).j;
  ok((await c25(TC, 990006, '5588000006', 'consumidor')).ok === false, 'solo el dueño');
  ok((await c25(TA, 990006, '123', 'consumidor')).ok === false && (await c25(TA, 990006, '5588000006', 'x')).ok === false
    && /equipo/.test((await c25(TA, 990006, '5500000003', 'consumidor')).error), 'rechaza numeros malos, tipos raros y numeros del equipo');
  const a1 = await c25(TA, 990006, '55 8800 0006', 'consumidor'), a2 = await c25(TA, 990007, '5588000007', 'tienda');
  ok(a1.ok && a1.nuevo && !a1.porAprobar && a2.ok && a2.porAprobar, 'el consumidor queda listo; la tienda, por aprobar');
  const ya = await c25(TA, 990005, '5588000001', 'consumidor');
  ok(ya.error === 'ya_existe' && ya.nombre === 'Completa Zutanez', 'si el numero ya es de alguien, primero dice de quien');
  ok((await c25(TA, 990005, '5588000001', 'consumidor', true)).ok, 'y con tu confirmacion lo enlaza');
  const [m] = await sql(`select direccion d, nombre n from public.clientes where telefono='5588000001'`);
  ok(m.d === 'Calle Buena 1' && m.n === 'Completa Zutanez', 'sin cambiarle la ficha');

  console.log('\nEn los informes');
  const dash = async (desde, hasta, x) => (await rpc('rpc/dashboard_resumen', { p_data: { token: TA, desde, hasta, ...x } })).j.data;
  const REAL = `coalesce(tipo_interno,'')='' and estatus_pedido<>'Cancelado'`;
  const [y25, jun, nat, res, abr, [real]] = await Promise.all([
    dash('2025-01-01', '2025-12-31'), dash('2026-05-07', '2026-12-31'), dash('2025-01-01', '2025-12-31', { sabor: 'Naturales' }),
    rpc('rpc/resultados_tendencia', { p_data: { token: TA, meses: 36 } }), rpc('rpc/resultados_tendencia', { p_data: { token: TA, mes: '2025-04' } }),
    sql(`select (select coalesce(sum(coalesce(subtotal,0)-coalesce(descuento,0)),0) from ordenes where ${REAL} and (fecha_orden at time zone 'America/Mexico_City')::date between '2026-05-07' and '2026-12-31') j,
      (select coalesce(sum(total),0) from ordenes where ${REAL} and estatus_pago<>'Pagado') c,
      (select round(sum(venta),2) from bi.h_app_ventas where fecha between '2025-04-01' and '2025-04-30') a,
      (select round(sum(total),2) from historico.app_lineas l join historico.app_ordenes o on o.id=l.id_orden
        where o.fecha between '2025-01-01' and '2025-12-31' and lower(regexp_replace(l.sabor,'^abts ','','i'))='natural') n`)]);
  ok(Math.round(y25.historia.neto) === 88404 && y25.historia.pedidos === 1282 && Number(y25.depositos.neto) === 6127 && Math.round(y25.mtd_actual) === 94531,
    `2025 completo: $88,404 de la app anterior y $6,127 de depositos sin pedido = $${Math.round(y25.mtd_actual)}`);
  const aparte = Number(jun.cuaderno.neto) + Number(jun.depositos.neto);
  ok(aparte > 0 && Math.abs(Number(jun.mtd_actual) - aparte - Number(real.j)) < 0.01 && Number(real.j) > 0 && jun.historia.pedidos === 0,
    `de mayo a diciembre de 2026: lo de esta app no cambio ($${real.j}) y se le suma lo del cuaderno ($${aparte})`);
  const [cua] = await sql(`select (select sum(total) from historico.cuaderno_lineas l join historico.cuaderno_ventas v on v.id=l.id_venta where v.fuente='cuaderno')::float c,
    (select sum(total) from historico.cuaderno_lineas l join historico.cuaderno_ventas v on v.id=l.id_venta where v.fuente='deposito')::float d,
    (select count(*) from (select id from bi.ordenes_con_historia group by id having count(*)>1) x)::int rep,
    (select count(*) from bi.detalle_con_historia d where d.fuente in ('cuaderno','deposito') and not exists (select 1 from bi.ordenes_con_historia o where o.id=d.id_orden))::int sueltas,
    has_table_privilege('anon','historico.cuaderno_ventas','select') or has_table_privilege('authenticated','historico.cuaderno_lineas','select') ab`);
  ok(cua.c === 19232 && cua.d === 7767 && Number(res.j.cuaderno) === cua.c && Number(res.j.depositos) === cua.d, `la tendencia dice cuanto viene de cada uno: $${res.j.cuaderno} y $${res.j.depositos}`);
  ok(cua.rep === 0 && cua.sueltas === 0, 'ningun pedido repetido entre las fuentes y ninguna linea suelta del cuaderno');
  ok(!cua.ab, 'la llave publica no lee el cuaderno');
  ok(y25.top_sabores.every((q) => q.sabor !== 'Sin desglose' && q.pzas > 0), 'un deposito no sale como sabor mas vendido');
  ok(Number(y25.por_cobrar_monto) === Number(real.c), 'por cobrar sigue siendo solo lo de hoy');
  ok(Number(nat.mtd_actual) === Number(real.n) && !y25.top_sabores.some((q) => /^abts|^natural$/i.test(q.sabor)), `«Natural» y «Abts Natural» son Naturales: $${nat.mtd_actual}`);
  const S = res.j.serie, M = res.j.margen || [], ab = S.find((q) => q.mes === '2025-04');
  ok(S[0].mes === '2025-01' && Number(ab.neto) === Number(real.a), `la grafica arranca en ene 2025 y abril cuadra: $${real.a}`);
  ok(!M.some((q) => q.mes < '2026-05'), 'los meses sin costo NO aparecen con margen');
  ok(abr.j.grano === 'day' && abr.j.serie.length === 30 && ab.kg > 0, `un mes de 2025 se abre por dia, y trae kilos (${ab.kg})`);
  ok((await rpc('app_clientes?select=*', null, 'historico')).s >= 400, 'la llave publica no alcanza el esquema historico');
} finally { await limpiar(); }
console.log(fallos ? `\n${fallos} FALLAN` : '\nTodo en verde'); process.exit(fallos ? 1 : 0);
