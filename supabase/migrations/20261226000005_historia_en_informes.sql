-- 20261226000005_historia_en_informes.sql
-- Abraham, 26 dic 2026: «que las secciones de informe y graficos consideren esta
-- historia tambien», y que al cotejar no se mezclen consumidores con clientes.
-- Diseno: cambios/2026-12-26-historia-app-2025.md
--
-- UNA fuente -bi.ordenes_con_historia y bi.detalle_con_historia- con las MISMAS
-- columnas que `ordenes`: los informes cambian de donde leen, no como calculan.
-- No hay solape: la app anterior acaba el 6 may 2026 y esta empieza el 8 jun.
-- «Por cobrar» y «por entregar» siguen leyendo `ordenes`: una deuda de 2025 no es
-- trabajo de hoy. El MARGEN tampoco cambia: la historia no trae costos.
-- Los dos cuerpos parten de los que corren en produccion, con sustituciones.

-- Quien vendio, en UN sitio: lo usan los informes y bi.h_app_ventas (regla 63).
create or replace view bi.h_app_base as
select o.*, c.es_equipo, c.id_cliente,
       (coalesce(c.es_equipo, false) and o.vendedor ilike '%local%' and o.fecha >= date '2026-01-01') as volteado,
       case when coalesce(c.es_equipo, false) and o.vendedor ilike '%local%' and o.fecha >= date '2026-01-01'
            then split_part(btrim(o.cliente), ' ', 1) else o.vendedor end as quien_vendio
  from historico.app_ordenes o left join historico.app_clientes c on c.id = o.id_app_cliente;

create or replace view bi.h_app_ventas as
with cuaderno as (
  select fecha, split_part(lower(btrim(vendedor)), ' ', 1) vend, min(btrim(cliente)) cliente
    from bi.h_pedidos where cliente is not null and vendedor is not null
   group by 1, 2 having count(distinct lower(btrim(cliente))) = 1
), base as (select * from bi.h_app_base)
select b.id, b.fecha, extract(year from b.fecha)::int anio,
  b.quien_vendio as vendedor,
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


create or replace view bi.ordenes_con_historia as
select o.id, o.id_cliente, o.id_vendedor, o.nombre_vendedor, o.estatus_pago, o.estatus_pedido, o.total, o.subtotal,
       o.descuento, o.envio, o.descuento_envio, o.tipo_interno, o.fecha_orden, false as es_historia
  from public.ordenes o
union all
select -b.id::bigint,
       -- Sin ficha enlazada se cuenta por su id viejo, en negativo. El mostrador y lo
       -- que no se sabe a quien fue quedan sin cliente: no son UNA persona.
       case when b.volteado or b.cliente ilike 'mostrador%' then null else coalesce(b.id_cliente, -b.id_app_cliente::bigint) end,
       v.id, coalesce(v.nombre, b.quien_vendio, 'Sin vendedor'), 'Pagado', 'Entregado', l.t, l.t, 0::numeric, 0::numeric, 0::numeric, null::text,
       (b.fecha + time '12:00') at time zone 'America/Mexico_City', true
  from bi.h_app_base b
  join (select id_orden, sum(coalesce(total,0)) t from historico.app_lineas group by 1) l on l.id_orden = b.id
  left join lateral (select v.id, v.nombre from public.vendedores v
     where lower(btrim(v.nombre)) = lower(btrim(b.quien_vendio)) or (b.volteado and lower(split_part(v.nombre,' ',1)) = lower(b.quien_vendio))
     order by v.id limit 1) v on true
 where b.fecha >= date '2025-01-01';   -- la orden suelta de nov 2024 parece error de fecha

create or replace view bi.detalle_con_historia as
select d.id_orden, d.sabor, d.presentacion, d.tipo_venta, d.cantidad, d.gramos_vendidos, d.subtotal, d.descuento, d.puntos_canje, false as es_historia
  from public.ordenes_detalle d
