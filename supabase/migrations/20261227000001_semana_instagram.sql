-- 20261227000001_semana_instagram.sql
-- Nivel 2 del agente de Instagram: PROPONE la semana. No publica, no comenta.
-- Abraham, 27 dic 2026: «Sí, constrúyelo». Diseño: cambios/2026-12-27-la-semana-de-instagram.md
--
-- Se apoya en las tablas del radar (20261113000002), que tiene que estar aplicada ANTES.
-- El barrido es repartido: Meta corta por APP, y es la misma app del agente de WhatsApp.
--
-- Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; produccion con permiso.

-- ── 1. Sin nicho: mas sectores ──────────────────────────────────────────────
alter table public.ig_cuentas drop constraint if exists ig_cuentas_grupo_check;
alter table public.ig_cuentas add constraint ig_cuentas_grupo_check check (grupo in
  ('artesanal', 'local', 'grande', 'propia', 'cdmx', 'comida', 'humor', 'deporte', 'autos', 'dinero', 'oficio'));

-- ── 2. Cada lectura guarda su cuenta HECHA ──────────────────────────────────
-- La razon y la sospecha las calcula `analizarCuenta` (api/ig-radar.js) al leer. Repetir la
-- mediana aqui en SQL serian dos calculos de lo mismo (regla 63).
alter table public.ig_medios add column if not exists razon numeric;
alter table public.ig_medios add column if not exists mediana numeric;
alter table public.ig_medios add column if not exists sospecha_pago boolean;
-- Hay cuentas que esconden sus «me gusta»: eso es «no se sabe», no cero.
alter table public.ig_medios alter column me_gusta drop not null, alter column me_gusta drop default;
alter table public.ig_medios alter column comentarios drop not null, alter column comentarios drop default;

-- ── 3. Las propuestas ───────────────────────────────────────────────────────
-- Una fila por idea. `dia` null = de reserva: entra sola cuando el rechaza una.
-- Un «no» NO se borra: es lo que le enseña al agente que no proponer la semana siguiente.
create table if not exists public.ig_propuestas (
  id           bigserial primary key,
  lunes        date        not null check (extract(isodow from lunes) = 1),
  dia          date        check (dia between lunes and lunes + 6),
  tema         text        not null,
  por_que      text        not null,
  enlace       text,
  cuenta       text,
  audiencia    text,
  sabor        text,
  frases       jsonb       not null,
  tomas        jsonb       not null,
  publicacion  text        not null,
  decision     text        check (decision in ('si', 'no')),
  nota         text,
  decidida_en  timestamptz,
  creada_en    timestamptz not null default now()
);
create unique index if not exists ux_ig_propuestas_dia on public.ig_propuestas (dia)
  where dia is not null and decision is distinct from 'no';
create index if not exists ix_ig_propuestas_lunes on public.ig_propuestas (lunes);

alter table public.ig_propuestas enable row level security;
revoke all on table public.ig_propuestas from anon, authenticated;

-- ── 4. Guardar la semana: todo o nada ───────────────────────────────────────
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
    (select count(*) from ig_cuentas where activa and estado = 'ok'),
    (select count(*) from ig_cuentas where activa and estado in ('no_existe', 'no_es_negocio', 'sin_datos')),
    coalesce(p_data->'destacados', '[]'::jsonb), p_data->>'lectura', (p_data->>'tokens')::int)
  on conflict (fecha) do update set desde = excluded.desde, hasta = excluded.hasta, cuentas_leidas = excluded.cuentas_leidas,
    cuentas_fallidas = excluded.cuentas_fallidas, destacados = excluded.destacados, texto = excluded.texto, tokens = excluded.tokens;

  delete from ig_medios where leido_en < now() - interval '90 days';
  return jsonb_build_object('ok', true, 'guardadas', v_n, 'costoUsd', public.wa_costo(p_data->'uso'));
end;
$fn$;

-- ── 5. Leerla: la misma forma para WhatsApp y para /radar ───────────────────
create or replace function public.ig_semanas_vigentes() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $fn$
  with h as (select (now() at time zone 'America/Mexico_City')::date hoy)
  select coalesce(jsonb_agg(s order by s->>'lunes'), '[]'::jsonb) from (
    select jsonb_build_object('lunes', p.lunes,
      'dias', coalesce(jsonb_agg(jsonb_build_object('dia', p.dia, 'tema', p.tema, 'porQue', p.por_que,
          'enlace', p.enlace, 'cuenta', p.cuenta, 'audiencia', p.audiencia, 'sabor', p.sabor, 'frases', p.frases,
          'tomas', p.tomas, 'publicacion', p.publicacion, 'decision', p.decision, 'nota', p.nota) order by p.dia)
        filter (where p.dia is not null and p.decision is distinct from 'no'), '[]'::jsonb),
      'reservas', count(*) filter (where p.dia is null)) s
    from ig_propuestas p, h where p.lunes + 6 >= h.hoy group by p.lunes) t;
$fn$;

