-- 20261224000000_reparto_carga_y_cierre.sql — Reparto, Entrega 1: la carga y el cierre
-- Diseño: cambios/2026-12-23-el-que-entrega.md (D1, D2). Cierra lo que el 17 sep quedó como «P2».
-- La unidad de trabajo del que entrega NO es el pedido, es EL REPARTO: una salida, de una
-- persona, en un día. `repartos` tiene la forma de `caja_dias` -calculado · declarado ·
-- diferencia- porque esa forma ya funciona en producción desde el 22 sep.
-- El DETALLE no es tabla nueva: son las columnas que la migración de P1 dejó puestas y que
-- nadie escribía (`cargado_en`, `cargado_por`, `devuelto_en`), más `ordenes.id_reparto`.
-- Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; producción (xbyzarzyxiugrucyjwfn) con permiso.

-- ---------------------------------------------------------------------------
-- 1) La tabla. Una fila por persona y día de salida.
-- ---------------------------------------------------------------------------
create table if not exists public.repartos (
  id                  bigserial primary key,
  id_vendedor         bigint not null references public.vendedores(id),
  id_ruta             bigint references public.rutas(id),
  fecha               date not null,
  estatus             text not null default 'abierto',
  -- Producto. Se CALCULAN de `ordenes` al cerrar; no se teclean (como promocion_consumo).
  pedidos_cargados    integer,
  pedidos_entregados  integer,
  pedidos_devueltos   integer,
  kg_cargados         numeric(10,3),
  -- Dinero. `esperado` se LEE de caja_movimientos; `declarado` lo cuenta una persona.
  efectivo_esperado   numeric(12,2),
  efectivo_declarado  numeric(12,2),
  diferencia          numeric(12,2),
  abierto_por         bigint references public.vendedores(id),
  cerrado_por         bigint references public.vendedores(id),
  fecha_apertura      timestamptz not null default now(),
  fecha_cierre        timestamptz,
  notas_apertura      text,
  notas_cierre        text
);

alter table public.repartos drop constraint if exists repartos_estatus_check;
alter table public.repartos add constraint repartos_estatus_check
  check (estatus in ('abierto', 'cerrado'));

-- Un solo reparto ABIERTO por persona y día. Los cerrados no estorban: si una
-- persona sale dos veces el mismo día, el segundo se abre tras cerrar el primero.
create unique index if not exists repartos_abierto_unico
  on public.repartos (id_vendedor, fecha) where estatus = 'abierto';
create index if not exists repartos_fecha_idx on public.repartos (fecha desc);

comment on table public.repartos is
  'Una salida de reparto: una persona, un día. Calculado vs declarado vs diferencia, como caja_dias. cambios/2026-12-23-el-que-entrega.md';
comment on column public.repartos.efectivo_esperado is
  'Lo que deberia traer encima: suma del total de los pedidos ENTREGADOS de este reparto con tipo_pago Efectivo. Se lee de los pedidos, NO de la caja: el asiento de caja se escribe al cobrar, y un cobro sin registrar dejaria el cuadre cuadrando con el dinero fuera.';
comment on column public.repartos.diferencia is
  'declarado - esperado. Positivo = sobra; negativo = falta. Queda escrita con su nota: cerrar no borra.';

alter table public.repartos enable row level security;
-- Sin políticas, a propósito: solo se escribe por los RPC security definer de abajo.
revoke all on table public.repartos from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2) El pedido sabe en qué salida fue. Única columna nueva en `ordenes`.
-- ---------------------------------------------------------------------------
alter table public.ordenes
  add column if not exists id_reparto bigint references public.repartos(id);
create index if not exists ordenes_id_reparto_idx on public.ordenes (id_reparto);
comment on column public.ordenes.id_reparto is
  'La salida de reparto en la que este pedido se cargó. Lo escribe cargar_pedidos.';
comment on column public.ordenes.cargado_en is
  'Cuándo salió de la planta en el vehículo. Lo escribe cargar_pedidos (vivo desde el 24 dic 2026; la columna existía sin lectores desde P1).';
