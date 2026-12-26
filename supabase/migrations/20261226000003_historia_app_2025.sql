-- 20261226000003_historia_app_2025.sql
-- La app que se mando a hacer en 2025: 1,538 ordenes, de ene 2025 a may 2026.
-- Diseno: cambios/2026-12-26-historia-app-2025.md
--
-- ESTA MIGRACION NO TRAE DATOS: el repo es publico (misma regla que
-- 20261025000000). La carga la hace historico/pedidos-2025/cargar.py.
-- Las tablas guardan lo que el Excel DICE; lo inferido vive en las vistas.

create table if not exists historico.app_clientes (
  id int primary key, nombre text not null, tipo text, telefono text, correo text,
  direccion text, cp text, municipio text, fecha_alta date, vendedor text,
  es_equipo boolean not null default false,          -- Abraham, Diana, Mayra: vendian, no compraban
  id_cliente bigint references public.clientes(id) on delete set null,
  vinculo text check (vinculo in ('telefono','alta','cotejado')),
  vinculado_en timestamptz, vinculado_por bigint references public.vendedores(id)
);
create index if not exists app_clientes_vinculo_idx on historico.app_clientes (id_cliente);

create table if not exists historico.app_ordenes (
  id int primary key, vendedor text, id_app_cliente int, cliente text, fecha date not null,
  fecha_entrega date, tipo_pago text, comentario text, estatus_pedido text, total_excel numeric(12,2)
);
create index if not exists app_ordenes_fecha_idx on historico.app_ordenes (fecha);
create index if not exists app_ordenes_cliente_idx on historico.app_ordenes (id_app_cliente);

create table if not exists historico.app_lineas (
  id text primary key, id_orden int not null references historico.app_ordenes(id) on delete cascade,
  producto text, sabor text, presentacion text, tipo_venta text,
  cantidad numeric, precio numeric(12,2), total numeric(12,2)
);
create index if not exists app_lineas_orden_idx on historico.app_lineas (id_orden);

create table if not exists historico.app_pagos (
  id text primary key, id_orden int not null references historico.app_ordenes(id) on delete cascade,
  fecha date, tipo_pago text, importe numeric(12,2)
);
create table if not exists historico.app_egresos (
  id int primary key, fecha date, concepto text, observacion text, importe numeric(12,2), cantidad numeric
);
-- Las parejas que Abraham dijo que NO son la misma persona, para no volver a preguntar.
create table if not exists historico.app_no_son (
  id_app int not null references historico.app_clientes(id) on delete cascade,
  id_cliente bigint not null references public.clientes(id) on delete cascade,
  por bigint, en timestamptz not null default now(), primary key (id_app, id_cliente)
);