union all
select -l.id_orden::bigint,
       -- Los nombres de hoy. «Abts» era la lista de tiendas, no otro sabor. «Queso» a
       -- secas se lee como Cheddar: el jalapeño si se escribia aparte.
       case s.n when 'natural' then 'Naturales' when 'adobada hot' then 'Adobada Hot' when 'mix' then 'Crunchy Mix' when 'crunchy mix' then 'Crunchy Mix'
                when 'queso' then 'Queso Cheddar' when 'queso jalapeño' then 'Queso Jalapeño' when 'feroz' then 'Feroz' when 'habanero' then 'Habanero'
                else btrim(l.sabor) end,
       case when lower(l.presentacion) = 'pet' then 'PET' else l.presentacion end, l.tipo_venta,
       case when l.tipo_venta = 'A granel' then 1 else l.cantidad end,
       -- A granel el precio es POR KILO: los gramos salen de lo que se cobro.
       case when l.tipo_venta = 'A granel' and l.precio > 0 then round(l.total / l.precio * 1000, 1) else 0 end,
       coalesce(l.total, 0), 0::numeric, 0, true
  from historico.app_lineas l cross join lateral (select lower(btrim(regexp_replace(coalesce(l.sabor,''), '^abts\s+', '', 'i'))) n) s;
revoke all on bi.h_app_base, bi.ordenes_con_historia, bi.detalle_con_historia from public, anon, authenticated;

