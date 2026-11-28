-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ La visita se puede registrar sin señal — 28 nov 2026                     ║
-- ║ Frente C · pieza «Modo sin señal: la ruta no se detiene»                 ║
-- ╚══════════════════════════════════════════════════════════════════════════╝
--
-- POR QUE EXISTE. El vendedor pierde cobertura en ruta —sótanos, mercados,
-- bodegas— y hasta hoy la app simplemente fallaba. La decisión de Abraham del
-- 28 nov 2026 fue que la cola de lo que no se puede mandar viva EN EL DATO y no
-- en un service worker, porque un worker no existe en una app nativa y se
-- tiraría entero el día que se migre; una cola que se vacía al volver la red es
-- la misma en web y en nativo.
--
-- DE LAS DOS COSAS QUE EL VENDEDOR HACE EN LA CALLE, UNA YA ERA SEGURA Y LA
-- OTRA NO. `crear_pedido` acepta `idempotencyKey` desde el principio y
-- `ordenes` tiene un UNIQUE en esa columna: reintentar un pedido devuelve el
-- que ya existe. `registrar_visita` no tenía nada de eso, y `visitas` es
-- solo-INSERT: encolarla sin esta migración habría duplicado visitas en cuanto
-- un reintento se solapara con un envío que sí había entrado.
--
-- QUE CAMBIA, EN DOS LÍNEAS:
--   1. `visitas.idempotency_key`, única: mandar dos veces la misma visita
--      registra UNA.
--   2. `ocurrioEn`: la visita se fecha cuando OCURRIÓ, no cuando llegó, porque
--      de `creada_en` dependen `visitadaHoy`, el avance del día y el descanso
--      de 6 días de `ruta_del_dia`.
--
-- EL CUERPO DE LA FUNCIÓN SALE DEL QUE ESTÁ DESPLEGADO, no de un archivo de
-- migración viejo: se bajó de `pg_proc` y producción y staging tenían el MISMO
-- md5, así que hay un solo cuerpo
-- que parchear y ninguna divergencia que pisar. Es la misma comprobación que se
-- hizo antes de tocar `validar_vendedor_pin` el 27 nov.
--
-- `create or replace` con la MISMA firma conserva los GRANT. Si se cambiara la
-- firma habría que repetirlos y revocar la vieja (la cicatriz de
-- `promocion_mejor`).

alter table public.visitas
  add column if not exists idempotency_key text;

-- Parcial: las visitas de siempre no traen llave y no deben chocar entre ellas
-- por ser todas NULL.
create unique index if not exists visitas_idempotency_key_uniq
  on public.visitas (idempotency_key)
  where idempotency_key is not null;

comment on column public.visitas.idempotency_key is
  'Llave de la cola del modo sin senal: mandar dos veces la misma visita registra UNA.';