do $$ declare t text; begin
  foreach t in array array['app_clientes','app_ordenes','app_lineas','app_pagos','app_egresos','app_no_son'] loop
    execute format('alter table historico.%I enable row level security', t);
    execute format('revoke all on historico.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on historico.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- La orden, con el vendedor y el cliente YA interpretados (Abraham, 26 dic 2026).
--   2025: columna C = vendedor, columna E = cliente. Tal cual.
--   2026: casi todo se capturo como «Crunchy paps Local», y quien vendio quedo en
--         la columna del CLIENTE. Si es alguien del equipo, pasa a vendedor; el
--         cliente final sale del cuaderno SOLO si ese dia ese vendedor tuvo UNO,
--         o del comentario. Si no, null: no se adivina.
-- ---------------------------------------------------------------------------
create or replace view bi.h_app_ventas as
with cuaderno as (
  select fecha, split_part(lower(btrim(vendedor)), ' ', 1) vend, min(btrim(cliente)) cliente
    from bi.h_pedidos where cliente is not null and vendedor is not null
   group by 1, 2 having count(distinct lower(btrim(cliente))) = 1
), base as (
  select o.*, c.es_equipo, c.id_cliente,
         (coalesce(c.es_equipo, false) and o.vendedor ilike '%local%' and o.fecha >= date '2026-01-01') as volteado
    from historico.app_ordenes o left join historico.app_clientes c on c.id = o.id_app_cliente
)
select b.id, b.fecha, extract(year from b.fecha)::int anio,
  case when b.volteado then split_part(btrim(b.cliente), ' ', 1) else b.vendedor end as vendedor,
  case when b.volteado then coalesce(nullif(btrim(b.comentario), ''), q.cliente) else btrim(b.cliente) end as cliente,
  case when not b.volteado then 'excel' when nullif(btrim(b.comentario), '') is not null then 'comentario'
       when q.cliente is not null then 'cuaderno' else 'sin identificar' end as origen_cliente,
  case when not b.volteado then b.id_app_cliente end as id_app_cliente,
  case when not b.volteado then b.id_cliente end as id_cliente,
  b.vendedor as vendedor_excel, b.cliente as cliente_excel,
  (b.cliente ilike 'mostrador%') as es_mostrador,
  coalesce(l.venta, 0) as venta, b.total_excel, coalesce(p.pagado, 0) as pagado, b.tipo_pago,
  -- Señalado, no excluido: dos ventas iguales el mismo dia pueden ser de verdad.
  (coalesce(l.venta,0) > 0 and b.cliente not ilike 'mostrador%'
   and row_number() over (partition by b.fecha, b.id_app_cliente, b.vendedor, l.venta order by b.id) > 1) as posible_duplicado,
  (b.fecha < date '2025-01-01') as fecha_dudosa
from base b
left join cuaderno q on b.volteado and q.fecha = b.fecha and q.vend = split_part(lower(btrim(b.cliente)), ' ', 1)
left join lateral (select sum(total) venta from historico.app_lineas where id_orden = b.id) l on true
left join lateral (select sum(importe) pagado from historico.app_pagos where id_orden = b.id) p on true;

comment on view bi.h_app_ventas is
  'Ventas de la app de 2025. De ene a may 2026 son LAS MISMAS que anota el cuaderno: para vender '
  'mandan estas (traen precio); el cuaderno manda en produccion. NUNCA sumar las dos.';

-- ---------------------------------------------------------------------------
-- Las tres reglas de clientes.
-- ---------------------------------------------------------------------------
create or replace function historico.tel10(t text) returns text language sql immutable
as $$ select right(regexp_replace(coalesce(t,''), '\D', '', 'g'), 10) $$;
create or replace function historico.palabras(t text) returns text[] language sql immutable
as $$ select array(select distinct w from regexp_split_to_table(
        translate(lower(coalesce(t,'')), 'áéíóúüñ', 'aeiouun'), '[^a-z]+') w
      where length(w) > 2 and w not in ('sra','don','del','las','los','kof','tienda','abarrotes','abts')) $$;

-- Reglas 1 y 2. Repetible: solo mira a quien aun no esta vinculado.
create or replace function historico.vincular_clientes_2025() returns jsonb
language plpgsql security definer set search_path = public, historico, pg_temp as $fn$
declare r record; v_id bigint; n_tel int := 0; n_alta int := 0;
begin
  for r in select * from historico.app_clientes
            where id_cliente is null and not es_equipo and length(historico.tel10(telefono)) = 10
              and coalesce(tipo,'') <> 'Mostrador' order by id loop
    select id into v_id from public.clientes where historico.tel10(telefono) = historico.tel10(r.telefono) order by id limit 1;
    if v_id is not null then
      -- Regla 1: MANTENER. Se enlaza y no se escribe nada en la ficha de hoy.
      update historico.app_clientes set id_cliente = v_id, vinculo = 'telefono', vinculado_en = now() where id = r.id;
      n_tel := n_tel + 1;
    else
      -- Regla 2: registrar con lo que haya. Un negocio nace SIN aprobar. La fecha de
      -- alta es la de entonces, para que no cuente como cliente nuevo de hoy. Y
      -- acepta_promos se queda en false: nadie dio ese permiso.
      insert into public.clientes (tipo_id, tipo, nombre, nombre_comercial, telefono, direccion, cp, municipio,
                                   id_vendedor, vendedor, aprobado_b2b, fecha_creacion)
      select case when r.tipo = 'Consumidor' then 1 else 3 end,
             case when r.tipo = 'Consumidor' then 'Consumidor' else 'Tienda / Abarrotes' end,
             btrim(r.nombre), btrim(r.nombre), historico.tel10(r.telefono), nullif(btrim(r.direccion),''),
             case when r.cp ~ '^[0-9]{5}$' then r.cp end, nullif(btrim(r.municipio),''),
             v.id, v.nombre, r.tipo = 'Consumidor', coalesce(r.fecha_alta::timestamptz, now())
        from (select 1) uno left join public.vendedores v on lower(btrim(v.nombre)) = lower(btrim(r.vendedor)) and v.activo
      limit 1 returning id into v_id;
      update historico.app_clientes set id_cliente = v_id, vinculo = 'alta', vinculado_en = now() where id = r.id;
      n_alta := n_alta + 1;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'mantenidos', n_tel, 'registrados', n_alta,
    'porCotejar', (select count(*) from historico.app_clientes where id_cliente is null and not es_equipo and coalesce(tipo,'') <> 'Mostrador'));
