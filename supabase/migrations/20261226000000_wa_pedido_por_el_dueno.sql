-- 20261226000000_wa_pedido_por_el_dueno.sql
-- El dueno levanta por WhatsApp el pedido de un cliente.
--
-- Pedido por Abraham el 26 dic 2026 (`agente_huecos`, 26/12 02:40). NO es lo que
-- se construyo el 22 dic: aquello es que el CLIENTE escriba y pida para si mismo,
-- y funciona. Esto es que el DUENO dicte el pedido de otra persona.
--
-- El cliente destino viaja en `p_data.paraTelefono`, DENTRO del jsonb y no como
-- parametro nuevo: cambiar la firma habria creado una funcion hermana y dejado la
-- vieja viva, que es la cicatriz de `promocion_mejor` (CLAUDE.md, promociones).
-- Asi `wa_crear_pedido(text, jsonb)` sigue siendo una sola.
--
-- Partido del cuerpo que corre HOY en produccion (md5 dd4b5712b740834afa25b911c759b4aa,
-- 5585 B) con tres inserciones, no transcrito a mano (regla 62).
--
-- Aplicar en staging (dkwatbsaidlfjqjnfyrk) primero; produccion con permiso.

create or replace function public.wa_crear_pedido(p_telefono text, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions
as $fn$
declare
  v_ident jsonb;
  v_nivel text;
  v_vend  bigint;
  v_rol   text;
  v_token text;
  v_hash  text;
  v_res   jsonb;
  -- v2: el consumidor
  v_id_cli bigint;
  v_nom    text;
  v_dir    text;
  v_col    text;
  v_cp     text;
  v_cpn    integer;
  v_alta   jsonb;
  -- 26 dic 2026: el dueno levanta el pedido de OTRA persona.
  v_para    text;
  v_levanta jsonb;
begin
  -- 1) La identidad sale del TELEFONO, aqui dentro. El telefono lo verifico Meta
  --    al firmar el webhook; el nivel no viaja nunca desde fuera.
  v_ident := public.wa_identidad(p_telefono);
  if coalesce(v_ident->>'ok', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'identidad_invalida');
  end if;
  -- 1b) EL DUENO LEVANTA EL PEDIDO DE OTRA PERSONA (26 dic 2026).
  --     Pedido por Abraham el 26 dic: «Puedes tomar pedidos de mis clientes por
  --     WhatsApp?». Hasta hoy no se podia, y no por el candado del agente sino
  --     por esto: la identidad salia SOLO de `p_telefono`, asi que el pedido
  --     nacia siempre a nombre de quien escribe.
  --     La vuelta es que a partir de aqui el telefono que manda es el del
  --     CLIENTE: se reasigna `p_telefono` y TODO lo de abajo -la puerta de
  --     nivel, el precio, los cuatro campos del consumidor, el alta y el
  --     `telefono` de la orden- opera sobre el, sin tocar una linea mas
  --     (regla 59: la regla se aplica en un sitio o se olvida en el de al lado).
  --     El permiso se decide AQUI, con la identidad que sale del telefono que
  --     Meta firmo, no con una frase del prompt (regla 35).
  --     Solo digitos: el dueno lo dicta como «55 1234 5678».
  v_para := regexp_replace(coalesce(p_data->>'paraTelefono', ''), '[^0-9]', '', 'g');
  if coalesce(p_data->>'paraTelefono', '') <> '' then
    if coalesce(v_ident->>'esDueno', 'false') <> 'true' then
      return jsonb_build_object('ok', false, 'error', 'solo_el_dueno_pide_por_otro');
    end if;
    if v_para !~ '^[0-9]{10,15}$' then
      return jsonb_build_object('ok', false, 'error', 'telefono_invalido');
    end if;
    v_levanta  := v_ident;
    p_telefono := v_para;
    v_ident    := public.wa_identidad(p_telefono);
    if coalesce(v_ident->>'ok', 'false') <> 'true' then
      return jsonb_build_object('ok', false, 'error', 'identidad_invalida');
    end if;
    -- Comprobado DESPUES de resolver, no comparando los dos textos: el mismo
    -- numero escrito de otra forma pasaria la comparacion de cadenas.
    if coalesce(v_ident->>'esDueno', 'false') = 'true' then
      return jsonb_build_object('ok', false, 'error', 'ese_eres_tu');
    end if;
  end if;

  v_nivel  := v_ident->>'nivel';
  v_id_cli := nullif(v_ident->>'idCliente', '')::bigint;

  -- 2) Cerrado por omision. La lista va aqui y no en el prompt, porque un
  --    permiso que vive en una frase no es un permiso (regla 35). Y se decide
  --    por NIVEL, no por el flag aprobado_b2b, que se contradice con el tipo en
  --    clientes reales.
  --    22 dic 2026: entra `consumidor`, con las condiciones del bloque 2b.
  if v_nivel not in ('tienda', 'restaurante', 'mayorista', 'consumidor') then
    return jsonb_build_object('ok', false, 'error', 'no_puede_pedir');
  end if;

  select v.id, v.rol into v_vend, v_rol
    from public.vendedores v
   where v.nombre = 'Agente WhatsApp' and coalesce(v.activo, true)
   limit 1;
  if v_vend is null then
    return jsonb_build_object('ok', false, 'error', 'sin_vendedor_agente');
  end if;

  -- 2b) EL CONSUMIDOR (22 dic 2026) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  -- Lo que una tienda ya tiene y un desconocido no: nombre, donde vive y una
  -- fila en `clientes`. Se exige AQUI y no en el schema de la herramienta,
  -- porque el schema lo puede cumplir el modelo con cadenas vacias.
  if v_nivel = 'consumidor' then
    v_nom := btrim(coalesce(p_data->>'nombreCliente', ''));
    v_dir := btrim(coalesce(p_data->>'direccion', ''));
    v_col := btrim(coalesce(p_data->>'colonia', ''));
    v_cp  := btrim(coalesce(p_data->>'cp', ''));

    -- 26 dic 2026: si lo dicta el dueno y el cliente YA existe, lo que no dicto
    -- sale de su ficha. Quien escribe por si mismo sigue teniendo que decirlo.
    if v_levanta is not null and v_id_cli is not null then
      select coalesce(nullif(v_nom, ''), btrim(coalesce(c.nombre, ''))),
             coalesce(nullif(v_dir, ''), btrim(coalesce(c.direccion, ''))),
             coalesce(nullif(v_col, ''), btrim(coalesce(c.colonia, ''))),
             coalesce(nullif(v_cp,  ''), btrim(coalesce(c.cp, '')))
        into v_nom, v_dir, v_col, v_cp
        from public.clientes c where c.id = v_id_cli;
    end if;

    if v_nom = '' or v_dir = '' or v_col = '' or v_cp !~ '^[0-9]{5}$' then
      return jsonb_build_object('ok', false, 'error', 'faltan_datos_entrega');
    end if;

    -- El rango de CDMX. Fuera de aqui el pedido necesita coordinacion o cobro
    -- en linea, y ninguna de las dos la puede hacer el agente.
    v_cpn := v_cp::integer;
    if v_cpn < 1000 or v_cpn > 16999 then
      return jsonb_build_object('ok', false, 'error', 'fuera_de_zona');
    end if;

    -- El alta, con la funcion de siempre. Si ya existe, actualiza y devuelve su
    -- id; `registrar_o_actualizar_cliente` rellena con COALESCE, asi que no
    -- borra lo que ya hubiera.
    v_alta := public.registrar_o_actualizar_cliente(jsonb_build_object(
      'telefono',  p_telefono,
      'nombre',    v_nom,
      'tipo',      'Consumidor',
      'tipoId',    1,
      'direccion', v_dir,
      'cp',        v_cp,
      'colonia',   v_col,
      'municipio', coalesce(p_data->>'municipio', ''),
      'estado',    coalesce(nullif(p_data->>'estado', ''), 'Ciudad de Mexico'),
      -- De donde vino. Solo se escribe al CREAR la fila.
      'idVendedor',     v_vend,
      'nombreVendedor', 'Agente WhatsApp'));

    if coalesce(v_alta->>'ok', 'false') <> 'true' then
      return jsonb_build_object('ok', false, 'error', 'alta_cliente_fallo');
    end if;
    v_id_cli := (v_alta->>'idCliente')::bigint;

    -- Sin esto el pedido nace huerfano y el Club no le da un solo punto.
    if v_id_cli is null then
      return jsonb_build_object('ok', false, 'error', 'alta_cliente_fallo');
    end if;
  end if;

  -- 3) La sesion efimera. gen_random_bytes, no un contador ni algo derivado del
  --    reloj: Math.random() y sus parientes no sirven para una credencial
  --    (regla 46). Un minuto de vida y, aun asi, se borra abajo.
  --    Calificadas con su esquema: pgcrypto vive en `extensions`, y con el
  --    search_path fijo de arriba no se alcanza por nombre corto (regla 22).
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash  := encode(extensions.digest(v_token, 'sha256'), 'hex');

  insert into public.sesiones_vendedor
    (token_hash, id_vendedor, rol, creada_en, expira_en, revocada, user_agent)
  values
    (v_hash, v_vend, v_rol, now(), now() + interval '1 minute', false, 'wa-agente');

  -- 4) El pedido. Las claves de la derecha PISAN a las que mando el cliente
  --    HTTP. `total` NO se pisa: ese viene de la cotizacion y es lo que
  --    crear_pedido compara para detectar precio_cambiado.
  --    La direccion, el cp y la colonia viajan dentro de p_data y crear_pedido
  --    ya las guarda en la orden: por eso Reparto sabe a donde ir.
  v_res := public.crear_pedido(
    p_data || jsonb_build_object(
      'token',         v_token,
      'tipoCliente',   v_nivel,
      -- v2: para un consumidor nuevo este id lo acaba de crear el bloque 2b.
      'idCliente',     v_id_cli,
      'nombreCliente', case when v_nivel = 'consumidor'
                            then v_nom
                            else coalesce(nullif(v_ident->>'nombre', ''), p_data->>'nombreCliente')
                       end,
      'telefono',      p_telefono,
      'canal',         'whatsapp',
      'idVendedor',    v_vend,
      'nombreVendedor','Agente WhatsApp'
    )
    -- Quien lo levanto queda ESCRITO en el pedido. La atribucion no se toca
    -- -`id_vendedor` sigue siendo el Agente WhatsApp, como todo lo del canal-,
    -- pero sin esta linea nadie sabria despues que lo dicto el dueno.
    || case when v_levanta is not null
            then jsonb_build_object('notas', btrim(coalesce(p_data->>'notas', '')
                   || ' [Levantado por ' || coalesce(nullif(v_levanta->>'nombre', ''), 'el dueno')
                   || ' por WhatsApp]'))
            else '{}'::jsonb end
    -- La direccion que salio de la ficha tiene que llegar a la ORDEN: Reparto lee
    -- la orden, no el cliente.
    || case when v_levanta is not null and v_nivel = 'consumidor'
            then jsonb_build_object('direccion', v_dir, 'colonia', v_col, 'cp', v_cp)
            else '{}'::jsonb end
    );

  -- 5) La sesion muere aqui. Si crear_pedido hubiera lanzado, la transaccion
  --    entera se revierte y el INSERT de arriba tampoco queda: por los dos
  --    caminos, el token no sobrevive a esta llamada.
  delete from public.sesiones_vendedor where token_hash = v_hash;

  return v_res;
end;
$fn$;

revoke all on function public.wa_crear_pedido(text, jsonb) from public, anon, authenticated;
grant execute on function public.wa_crear_pedido(text, jsonb) to service_role;
