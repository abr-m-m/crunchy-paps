-- ============================================================================
--  13 dic 2026 — El agente sabe del Crunchy Club
--
--  POR QUÉ: el 10 dic Diego escribió al agente por la puerta nueva del catálogo
--  y preguntó por sus puntos. El agente contestó «no tengo información sobre
--  Crunchy Club y no quiero inventarte nada», y cuando dijo «tenía puntos y
--  ahora veo 0, ¿qué pasó?», escaló. Nadie le contestó en tres días.
--
--  Y la respuesta estaba en la base, limpia: tenía 595 puntos del PED-00073,
--  el pedido se canceló el 22 sep y el ledger los revirtió. El sistema hizo lo
--  correcto; lo que faltaba era quien se lo dijera.
--  Detalle: cambios/2026-12-13-cuatro-huecos-del-agente.md
--
--  ── LA DECISIÓN DE DISEÑO, Y ES LA ÚNICA QUE IMPORTA AQUÍ ─────────────────
--  El saldo NO se vuelve a calcular. `mis_puntos` ya sabía hacerlo —vencer
--  antes de sumar, FIFO, devoluciones pendientes, lo que vence en 30 días— y
--  copiar ese cuerpo para el agente sería garantizar que algún día la app y el
--  agente le digan dos números distintos al mismo cliente. Ya pasó con las
--  promociones: dos funciones que redondeaban y la consola enseñaba $30.40 de
--  un producto que se cobra a $30 (regla 63).
--
--  Así que el cuerpo se MUEVE a `puntos_de_cliente(id)` y quedan dos puertas
--  sobre la misma función: `mis_puntos(token)` para la app, que identifica por
--  sesión, y `wa_club(id)` para el agente, que recibe el id que el servidor ya
--  resolvió. Es el patrón de la casa: `editar_pedido_interno`,
--  `cerrar_caja_dia_interno`, `resolver_devolucion_canje_interno`.
--
--  `mis_puntos` DEVUELVE EXACTAMENTE LO MISMO QUE ANTES, clave por clave,
--  incluida la rama del cliente que no existe (que no trae `por_vencer`). La
--  app no se toca y no se entera.
--
--  ── DE QUIÉN SON LOS PUNTOS QUE DEVUELVE ─────────────────────────────────
--  `wa_club` recibe un id de cliente, no un teléfono, Y ESO ES A PROPÓSITO. El
--  teléfono ya lo resolvió `wa_identidad` al entrar el mensaje, con el `from`
--  del webhook, que es lo único que prueba posesión del número. Si esta función
--  volviera a resolverlo por su cuenta, habría DOS normalizaciones de teléfono
--  que algún día discrepan — y discrepar aquí significa enseñarle a alguien los
--  puntos de otra persona. Una resolución, una vez, en un solo sitio.
--
--  El id nunca llega del modelo: `api/whatsapp.js` lo saca de `id.idCliente`,
--  igual que el nivel de precio (D6 de wa_dueno).
--
--  ── EL MAYORISTA ─────────────────────────────────────────────────────────
--  No entra al Club, como en promociones. Eso NO se comprueba aquí: el nivel
--  vive en `wa_identidad` y volver a calcularlo sería la misma duplicación que
--  este archivo existe para evitar. La herramienta no se le ofrece y el prompt
--  le dice por qué, así que recibe una respuesta correcta sin tocar la base.
-- ============================================================================

begin;