create or replace function public.dashboard_resumen_interno(p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $fn$
declare
  v_hoy   date := (now() at time zone 'America/Mexico_City')::date;
  v_desde date := coalesce(nullif(p_data->>'desde', '')::date, date_trunc('month', v_hoy)::date);
  v_hasta date := coalesce(nullif(p_data->>'hasta', '')::date, v_hoy);
  v_sabor text := nullif(p_data->>'sabor', '');
  v_pres  text := nullif(p_data->>'presentacion', '');
  v_prod  boolean;
  v_dias  int;
  v_pdesde date;
  v_phasta date;
  v_mes_alineado boolean;
  v_resultado jsonb;
begin
  if v_desde > v_hasta then
    return jsonb_build_object('ok', false, 'error', 'El rango empieza después de terminar');
  end if;

  v_prod := (v_sabor is not null or v_pres is not null);
  v_dias := (v_hasta - v_desde) + 1;
  -- Tope duro: cuatro años (eran dos hasta que entró la historia de 2025).
  if v_dias > 1461 then
    v_desde := v_hasta - 1460;
    v_dias  := 1461;
  end if;

  v_mes_alineado := (v_desde = date_trunc('month', v_desde)::date)
                and (date_trunc('month', v_hasta) = date_trunc('month', v_desde));

  if v_mes_alineado then
    -- El mismo tramo de días del mes anterior, sin desbordar su último día.
    v_pdesde := (date_trunc('month', v_desde) - interval '1 month')::date;
    v_phasta := least(
                  (v_pdesde + (v_dias - 1) * interval '1 day')::date,
                  (date_trunc('month', v_pdesde) + interval '1 month - 1 day')::date
                );
  else
    v_phasta := v_desde - 1;
    v_pdesde := v_phasta - (v_dias - 1);
  end if;

  with
  -- Pedidos válidos del periodo. Con filtro de producto, solo los que lo llevan.
  ord as (
    select o.id, o.id_vendedor, coalesce(nullif(btrim(o.nombre_vendedor), ''), 'Sin vendedor') as nombre_vendedor,
           o.estatus_pago, o.estatus_pedido, o.es_historia, o.total, o.subtotal - coalesce(o.descuento, 0) as neto, coalesce(o.descuento, 0) as cupon,
           coalesce(o.envio, 0) as envio, coalesce(o.descuento_envio, 0) as descuento_envio,
           (o.fecha_orden at time zone 'America/Mexico_City')::date as f
      from bi.ordenes_con_historia o
     where coalesce(o.tipo_interno, '') = ''
       and o.estatus_pedido <> 'Cancelado'
       and (o.fecha_orden at time zone 'America/Mexico_City')::date between v_desde and v_hasta
       and (not v_prod or exists (
             select 1 from bi.detalle_con_historia d
              where d.id_orden = o.id
                and (v_sabor is null or d.sabor = v_sabor)
                and (v_pres  is null or d.presentacion = v_pres)))
  ),
  -- Las líneas que casan con el filtro, dentro de esos pedidos.
  det as (
    select o.id as id_orden, o.f, o.id_vendedor, o.nombre_vendedor, o.estatus_pago,
           d.sabor, d.presentacion, d.tipo_venta, d.cantidad, d.subtotal,
           coalesce(d.descuento, 0) as descuento, coalesce(d.puntos_canje, 0) as puntos_canje
      from ord o
      join bi.detalle_con_historia d on d.id_orden = o.id
     where (v_sabor is null or d.sabor = v_sabor)
       and (v_pres  is null or d.presentacion = v_pres)
  ),
  ord_prev as (
    select o.subtotal - coalesce(o.descuento, 0) as neto, (o.fecha_orden at time zone 'America/Mexico_City')::date as f, o.id
      from bi.ordenes_con_historia o
     where coalesce(o.tipo_interno, '') = ''
       and o.estatus_pedido <> 'Cancelado'
       and (o.fecha_orden at time zone 'America/Mexico_City')::date between v_pdesde and v_phasta
       and (not v_prod or exists (
             select 1 from bi.detalle_con_historia d
              where d.id_orden = o.id
                and (v_sabor is null or d.sabor = v_sabor)
                and (v_pres  is null or d.presentacion = v_pres)))
  ),
  det_prev as (
    select d.subtotal
      from ord_prev o
      join bi.detalle_con_historia d on d.id_orden = o.id
     where (v_sabor is null or d.sabor = v_sabor)
       and (v_pres  is null or d.presentacion = v_pres)
  ),
  -- Un renglón por día del rango, con 0 donde no hubo venta.
  serie as (
    select g.dia::date as f from generate_series(v_desde, v_hasta, interval '1 day') g(dia)
  ),
  por_dia as (
    select s.f,
           coalesce(
             case when v_prod
                  then (select sum(x.subtotal) from det x where x.f = s.f)
                  else (select sum(y.neto)     from ord y where y.f = s.f)
             end, 0) as monto
      from serie s
  ),
  vend as (
    select o.id_vendedor,
           max(o.nombre_vendedor) as nombre,
           case when v_prod
                then (select coalesce(sum(x.subtotal), 0) from det x where x.id_vendedor is not distinct from o.id_vendedor
                        and (o.id_vendedor is not null or x.nombre_vendedor is not distinct from max(o.nombre_vendedor)))
                else sum(o.neto)
           end as ventas,
           count(*) as pedidos,
           count(*) filter (where o.estatus_pago <> 'Pagado') as pendientes_pago
      from ord o
     -- Sin id se agrupa por nombre: si no, dos personas sin ficha serían una.
     group by o.id_vendedor, case when o.id_vendedor is null then o.nombre_vendedor end
  )
  select jsonb_build_object(

    -- Ventas por día del periodo. `dia` (día del mes) se conserva porque el
    -- frontend lo usa; `fecha` es lo correcto para un rango que cruce meses.
    'ventas_dia', coalesce((
      select jsonb_agg(jsonb_build_object(
               'dia',   extract(day from p.f)::int,
               'fecha', p.f,
               'monto', p.monto) order by p.f)
        from por_dia p), '[]'::jsonb),

    'mtd_actual', coalesce((
      select case when v_prod then (select coalesce(sum(subtotal), 0) from det)
                  else (select coalesce(sum(neto), 0) from ord) end), 0),

    'mtd_anterior', coalesce((
      select case when v_prod then (select coalesce(sum(subtotal), 0) from det_prev)
                  else (select coalesce(sum(neto), 0) from ord_prev) end), 0),

    -- Objetivo: cuotas del mes en que TERMINA el rango. No se filtra por
    -- producto — una cuota es global, y prorratearla sería inventar un número.
    'objetivo_mes', coalesce((
      select sum(cuota) from cuotas_vendedor
       where mes = extract(month from v_hasta)::int
         and anio = extract(year from v_hasta)::int), 0),

    -- ── Saldo operativo: GLOBAL a propósito, no del periodo ──
    -- Acotar «lo que me deben» al mes escondería las deudas viejas.
    'por_entregar', coalesce((
      select count(*) from ordenes
       where coalesce(tipo_interno, '') = '' and estatus_pedido <> 'Cancelado'
         and estatus_pedido <> 'Entregado'), 0),
    'por_cobrar_monto', coalesce((
      select sum(total) from ordenes
       where coalesce(tipo_interno, '') = '' and estatus_pedido <> 'Cancelado'
         and estatus_pago <> 'Pagado'), 0),

    -- Entregados: ahora DEL PERIODO (antes era histórico).
    'entregados', coalesce((
      select count(*) from ord where estatus_pedido = 'Entregado'), 0),

    -- Top sabores y presentaciones: ahora DEL PERIODO (antes eran históricos).
    'top_sabores', coalesce((
      select jsonb_agg(jsonb_build_object('sabor', s.sabor, 'pzas', s.pzas) order by s.pzas desc)
        from (select d.sabor, sum(d.cantidad) as pzas
                from det d
               where coalesce(d.sabor, '') <> ''
               group by d.sabor order by pzas desc limit 8) s), '[]'::jsonb),

    'top_presentaciones', coalesce((
      select jsonb_agg(jsonb_build_object('presentacion', p.presentacion, 'pzas', p.pzas) order by p.pzas desc)
        from (select d.presentacion, sum(d.cantidad) as pzas
                from det d
               where coalesce(d.presentacion, '') <> ''
                 and coalesce(d.tipo_venta, '') <> 'A granel'
               group by d.presentacion order by pzas desc limit 8) p), '[]'::jsonb),

    'por_vendedor', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id_vendedor', v.id_vendedor,
               'nombre', v.nombre,
               'ventas', v.ventas,
               'cuota', coalesce(c.cuota, 0),
               'pedidos', v.pedidos,
               'pendientes_pago', v.pendientes_pago,
               'pct_pendiente_pago', case when v.pedidos > 0
                                          then round(100.0 * v.pendientes_pago / v.pedidos)::int
                                          else 0 end
             ) order by v.ventas desc)
        from vend v
        left join cuotas_vendedor c
          on c.id_vendedor = v.id_vendedor
         and c.mes  = extract(month from v_hasta)::int
         and c.anio = extract(year  from v_hasta)::int), '[]'::jsonb),

    -- `dia_mes` se conserva por compatibilidad; `dias` es lo correcto para un
    -- rango cualquiera, y los filtros vuelven para que la pantalla los muestre.
    -- 19 sep 2026: bruto − descuentos = neto; neto + envío cobrado = cobrado. Con filtro de producto, cupones y
    -- envío no se reparten por línea (salen en 0 y con_filtro lo dice).
    'ingresos', (
      select jsonb_build_object(
               'bruto',           b.bruto,
               'desc_producto',   b.dprod,
               'cupones',         c.cupones,
               'canje',           b.canje,
               'neto',            b.bruto - b.dprod - b.canje - c.cupones,
               'envio_tarifa',    c.tarifa,
               'envio_absorbido', c.absorbido,
               'envio_cobrado',   c.tarifa - c.absorbido,
               'cobrado',         b.bruto - b.dprod - b.canje - c.cupones + c.tarifa - c.absorbido,
               'con_filtro',      v_prod)
        from (select coalesce(sum(x.subtotal + x.descuento), 0) as bruto,
                     coalesce(sum(x.descuento) filter (where x.puntos_canje = 0), 0) as dprod,
                     coalesce(sum(x.descuento) filter (where x.puntos_canje > 0), 0) as canje
                from det x) b,
             (select case when v_prod then 0 else coalesce(sum(y.cupon), 0) end as cupones,
                     case when v_prod then 0 else coalesce(sum(y.envio), 0) end as tarifa,
                     case when v_prod then 0 else coalesce(sum(y.descuento_envio), 0) end as absorbido
                from ord y) c),

    -- Cuánto de esto viene de la app anterior, para que la pantalla lo diga.
    'historia', (select jsonb_build_object('pedidos', count(*), 'neto', coalesce(sum(neto),0), 'desde', min(f), 'hasta', max(f)) from ord where es_historia),

    'dia_mes', extract(day from v_hasta)::int,
    'dias',    v_dias,
    'desde',   v_desde,
    'hasta',   v_hasta,
    'prev_desde', v_pdesde,
    'prev_hasta', v_phasta,
    'filtro_producto', v_prod,
    'sabor', v_sabor,
    'presentacion', v_pres
  ) into v_resultado;

  return jsonb_build_object('ok', true, 'data', v_resultado);
