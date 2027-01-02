-- 20270101000001_comentarios_instagram.sql
-- Que le dicen a Crunchy Paps en Instagram, y que hace hablar a la gente en las marcas de botana.
-- Abraham, 1 ene 2027: «Sí, constrúyelo». Diseño: cambios/2027-01-01-sentimiento-instagram.md
--
-- SOLO LEE de Instagram y propone: nadie contesta un comentario desde aqui. Meta no dice quien escribio
-- cada comentario, asi que tampoco hay nombre que guardar.
--
-- Va despues de 20261227000002. Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; produccion con permiso.

-- ── 1. Lo que nos dicen ─────────────────────────────────────────────────────
create table if not exists public.ig_comentarios (
  id_comentario text        primary key,
  id_medio      text        not null,
  enlace        text,
  publicacion   text,
  texto         text        not null,
  escrito_en    timestamptz not null,
  respuestas    int         not null default 0,
  clase         text        not null check (clase in ('elogio', 'antojo', 'pregunta', 'queja', 'otro')),
  sugerida      text,
  avisado_en    timestamptz,
  atendido_en   timestamptz,
  creado_en     timestamptz not null default now()
);
create index if not exists ix_ig_comentarios_escrito on public.ig_comentarios (escrito_en desc);

-- ── 2. Botana, una fila por semana ──────────────────────────────────────────
create table if not exists public.ig_botana (
  lunes         date        primary key check (extract(isodow from lunes) = 1),
  cuentas       jsonb       not null,
  publicaciones jsonb       not null default '[]'::jsonb,
  lectura       text        not null,
  creado_en     timestamptz not null default now()
);

alter table public.ig_comentarios enable row level security;
alter table public.ig_botana      enable row level security;
revoke all on table public.ig_comentarios from anon, authenticated;
revoke all on table public.ig_botana      from anon, authenticated;

-- ── 3. El tema «botana» ─────────────────────────────────────────────────────
alter table public.ig_cuentas drop constraint if exists ig_cuentas_grupo_check;
alter table public.ig_cuentas add constraint ig_cuentas_grupo_check check (grupo in
  ('artesanal', 'local', 'grande', 'propia', 'cdmx', 'comida', 'humor', 'deporte', 'autos', 'dinero', 'oficio', 'botana'));
update public.ig_cuentas set grupo = 'botana' where usuario in ('papassabritas', 'ruffles_mx', 'tajinmexico') and grupo = 'grande';