-- ── 1. El cuerpo, movido tal cual ───────────────────────────────────────────
-- Es `mis_puntos` desde el `perform vencer_puntos` hasta el `return`, sin un
-- cambio de lógica. Lo único que cambia es por dónde entra el id.
--
-- DE DÓNDE SE COPIÓ, Y POR QUÉ IMPORTA: de `prosrc` en producción, no del
-- archivo `20260930000007_club_vencimiento.sql`. La primera versión de esta
-- migración copió del archivo y salió 2,100 bytes más corta: le faltaban
-- `premio` en cada movimiento y el bloque ENTERO de `retos`, que una migración
-- posterior había añadido. Aplicada a staging, dejó la pantalla del Club sin su
-- carrusel de retos, y lo cazó un `grep` de `_misPuntos.retos` en `src/app.js`,
-- no la migración. Es la regla del proyecto escrita en CLAUDE.md: el historial
-- de migraciones no dice qué está aplicado — el juez es el objeto.
--
-- NO se concede a nadie: recibe un id de cliente en crudo, así que llamarla
-- directo sería leer los puntos de cualquiera. Solo la alcanzan las dos puertas
-- de abajo, que son `security definer` y por eso no necesitan el grant.
create or replace function public.puntos_de_cliente(p_id_cliente bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_id    bigint := p_id_cliente;
  v_movs  jsonb;
  v_pend  jsonb;
  v_pv    integer;
  v_neg   integer;
  v_lote  timestamptz;
  v_tipo  integer;
  v_retos jsonb;
begin
  if v_id is null then
    return jsonb_build_object('ok', true, 'saldo', 0,
      'movimientos', '[]'::jsonb, 'pendientes', '[]'::jsonb);
  end if;

  -- Lo vencido se escribe antes de sumar: el saldo nunca muestra un punto vencido, aunque el cron no corra.
  perform public.vencer_puntos(v_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'fecha', m.fecha, 'tipo', m.tipo, 'puntos', m.puntos,
           'consecutivo', m.consecutivo, 'monto', m.monto_origen, 'nota', m.nota, 'premio', m.nombre_premio)
         order by m.fecha desc, m.id desc), '[]'::jsonb)
    into v_movs
    from (select * from public.lealtad_movimientos
           where id_cliente = v_id order by fecha desc, id desc limit 50) m;

  select coalesce(jsonb_agg(jsonb_build_object('fecha', d.creada_en, 'puntos', d.puntos, 'consecutivo', d.consecutivo)
                            order by d.creada_en desc), '[]'::jsonb)
    into v_pend
    from public.canje_devoluciones d where d.id_cliente = v_id and d.estado = 'pendiente';

  -- Lo que vence en los próximos 30 días, y cuándo vence el paquete vivo más viejo (FIFO).
  v_pv := public.puntos_por_vencer(v_id, now() + interval '30 days');
  if v_pv > 0 then
    select -coalesce(sum(puntos), 0) into v_neg
      from public.lealtad_movimientos where id_cliente = v_id and puntos < 0;
    select min(l.fecha) into v_lote
      from (select fecha, sum(puntos) over (order by fecha, id) as acum
              from public.lealtad_movimientos where id_cliente = v_id and puntos > 0) l
     where l.acum > v_neg;
  end if;

  -- Retos activos y vigentes del público del cliente, con su avance (solo lectura; el bono lo escribe el trigger).
  select coalesce(tipo_id, 1) into v_tipo from public.clientes where id = v_id;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'nombre', r.nombre, 'descripcion', r.descripcion, 'tipo', r.tipo, 'meta', r.meta,
           'sabor', r.sabor, 'presentacion', r.presentacion, 'bono', r.bono, 'hasta', r.hasta,
           'imagen', r.imagen, 'dinamica', r.dinamica, 'como_participar', to_jsonb(r.como_participar),
           'productos', (select coalesce(jsonb_agg(jsonb_build_object(
                           'id', p->'id', 'sabor', p->>'sabor', 'presentacion', p->>'presentacion',
                           'imagen_url', (select pr.imagen_url from public.productos pr
                                           where case when nullif(p->>'id', '') is not null then pr.id = (p->>'id')::bigint
                                                      else pr.sabor = p->>'sabor' end
                                             and coalesce(pr.imagen_url, '') <> '' order by pr.id limit 1))), '[]'::jsonb)
                          from jsonb_array_elements(r.productos) p),
           'avance', public.avance_reto(r.id, v_id),
           'cumplido', coalesce((select sum(puntos) from public.lealtad_movimientos
                                  where id_cliente = v_id and tipo = 'reto' and id_premio = r.id), 0) > 0)
         order by r.hasta, r.id), '[]'::jsonb)
    into v_retos
    from public.retos r
   where r.activo and public.reto_aplica_a(r.publico, v_tipo)
     and (now() at time zone 'America/Mexico_City')::date between r.desde and r.hasta;

  return jsonb_build_object('ok', true,
    'saldo', coalesce((select sum(puntos) from public.lealtad_movimientos where id_cliente = v_id), 0),
    'movimientos', v_movs, 'pendientes', v_pend,
    'por_vencer', case when v_pv > 0 then jsonb_build_object('puntos', v_pv, 'fecha', v_lote + interval '12 months') end,
    'retos', v_retos);
end $fn$;

revoke all on function public.puntos_de_cliente(bigint) from public, anon, authenticated;