create or replace function public.ig_semana_ver(p_telefono text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  return jsonb_build_object('ok', true, 'semanas', public.ig_semanas_vigentes(),
    'lectura', (select texto from ig_informes order by fecha desc limit 1),
    'cuentasVigiladas', (select count(*) from ig_cuentas where activa and estado = 'ok'));
end;
$fn$;

-- ── 6. El decide ────────────────────────────────────────────────────────────
create or replace function public.ig_semana_decidir(p_telefono text, p_dia date, p_decision text, p_nota text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v ig_propuestas%rowtype;
  n ig_propuestas%rowtype;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if p_decision is null or p_decision not in ('si', 'no', 'pendiente') then
    return jsonb_build_object('ok', false, 'error', 'decision_invalida');
  end if;
  perform pg_advisory_xact_lock(hashtext('ig_semana'));
  select * into v from ig_propuestas where dia = p_dia and decision is distinct from 'no' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'sin_propuesta'); end if;

  update ig_propuestas set decision = nullif(p_decision, 'pendiente'), decidida_en = now(),
    nota = coalesce(nullif(trim(p_nota), ''), nota) where id = v.id;
  if p_decision <> 'no' then
    return jsonb_build_object('ok', true, 'dia', p_dia, 'tema', v.tema, 'decision', p_decision);
  end if;

  -- El hueco lo llena la primera de reserva de ESA semana.
  update ig_propuestas set dia = p_dia where id =
    (select id from ig_propuestas where lunes = v.lunes and dia is null order by id limit 1) returning * into n;
  return jsonb_build_object('ok', true, 'dia', p_dia, 'tema', v.tema, 'decision', 'no',
    'ahora', case when n.id is null then null else jsonb_build_object('tema', n.tema, 'porQue', n.por_que,
      'enlace', n.enlace, 'frases', n.frases, 'tomas', n.tomas, 'publicacion', n.publicacion, 'sabor', n.sabor) end,
    'reservasQueQuedan', (select count(*) from ig_propuestas where lunes = v.lunes and dia is null));
end;
$fn$;

-- ── 7. /radar tambien la enseña ─────────────────────────────────────────────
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
    'semanas', public.ig_semanas_vigentes());
end;
$fn$;

-- ── 8. Quien puede: por NOMBRE de rol (regla 42) ────────────────────────────
revoke all on function public.ig_semana_guardar(jsonb)                    from public, anon, authenticated;
revoke all on function public.ig_semanas_vigentes()                       from public, anon, authenticated;
revoke all on function public.ig_semana_ver(text)                         from public, anon, authenticated;
revoke all on function public.ig_semana_decidir(text, date, text, text)   from public, anon, authenticated;
grant execute on function public.ig_semana_guardar(jsonb)                  to service_role;
grant execute on function public.ig_semana_ver(text)                       to service_role;
grant execute on function public.ig_semana_decidir(text, date, text, text) to service_role;

-- ── 9. Las cuentas, ya comprobadas contra Meta el 26 dic 2026 ───────────────
-- Lo que se leyo con videos entra 'ok'. `do update` del grupo y NO del estado: una corrida posterior
-- puede saber mas que esta lista.
insert into public.ig_cuentas (usuario, grupo, estado, nota)
select u, g, 'ok', 'leida contra Meta el 26 dic 2026' from (values
  ('cdmxsecreta','cdmx'), ('timeoutmexico','cdmx'),
  ('churreriaelmoro','comida'), ('kiwilimon','comida'), ('paulinacocina','comida'), ('larutadelagarnacha','comida'), ('chefherrera','comida'),
  ('ligabbvamx','deporte'), ('espnmx','deporte'), ('miseleccionmx','deporte'),
  ('werevertumorro','humor'), ('yayogutierrez','humor'), ('luisitocomunica','humor'), ('alanestrada','humor'),
  ('motorpasionmexico','autos'), ('autocosmos','autos'), ('salomondrin','autos'),
  ('pequenocerdocapitalista','dinero'), ('panaderiarosetta','oficio'),
  ('ruffles_mx','grande'), ('maruchanmx','grande'), ('oxxo','grande'), ('tajinmexico','grande'), ('duolingoespanol','grande'),
  ('electrolit','grande'), ('bimbo_mexico','grande'), ('netflixlat','grande')
) t(u, g)
on conflict (usuario) do nothing;

update public.ig_cuentas set estado = 'ok', nota = nota || ' · leida contra Meta el 26 dic 2026'
 where estado = 'por_comprobar' and usuario in ('papassabritas','consypau','dashayuso','_iamnohemiah','cesardelaparraco','debyfer__',
   'lauras0l','eatoutdo','domegaletto','eat.walking','ponchomendivil','melifilli','robertobaezmx','qarikei','sharonjimenbec',
   'paukreuz','sheelgarcia','thecuriousmexican');
update public.ig_cuentas set estado = 'no_es_negocio', nota = nota || ' · Meta no la deja leer (26 dic 2026)'
 where estado = 'por_comprobar' and usuario = 'mafer.gonzy';
update public.ig_cuentas set estado = 'sin_datos', nota = nota || ' · se lee, pero sin vistas (26 dic 2026)'
 where estado = 'por_comprobar' and usuario in ('denissette', 'feer_mondragonn');

update public.agentes set nombre = 'La semana de Instagram', activo = true, horario = '0 12 * * *',
  que_hace = 'Lee unas cuantas cuentas cada dia y los viernes propone la semana: tema, frases, tomas y texto. No publica.'
 where clave = 'radar';