end $fn$;
revoke all on function historico.vincular_clientes_2025() from public, anon, authenticated;

-- Regla 3. Un NOMBRE NO ES IDENTIDAD: a quien entra nunca se le dice «¿eres tu?».
-- Las parejas parecidas se le enseñan al dueño y el decide.
-- VOLATILE a proposito: comprobar la sesion escribe su ultimo uso.
create or replace function public.clientes_2025_por_cotejar(p_data jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, historico, pg_temp as $fn$
declare v jsonb;
begin
  if not public.sesion_es_dueno(p_data->>'token') then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  -- Las compras se suman de sus ordenes, no de bi.h_app_ventas: la vista recalcula
  -- toda la historia por cada fila y se pasaba del tiempo limite.
  with hoy as materialized (
    select id, nombre, tipo, right(historico.tel10(telefono), 4) fin, historico.palabras(nombre) w,
           coalesce(direccion,'') = '' or coalesce(cp,'') = '' or coalesce(colonia,'') = '' faltan
      from public.clientes
  ), antes as materialized (
    select a.*, historico.palabras(a.nombre) w from historico.app_clientes a
     where a.id_cliente is null and not a.es_equipo and coalesce(a.tipo,'') <> 'Mostrador'
  ), pares as (
    select a.id id_app, c.*, row_number() over (partition by a.id order by cardinality(c.w), c.id) n
      from antes a join hoy c on cardinality(a.w) > 0 and cardinality(c.w) > 0 and (a.w <@ c.w or c.w <@ a.w)
     where not exists (select 1 from historico.app_no_son z where z.id_app = a.id and z.id_cliente = c.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('idApp', a.id, 'nombre', a.nombre, 'tipo', a.tipo, 'vendedor', a.vendedor,
      'compras', h.n, 'venta', h.v, 'ultima', h.u, 'candidatos', k.c) order by h.v desc, a.nombre), '[]'::jsonb) into v
    from antes a
    join lateral (select jsonb_agg(jsonb_build_object('id', p.id, 'nombre', p.nombre, 'tipo', p.tipo,
             'terminacion', p.fin, 'faltan', p.faltan) order by p.n) c from pares p where p.id_app = a.id and p.n <= 5) k on k.c is not null
    left join lateral (select count(distinct o.id) n, coalesce(sum(l.total),0) v, max(o.fecha) u
        from historico.app_ordenes o left join historico.app_lineas l on l.id_orden = o.id where o.id_app_cliente = a.id) h on true;
  return jsonb_build_object('ok', true, 'pendientes', v);
end $fn$;

create or replace function public.cotejar_cliente_2025(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, historico, pg_temp as $fn$
declare v_app int; v_cli bigint; v_vend bigint; n int;
begin
  if not public.sesion_es_dueno(p_data->>'token') then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  begin v_app := (p_data->>'idApp')::int; v_cli := (p_data->>'idCliente')::bigint;
  exception when others then return jsonb_build_object('ok', false, 'error', 'Datos inválidos'); end;
  select s.id_vendedor into v_vend from public.resolver_sesion_vendedor(p_data->>'token') s;
  if not exists (select 1 from public.clientes where id = v_cli) then return jsonb_build_object('ok', false, 'error', 'Cliente no encontrado'); end if;
  if coalesce((p_data->>'esElMismo')::boolean, false) then
    update historico.app_clientes set id_cliente = v_cli, vinculo = 'cotejado', vinculado_en = now(), vinculado_por = v_vend
     where id = v_app and id_cliente is null and not es_equipo;
    get diagnostics n = row_count;
    if n = 0 then return jsonb_build_object('ok', false, 'error', 'Ese cliente de 2025 ya estaba cotejado'); end if;
  else
    insert into historico.app_no_son (id_app, id_cliente, por) values (v_app, v_cli, v_vend) on conflict do nothing;
  end if;
  return jsonb_build_object('ok', true);
end $fn$;
-- Las llama la app con la llave publica; la guarda es `sesion_es_dueno`, adentro.
grant execute on function public.clientes_2025_por_cotejar(jsonb), public.cotejar_cliente_2025(jsonb) to anon, authenticated;
