-- ============================================================================
--  wa_crear_pedido v2 — el consumidor TAMBIEN puede pedir por WhatsApp
--
--  EL HUECO. Desde el 14 nov 2026 el agente levanta pedidos, pero solo de
--  tienda, restaurante y mayorista. A un consumidor le cotizaba, le daba fecha
--  y ahi se acababa: «te paso el link». Tres personas reales llegaron queriendo
--  comprar y se fueron sin pedido —Diego (10 dic), Javier (11 dic) y Jocelyn
--  (14 dic, «quiero 1 kg de mix, cuando estaria listo?»)— y el 20 dic el propio
--  Abraham le pregunto si podia tomar pedidos de sus clientes y contesto que no.
--
--  POR QUE NO BASTABA ABRIR LA PUERTA. Un pedido de tienda no necesita
--  direccion: la tienda ya esta en `clientes` con su ruta. Un consumidor que
--  escribe por primera vez NO EXISTE en `clientes`, asi que el pedido nacia:
--    · sin direccion  -> el dia del reparto nadie sabe a donde ir
--    · sin id_cliente -> sin atribucion, sin tope de promocion por cliente y
--                        SIN PUNTOS del Crunchy Club
--  Por eso esta funcion hace dos cosas mas, y las dos en el servidor: exige los
--  datos de entrega y da de alta al cliente antes de crear el pedido.
--
--  EL LIMITE ES EL MISMO QUE USA LA WEB. `detectarZona` (src/app.js) parte en
--  tres: CP 01000-16999 = CDMX, entrega normal; Estado de Mexico = coordinacion;
--  el resto = paqueteria. El agente solo puede lo primero, porque los otros dos
--  piden coordinar un costo o cobrar EN LINEA, y el agente no cobra. Fuera de
--  CDMX manda a crunchypaps.mx, donde paqueteria y tarjeta si funcionan.
--  DEUDA ANOTADA: el rango vive ahora en dos sitios, aqui y en src/app.js:3101,
--  igual que el 80 de la paqueteria. Deberia estar en config_produccion.
--
--  EL ALTA NO SE COPIA. Llama a `registrar_o_actualizar_cliente`, la misma que
--  usa el checkout: hace el upsert por telefono, rellena sin borrar y decide
--  `aprobado_b2b` por el tipo, SIN mirar el payload (regla 63: una segunda copia
--  de la logica no la mide, la repite — y esta decide quien es B2B).
--
--  Aplicar: staging primero, probar, y produccion con aprobacion aparte.
-- ============================================================================

create or replace function public.wa_crear_pedido(p_telefono text, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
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
begin
  -- 1) La identidad sale del TELEFONO, aqui dentro. El telefono lo verifico Meta
  --    al firmar el webhook; el nivel no viaja nunca desde fuera.
  v_ident := public.wa_identidad(p_telefono);
  if coalesce(v_ident->>'ok', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'identidad_invalida');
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

  -- 2b) EL CONSUMIDOR (22 dic 2026) ─────────────────────────────────────────
  -- Lo que una tienda ya tiene y un desconocido no: nombre, donde vive y una
  -- fila en `clientes`. Se exige AQUI y no en el schema de la herramienta,
  -- porque el schema lo puede cumplir el modelo con cadenas vacias.
  if v_nivel = 'consumidor' then
    v_nom := btrim(coalesce(p_data->>'nombreCliente', ''));
    v_dir := btrim(coalesce(p_data->>'direccion', ''));
    v_col := btrim(coalesce(p_data->>'colonia', ''));
    v_cp  := btrim(coalesce(p_data->>'cp', ''));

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
    ));

  -- 5) La sesion muere aqui. Si crear_pedido hubiera lanzado, la transaccion
  --    entera se revierte y el INSERT de arriba tampoco queda: por los dos
  --    caminos, el token no sobrevive a esta llamada.
  delete from public.sesiones_vendedor where token_hash = v_hash;

  return v_res;
end;
$$;

-- Regla 42: una funcion concede EXECUTE a PUBLIC por omision. `create or
-- replace` conserva la ACL de la vieja, pero se vuelve a afirmar: el agente
-- entra con la llave de servicio y nadie mas tiene por que alcanzarla.
revoke all on function public.wa_crear_pedido(text, jsonb) from public, anon, authenticated;
grant execute on function public.wa_crear_pedido(text, jsonb) to service_role;