-- ── 2. La puerta de la app: misma firma, misma respuesta ────────────────────
-- Identifica por sesión, como antes. La rama del cliente que no existe se
-- conserva LETRA POR LETRA -sin `por_vencer`- porque cambiar la forma de una
-- respuesta que la app ya lee es el tipo de cosa que no falla al desplegar,
-- falla cuando alguien abre su pantalla de puntos.
create or replace function public.mis_puntos(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_tel text;
  v_id  bigint;
begin
  v_tel := public.resolver_sesion_cliente(p_token);
  if v_tel is null then
    return jsonb_build_object('ok', false, 'error', 'Sesión inválida o expirada');
  end if;
  select c.id into v_id from public.clientes c where c.telefono = v_tel order by c.id limit 1;
  if v_id is null then
    return jsonb_build_object('ok', true, 'saldo', 0, 'movimientos', '[]'::jsonb, 'pendientes', '[]'::jsonb);
  end if;
  return public.puntos_de_cliente(v_id);
end $fn$;

revoke all on function public.mis_puntos(text) from public;
grant execute on function public.mis_puntos(text) to anon, authenticated;

-- ── 3. La puerta del agente ─────────────────────────────────────────────────
-- Devuelve DOS cosas y por eso contesta las dos preguntas de Diego con una
-- sola llamada: las REGLAS del Club (siempre, aunque no haya cliente) y el
-- SALDO con su historia (solo si lo hay).
--
-- Las reglas salen de `get_lealtad_config`, que es de donde las saca la app.
-- Si mañana Abraham cambia «1 punto por cada $10» en su pantalla, el agente
-- dice el número nuevo sin desplegar nada. Escribirlos en el prompt habría
-- sido más rápido hoy y mentira dentro de un mes.
--
-- Los movimientos se cortan a 10: esto se lee por WhatsApp, y 50 asientos son
-- tokens que se pagan para redactar un párrafo que nadie quiere. `movimientos_total`
-- dice cuántos hay, para que el agente pueda ofrecer el resto en vez de callarlo.
create or replace function public.wa_club(p_id_cliente bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_cfg   jsonb := public.get_lealtad_config();
  v_p     jsonb;
  v_movs  jsonb;
  v_retos jsonb;
  v_total integer := 0;
begin
  if p_id_cliente is null then
    return jsonb_build_object('ok', true, 'esCliente', false, 'reglas', v_cfg);
  end if;

  v_p := public.puntos_de_cliente(p_id_cliente);

  select count(*) into v_total
    from public.lealtad_movimientos where id_cliente = p_id_cliente;

  -- Sin ORDER BY a proposito: `puntos_de_cliente` ya los devuelve del mas
  -- reciente al mas viejo y un array jsonb conserva su orden, asi que recortar
  -- los 10 primeros ES quedarse con los 10 ultimos movimientos. Reordenar aqui
  -- por el texto de la fecha seria inventarse un segundo criterio.
  select coalesce(jsonb_agg(e.v), '[]'::jsonb)
    into v_movs
    from (select value as v
            from jsonb_array_elements(coalesce(v_p->'movimientos', '[]'::jsonb))
           limit 10) e;

  -- Los retos se PODAN. `puntos_de_cliente` los trae enteros porque la pantalla
  -- del Club pinta imagen, dinámica y productos; por WhatsApp eso son tokens
  -- que se pagan para que el modelo los tire. Lo que de verdad sirve para
  -- contestar es «te faltan X para el reto Y, y dan Z puntos».
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r->'id', 'nombre', r->>'nombre', 'tipo', r->>'tipo', 'meta', r->'meta',
           'bono', r->'bono', 'hasta', r->>'hasta', 'avance', r->'avance',
           'cumplido', r->'cumplido')), '[]'::jsonb)
    into v_retos
    from jsonb_array_elements(coalesce(v_p->'retos', '[]'::jsonb)) r;

  return jsonb_build_object(
    'ok', true,
    'esCliente', true,
    'reglas', v_cfg,
    'saldo', v_p->'saldo',
    'movimientos', v_movs,
    'movimientos_total', v_total,
    'por_vencer', v_p->'por_vencer',
    'retos', v_retos,
    'devoluciones_pendientes', v_p->'pendientes');
end $fn$;

revoke all on function public.wa_club(bigint) from public, anon, authenticated;
grant execute on function public.wa_club(bigint) to service_role;

comment on function public.puntos_de_cliente(bigint) is
  'El saldo del Club y su historia, por id de cliente. Un solo cuerpo para la app (mis_puntos) y '
  'para el agente (wa_club): duplicarlo haria que algun dia le digan dos numeros distintos al mismo '
  'cliente. No se concede a nadie; se llega por las dos puertas, que son security definer.';
comment on function public.wa_club(bigint) is
  'Lo que el agente de WhatsApp sabe del Club: las reglas siempre, el saldo solo con cliente. El id '
  'lo resolvio wa_identidad con el `from` del webhook, nunca el modelo. Solo service_role.';

commit;