comment on column public.ordenes.devuelto_en is
  'Volvió a la planta sin entregarse. Lo escribe devolver_pedido. NO cambia el estatus del pedido.';

-- ---------------------------------------------------------------------------
-- 3) Las cifras, en UN solo sitio (regla 63: si dos funciones responden lo
--    mismo, una copiará a la otra y copiará la que no decide).
--    La usan `reparto_estado` (lo que se ve) y `cerrar_reparto` (lo que se guarda).
-- ---------------------------------------------------------------------------
create or replace function public.reparto_cifras(p_id bigint) returns jsonb
language sql stable set search_path = public, extensions, pg_temp as $fn$
  select jsonb_build_object(
    'pedidosCargados',   count(*),
    'pedidosEntregados', count(*) filter (where o.estatus_pedido = 'Entregado'),
    'pedidosDevueltos',  count(*) filter (where o.devuelto_en is not null),
    'pedidosPendientes', count(*) filter (where o.estatus_pedido not in ('Entregado', 'Cancelado')
                                            and o.devuelto_en is null),
    'kgCargados', coalesce((
      select round(sum(public.kg_de_linea(d.tipo_venta, d.presentacion, d.cantidad, d.gramos_vendidos)), 3)
        from public.ordenes_detalle d
        join public.ordenes o2 on o2.id = d.id_orden
       where o2.id_reparto = p_id), 0),
    -- LO QUE DEBERIA TRAER ENCIMA: lo ENTREGADO en efectivo. Medido el 24 dic 2026 en
    -- staging, y cambio el diseno: la primera version lo leia de `caja_movimientos`, pero
    -- ese asiento se escribe al COBRAR (`estatus_caja = 'confirmado'`), no al entregar. Un
    -- pedido entregado y cobrado que nadie registro en caja NO habria aparecido en el
    -- esperado, asi que el cuadro habria cuadrado con el dinero fuera: justo el faltante
    -- sin dueno que esta pieza existe para cazar.
    'efectivoEsperado', coalesce((
      select sum(o4.total) from public.ordenes o4
       where o4.id_reparto = p_id and o4.estatus_pedido = 'Entregado'
         and lower(trim(coalesce(o4.tipo_pago, ''))) = 'efectivo'), 0),
    -- Y lo que la caja SI registro, aparte: si los dos numeros no coinciden, lo que falta
    -- no es dinero, es el registro del cobro.
    'efectivoEnCaja', coalesce((
      select sum(m.monto) from public.caja_movimientos m
        join public.ordenes o3 on o3.id = m.id_orden
       where o3.id_reparto = p_id and m.tipo = 'venta_efectivo'
         and o3.estatus_pedido = 'Entregado'), 0),
    'conEvidencia',  count(*) filter (where o.entrega_lat is not null),
    'fueraDelPunto', count(*) filter (where o.entrega_fuera_del_punto)
  )
  from public.ordenes o where o.id_reparto = p_id;
$fn$;
revoke all on function public.reparto_cifras(bigint) from public;