-- Mismo cuerpo que 20261227000002, con «botana» en la lista.
create or replace function public.ig_cuenta_poner(p_telefono text, p_usuario text, p_grupo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v ig_cuentas%rowtype; n int;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if p_usuario is null or p_usuario !~ '^[a-z0-9._]{1,30}$' then return jsonb_build_object('ok', false, 'error', 'usuario_invalido'); end if;
  if p_grupo is null or p_grupo not in ('botana', 'local', 'grande', 'cdmx', 'comida', 'humor', 'deporte', 'autos', 'dinero', 'oficio') then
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

-- ── 4. Guardar ──────────────────────────────────────────────────────────────
-- Uno ya conocido solo cambia su cuenta de respuestas: la clase y lo atendido no se pisan.
create or replace function public.ig_comentarios_guardar(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_n int; v_r int;
begin
  insert into ig_comentarios (id_comentario, id_medio, enlace, publicacion, texto, escrito_en, respuestas, clase, sugerida)
  select x->>'id', x->>'idMedio', x->>'enlace', x->>'publicacion', x->>'texto', (x->>'escrito')::timestamptz,
         coalesce((x->>'respuestas')::int, 0), x->>'clase', x->>'sugerida'
    from jsonb_array_elements(coalesce(p_data->'nuevos', '[]'::jsonb)) x
  on conflict (id_comentario) do nothing;
  get diagnostics v_n = row_count;
  update ig_comentarios c set respuestas = (x->>'respuestas')::int
    from jsonb_array_elements(coalesce(p_data->'vistos', '[]'::jsonb)) x
   where c.id_comentario = x->>'id' and c.respuestas <> (x->>'respuestas')::int;
  get diagnostics v_r = row_count;
  return jsonb_build_object('ok', true, 'nuevos', v_n, 'actualizados', v_r, 'costoUsd', public.wa_costo(p_data->'uso'));
end;
$fn$;

create or replace function public.ig_botana_guardar(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  insert into ig_botana (lunes, cuentas, publicaciones, lectura)
  values ((p_data->>'lunes')::date, p_data->'cuentas', coalesce(p_data->'publicaciones', '[]'::jsonb), p_data->>'lectura')
  on conflict (lunes) do nothing;
  return jsonb_build_object('ok', true, 'costoUsd', public.wa_costo(p_data->'uso'));
end;
$fn$;

-- ── 5. Leer: la misma forma para WhatsApp y para /radar ─────────────────────
-- PENDIENTE = pregunta o queja sin ninguna respuesta debajo, que no marco como atendida. Lo que ya tenia mas de un
-- mes cuando se leyo por primera vez no es un pendiente: es historia, y se cuenta en los totales.
create or replace function public.ig_comentarios_pendientes() returns setof public.ig_comentarios
language sql stable security definer set search_path = public, pg_temp as $fn$
  select * from ig_comentarios where clase in ('pregunta', 'queja') and respuestas = 0 and atendido_en is null
     and escrito_en >= creado_en - interval '30 days' order by (clase = 'queja') desc, escrito_en desc;
$fn$;

create or replace function public.ig_comentarios_resumen() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $fn$
  select jsonb_build_object(
    'total', (select count(*) from ig_comentarios),
    'desde', (select min((escrito_en at time zone 'America/Mexico_City')::date) from ig_comentarios),
    'porClase', (select coalesce(jsonb_object_agg(clase, n), '{}'::jsonb) from (select clase, count(*) n from ig_comentarios group by 1) t),
    'pendientes', (select coalesce(jsonb_agg(jsonb_build_object('id', id_comentario, 'clase', clase, 'texto', texto, 'sugerida', sugerida,
        'enlace', enlace, 'publicacion', publicacion, 'fecha', (escrito_en at time zone 'America/Mexico_City')::date)), '[]'::jsonb)
      from public.ig_comentarios_pendientes()),
    'ultimos', (select coalesce(jsonb_agg(jsonb_build_object('clase', clase, 'texto', texto, 'enlace', enlace, 'respuestas', respuestas,
        'fecha', (escrito_en at time zone 'America/Mexico_City')::date) order by escrito_en desc), '[]'::jsonb)
      from (select * from ig_comentarios order by escrito_en desc limit 12) u));
$fn$;

create or replace function public.ig_botana_ultima() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $fn$
  select jsonb_build_object('leidoEl', (creado_en at time zone 'America/Mexico_City')::date, 'cuentas', cuentas,
    'publicaciones', publicaciones, 'lectura', lectura) from ig_botana order by lunes desc limit 1;
$fn$;

-- ── 6. Desde WhatsApp, solo el dueño ────────────────────────────────────────
create or replace function public.ig_comentarios_ver(p_telefono text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  return jsonb_build_object('ok', true, 'comentarios', public.ig_comentarios_resumen(), 'botana', public.ig_botana_ultima());
end;
$fn$;

create or replace function public.ig_comentario_listo(p_telefono text, p_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v text;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  update ig_comentarios set atendido_en = now() where id_comentario = p_id and atendido_en is null returning texto into v;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_esta'); end if;
  return jsonb_build_object('ok', true, 'texto', v, 'quedan', (select count(*) from public.ig_comentarios_pendientes()));
end;
$fn$;

-- El aviso va pegado a la siguiente respuesta del agente: WhatsApp solo entrega texto libre a quien escribio en las
-- ultimas 24 h. Se marca DESPUES de entregarlo (`p_ids`); leerlo no marca nada.
create or replace function public.ig_comentarios_avisar(p_telefono text, p_ids text[] default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if p_ids is not null then
    update ig_comentarios set avisado_en = now() where id_comentario = any(p_ids) and avisado_en is null;
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', true, 'porAvisar', (select coalesce(jsonb_agg(jsonb_build_object('id', id_comentario, 'clase', clase,
    'texto', texto)), '[]'::jsonb) from public.ig_comentarios_pendientes() where avisado_en is null));
end;
$fn$;

-- ── 7. /radar tambien lo enseña ─────────────────────────────────────────────
-- Mismo cuerpo que 20261227000001, con las dos claves nuevas.
create or replace function public.radar_informe(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_fecha date := nullif(p_data->>'fecha', '')::date;
  v_inf jsonb; v_cue jsonb; v_fechas jsonb;
begin
  if not public.sesion_es_dueno(p_data->>'token') then
    return jsonb_build_object('ok', false, 'error', 'No autorizado');
  end if;
  select to_jsonb(i) into v_inf from public.ig_informes i
   where v_fecha is null or i.fecha = v_fecha order by i.fecha desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('usuario', c.usuario, 'grupo', c.grupo, 'estado', c.estado,
           'activa', c.activa, 'nota', c.nota, 'revisadaEn', c.revisada_en) order by c.grupo, c.usuario), '[]'::jsonb)
    into v_cue from public.ig_cuentas c;
  select coalesce(jsonb_agg(f.fecha order by f.fecha desc), '[]'::jsonb) into v_fechas
    from (select fecha from public.ig_informes order by fecha desc limit 26) f;
  return jsonb_build_object('ok', true, 'informe', v_inf, 'cuentas', v_cue, 'fechas', v_fechas,
    'semanas', public.ig_semanas_vigentes(),
    'comentarios', public.ig_comentarios_resumen(), 'botana', public.ig_botana_ultima());
end;
$fn$;

-- ── 8. Quien puede: por NOMBRE de rol (regla 42) ────────────────────────────
revoke all on function public.ig_comentarios_guardar(jsonb)        from public, anon, authenticated;
revoke all on function public.ig_botana_guardar(jsonb)             from public, anon, authenticated;
revoke all on function public.ig_comentarios_pendientes()          from public, anon, authenticated;
revoke all on function public.ig_comentarios_resumen()             from public, anon, authenticated;
revoke all on function public.ig_botana_ultima()                   from public, anon, authenticated;
revoke all on function public.ig_comentarios_ver(text)             from public, anon, authenticated;
revoke all on function public.ig_comentario_listo(text, text)      from public, anon, authenticated;
revoke all on function public.ig_comentarios_avisar(text, text[])  from public, anon, authenticated;
revoke all on function public.ig_cuenta_poner(text, text, text)    from public, anon, authenticated;
grant execute on function public.ig_comentarios_guardar(jsonb)        to service_role;
grant execute on function public.ig_botana_guardar(jsonb)             to service_role;
grant execute on function public.ig_comentarios_ver(text)             to service_role;
grant execute on function public.ig_comentario_listo(text, text)      to service_role;
grant execute on function public.ig_comentarios_avisar(text, text[])  to service_role;
grant execute on function public.ig_cuenta_poner(text, text, text)    to service_role;

update public.agentes set que_hace = 'Lee unas cuantas cuentas y los comentarios propios cada dia. Los viernes propone la semana y dice que hizo comentar a la gente en botana. No publica ni contesta.'
 where clave = 'radar';