exception when others then
  return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$fn$;
revoke all on function public.dashboard_resumen_interno(jsonb) from public, anon, authenticated;
grant execute on function public.dashboard_resumen_interno(jsonb) to service_role;

create or replace function public.resultados_tendencia(p_data jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $fn$
declare
  v_vend    bigint;
  v_dueno   boolean;
  v_meses   integer := least(greatest(coalesce((p_data->>'meses')::integer, 12), 3), 36);
  v_mes     text    := nullif(p_data->>'mes', '');
  v_grano   text    := 'month';
  v_paso    interval := interval '1 month';
  v_desde   date;
  v_hasta   date;
  v_serie   jsonb;
  v_margen  jsonb;
  v_emb     jsonb;
  v_primera date;
begin
  select s.id_vendedor into v_vend
    from public.sesion_exige_seccion(p_data->>'token', 'resumen') s;
  if v_vend is null then
    return jsonb_build_object('ok', false, 'error', 'no_autorizado');
  end if;
  v_dueno := public.sesion_es_dueno(p_data->>'token');

  if v_mes is not null then
    -- Un mes concreto: el grano pasa a día y la ventana es ese mes entero.
    begin
      v_desde := to_date(v_mes || '-01', 'YYYY-MM-DD');
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'mes_invalido');
    end;
    v_grano := 'day';
    v_paso  := interval '1 day';
    v_hasta := (v_desde + interval '1 month - 1 day')::date;
  else
    select date_trunc('month', min(o.fecha_orden))::date into v_primera
      from bi.ordenes_con_historia o
     where coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado';
    v_desde := greatest(
      coalesce(v_primera, date_trunc('month', current_date)::date),
      (date_trunc('month', current_date) - ((v_meses - 1) || ' months')::interval)::date);
    v_hasta := (date_trunc('month', current_date) + interval '1 month - 1 day')::date;
  end if;

  -- ── La serie, SIN huecos, al grano que toque ─────────────────────────────
  with cubos as (
    select generate_series(v_desde, least(v_hasta, greatest(current_date, v_desde)), v_paso)::date cubo
  ),
  reales as (
    select o.id, o.id_cliente,
           date_trunc(v_grano, o.fecha_orden)::date cubo,
           coalesce(o.subtotal,0) - coalesce(o.descuento,0) neto
      from bi.ordenes_con_historia o
     where coalesce(o.tipo_interno,'') = ''
       and o.estatus_pedido <> 'Cancelado'
       and o.fecha_orden >= v_desde
       and o.fecha_orden < (v_hasta + 1)
  ),
  -- «Nuevo» sigue siendo la primera compra de TODA su historia, no la primera
  -- del periodo que se está mirando: si no, al cambiar de mes el mismo cliente
  -- vuelve a ser nuevo y el número sube sin que pase nada en el negocio.
  primeras as (
    select o.id_cliente, date_trunc(v_grano, min(o.fecha_orden))::date primer_cubo
      from bi.ordenes_con_historia o
     where coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado'
       and o.id_cliente is not null
     group by o.id_cliente
  ),
  kilos as (
    select date_trunc(v_grano, o.fecha_orden)::date cubo,
           sum(public.kg_de_linea(d.tipo_venta, d.presentacion,
                                  d.cantidad, d.gramos_vendidos)) kg
      from bi.detalle_con_historia d
      join bi.ordenes_con_historia o on o.id = d.id_orden
     where coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado'
       and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)
     group by 1
  )
  select jsonb_agg(jsonb_build_object(
           'mes',      to_char(c.cubo, case when v_grano = 'day' then 'YYYY-MM-DD' else 'YYYY-MM' end),
           'pedidos',  coalesce(r.pedidos, 0),
           'neto',     round(coalesce(r.neto, 0), 2),
           'ticket',   case when coalesce(r.pedidos,0) > 0
                            then round(r.neto / r.pedidos, 2) else 0 end,
           'clientes', coalesce(r.clientes, 0),
           'nuevos',   coalesce(r.nuevos, 0),
           'kg',       round(coalesce(k.kg, 0), 2)
         ) order by c.cubo) into v_serie
    from cubos c
    left join (
      select x.cubo, count(*) pedidos, sum(x.neto) neto,
             count(distinct x.id_cliente) clientes,
             count(distinct x.id_cliente) filter (where p.primer_cubo = x.cubo) nuevos
        from reales x
        left join primeras p on p.id_cliente = x.id_cliente
       group by x.cubo) r on r.cubo = c.cubo
    left join kilos k on k.cubo = c.cubo;

  -- ── Margen: lo da el motor de costeo, al mismo grano ─────────────────────
  if v_dueno then
    select jsonb_agg(t order by t->>'mes') into v_margen from (
      select jsonb_build_object(
               'mes', to_char(date_trunc(v_grano, l.fecha),
                              case when v_grano = 'day' then 'YYYY-MM-DD' else 'YYYY-MM' end),
               'neto', round(sum(l.neto), 2),
               'costo', round(sum(l.costo), 2),
               'margen_pct', public.pct_margen(sum(l.costo), sum(l.neto))) t
        from public.margen_lineas(v_desde, v_hasta) l
       where not l.sin_costo
       group by date_trunc(v_grano, l.fecha)) z;
  end if;

  -- ── Del catálogo al pedido, al mismo grano y solo consumidor ─────────────
  with ev as (
    select nullif(e.session_id,'') sid,
           date_trunc(v_grano, e.creado_en)::date cubo,
           coalesce(e.params->>'v','') = '1' personal,
           case e.evento when 'view_catalog' then 1 when 'view_item' then 2
                         when 'add_to_cart' then 3 when 'begin_checkout' then 4
                         when 'select_payment' then 5 when 'purchase' then 6
                         else 0 end paso
      from public.eventos_navegacion e
     where e.creado_en >= v_desde and e.creado_en < (v_hasta + 1)
  ),
  por_sesion as (
    select sid, min(cubo) cubo, max(paso) mayor
      from ev where paso > 0 and sid is not null and not personal
     group by sid
  )
  select jsonb_agg(jsonb_build_object(
           'mes', to_char(cubo, case when v_grano = 'day' then 'YYYY-MM-DD' else 'YYYY-MM' end),
           'sesiones', sesiones, 'compraron', compraron,
           'conversion_pct', case when sesiones > 0
                                  then round(compraron * 100.0 / sesiones, 1)
                                  else 0 end) order by cubo) into v_emb
    from (select cubo, count(*) sesiones,
                 count(*) filter (where mayor >= 6) compraron
            from por_sesion group by cubo) z;

  return jsonb_build_object(
    'ok', true,
    'grano', v_grano,
    'mes', v_mes,
    'desde', to_char(v_desde, 'YYYY-MM-DD'),
    'hasta', to_char(v_hasta, 'YYYY-MM-DD'),
    'serie', coalesce(v_serie, '[]'::jsonb),
    'margen', case when v_dueno then coalesce(v_margen,'[]'::jsonb) else null end,
    'embudo', coalesce(v_emb, '[]'::jsonb),
    -- El techo viaja CON la medida: quien lea esto tiene que saber sobre
    -- cuántos cubos con venta está mirando, sean meses o días.
    'meses_con_venta', (select count(*) from jsonb_array_elements(coalesce(v_serie,'[]'::jsonb)) e
                         where (e->>'pedidos')::int > 0),
    'meses_en_serie', jsonb_array_length(coalesce(v_serie,'[]'::jsonb)),
    -- Los meses que SÍ tuvieron venta, para que la pantalla no ofrezca elegir
    -- entre treinta y seis meses vacíos.
    'meses_con_datos', (select coalesce(jsonb_agg(m order by m desc), '[]'::jsonb) from (
        select distinct to_char(date_trunc('month', o.fecha_orden), 'YYYY-MM') m
          from bi.ordenes_con_historia o
         where coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado') y),
    'historia', (select jsonb_build_object('desde', to_char(min(o.fecha_orden),'YYYY-MM'), 'hasta', to_char(max(o.fecha_orden),'YYYY-MM'))
                   from bi.ordenes_con_historia o where o.es_historia and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)),
    'ultima_venta', (select to_char(max(o.fecha_orden),'YYYY-MM-DD')
                       from bi.ordenes_con_historia o
                      where coalesce(o.tipo_interno,'') = ''
                        and o.estatus_pedido <> 'Cancelado')
  );
end $fn$;

-- ---------------------------------------------------------------------------
-- Cotejar sin mezclar, y «tengo su numero».
-- ---------------------------------------------------------------------------
-- Ahora salen TODOS los que no tienen telefono, no solo los que se parecen a
-- alguien, y cada uno dice si era consumidor o negocio.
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
      'esNegocio', coalesce(a.tipo,'') <> 'Consumidor', 'compras', h.n, 'venta', h.v, 'ultima', h.u, 'candidatos', coalesce(k.c, '[]'::jsonb)) order by h.v desc, a.nombre), '[]'::jsonb) into v
    from antes a
    left join lateral (select jsonb_agg(jsonb_build_object('id', p.id, 'nombre', p.nombre, 'tipo', p.tipo,
             'terminacion', p.fin, 'faltan', p.faltan) order by p.n) c from pares p where p.id_app = a.id and p.n <= 5) k on true
    left join lateral (select count(distinct o.id) n, coalesce(sum(l.total),0) v, max(o.fecha) u
        from historico.app_ordenes o left join historico.app_lineas l on l.id_orden = o.id where o.id_app_cliente = a.id) h on true;
  return jsonb_build_object('ok', true, 'pendientes', v);