-- ---------------------------------------------------------------------------
-- 4) abrir_reparto: abre la salida del día, o devuelve la que ya está abierta.
--    Un vendedor se abre a SÍ MISMO; el dueño puede abrir la de cualquiera.
-- ---------------------------------------------------------------------------
create or replace function public.abrir_reparto(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend bigint; v_rol text; v_todas boolean;
  v_de bigint; v_ruta bigint; v_fecha date; v_id bigint; v_est text;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');   -- R-D10

  begin
    v_de    := coalesce(nullif(p_data->>'idVendedor', '')::bigint, v_vend);
    v_ruta  := nullif(p_data->>'idRuta', '')::bigint;
    v_fecha := coalesce(nullif(p_data->>'fecha', '')::date, (now() at time zone 'America/Mexico_City')::date);
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;

  if v_de <> v_vend and not v_todas then
    return jsonb_build_object('ok', false, 'error', 'Solo el dueño abre el reparto de otra persona');
  end if;
  if not exists (select 1 from public.vendedores where id = v_de and activo) then
    return jsonb_build_object('ok', false, 'error', 'Persona no encontrada');
  end if;
  if v_ruta is not null and not exists (select 1 from public.rutas where id = v_ruta and activa) then
    return jsonb_build_object('ok', false, 'error', 'Ruta no encontrada');
  end if;

  select r.id, r.estatus into v_id, v_est
    from public.repartos r
   where r.id_vendedor = v_de and r.fecha = v_fecha and r.estatus = 'abierto';
  if v_id is not null then
    return jsonb_build_object('ok', true, 'idReparto', v_id, 'yaEstaba', true,
                              'cifras', public.reparto_cifras(v_id));
  end if;

  insert into public.repartos (id_vendedor, id_ruta, fecha, abierto_por, notas_apertura)
  values (v_de, v_ruta, v_fecha, v_vend, nullif(p_data->>'notas', ''))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'idReparto', v_id, 'yaEstaba', false,
                            'cifras', public.reparto_cifras(v_id));
end $fn$;
revoke all on function public.abrir_reparto(jsonb) from public;
grant execute on function public.abrir_reparto(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5) cargar_pedidos: se lo llevó de la planta. Idempotente por pedido.
-- ---------------------------------------------------------------------------
create or replace function public.cargar_pedidos(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend bigint; v_rol text; v_todas boolean;
  v_rep bigint; v_rep_row public.repartos%rowtype;
  v_id bigint; v_o public.ordenes%rowtype; v_n int := 0; v_rech jsonb := '[]'::jsonb;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');

  if jsonb_typeof(p_data->'ids') <> 'array' or jsonb_array_length(p_data->'ids') = 0 then
    return jsonb_build_object('ok', false, 'error', 'Sin pedidos');
  end if;
  begin
    v_rep := (p_data->>'idReparto')::bigint;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;

  select * into v_rep_row from public.repartos where id = v_rep;
  if not found then return jsonb_build_object('ok', false, 'error', 'Reparto no encontrado'); end if;
  if v_rep_row.estatus <> 'abierto' then
    return jsonb_build_object('ok', false, 'error', 'El reparto ya está cerrado');
  end if;
  if v_rep_row.id_vendedor <> v_vend and not v_todas then
    return jsonb_build_object('ok', false, 'error', 'No es tu reparto');
  end if;

  for v_id in select (e)::bigint from jsonb_array_elements_text(p_data->'ids') as e loop
    select * into v_o from public.ordenes where id = v_id;
    if not found or not public.reparto_en_alcance(v_vend, v_todas, v_id) then
      v_rech := v_rech || jsonb_build_object('id', v_id, 'motivo', 'No es tuyo');
    elsif v_o.estatus_pedido in ('Entregado', 'Cancelado') then
      v_rech := v_rech || jsonb_build_object('id', v_id, 'motivo', 'Está ' || v_o.estatus_pedido);
    elsif v_o.id_reparto is not null and v_o.id_reparto <> v_rep then
      v_rech := v_rech || jsonb_build_object('id', v_id, 'motivo', 'Ya va en otro reparto');
    elsif v_o.cargado_en is not null and v_o.id_reparto = v_rep then
      null;   -- ya estaba cargado en ESTE reparto: idempotente, no es un rechazo
    else
      update public.ordenes
         set cargado_en = now(), cargado_por = v_vend, id_reparto = v_rep, devuelto_en = null
       where id = v_id;
      v_n := v_n + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'cargados', v_n, 'rechazados', v_rech,
                            'cifras', public.reparto_cifras(v_rep));
