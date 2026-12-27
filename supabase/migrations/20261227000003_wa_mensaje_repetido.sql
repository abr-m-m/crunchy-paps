-- 20261227000003_wa_mensaje_repetido.sql
-- Un mensaje de WhatsApp se contesta UNA vez, aunque Meta lo mande dos.
-- Abraham, 27 dic 2026: «porqué lo hace doble? me ha contestado las últimas dos veces, dos veces el mismo mensaje».
--
-- Medido en produccion: los repetidos entran a los 22-23 s, que es cuando Meta reintenta si no ha recibido el 200.
-- No se compara el TEXTO: alguien puede escribir «Seguro?» dos veces y querer dos respuestas. Se compara el id.
--
-- Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; produccion con permiso. Va ANTES del codigo que la usa.

create table if not exists public.wa_mensajes_vistos (
  id_mensaje  text primary key,
  abierto_en  timestamptz not null default now(),
  atendido_en timestamptz
);
alter table public.wa_mensajes_vistos enable row level security;
revoke all on public.wa_mensajes_vistos from public, anon, authenticated;
grant select, insert, update, delete on public.wa_mensajes_vistos to service_role;

-- 'nuevo' = es tuyo, contestalo. 'en_curso' = otra invocacion lo tiene. 'atendido' = ya se contesto.
create or replace function public.wa_mensaje_abrir(p_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_mio boolean;
begin
  -- 90 s: la funcion vive 60 como mucho. Pasado eso sin cerrarse, el primero se murio y hay que contestar.
  insert into wa_mensajes_vistos as v (id_mensaje) values (p_id)
  on conflict (id_mensaje) do update set abierto_en = now()
    where v.atendido_en is null and v.abierto_en < now() - interval '90 seconds'
  returning true into v_mio;
  if v_mio then
    -- Meta insiste hasta 7 dias.
    delete from wa_mensajes_vistos where abierto_en < now() - interval '8 days';
    return 'nuevo';
  end if;
  return (select case when atendido_en is null then 'en_curso' else 'atendido' end from wa_mensajes_vistos where id_mensaje = p_id);
end;
$fn$;

-- Con `false` se suelta: el intento fallo y el siguiente tiene que poder contestar.
create or replace function public.wa_mensaje_cerrar(p_id text, p_atendido boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if p_atendido then update wa_mensajes_vistos set atendido_en = now() where id_mensaje = p_id;
  else delete from wa_mensajes_vistos where id_mensaje = p_id and atendido_en is null;
  end if;
end;
$fn$;

-- Supabase concede EXECUTE por nombre a anon y authenticated: se revoca por nombre (regla 42).
revoke all on function public.wa_mensaje_abrir(text)           from public, anon, authenticated;
revoke all on function public.wa_mensaje_cerrar(text, boolean) from public, anon, authenticated;
grant execute on function public.wa_mensaje_abrir(text)           to service_role;
grant execute on function public.wa_mensaje_cerrar(text, boolean) to service_role;