end $fn$;

create or replace function public.completar_cliente_2025(p_data jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, historico, pg_temp as $fn$
declare
  v_tel text := historico.tel10(p_data->>'telefono'); a historico.app_clientes%rowtype;
  v_tipo int; v_cli bigint; v_nom text; v_vend bigint; v_nuevo boolean := false;
begin
  if not public.sesion_es_dueno(p_data->>'token') then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  if v_tel !~ '^[0-9]{10}$' then return jsonb_build_object('ok', false, 'error', 'El teléfono lleva 10 dígitos'); end if;
  v_tipo := case p_data->>'tipo' when 'consumidor' then 1 when 'restaurante' then 2 when 'tienda' then 3 when 'mayorista' then 4 end;
  if v_tipo is null then return jsonb_build_object('ok', false, 'error', 'Elige si es consumidor o negocio'); end if;
  begin select * into a from historico.app_clientes where id = (p_data->>'idApp')::int for update;
  exception when others then return jsonb_build_object('ok', false, 'error', 'Datos inválidos'); end;
  if a.id is null or a.es_equipo then return jsonb_build_object('ok', false, 'error', 'Cliente no encontrado'); end if;
  if a.id_cliente is not null then return jsonb_build_object('ok', false, 'error', 'Ese cliente de 2025 ya estaba cotejado'); end if;
  if exists (select 1 from public.vendedores where activo and historico.tel10(telefono) = v_tel) then
    return jsonb_build_object('ok', false, 'error', 'Ese teléfono es de alguien del equipo'); end if;
  select id, nombre into v_cli, v_nom from public.clientes where historico.tel10(telefono) = v_tel order by id limit 1;
  if v_cli is not null and not coalesce((p_data->>'confirmar')::boolean, false) then
    -- El numero ya es de alguien de hoy: se enseña quien antes de enlazarlo.
    return jsonb_build_object('ok', false, 'error', 'ya_existe', 'nombre', v_nom);
  end if;
  if v_cli is null then
    insert into public.clientes (tipo_id, tipo, nombre, nombre_comercial, telefono, direccion, cp, municipio, id_vendedor, vendedor, aprobado_b2b, fecha_creacion)
    select v_tipo, (array['Consumidor','Restaurante','Tienda / Abarrotes','Mayorista / Distribuidor'])[v_tipo], a.nombre, a.nombre, v_tel,
           nullif(btrim(a.direccion),''), case when a.cp ~ '^[0-9]{5}$' then a.cp end, nullif(btrim(a.municipio),''),
           v.id, v.nombre, v_tipo = 1, coalesce(a.fecha_alta::timestamptz, now())
      from (select 1) uno left join public.vendedores v on lower(btrim(v.nombre)) = lower(btrim(a.vendedor)) and v.activo limit 1
    returning id into v_cli;
    v_nuevo := true;
  end if;
  select s.id_vendedor into v_vend from public.resolver_sesion_vendedor(p_data->>'token') s;
  update historico.app_clientes set id_cliente = v_cli, vinculo = case when v_nuevo then 'alta' else 'cotejado' end,
         vinculado_en = now(), vinculado_por = v_vend where id = a.id;
  return jsonb_build_object('ok', true, 'nuevo', v_nuevo, 'porAprobar', v_nuevo and v_tipo <> 1);
end $fn$;
grant execute on function public.completar_cliente_2025(jsonb) to anon, authenticated;