end $fn$;
revoke all on function public.cargar_pedidos(jsonb) from public;
grant execute on function public.cargar_pedidos(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6) devolver_pedido: volvió a la planta sin entregarse.
--    NO toca el estatus del pedido, a propósito: devolver no es cancelar, y
--    quién decide qué pasa con ese pedido es una conversación, no un trigger.
-- ---------------------------------------------------------------------------
create or replace function public.devolver_pedido(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend bigint; v_rol text; v_todas boolean;
  v_id bigint; v_o public.ordenes%rowtype;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');

  begin
    v_id := (p_data->>'id')::bigint;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;

  select * into v_o from public.ordenes where id = v_id;
  if not found or not public.reparto_en_alcance(v_vend, v_todas, v_id) then
    return jsonb_build_object('ok', false, 'error', 'No es tuyo');
  end if;
  if v_o.cargado_en is null then
    return jsonb_build_object('ok', false, 'error', 'No se cargó: no puede volver');
  end if;
  if v_o.estatus_pedido = 'Entregado' then
    return jsonb_build_object('ok', false, 'error', 'Ya está entregado');
  end if;

  update public.ordenes set devuelto_en = now() where id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id,
                            'cifras', case when v_o.id_reparto is not null
                                           then public.reparto_cifras(v_o.id_reparto) end);
end $fn$;
revoke all on function public.devolver_pedido(jsonb) from public;
grant execute on function public.devolver_pedido(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7) cerrar_reparto: entregado Y LIQUIDADO son dos hechos. Este es el segundo.
--    Lo calculado sale de `ordenes` y de la caja; lo declarado lo cuenta una
--    persona. La diferencia se guarda; cerrar NO borra nada.
-- ---------------------------------------------------------------------------
create or replace function public.cerrar_reparto(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend bigint; v_rol text; v_todas boolean;
  v_id bigint; v_r public.repartos%rowtype; v_c jsonb;
  v_decl numeric; v_esp numeric; v_dif numeric;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');

  begin
    v_id   := (p_data->>'idReparto')::bigint;
    v_decl := nullif(p_data->>'efectivoDeclarado', '')::numeric;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;
  if v_decl is null then
    return jsonb_build_object('ok', false, 'error', 'Falta el efectivo contado');
  end if;
  if v_decl < 0 then
    return jsonb_build_object('ok', false, 'error', 'El efectivo contado no puede ser negativo');
  end if;

  select * into v_r from public.repartos where id = v_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'Reparto no encontrado'); end if;
  if v_r.estatus = 'cerrado' then
    return jsonb_build_object('ok', false, 'error', 'Ya estaba cerrado', 'idReparto', v_id);
  end if;
  if v_r.id_vendedor <> v_vend and not v_todas then
    return jsonb_build_object('ok', false, 'error', 'No es tu reparto');
  end if;
  -- Quien entrega no se liquida a sí mismo: la segunda mitad del control.
  if v_r.id_vendedor = v_vend and not v_todas then
    return jsonb_build_object('ok', false, 'error',
      'La liquidación la recibe quien se queda el dinero, no quien lo trae');
  end if;

  v_c   := public.reparto_cifras(v_id);
  v_esp := coalesce((v_c->>'efectivoEsperado')::numeric, 0);
  v_dif := v_decl - v_esp;

  update public.repartos
     set estatus            = 'cerrado',
         pedidos_cargados   = (v_c->>'pedidosCargados')::int,
         pedidos_entregados = (v_c->>'pedidosEntregados')::int,
         pedidos_devueltos  = (v_c->>'pedidosDevueltos')::int,
         kg_cargados        = (v_c->>'kgCargados')::numeric,
         efectivo_esperado  = v_esp,
         efectivo_declarado = v_decl,
         diferencia         = v_dif,
         cerrado_por        = v_vend,
         fecha_cierre       = now(),
         notas_cierre       = nullif(p_data->>'notas', '')
   where id = v_id;

  return jsonb_build_object('ok', true, 'idReparto', v_id, 'cifras', v_c,
                            'efectivoEsperado', v_esp, 'efectivoDeclarado', v_decl,
                            'diferencia', v_dif,
                            'cuadra', v_dif = 0);
