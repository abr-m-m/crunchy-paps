-- ════════════════════════════════════════════════════════════════════════════
-- La ruta también es del consumidor (23 dic 2026)
--
-- Hasta hoy una ruta era SOLO de las tiendas. Eso no estaba escrito en un sitio:
-- estaba escrito en CUATRO, siempre con la misma condición `tipo_id in (2,3,4)`,
-- y por eso se podía arreglar en uno y seguir roto en los otros tres (regla 59).
--
--   obtener_fecha_entrega  la fecha que se promete
--   repartidor_de          quién lleva el pedido
--   reparto_del_dia        en qué bloque sale en la pantalla de Reparto
--   reparto_en_alcance     si ese alguien puede marcarlo «En camino» / «Entregado»
--
-- El trigger de `ordenes` YA escribe `id_ruta` para cualquiera, consumidor
-- incluido: medido el 22 dic 2026 en producción, el cliente 28 (Consumidor,
-- CP 08220) y sus pedidos PED-00071/72/74 llevan `id_ruta = 2`. Lo que faltaba
-- no era asignar la ruta: era HACERLE CASO.
--
-- Qué cambia, en una línea cada uno:
--  1. La fecha mira la ruta de cualquier cliente, y si el cliente no tiene ruta
--     escrita (o no existe todavía) la deduce del CP con `ruta_para`. Eso es lo
--     que deja al agente de WhatsApp decir «tu zona la cubre Santa Anita, que
--     entrega martes y viernes» ANTES de que el cliente exista.
--  2. El repartidor de un pedido en ruta es el de la ruta, y si la ruta no tiene
--     vendedor asignado —las tres de producción están así— NO se queda huérfano:
--     cae al repartidor o al vendedor del pedido, como antes.
--  3. En Reparto, el bloque de una ruta lleva las tiendas Y los consumidores de
--     esa ruta: un viaje, una lista. Paquetería nunca entra en un bloque de ruta.
--  4. El alcance sigue a la pantalla: se puede tocar lo que se ve.
--
-- Efecto lateral medido: 12 de los 35 consumidores de producción caen en el CP
-- de una ruta y solo 1 lo tiene escrito, porque el trigger solo rellena cuando
-- está en null y los demás nacieron antes de que existieran las rutas (23 sep).
-- El punto 1 los cubre igual, porque deduce del CP cuando la columna está vacía;
-- ESTA MIGRACIÓN NO TOCA NI UNA FILA DE `clientes`.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1) La fecha de entrega ──────────────────────────────────────────────────
create or replace function public.obtener_fecha_entrega(p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_cfg   jsonb := public.get_hora_limite_config();
  v_ahora timestamp := (now() at time zone 'America/Mexico_City');
  v_hoy   date := v_ahora::date;
  v_antes boolean := v_ahora::time < (v_cfg->>'hora')::time;
  v_dias  int := case when v_antes then (v_cfg->>'diasNormal')::int else (v_cfg->>'diasTarde')::int end;
  v_fecha date := v_hoy + v_dias;
  v_msg   text;
  v_ruta_nombre text; v_ruta_dias int[];
  v_id_ruta bigint; v_cp text; v_col text;
  v_i int := 0;
begin
  -- a) La ruta que ya tiene escrita el cliente, y su dirección por si no la tiene.
  if coalesce(p_data->>'telefono', '') <> '' then
    select c.id_ruta, c.cp, c.colonia into v_id_ruta, v_cp, v_col
      from public.clientes c
     where c.telefono = p_data->>'telefono'
     limit 1;
  end if;

  -- b) Si no hay ruta escrita, se deduce de la dirección: la del cliente, o la
  --    que venga en la llamada (el agente de WhatsApp pregunta el CP antes de
  --    que el cliente exista). `ruta_para` manda la colonia sobre el CP.
  if v_id_ruta is null then
    v_cp  := coalesce(nullif(p_data->>'cp', ''), v_cp);
    v_col := coalesce(nullif(p_data->>'colonia', ''), v_col);
    if coalesce(v_cp, '') <> '' or coalesce(v_col, '') <> '' then
      v_id_ruta := public.ruta_para(v_cp, v_col);
    end if;
  end if;

  if v_id_ruta is not null then
    select r.nombre, r.dias into v_ruta_nombre, v_ruta_dias
      from public.rutas r
     where r.id = v_id_ruta and r.activa and array_length(r.dias, 1) > 0;
  end if;

  if v_ruta_nombre is not null then
    -- Primer día de ruta a partir de la fecha que da la hora límite.
    while v_i < 7 and not (extract(dow from v_fecha + v_i)::int = any(v_ruta_dias)) loop
      v_i := v_i + 1;
    end loop;
    v_fecha := v_fecha + v_i;
    v_msg := 'Tu ruta ' || v_ruta_nombre || ' entrega '
          || array_to_string(array(select case d when 0 then 'domingo' when 1 then 'lunes' when 2 then 'martes'
                                                when 3 then 'miércoles' when 4 then 'jueves' when 5 then 'viernes'
                                                else 'sábado' end
                                     from unnest(v_ruta_dias) d order by d), ' y ')
          || '; pedidos después de las ' || (v_cfg->>'hora') || ' salen en la siguiente';
  else
    if (v_cfg->>'evitarDomingos')::boolean and extract(dow from v_fecha) = 0 then
      v_fecha := v_fecha + 1;
    end if;
    v_msg := case
      when v_antes and v_dias = 1 then 'Pedidos antes de las ' || (v_cfg->>'hora') || ' se entregan mañana'
      when v_antes then 'Pedidos antes de las ' || (v_cfg->>'hora') || ' se entregan en ' || v_dias || ' días'
      else 'Después de las ' || (v_cfg->>'hora') || ' la entrega es en ' || v_dias || ' días'
    end;
    if not exists (select 1 from public.lotes_produccion
                    where lower(coalesce(estatus, '')) <> 'cerrado' and coalesce(kilos_disponibles, 0) > 0) then
      v_msg := v_msg || ' · sin lote activo, la fecha puede moverse';
    end if;
  end if;
  return jsonb_build_object(
    'ok', true,
    'fecha', to_char(v_fecha, 'YYYY-MM-DD'),
    'fechaDisplay', to_char(v_fecha, 'TMDay DD "de" TMMonth'),
    -- `ruta` es nueva y es informativa: null = esa dirección no la cubre
    -- ninguna ruta, así que la entrega hay que coordinarla o pagar el envío.
    'ruta', v_ruta_nombre,
    'msg', v_msg);