create or replace function public.registrar_visita(p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_anaquel integer;   -- piezas en el anaquel (motor comercial, tarea 2)
  v_llave   text := nullif(trim(coalesce(p_data->>'idempotencyKey', '')), '');
  v_cuando  timestamptz;
  v_vend    bigint;
  v_nom     text;
  v_idp     bigint;
  v_idc     bigint;
  v_res     text := coalesce(p_data->>'resultado', '');
  v_nota    text := nullif(trim(coalesce(p_data->>'nota', '')), '');
  v_lat     double precision;
  v_lng     double precision;
  v_prec    double precision;
  v_p       public.prospectos%rowtype;
  v_c       public.clientes%rowtype;
  v_clat    double precision;
  v_clng    double precision;
  v_dist    integer;
  v_fuera   boolean;
  v_ruta    bigint;
  v_id      bigint;
  v_estatus text;
begin
  -- Cuantas piezas le quedan en el anaquel. Opcional: si no viene o no es numero, queda NULL y
  -- la visita se registra igual. Un 0 significaria «anaquel vacio», que es un dato distinto de
  -- «no lo preguntaron».
  begin
    v_anaquel := nullif(btrim(coalesce(p_data->>'piezasEnAnaquel','')), '')::integer;
  exception when others then
    v_anaquel := null;
  end;
  select s.id_vendedor into v_vend
    from public.sesion_exige_seccion(p_data->>'token', 'prospeccion') s;
  if v_vend is null then
    return jsonb_build_object('ok', false, 'error', 'No autorizado');
  end if;

  if public.resultado_visita_etiqueta(v_res) is null then
    return jsonb_build_object('ok', false, 'error', 'Resultado inválido');
  end if;

  begin
    v_idp  := nullif(p_data->>'idProspecto', '')::bigint;
    v_idc  := nullif(p_data->>'idCliente', '')::bigint;
    v_lat  := nullif(p_data->>'lat', '')::double precision;
    v_lng  := nullif(p_data->>'lng', '')::double precision;
    v_prec := nullif(p_data->>'precision', '')::double precision;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Datos de la visita inválidos');
  end;

  if v_idp is null and v_idc is null then
    return jsonb_build_object('ok', false, 'error', 'Falta el prospecto o el cliente');
  end if;
  if v_lat is null or v_lng is null then
    return jsonb_build_object('ok', false, 'error', 'Falta la ubicación: sin ubicación no se registra la visita');
  end if;
  if v_lat not between -90 and 90 or v_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'error', 'Ubicación inválida');
  end if;
  select nombre into v_nom from public.vendedores where id = v_vend;

  -- ── Modo sin señal (28 nov 2026) ──────────────────────────────────────
  -- IDEMPOTENCIA. `visitas` es solo-INSERT, así que una visita mandada dos
  -- veces serían dos visitas: subiría `num_visitas`, movería el descanso de
  -- 6 días y contaría doble en el avance del día. `crear_pedido` ya tenía su
  -- llave desde el principio y por eso encolar un pedido era seguro; la
  -- visita no la tenía, y sin esto la cola sería una máquina de duplicarlas.
  -- Devuelve la que ya existe, como hace `crear_pedido`.
  if v_llave is not null then
    select id into v_id from public.visitas where idempotency_key = v_llave limit 1;
    if v_id is not null then
      return jsonb_build_object('ok', true, 'idVisita', v_id, 'duplicado', true,
        'resultado', v_res, 'etiqueta', public.resultado_visita_etiqueta(v_res));
    end if;
  end if;

  -- CUÁNDO OCURRIÓ, que no es cuándo llegó. Una visita registrada a las 11:00
  -- en un sótano y mandada a las 14:00 ocurrió a las 11:00: de `creada_en`
  -- dependen `visitadaHoy`, el avance del día y el descanso de 6 días de
  -- `ruta_del_dia`. Fecharla al llegar es escribir que el vendedor estuvo
  -- donde no estaba a esa hora.
  --
  -- EL RELOJ LO PONE EL TELÉFONO y no hay otra opción —el servidor no estaba
  -- ahí—, así que se acota en vez de creerle: nada del futuro (más de 5 min,
  -- que es holgura de reloj desajustado) y nada de hace más de 48 h. Fuera de
  -- esa ventana NO se arregla en silencio: se RECHAZA, la cola lo marca y la
  -- pantalla lo enseña (regla 11). Una visita de hace tres días que nadie
  -- mandó es una anomalía que tiene que ver una persona, no un dato que
  -- corregir solo.
  begin
    v_cuando := coalesce(nullif(p_data->>'ocurrioEn', '')::timestamptz, now());
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'Fecha de la visita inválida');
  end;
  if v_cuando > now() + interval '5 minutes' then
    return jsonb_build_object('ok', false, 'error', 'fecha_en_el_futuro');
  end if;
  if v_cuando < now() - interval '48 hours' then
    return jsonb_build_object('ok', false, 'error', 'visita_demasiado_vieja');
  end if;

  -- ── Visita a cliente (sin prospecto) ──
  if v_idp is null then
    if v_res not in ('pedido', 'no_necesita', 'no_estaba') then
      return jsonb_build_object('ok', false, 'error', 'Resultado inválido para un cliente');
    end if;
    select * into v_c from public.clientes where id = v_idc;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'Cliente no encontrado');
    end if;
    v_clat := coalesce(v_c.latitud::double precision,
      case when v_c.coordenadas ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*,\s*-?[0-9]+(\.[0-9]+)?\s*$'
           then split_part(v_c.coordenadas, ',', 1)::double precision end);
    v_clng := coalesce(v_c.longitud::double precision,
      case when v_c.coordenadas ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*,\s*-?[0-9]+(\.[0-9]+)?\s*$'
           then split_part(v_c.coordenadas, ',', 2)::double precision end);
    if v_clat is not null and v_clng is not null then
      v_dist  := public.distancia_metros(v_lat, v_lng, v_clat, v_clng);
      v_fuera := v_dist > 100;
    end if;
    insert into public.visitas (id_prospecto, id_cliente, id_vendedor, nombre_vendedor, id_ruta,
                                resultado, nota, lat, lng, precision_metros, distancia_metros, fuera_del_punto, piezas_en_anaquel, idempotency_key, creada_en)
    values (null, v_idc, v_vend, v_nom, v_c.id_ruta, v_res, v_nota, v_lat, v_lng, v_prec, v_dist, v_fuera, v_anaquel, v_llave, v_cuando)
    returning id into v_id;
    return jsonb_build_object('ok', true, 'idVisita', v_id, 'resultado', v_res,
      'etiqueta', public.resultado_visita_etiqueta(v_res), 'estatus', null,
      'distanciaMetros', v_dist, 'fueraDelPunto', v_fuera, 'idRuta', v_c.id_ruta);
  end if;

  -- ── Visita a prospecto (igual que en E1) ──
  if v_res in ('pedido', 'no_necesita') then
    return jsonb_build_object('ok', false, 'error', 'Resultado inválido para un prospecto');
  end if;

  select * into v_p from public.prospectos where id = v_idp for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Prospecto no encontrado');
  end if;
  if v_p.estatus = 'descartado' then
    return jsonb_build_object('ok', false, 'error', 'El prospecto está descartado; reactívalo para registrar otra visita');
  end if;

  if v_res = 'convertido' then
    if v_idc is null then
      return jsonb_build_object('ok', false, 'error', 'Falta el cliente convertido');
    end if;
    if v_p.estatus <> 'convertido' or v_p.id_cliente_convertido is distinct from v_idc then
      return jsonb_build_object('ok', false, 'error', 'El prospecto no está convertido en ese cliente');
    end if;
  else
    v_idc := null;
  end if;

  if v_p.latitud is not null and v_p.longitud is not null then
    v_dist  := public.distancia_metros(v_lat, v_lng, v_p.latitud::double precision, v_p.longitud::double precision);
    v_fuera := v_dist > 100;
  end if;

  v_ruta := public.ruta_para(nullif(regexp_replace(coalesce(v_p.codigo_postal, ''), '[^0-9]', '', 'g'), ''), v_p.colonia);

  insert into public.visitas (id_prospecto, id_cliente, id_vendedor, nombre_vendedor, id_ruta,
                              resultado, nota, lat, lng, precision_metros, distancia_metros, fuera_del_punto, piezas_en_anaquel, idempotency_key, creada_en)
  values (v_idp, v_idc, v_vend, v_nom, v_ruta, v_res, v_nota, v_lat, v_lng, v_prec, v_dist, v_fuera, v_anaquel, v_llave, v_cuando)
  returning id into v_id;

  v_estatus := case
    when v_res in ('no_le_interesa', 'ya_no_existe') then 'descartado'
    when v_p.estatus = 'convertido' then 'convertido'
    else 'contactado'
  end;

  -- `notas` NO se toca: la nota de la visita vive en la visita.
  update public.prospectos set
    estatus             = v_estatus,
    fecha_visita        = v_cuando,
    num_visitas         = coalesce(num_visitas, 0) + 1,
    id_vendedor         = v_vend,
    nombre_vendedor     = v_nom,
    motivo_descarte     = case when v_estatus = 'descartado' then public.resultado_visita_etiqueta(v_res) else motivo_descarte end,
    fecha_descarte      = case when v_estatus = 'descartado' then now() else fecha_descarte end,
    fecha_actualizacion = now()
  where id = v_idp;

  return jsonb_build_object('ok', true, 'idVisita', v_id, 'resultado', v_res,
    'etiqueta', public.resultado_visita_etiqueta(v_res), 'estatus', v_estatus,
    'distanciaMetros', v_dist, 'fueraDelPunto', v_fuera, 'idRuta', v_ruta);
end $fn$;

-- Las mismas dos cerraduras que tenía (regla 41: RLS y GRANT son distintas, y
-- una función nueva concede EXECUTE a PUBLIC por omisión — regla 42).
revoke all on function public.registrar_visita(jsonb) from public;
grant execute on function public.registrar_visita(jsonb) to anon, authenticated;