end $fn$;
revoke all on function public.cerrar_reparto(jsonb) from public;
grant execute on function public.cerrar_reparto(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8) reparto_estado: lo que la pantalla necesita saber de la salida del día.
-- ---------------------------------------------------------------------------
create or replace function public.reparto_estado(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $fn$
declare
  v_vend bigint; v_rol text; v_todas boolean;
  v_de bigint; v_fecha date; v_js jsonb;
begin
  select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'reparto') s;
  if v_vend is null then
    select s.id_vendedor into v_vend from public.sesion_exige_seccion(p_data->>'token', 'entregas') s;
  end if;
  if v_vend is null then return jsonb_build_object('ok', false, 'error', 'No autorizado'); end if;
  select lower(trim(v.rol)) into v_rol from public.vendedores v where v.id = v_vend;
  v_todas := coalesce(v_rol, '') in ('admin', 'administrador');

  begin
    v_de    := coalesce(nullif(p_data->>'idVendedor', '')::bigint, v_vend);
    v_fecha := coalesce(nullif(p_data->>'fecha', '')::date, (now() at time zone 'America/Mexico_City')::date);
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos inválidos');
  end;
  if v_de <> v_vend and not v_todas then
    return jsonb_build_object('ok', false, 'error', 'No autorizado');
  end if;

  select coalesce(jsonb_agg(j order by (j->>'estatus') desc, (j->>'id')::bigint), '[]'::jsonb) into v_js
    from (
      select jsonb_build_object(
               'id', r.id, 'idVendedor', r.id_vendedor, 'persona', v.nombre,
               'idRuta', r.id_ruta, 'ruta', ru.nombre, 'fecha', r.fecha, 'estatus', r.estatus,
               'fechaApertura', r.fecha_apertura, 'fechaCierre', r.fecha_cierre,
               'efectivoDeclarado', r.efectivo_declarado, 'diferencia', r.diferencia,
               'notasCierre', r.notas_cierre,
               'cifras', public.reparto_cifras(r.id)
             ) j
        from public.repartos r
        join public.vendedores v on v.id = r.id_vendedor
        left join public.rutas ru on ru.id = r.id_ruta
       where r.fecha = v_fecha and (v_todas or r.id_vendedor = v_de)
    ) t;

  return jsonb_build_object('ok', true, 'fecha', v_fecha, 'todas', v_todas, 'repartos', v_js);
end $fn$;
revoke all on function public.reparto_estado(jsonb) from public;
grant execute on function public.reparto_estado(jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9) Y el candado de verdad para la función interna.
--
-- MEDIDO el 24 dic 2026 en staging, y vale para TODO el proyecto: un
-- `revoke all on function ... from public` NO cierra nada. El GRANT no viene de
-- PUBLIC: viene de un ALTER DEFAULT PRIVILEGES de `postgres` y de
-- `supabase_admin` que concede X (execute) sobre cada FUNCIÓN nueva
-- directamente a `anon`, `authenticated` y `service_role`:
--
--   postgres f {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,...}
--
-- Comprobado: `repartidor_de` y `reparto_en_alcance` llevan desde septiembre con
-- su `revoke ... from public` puesto y `has_function_privilege('anon', ...)`
-- devuelve TRUE para las dos. Eso explica las 174 funciones que `anon` puede
-- ejecutar en producción (frente M): no es que alguien las concediera, es que
-- nadie puede no concederlas sin revocar a los roles POR NOMBRE.
--
-- Regla 42 corregida: una función nueva no concede EXECUTE «a PUBLIC», lo
-- concede a `anon` y a `authenticated`, y el remedio es revocarles a ellos.
-- ---------------------------------------------------------------------------
revoke all on function public.reparto_cifras(bigint) from anon, authenticated;

-- Las otras cinco SÍ las llama la app con la llave pública y su propia guarda
-- de sesión (`sesion_exige_seccion`), así que su EXECUTE se queda a propósito.