end $fn$;
revoke all on function public.obtener_fecha_entrega(jsonb) from public;
grant execute on function public.obtener_fecha_entrega(jsonb) to anon, authenticated, service_role;

-- ─── 2) Quién lleva el pedido ────────────────────────────────────────────────
create or replace function public.repartidor_de(o public.ordenes) returns bigint
language sql stable set search_path = public, extensions, pg_temp as $fn$
  select case
    when o.metodo_entrega = 'paqueteria' then null
    -- Un repartidor puesto A MANO manda sobre la ruta, igual que una ruta puesta
    -- a mano no la pisa el trigger. Sin esto, `asignar_repartidor` se volvia un
    -- boton que no hace nada en cuanto la direccion cayera en una ruta.
    when o.id_repartidor is not null then o.id_repartidor
    when o.id_ruta is not null
      -- La ruta manda, sea tienda o consumidor. Pero si la ruta no tiene
      -- vendedor asignado -las tres de producción están así- el pedido NO se
      -- queda sin dueño: cae a quien lo tenía antes de que hubiera rutas.
      then coalesce((select r.id_vendedor from public.rutas r where r.id = o.id_ruta and r.activa),
                    o.id_vendedor)
    else coalesce(o.id_repartidor, o.id_vendedor)
  end;
$fn$;
revoke all on function public.repartidor_de(public.ordenes) from public;

