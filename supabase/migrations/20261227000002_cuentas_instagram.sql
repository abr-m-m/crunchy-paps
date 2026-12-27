-- 20261227000002_cuentas_instagram.sql
-- El dueño maneja por WhatsApp la lista de cuentas de Instagram que se vigilan.
-- Abraham, 27 dic 2026: «Sí, constrúyelo». Diseño: cambios/2026-12-27-cuentas-de-instagram.md
--
-- Quien comprueba que Meta deje leer una cuenta es api/whatsapp.js, ANTES de llamar aqui: la base no sale a internet.
-- Quitar no borra: `activa = false`. Asi se puede regresar y no se pierde lo ya leido.
--
-- Va despues de 20261227000001. Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; produccion con permiso.

create or replace function public.ig_cuentas_ver(p_telefono text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  return (with u as (
      select c.usuario, c.grupo, c.estado, c.activa,
        (select m.mediana from ig_medios m where m.usuario = c.usuario order by m.leido_en desc limit 1) normal,
        (select count(distinct m.id_medio) from ig_medios m where m.usuario = c.usuario and m.razon >= 3
           and m.sospecha_pago is not true and m.publicado_en >= now() - interval '30 days') disparados
      from ig_cuentas c where c.grupo <> 'propia')
    select jsonb_build_object('ok', true, 'cuantas', count(*) filter (where activa and estado = 'ok'), 'tope', 70,
      'cuentas', coalesce(jsonb_agg(jsonb_build_object('usuario', usuario, 'tema', grupo, 'vistasNormales', round(normal),
        'disparadosEnUnMes', disparados) order by grupo, normal desc nulls last, usuario) filter (where activa and estado = 'ok'), '[]'::jsonb),
      'noSePuedenLeer', coalesce(jsonb_agg(usuario order by usuario) filter (where activa and estado <> 'ok'), '[]'::jsonb),
      'quitadas', coalesce(jsonb_agg(usuario order by usuario) filter (where not activa), '[]'::jsonb)) from u);
end;
$fn$;

create or replace function public.ig_cuenta_poner(p_telefono text, p_usuario text, p_grupo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v ig_cuentas%rowtype; n int;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if p_usuario is null or p_usuario !~ '^[a-z0-9._]{1,30}$' then return jsonb_build_object('ok', false, 'error', 'usuario_invalido'); end if;
  if p_grupo is null or p_grupo not in ('local', 'grande', 'cdmx', 'comida', 'humor', 'deporte', 'autos', 'dinero', 'oficio') then
    return jsonb_build_object('ok', false, 'error', 'tema_invalido');
  end if;
  perform pg_advisory_xact_lock(hashtext('ig_cuentas'));
  select * into v from ig_cuentas where usuario = p_usuario;
  if v.grupo = 'propia' then return jsonb_build_object('ok', false, 'error', 'es_la_propia'); end if;
  select count(*) into n from ig_cuentas where activa and grupo <> 'propia' and estado in ('ok', 'por_comprobar', 'sin_datos');
  if v.usuario is not null and v.activa and v.estado = 'ok' then
    update ig_cuentas set grupo = p_grupo where usuario = p_usuario;
    return jsonb_build_object('ok', true, 'usuario', p_usuario, 'tema', p_grupo, 'yaEstaba', true,
      'cuantas', (select count(*) from ig_cuentas where activa and grupo <> 'propia' and estado = 'ok'));
  end if;
  -- El tope no es un gusto: se leen 7 al dia y la semana usa lo leido en 10 dias. La numero 71 no llegaria a tiempo.
  if n - (case when v.activa and v.estado in ('por_comprobar', 'sin_datos') then 1 else 0 end) >= 70 then
    return jsonb_build_object('ok', false, 'error', 'lista_llena');
  end if;
  -- `revisada_en` null = va primero en la lectura de mañana.
  insert into ig_cuentas (usuario, grupo, estado, nota)
  values (p_usuario, p_grupo, 'ok', 'agregada por WhatsApp el ' || (now() at time zone 'America/Mexico_City')::date)
  on conflict (usuario) do update set activa = true, estado = 'ok', grupo = excluded.grupo, revisada_en = null, nota = excluded.nota;
  select count(*) into n from ig_cuentas where activa and grupo <> 'propia' and estado = 'ok';
  return jsonb_build_object('ok', true, 'usuario', p_usuario, 'tema', p_grupo, 'yaEstaba', false, 'cuantas', n);
end;
$fn$;

create or replace function public.ig_cuenta_quitar(p_telefono text, p_usuario text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare n int;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  update ig_cuentas set activa = false,
    nota = 'quitada por WhatsApp el ' || (now() at time zone 'America/Mexico_City')::date
   where usuario = p_usuario and activa and grupo <> 'propia';
  if not found then return jsonb_build_object('ok', false, 'error', 'no_esta'); end if;
  select count(*) into n from ig_cuentas where activa and grupo <> 'propia' and estado = 'ok';
  return jsonb_build_object('ok', true, 'usuario', p_usuario, 'cuantas', n);
end;
$fn$;

-- Supabase concede EXECUTE por nombre a anon y authenticated: se revoca por nombre (regla 42).
revoke all on function public.ig_cuentas_ver(text)              from public, anon, authenticated;
revoke all on function public.ig_cuenta_poner(text, text, text) from public, anon, authenticated;
revoke all on function public.ig_cuenta_quitar(text, text)      from public, anon, authenticated;
grant execute on function public.ig_cuentas_ver(text)              to service_role;
grant execute on function public.ig_cuenta_poner(text, text, text) to service_role;
grant execute on function public.ig_cuenta_quitar(text, text)      to service_role;

-- ── El conteo de /radar decia la LISTA (45), no lo LEIDO (13 el primer dia) ──────────
-- Mismo cuerpo que 20261227000001, salvo las dos cuentas: los 10 dias son los que usa la semana.
create or replace function public.ig_semana_guardar(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_lunes date := (p_data->>'lunes')::date;
  v_hoy   date := (now() at time zone 'America/Mexico_City')::date;
  v_n     int;
begin
  perform pg_advisory_xact_lock(hashtext('ig_semana'));
  if exists (select 1 from ig_propuestas where lunes = v_lunes) then
    return jsonb_build_object('ok', false, 'error', 'ya_existe');
  end if;

  insert into ig_propuestas (lunes, dia, tema, por_que, enlace, cuenta, audiencia, sabor, frases, tomas, publicacion)
  select v_lunes, (x->>'dia')::date, x->>'tema', x->>'porQue', x->>'enlace', x->>'cuenta', x->>'audiencia',
         x->>'sabor', x->'frases', x->'tomas', x->>'publicacion'
    from jsonb_array_elements(p_data->'propuestas') with ordinality t(x, n) order by n;
  get diagnostics v_n = row_count;

  if (select count(distinct dia) from ig_propuestas where lunes = v_lunes) <> 7 then
    raise exception 'la semana no trae los siete dias';
  end if;

  insert into ig_informes (fecha, desde, hasta, cuentas_leidas, cuentas_fallidas, destacados, texto, tokens)
  values (v_hoy, (p_data->>'desde')::date, v_hoy,
    (select count(distinct usuario) from ig_medios where leido_en >= now() - interval '10 days'),
    (select count(*) from ig_cuentas where activa and estado in ('no_existe', 'no_es_negocio', 'sin_datos') and revisada_en >= now() - interval '10 days'),
    coalesce(p_data->'destacados', '[]'::jsonb), p_data->>'lectura', (p_data->>'tokens')::int)
  on conflict (fecha) do update set desde = excluded.desde, hasta = excluded.hasta, cuentas_leidas = excluded.cuentas_leidas,
    cuentas_fallidas = excluded.cuentas_fallidas, destacados = excluded.destacados, texto = excluded.texto, tokens = excluded.tokens;

  delete from ig_medios where leido_en < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'guardadas', v_n, 'costoUsd', public.wa_costo(p_data->'uso'));
end;
$fn$;

update public.ig_informes i set
  cuentas_leidas = (select count(distinct usuario) from ig_medios where leido_en >= i.fecha - 10 and leido_en < i.fecha + 1),
  cuentas_fallidas = (select count(*) from ig_cuentas where activa and estado in ('no_existe', 'no_es_negocio', 'sin_datos')
    and revisada_en >= i.fecha - 10 and revisada_en < i.fecha + 1)
 where i.fecha = '2026-12-27';