-- ─── 3) Reparto del día ──────────────────────────────────────────────────────
create or replace function public.reparto_del_dia(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend    bigint;
  v_rol     text;
  v_todas   boolean;
  v_fecha   date;
  v_rutas   jsonb;
  v_cons    jsonb;
  v_paq     jsonb;
  v_sin     jsonb;
  v_porconf int;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then
    return jsonb_build_object('ok', false, 'error', 'No autorizado');
  end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');   -- R-D10: solo el dueño
  begin
    v_fecha := coalesce(nullif(p_data->>'fecha', '')::date, (now() at time zone 'America/Mexico_City')::date);
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;

  -- Pendientes del día: se cuentan, no entran.
  select count(*) into v_porconf from public.ordenes o
   where o.fecha_entrega::date = v_fecha and coalesce(o.tipo_interno, '') = '' and o.estatus_pedido = 'Pendiente';

  -- Cada pedido como lo pinta la app.
  create temp table if not exists t_ped (id bigint, j jsonb, id_ruta bigint, tienda boolean, en_ruta boolean, rep bigint, lat double precision, lng double precision) on commit drop;
  truncate t_ped;
  insert into t_ped
  select o.id,
         jsonb_build_object('id', o.id, 'consecutivo', o.consecutivo, 'cliente', o.nombre_cliente,
           'telefono', c.telefono, 'direccion', o.direccion, 'colonia', o.colonia,
           'lat', x.lat, 'lng', x.lng, 'total', o.total, 'estatusPago', o.estatus_pago,
           'estatusPedido', o.estatus_pedido, 'armadoEn', o.armado_en, 'cargadoEn', o.cargado_en,
           'entregaDistanciaM', o.entrega_distancia_m, 'entregaFueraDelPunto', o.entrega_fuera_del_punto,
           'idVendedor', o.id_vendedor, 'idRepartidor', o.id_repartidor, 'metodoEntrega', coalesce(o.metodo_entrega, 'domicilio'),
           'idRuta', o.id_ruta),
         o.id_ruta,
         coalesce(c.tipo_id in (2, 3, 4), false),
         -- «Sale en el bloque de su ruta»: tienda o consumidor, da igual, pero
         -- nunca paquetería (ésa la lleva el transportista, no la camioneta) y
         -- nunca una ruta apagada.
         (coalesce(o.metodo_entrega, 'domicilio') <> 'paqueteria'
          and o.id_repartidor is null          -- entregado a mano a alguien: sale de la ruta
          and o.id_ruta is not null
          and exists (select 1 from public.rutas r where r.id = o.id_ruta and r.activa)),
         public.repartidor_de(o),
         x.lat, x.lng
    from public.ordenes o                    -- la fila real: repartidor_de(o) exige el tipo ordenes
    left join public.clientes c on c.id = o.id_cliente
    left join lateral (select
        case when o.coordenadas ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*,\s*-?[0-9]+(\.[0-9]+)?\s*$'
             then split_part(o.coordenadas, ',', 1)::double precision end as lat,
        case when o.coordenadas ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*,\s*-?[0-9]+(\.[0-9]+)?\s*$'
             then split_part(o.coordenadas, ',', 2)::double precision end as lng) x on true
   where o.fecha_entrega::date = v_fecha
     and coalesce(o.tipo_interno, '') = ''
     and o.estatus_pedido in ('En proceso', 'En camino', 'Entregado');   -- universo del día: confirmados; los entregados se quedan a la vista con su check

  -- Bloques por ruta: TODO lo de esa ruta (tiendas y consumidores), filtrado por
  -- quien mira. El filtro vive dentro del lateral, así que una ruta sin nada
  -- suyo desaparece sola y el `where` ya no necesita decidirlo.
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'nombre', r.nombre, 'color', r.color,
           'idVendedor', r.id_vendedor, 'pedidos', p.arr) order by r.orden, r.id), '[]'::jsonb)
    into v_rutas
    from public.rutas r
    join lateral (select jsonb_agg(t.j order by public.distancia_metros(19.3909758, -99.1249345, t.lat, t.lng) nulls last, t.id) as arr
                    from t_ped t
                   where t.en_ruta and t.id_ruta = r.id
                     and (v_todas or t.rep = v_vend or r.id_vendedor = v_vend)) p on p.arr is not null
   where r.activa;

  -- Consumidores por repartidor efectivo (no tiendas, no paquetería) y SIN ruta:
  -- los que tienen ruta ya salieron arriba, en su bloque. Sin este `not en_ruta`
  -- el mismo pedido se vería dos veces.
  select coalesce(jsonb_agg(jsonb_build_object('idRepartidor', g.rep, 'nombre', v.nombre, 'pedidos', g.arr) order by v.nombre), '[]'::jsonb)
    into v_cons
    from (select t.rep, jsonb_agg(t.j order by public.distancia_metros(19.3909758, -99.1249345, t.lat, t.lng) nulls last, t.id) as arr
            from t_ped t where not t.tienda and not t.en_ruta and t.rep is not null and (t.j->>'metodoEntrega') <> 'paqueteria'
             and (v_todas or t.rep = v_vend)
           group by t.rep) g
    left join public.vendedores v on v.id = g.rep;

  -- Paquetería y sin ruta: solo el dueño.
  select coalesce(jsonb_agg(t.j order by t.id), '[]'::jsonb) into v_paq
    from t_ped t where v_todas and (t.j->>'metodoEntrega') = 'paqueteria';
  select coalesce(jsonb_agg(t.j order by t.id), '[]'::jsonb) into v_sin
    from t_ped t where v_todas and (t.j->>'metodoEntrega') <> 'paqueteria'
     and not t.en_ruta and t.rep is null;

  return jsonb_build_object('ok', true, 'fecha', v_fecha, 'todas', v_todas,
    'rutas', v_rutas, 'consumidores', v_cons, 'paqueteria', v_paq, 'sinRuta', v_sin,
    'porConfirmar', v_porconf);
end $fn$;
revoke all on function public.reparto_del_dia(jsonb) from public;
grant execute on function public.reparto_del_dia(jsonb) to anon, authenticated;

-- ─── 4) ¿Este pedido está en el alcance de quien llama? ───────────────────────
-- Misma regla que el lateral de arriba, en el mismo orden: el repartidor
-- efectivo, o el vendedor de la ruta. Si cambia una, cambia la otra, o se ve un
-- pedido que no se puede tocar (regla 59).
create or replace function public.reparto_en_alcance(p_vend bigint, p_todas boolean, p_id bigint) returns boolean
language sql stable set search_path = public, extensions, pg_temp as $fn$
  select exists (
    select 1 from public.ordenes o
    where o.id = p_id and coalesce(o.tipo_interno, '') = ''
      and (p_todas
           or public.repartidor_de(o) = p_vend
           or (o.id_repartidor is null and o.id_ruta is not null
               and exists (select 1 from public.rutas r where r.id = o.id_ruta and r.activa and r.id_vendedor = p_vend))));
$fn$;
revoke all on function public.reparto_en_alcance(bigint, boolean, bigint) from public;
