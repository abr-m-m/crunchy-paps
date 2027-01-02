-- Promociones sobre la CAJA (3, 6 o 12 piezas). 1 ene 2027. cambios/2027-01-01-promocion-por-caja.md
--
-- Hasta hoy una promocion era siempre POR PIEZA. Con `promociones.cajas` = {6,12} aplica sobre el PRECIO DE CAJA de
-- esos tamaños, y solo a tiendas: el consumidor no compra por caja y el mayorista nunca entra en promociones.
-- NULL = por pieza, que es lo que son todas las que ya existen: ninguna cambia.
--
-- Sigue mandando la regla de siempre (D2): en una linea hay UNA rebaja, la que deje el precio mas bajo. Las reglas
-- de vigencia, publico, topes y productos viven en `promociones_que_aplican`, y el duelo entre candidatos en
-- `promocion_de_linea`, que llaman las DOS funciones que cobran (crear_pedido y cotizar_linea).

alter table public.promociones add column if not exists cajas integer[];
alter table public.promociones drop constraint if exists promociones_cajas_ok;
alter table public.promociones add constraint promociones_cajas_ok check (
  cajas is null or (cardinality(cajas) > 0 and cajas <@ array[3, 6, 12] and publico = 'tiendas' and tipo <> 'paquete'));
comment on column public.promociones.cajas is 'Tamaños de caja a los que aplica ({3,6,12}). NULL = por pieza.';


create or replace function public.promociones_que_aplican(p_id_producto bigint, p_nivel text, p_fecha date, p_id_cliente bigint)
 returns setof public.promociones
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_p     productos%rowtype;
  v_grupo text;
begin
  if p_id_producto is null then return; end if;
  select * into v_p from public.productos where id = p_id_producto;
  if v_p.id is null or not coalesce(v_p.activo, true) or coalesce(v_p.descontinuado, false) then return; end if;

  -- 27 nov 2026. Antes el restaurante entraba en las promociones de
  -- «tiendas». Abraham: «cada uno es independiente», y tiene razon: tiene su
  -- propio precio de lista, su propio margen y su propia forma de comprar, asi
  -- que una promo pensada para una tienda de barrio no es la misma que para
  -- una cocina. El mayorista sigue sin entrar NUNCA, como en el Club.
  v_grupo := case lower(coalesce(p_nivel, 'consumidor'))
               when 'tienda' then 'tiendas'
               when 'restaurante' then 'restaurantes'
               when 'mayorista' then null
               else 'consumidores' end;
  if v_grupo is null then return; end if;

  return query
  select pr.*
    from public.promociones pr
    cross join lateral public.promocion_consumo(pr.id) c
   where pr.activa
     and pr.tipo in ('porcentaje', 'precio_fijo')
     and coalesce(p_fecha, current_date) between pr.desde and pr.hasta
     and (pr.publico = 'todos' or pr.publico = v_grupo)
     -- LOS TRES TOPES. Un NULL no limita nada.
     and (pr.limite_total is null or c.usos < pr.limite_total)
     and (pr.presupuesto  is null or c.gastado < pr.presupuesto)
     and (pr.limite_por_cliente is null or p_id_cliente is null
          or public.promocion_usos_de(pr.id, p_id_cliente) < pr.limite_por_cliente)
     and exists (
       select 1 from public.promocion_items i
        where i.id_promocion = pr.id
          and ((i.id_producto is not null and i.id_producto = v_p.id)
            or (i.id_producto is null
                and (coalesce(i.sabor, '') = '' or i.sabor = v_p.sabor)
                and (coalesce(i.presentacion, '') = '' or i.presentacion = v_p.presentacion))));
end;
$function$;


create or replace function public.promocion_mejor(p_id_producto bigint, p_nivel text, p_fecha date, p_id_cliente bigint default null)
 returns table(id_promocion bigint, precio_unitario numeric)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_base numeric;
begin
  select case lower(coalesce(p_nivel, 'consumidor'))
           when 'tienda'      then p.precio_tienda
           when 'restaurante' then p.precio_restaurante
           when 'mostrador'   then p.precio_mostrador
           else p.precio_consumidor end
    into v_base from public.productos p where p.id = p_id_producto;
  if v_base is null then return; end if;

  return query
  select pr.id, public.precio_promocional(v_base, pr.tipo, pr.valor) as precio
    from public.promociones_que_aplican(p_id_producto, p_nivel, p_fecha, p_id_cliente) pr
   where pr.cajas is null
   order by precio asc, pr.id asc
   limit 1;
end;
$function$;

-- El precio de UNA caja con su mejor promocion. Sin precio de caja propio no hay promocion por caja: ese producto
-- no se vende asi. El redondeo es el de siempre (`precio_promocional`), a pesos enteros POR CAJA.
create or replace function public.promocion_mejor_caja(p_id_producto bigint, p_nivel text, p_caja integer, p_fecha date, p_id_cliente bigint default null)
 returns table(id_promocion bigint, precio_caja numeric)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_base numeric;
begin
  if lower(coalesce(p_nivel, '')) <> 'tienda' then return; end if;
  select case p_caja when 3 then p.precio_caja_3 when 6 then p.precio_caja_6 when 12 then p.precio_caja_12 end
    into v_base from public.productos p where p.id = p_id_producto;
  if coalesce(v_base, 0) <= 0 then return; end if;

  return query
  select pr.id, public.precio_promocional(v_base, pr.tipo, pr.valor) as precio
    from public.promociones_que_aplican(p_id_producto, p_nivel, p_fecha, p_id_cliente) pr
   where p_caja = any(pr.cajas)
   order by precio asc, pr.id asc
   limit 1;
end;
$function$;

-- El duelo. Recibe lo que la linea cuesta SIN promocion (lista o caja) y devuelve una fila solo si alguna promocion
-- la deja mas barata.
create or replace function public.promocion_de_linea(p_id_producto bigint, p_nivel text, p_cantidad numeric, p_caja integer,
                                                     p_unit numeric, p_sub numeric, p_id_cliente bigint default null)
 returns table(id_promocion bigint, precio_unitario numeric, subtotal numeric)
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id bigint; v_unit numeric := p_unit; v_sub numeric := p_sub;
  m record;
begin
  select * into m from public.promocion_mejor(p_id_producto, p_nivel, current_date, p_id_cliente);
  if m.precio_unitario < v_unit then
    v_id := m.id_promocion; v_unit := m.precio_unitario; v_sub := round(p_cantidad * v_unit, 2);
  end if;
  if p_caja in (3, 6, 12) and p_cantidad > 0 and mod(p_cantidad, p_caja) = 0 then
    select * into m from public.promocion_mejor_caja(p_id_producto, p_nivel, p_caja, current_date, p_id_cliente);
    if round(p_cantidad / p_caja * m.precio_caja, 2) < v_sub then
      v_id := m.id_promocion; v_sub := round(p_cantidad / p_caja * m.precio_caja, 2);
      v_unit := round(m.precio_caja / p_caja, 2);
    end if;
  end if;
  if v_id is not null then
    id_promocion := v_id; precio_unitario := v_unit; subtotal := v_sub; return next;
  end if;
end;
$function$;

-- Supabase concede EXECUTE a anon y authenticated por omision: se revoca por nombre (regla 42).
revoke all on function public.promociones_que_aplican(bigint, text, date, bigint) from public, anon, authenticated;
revoke all on function public.promocion_mejor(bigint, text, date, bigint) from public, anon, authenticated;
revoke all on function public.promocion_mejor_caja(bigint, text, integer, date, bigint) from public, anon, authenticated;
revoke all on function public.promocion_de_linea(bigint, text, numeric, integer, numeric, numeric, bigint) from public, anon, authenticated;
grant execute on function public.promociones_que_aplican(bigint, text, date, bigint), public.promocion_mejor(bigint, text, date, bigint),
  public.promocion_mejor_caja(bigint, text, integer, date, bigint),
  public.promocion_de_linea(bigint, text, numeric, integer, numeric, numeric, bigint) to service_role;


CREATE OR REPLACE FUNCTION public.crear_pedido(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_idempotency  TEXT;
  v_existente    ordenes%ROWTYPE;
  v_id_orden     BIGINT;
  v_consec       TEXT;
  v_canal        TEXT;
  v_tipo_int     TEXT;
  v_estatus_ped  TEXT;
  v_estatus_pag  TEXT;
  v_fecha_pago   TIMESTAMPTZ;
  v_producto     JSONB;
  v_id_cliente   BIGINT;
  v_telefono     TEXT;
  v_nombre_cli   TEXT;
  v_filas_det    INTEGER := 0;

  v_id_vend_ses  BIGINT;
  v_tel_ses      TEXT;
  v_cli          clientes%ROWTYPE;
  v_nivel        TEXT;

  v_p            productos%ROWTYPE;
  v_pid          TEXT;
  v_tv           TEXT;
  v_cant         NUMERIC;
  v_gram         NUMERIC;
  v_base         NUMERIC;
  v_pct          NUMERIC;
  v_pkg          NUMERIC;
  v_unit         NUMERIC;
  v_sub_linea    NUMERIC;
  v_caja         INTEGER;   -- CAJA: piezas por caja de la línea (0 = por pieza)
  v_pcaja        NUMERIC;   -- CAJA: precio propio de esa caja, si existe
  v_promo_id     BIGINT;    -- PROMOCION que gano esta linea, si alguna
  v_promo_unit   NUMERIC;   -- lo que costaria la pieza con esa promocion
  v_promo_sub    NUMERIC;   -- y lo que costaria la linea entera

  v_sub          NUMERIC := 0;
  v_desc         NUMERIC := 0;
  v_envio        NUMERIC := 0;
  v_desc_envio   NUMERIC := 0;
  v_total        NUMERIC := 0;
  v_declarado    NUMERIC;

  v_cod_cupon    TEXT;
  v_cupon        JSONB;
  v_tipo_cup     TEXT;
  v_valor_cup    NUMERIC;

  v_calc         JSONB := '[]'::JSONB;   -- líneas recotizadas por el servidor

  -- CANJE (Club fase 2): piezas pagadas con puntos. Valen $0 en el subtotal y descuentan del
  -- saldo en esta misma transacción.
  v_es_canje     BOOLEAN;
  v_pts_unit     INTEGER;
  v_pts_canje    INTEGER := 0;
  v_pzs_canje    INTEGER := 0;
  v_lineas_pago  INTEGER := 0;
  v_valor_punto  NUMERIC;
  v_cli_canje    BIGINT;
  -- 27 nov 2026. El cliente AL QUE SE LE COBRA, resuelto caiga por donde caiga
  -- el pedido. Es una variable aparte y no `v_id_cliente` a proposito: ese lo
  -- usan el canje y el cupon con reglas propias, y ensancharlo aqui seria
  -- cambiar tres cosas en la funcion mas delicada del sistema.
  v_cli_promo    BIGINT;
  v_saldo        INTEGER;
BEGIN
  v_idempotency := COALESCE(p_data->>'idempotencyKey', '');
  v_canal       := COALESCE(p_data->>'canal', 'web');
  v_tipo_int    := COALESCE(p_data->>'tipoInterno', '');
  v_id_cliente  := NULLIF(p_data->>'idCliente', '')::BIGINT;
  v_telefono    := p_data->>'telefono';
  v_nombre_cli  := COALESCE(p_data->>'nombreCliente', '');
  v_cod_cupon   := UPPER(COALESCE(p_data->>'cuponCodigo', ''));

  -- ── 0) IDENTIDAD ────────────────────────────────────────────────────────
  SELECT s.id_vendedor INTO v_id_vend_ses
    FROM public.resolver_sesion_vendedor(p_data->>'token') s;
  v_tel_ses := public.resolver_sesion_cliente(p_data->>'tokenCliente');

  IF v_id_vend_ses IS NULL AND v_tel_ses IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'sesion_requerida',
      'mensaje', 'Verifica tu teléfono para completar el pedido');
  END IF;

  IF v_tipo_int <> '' AND v_id_vend_ses IS NULL THEN
    RETURN jsonb_build_object('ok', false,
      'error', 'Un pedido interno requiere sesión de vendedor');
  END IF;

  IF v_canal = 'mostrador' AND v_id_vend_ses IS NULL THEN
    v_canal := 'web';
  END IF;

  -- ── 1) NIVEL DE PRECIO ──────────────────────────────────────────────────
  IF v_id_vend_ses IS NOT NULL THEN
    v_nivel := LOWER(COALESCE(p_data->>'tipoCliente', 'consumidor'));
    IF v_nivel NOT IN ('consumidor','tienda','restaurante','mayorista','mostrador') THEN
      v_nivel := 'consumidor';
    END IF;
  ELSE
    v_nivel := 'consumidor';
    SELECT * INTO v_cli FROM clientes
     WHERE RIGHT(REGEXP_REPLACE(COALESCE(telefono,''), '\D', '', 'g'), 10)
         = RIGHT(REGEXP_REPLACE(COALESCE(v_tel_ses,''), '\D', '', 'g'), 10)
     LIMIT 1;
    IF FOUND AND COALESCE(v_cli.aprobado_b2b, false) THEN
      v_nivel := CASE v_cli.tipo_id
                   WHEN 2 THEN 'restaurante'
                   WHEN 3 THEN 'tienda'
                   WHEN 4 THEN 'mayorista'
                   ELSE 'consumidor'
                 END;
    END IF;
  END IF;

  -- ── 1b) QUIEN COMPRA, para la promocion y para la atribucion ───────────
  -- Abraham, 27 nov 2026: «deberia haber forma de identificar que una
  -- promocion fue efectuada en determinado cliente, sin importar si la compro
  -- directamente el o a traves del vendedor».
  --
  -- Hasta hoy el cliente salia SOLO del payload (`idCliente`). Si el navegador
  -- no lo mandaba -y cuando registra el vendedor no siempre lo manda- el
  -- pedido quedaba sin dueño: sin atribucion, sin puntos y sin tope por
  -- cliente. La funcion YA tenia al cliente en la mano para decidir el nivel
  -- de precio; lo que faltaba era usarlo.
  v_cli_promo := v_id_cliente;
  IF v_cli_promo IS NULL THEN
    IF v_cli.id IS NOT NULL THEN
      -- Camino del cliente: es el dueño de la sesion verificada.
      v_cli_promo := v_cli.id;
    ELSIF COALESCE(v_telefono, '') <> '' THEN
      -- Camino del vendedor: el telefono del pedido es el del cliente.
      SELECT c.id INTO v_cli_promo FROM clientes c
       WHERE RIGHT(REGEXP_REPLACE(COALESCE(c.telefono,''), '\D', '', 'g'), 10)
           = RIGHT(REGEXP_REPLACE(v_telefono, '\D', '', 'g'), 10)
       LIMIT 1;
    END IF;
  END IF;

  -- ── 2) Idempotency ──────────────────────────────────────────────────────
  IF v_idempotency <> '' THEN
    SELECT * INTO v_existente FROM ordenes WHERE idempotency_key = v_idempotency LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'duplicado', true,
        'idOrden', v_existente.id, 'consecutivo', v_existente.consecutivo);
    END IF;
  END IF;

  -- ── 3) RECOTIZAR CADA LÍNEA ─────────────────────────────────────────────
  FOR v_producto IN SELECT * FROM jsonb_array_elements(p_data->'productos') LOOP
    v_pid  := COALESCE(v_producto->>'idProducto', '');
    v_tv   := COALESCE(v_producto->>'tipoVenta', 'Por Pieza');
    v_cant := COALESCE((v_producto->>'cantidad')::NUMERIC, 0);
    v_gram := COALESCE((v_producto->>'gramos')::NUMERIC, 0);
    -- CAJA: 3/6/12 si la línea se vendió por caja; cualquier otra cosa = por pieza.
    v_caja  := CASE WHEN (v_producto->>'caja') ~ '^(3|6|12)$' THEN (v_producto->>'caja')::INTEGER ELSE 0 END;
    v_pcaja := NULL;
    v_promo_id := NULL; v_promo_unit := NULL;
    v_base := NULL; v_pct := 0; v_pkg := 0; v_p := NULL;
    v_es_canje := COALESCE((v_producto->>'canje')::BOOLEAN, false);

    IF v_pid ~ '^b[0-9]+$' THEN
      -- Bebida: una sola columna de precio, igual para todos los niveles.
      SELECT b.precio INTO v_base FROM productos_bebidas b
       WHERE b.id = SUBSTRING(v_pid FROM 2)::BIGINT
         AND COALESCE(b.activo, true) AND NOT COALESCE(b.descontinuado, false);
    ELSE
      IF v_pid ~ '^[0-9]+$' THEN
        SELECT * INTO v_p FROM productos WHERE id = v_pid::BIGINT;
      END IF;
      IF v_p.id IS NULL THEN
        SELECT * INTO v_p FROM productos
         WHERE sabor = v_producto->>'sabor'
           AND presentacion = v_producto->>'presentacion'
           AND NOT COALESCE(descontinuado, false)
         LIMIT 1;
      END IF;
      IF v_p.id IS NOT NULL THEN
        v_base := CASE v_nivel
                    WHEN 'tienda'      THEN v_p.precio_tienda
                    WHEN 'restaurante' THEN v_p.precio_restaurante
                    -- Puente vivo: mientras precio_mayorista sea 0/NULL se cobra
                    -- precio de tienda, igual que hace getPrecio en la app.
                    WHEN 'mayorista'   THEN COALESCE(NULLIF(v_p.precio_mayorista, 0), v_p.precio_tienda)
                    WHEN 'mostrador'   THEN v_p.precio_mostrador
                    ELSE v_p.precio_consumidor
                  END;
        v_pct := COALESCE(v_p.descuento_pct, 0);
        v_pkg := COALESCE(v_p.precio_granel_kg, 0);
        -- CAJA: precio propio de esa caja, si el producto lo tiene (NULL/0 = no).
        v_pcaja := CASE v_caja WHEN 3 THEN v_p.precio_caja_3 WHEN 6 THEN v_p.precio_caja_6 WHEN 12 THEN v_p.precio_caja_12 ELSE NULL END;
        IF COALESCE(v_pcaja, 0) <= 0 THEN v_pcaja := NULL; END IF;
      END IF;
    END IF;

    -- Una línea que no se puede cotizar tumba el pedido entero. Adivinar un
    -- precio sería volver al problema que esto viene a cerrar.
    IF v_base IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'producto_no_encontrado',
        'mensaje', 'No pudimos cotizar: ' ||
                   COALESCE(NULLIF(v_producto->>'sabor',''), v_pid, 'un producto'));
    END IF;

    -- CANJE: solo piezas de productos canjeables; el precio en puntos lo decide el servidor.
    IF v_es_canje THEN
      IF v_p.id IS NULL OR NOT COALESCE(v_p.canje_activo, false) OR v_tv <> 'Por Pieza' OR v_caja > 0
         OR v_cant <= 0 OR v_cant <> TRUNC(v_cant) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'canje_no_disponible',
          'mensaje', 'Ese producto no se puede canjear: ' || COALESCE(NULLIF(v_producto->>'sabor',''), v_pid));
      END IF;
      v_pts_unit  := public.puntos_de_canje(v_p.id);
      v_pts_canje := v_pts_canje + (v_cant * v_pts_unit)::INTEGER;
      v_pzs_canje := v_pzs_canje + v_cant::INTEGER;
      v_calc := v_calc || jsonb_build_object(
        'idProducto', v_pid, 'sabor', v_producto->>'sabor', 'presentacion', v_producto->>'presentacion',
        'tipoVenta', v_tv, 'cantidad', v_cant, 'gramos', v_gram, 'precio', 0, 'precioKg', 0,
        'subtotal', 0, 'caja', 0, 'puntosCanje', (v_cant * v_pts_unit)::INTEGER);
      CONTINUE;
    END IF;

    IF v_tv = 'A granel' THEN
      IF v_pkg <= 0 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'granel_sin_precio',
          'mensaje', 'Ese producto no se vende a granel');
      END IF;
      v_unit      := v_pkg;
      v_sub_linea := ROUND(v_gram / 1000.0 * v_pkg, 2);
    ELSE
      -- CAJA: el precio de caja es de TIENDA y MAYORISTA. Sin esta guarda un
      -- consumidor que mandara `caja: 12` a mano pagaba $300 en vez de 12 × $35
      -- (comprobado en staging el 13 sep 2026, PED-00033).
      IF v_nivel IN ('tienda', 'mayorista') AND v_pcaja IS NOT NULL AND v_caja > 0 AND v_cant > 0 AND MOD(v_cant, v_caja) = 0 THEN
        -- CAJA: cajas × precio propio de la caja. La cantidad sigue en piezas y
        -- el precio unitario que se guarda es informativo (precio_caja / piezas).
        v_sub_linea := ROUND(v_cant / v_caja * v_pcaja, 2);
        v_unit      := ROUND(v_pcaja / v_caja, 2);
      ELSE
        -- Mismo redondeo que la app (Math.round del precio con descuento).
        v_unit      := CASE WHEN v_pct > 0 THEN ROUND(v_base * (1 - v_pct / 100.0)) ELSE v_base END;
        v_sub_linea := ROUND(v_cant * v_unit, 2);
      END IF;

      -- PROMOCIONES (24 nov 2026, decision D2 de cambios/2026-11-24-promociones-diseno.md).
      -- Una promocion NO se suma a la caja ni al descuento de lista: es un
      -- candidato mas, y se queda el precio MAS BAJO para el cliente. Con un
      -- orden fijo, una promocion podia salir peor que el precio de caja que
      -- esa tienda ya tenia y se le cobraba de mas justo el dia de la promo.
      -- Desde el 1 ene 2027 tambien compite la promocion POR CAJA. El duelo lo resuelve `promocion_de_linea`, la misma
      -- que usa cotizar_linea. El ultimo argumento es el que hace que el tope por cliente exista al COBRAR.
      SELECT m.id_promocion, m.precio_unitario, m.subtotal INTO v_promo_id, v_promo_unit, v_promo_sub
        FROM public.promocion_de_linea(v_p.id, v_nivel, v_cant, v_caja, v_unit, v_sub_linea, v_cli_promo) m;
      IF v_promo_id IS NOT NULL THEN
        v_unit      := v_promo_unit;
        v_sub_linea := v_promo_sub;
      END IF;
    END IF;

  v_sub  := v_sub + v_sub_linea;
    IF v_sub_linea > 0 THEN v_lineas_pago := v_lineas_pago + 1; END IF;
    v_calc := v_calc || jsonb_build_object(
      'idProducto',   v_pid,
      'sabor',        v_producto->>'sabor',
      'presentacion', v_producto->>'presentacion',
      'tipoVenta',    v_tv,
      'cantidad',     v_cant,
      'gramos',       v_gram,
      'precio',       CASE WHEN v_tv = 'A granel' THEN 0 ELSE v_unit END,
      'precioKg',     CASE WHEN v_tv = 'A granel' THEN v_pkg ELSE 0 END,
      'subtotal',     v_sub_linea,
      'caja',         v_caja,
      'idPromocion',  v_promo_id,
      -- 19 sep 2026 (ingreso bruto/neto): lo rebajado de la lista del canal (descuento_pct o ahorro de la caja).
      'descuento',    CASE WHEN v_tv = 'A granel' THEN 0 ELSE GREATEST(0, ROUND(v_cant * v_base, 2) - v_sub_linea) END
    );
  END LOOP;

  -- ── 3b) CANJE: reglas de Abraham (18 sep 2026) ──────────────────────────
  IF v_pzs_canje > 0 THEN
    IF v_tipo_int <> '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'canje_no_disponible', 'mensaje', 'Un pedido interno no lleva canje');
    END IF;
    IF v_lineas_pago = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'canje_sin_compra',
        'mensaje', 'Para canjear puntos, agrega al menos un producto comprado.');
    END IF;
    IF v_pzs_canje > 5 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'canje_maximo',
        'mensaje', 'Puedes canjear hasta 5 piezas por pedido.');
    END IF;
    IF COALESCE((p_data->>'puntosCanje')::INTEGER, -1) <> v_pts_canje THEN
      RETURN jsonb_build_object('ok', false, 'error', 'puntos_cambiados',
        'mensaje', 'Los puntos del canje cambiaron. Revisa tu carrito y confirma de nuevo.',
        'puntosCorrectos', v_pts_canje, 'puntosEnviados', p_data->'puntosCanje');
    END IF;
    -- El cliente del canje: el de la sesión; con sesión de vendedor, el del pedido.
    v_cli_canje := CASE WHEN v_id_vend_ses IS NULL THEN v_cli.id ELSE v_id_cliente END;
    IF v_cli_canje IS NULL OR (v_id_vend_ses IS NULL AND v_id_cliente IS DISTINCT FROM v_cli_canje) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'canje_sin_cliente',
        'mensaje', 'Para canjear puntos necesitas tu cuenta verificada.');
    END IF;
    -- Dos pedidos a la vez no gastan el mismo saldo: candado por cliente hasta el fin de la transacción.
    PERFORM pg_advisory_xact_lock(hashtext('canje:' || v_cli_canje));
    -- Lo vencido se escribe antes de sumar: un punto vencido no se gasta (20260930000007).
    PERFORM public.vencer_puntos(v_cli_canje);
    SELECT COALESCE(SUM(puntos), 0) INTO v_saldo FROM lealtad_movimientos WHERE id_cliente = v_cli_canje;
    IF v_saldo < v_pts_canje THEN
      RETURN jsonb_build_object('ok', false, 'error', 'saldo_insuficiente',
        'mensaje', 'No te alcanzan los puntos para este canje.', 'saldo', v_saldo, 'puntos', v_pts_canje);
    END IF;
    SELECT COALESCE((valor->'redencion'->>'valor_punto_mxn')::NUMERIC, 0) INTO v_valor_punto
      FROM config_produccion WHERE clave = 'lealtad';
  END IF;

  -- ── 4) CUPÓN — lo valida quien ya sabía hacerlo ─────────────────────────
  IF v_cod_cupon <> '' AND v_tipo_int = '' THEN
    v_cupon := public.validar_cupon(v_cod_cupon, v_telefono, v_id_cliente, v_sub, v_nivel)::JSONB;
    IF COALESCE((v_cupon->>'ok')::BOOLEAN, false) THEN
      v_tipo_cup  := v_cupon->'cupon'->>'tipo';
      v_valor_cup := COALESCE((v_cupon->'cupon'->>'valor')::NUMERIC, 0);
      IF v_tipo_cup = 'descuento_pct' THEN
        v_desc := ROUND(v_sub * v_valor_cup / 100.0, 2);
      ELSIF v_tipo_cup = 'descuento_fijo' THEN
        v_desc := LEAST(v_valor_cup, v_sub);
      END IF;
    END IF;
  END IF;

  -- ── 5) ENVÍO ────────────────────────────────────────────────────────────
  -- 80 = COSTO_PAQUETERIA (index.html:3789). Es una constante duplicada en dos
  -- sitios: debería vivir en config_produccion y leerse desde los dos. Anotado.
  IF COALESCE(p_data->>'metodoEntrega','') = 'paqueteria'
     AND v_nivel = 'consumidor' AND v_tipo_int = '' THEN
    v_envio := 80;
  END IF;
  IF v_tipo_cup = 'envio_gratis' THEN v_desc_envio := v_envio; END IF;

  v_total := GREATEST(0, v_sub - v_desc + v_envio - v_desc_envio);

  IF v_tipo_int <> '' THEN
    v_total := 0; v_sub := 0; v_desc := 0;
  END IF;

  -- ── 6) CUADRE ───────────────────────────────────────────────────────────
  v_declarado := COALESCE((p_data->>'total')::NUMERIC, -1);
  IF v_tipo_int = '' AND ABS(v_total - v_declarado) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'precio_cambiado',
      'mensaje', 'El precio cambió. Revisa tu carrito y confirma de nuevo.',
      'totalCorrecto', v_total, 'subtotal', v_sub,
      'descuento', v_desc, 'envio', v_envio - v_desc_envio,
      'totalEnviado', v_declarado);
  END IF;

  -- ── 7) Estatus ──────────────────────────────────────────────────────────
  v_estatus_ped := 'Pendiente';
  v_estatus_pag := 'Pendiente';
  IF v_canal = 'mostrador' OR v_tipo_int <> '' THEN
    v_estatus_ped := 'Entregado';
    v_estatus_pag := 'Pagado';
    v_fecha_pago := NOW();
  END IF;

  v_consec := siguiente_consecutivo();

  INSERT INTO ordenes (
    consecutivo, canal, id_cliente, nombre_cliente,
    id_vendedor, nombre_vendedor,
    fecha_orden, fecha_entrega, fecha_pago,
    tipo_pago_id, tipo_pago,
    estatus_pedido, estatus_pago,
    subtotal, descuento, total, notas,
    cp, colonia, municipio, estado, direccion, coordenadas,
    zona_entrega, stripe_payment_id, cupon_codigo, tipo_interno,
    metodo_entrega,
    idempotency_key,
    puntos_canjeados, descuento_puntos,
    envio, descuento_envio
  ) VALUES (
    v_consec, v_canal, COALESCE(v_id_cliente, v_cli_promo), v_nombre_cli,
    COALESCE(v_id_vend_ses, NULLIF(p_data->>'idVendedor', '')::BIGINT),
    p_data->>'nombreVendedor',
    NOW(), COALESCE((SELECT CASE WHEN (fe AT TIME ZONE 'UTC')::time = '00:00' THEN fe + interval '18 hours' ELSE fe END FROM (SELECT (p_data->>'fechaEntrega')::timestamptz fe) s), NOW()), v_fecha_pago,
    COALESCE((p_data->>'tipoPagoId')::INTEGER, 0), p_data->>'tipoPago',
    v_estatus_ped, v_estatus_pag,
    v_sub, v_desc, v_total,          -- ← cifras del SERVIDOR
    p_data->>'notas', p_data->>'cp', p_data->>'colonia', p_data->>'municipio',
    p_data->>'estado', p_data->>'direccion', p_data->>'coordenadas',
    COALESCE(p_data->>'zonaEntrega', 'cdmx'),
    p_data->>'stripePaymentId',
    v_cod_cupon,
    v_tipo_int,
    -- 17 sep 2026 (Reparto P1): el método de entrega se guarda; misma condición que el envío.
    CASE WHEN COALESCE(p_data->>'metodoEntrega','') = 'paqueteria' AND v_nivel = 'consumidor' THEN 'paqueteria' ELSE 'domicilio' END,
    NULLIF(v_idempotency, ''),
    v_pts_canje, ROUND(v_pts_canje * COALESCE(v_valor_punto, 0), 2),
    v_envio, v_desc_envio
  ) RETURNING id INTO v_id_orden;

  -- ── 8) Líneas, con los precios recotizados ──────────────────────────────
  FOR v_producto IN SELECT * FROM jsonb_array_elements(v_calc) LOOP
    INSERT INTO ordenes_detalle (
      id_orden, consecutivo_orden,
      id_producto, sabor, presentacion, tipo_venta,
      cantidad, gramos_vendidos, precio_unitario, descuento, subtotal, precio_kg, notas_linea,
      piezas_por_caja, puntos_canje, id_promocion
    ) VALUES (
      v_id_orden, v_consec,
      v_producto->>'idProducto', v_producto->>'sabor', v_producto->>'presentacion',
      v_producto->>'tipoVenta',
      (v_producto->>'cantidad')::NUMERIC,
      (v_producto->>'gramos')::NUMERIC,
      (v_producto->>'precio')::NUMERIC,
      -- 19 sep 2026: descuento de la línea. Canje = valor de los puntos gastados (D4); internos, 0.
      CASE WHEN v_tipo_int <> '' THEN 0
           WHEN (v_producto->>'puntosCanje') IS NOT NULL THEN ROUND((v_producto->>'puntosCanje')::NUMERIC * COALESCE(v_valor_punto, 0), 2)
           ELSE COALESCE((v_producto->>'descuento')::NUMERIC, 0) END,
      (v_producto->>'subtotal')::NUMERIC,
      (v_producto->>'precioKg')::NUMERIC,
      CASE WHEN (v_producto->>'puntosCanje') IS NOT NULL THEN 'Canje Crunchy Club' END,
      CASE WHEN v_nivel IN ('tienda', 'mayorista') THEN NULLIF(COALESCE((v_producto->>'caja')::INTEGER, 0), 0) END,
      COALESCE((v_producto->>'puntosCanje')::INTEGER, 0),
      NULLIF(v_producto->>'idPromocion', '')::BIGINT
    );
    v_filas_det := v_filas_det + 1;
  END LOOP;

  -- ── 8b) CANJE: el asiento va en la misma transacción que el pedido (regla 27) ─
  IF v_pts_canje > 0 THEN
    PERFORM public.agregar_movimiento_lealtad(
      v_cli_canje, 'canje', -v_pts_canje, v_id_orden, v_consec, NULL, NULL,
      ROUND(v_pts_canje * COALESCE(v_valor_punto, 0), 2),
      'Canje de ' || v_pzs_canje || ' pieza' || CASE WHEN v_pzs_canje = 1 THEN '' ELSE 's' END || ' en ' || v_consec,
      COALESCE((SELECT nombre FROM vendedores WHERE id = v_id_vend_ses), 'cliente'));
  END IF;

  -- ── 9) USO DEL CUPÓN, EN LA MISMA TRANSACCIÓN ───────────────────────────
  -- Antes se registraba en una SEGUNDA llamada desde el navegador, con el error
  -- tragado (`catch(e) { /* no bloquear */ }`). Si la red se cortaba entre las
  -- dos, el pedido quedaba con su descuento aplicado y el cupón sin marcar: uno
  -- de un solo uso se podía volver a usar. El descuento ya se decide aquí
  -- arriba, así que el uso pertenece aquí. Ver cambios/2026-09-07-cupon-en-la-transaccion.md
  --
  -- Idempotente por (id_cupon, id_orden): si la llamada vieja del navegador
  -- llega después —una PWA cacheada la sigue haciendo— no cuenta dos veces.
  IF v_cod_cupon <> '' AND v_tipo_int = ''
     AND COALESCE((v_cupon->>'ok')::BOOLEAN, false) THEN
    DECLARE v_id_cup BIGINT;
    BEGIN
      SELECT id INTO v_id_cup FROM public.cupones WHERE codigo = v_cod_cupon LIMIT 1;
      IF v_id_cup IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.cupones_uso
            WHERE id_cupon = v_id_cup AND id_orden = v_id_orden::TEXT) THEN
        INSERT INTO public.cupones_uso
          (id_cupon, codigo, id_cliente, telefono, id_orden, monto_descuento)
        VALUES (v_id_cup, v_cod_cupon, v_id_cliente, v_telefono,
                v_id_orden::TEXT, v_desc + v_desc_envio);
        UPDATE public.cupones SET usos_actuales = COALESCE(usos_actuales, 0) + 1
         WHERE id = v_id_cup;
      END IF;
    END;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idOrden', v_id_orden,
    'consecutivo', v_consec,
    'lineas', v_filas_det,
    'total', v_total,
    'nivelPrecio', v_nivel,
    'puntosAcumulados', 0,
    'puntosCanjeados', v_pts_canje
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END;
$function$;


CREATE OR REPLACE FUNCTION public.cotizar_linea(p_id_producto bigint, p_nivel text, p_cantidad numeric, p_caja integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_p     productos%rowtype;
  v_base  numeric; v_pct numeric; v_pcaja numeric; v_unit numeric; v_sub numeric;
  v_caja  integer := case when p_caja in (3, 6, 12) then p_caja else 0 end;
  v_promo_id bigint; v_promo_unit numeric; v_promo_sub numeric;
  v_nivel text := lower(coalesce(p_nivel, 'consumidor'));
begin
  select * into v_p from productos where id = p_id_producto;
  if v_p.id is null or not coalesce(v_p.activo, true) or coalesce(v_p.descontinuado, false) then
    return jsonb_build_object('ok', false, 'error', 'producto_no_disponible');
  end if;
  if v_p.presentacion = 'Granel' or v_p.tipo_venta = 2 then
    return jsonb_build_object('ok', false, 'error', 'granel_no_soportado');
  end if;
  if p_cantidad is null or p_cantidad <= 0 or p_cantidad <> trunc(p_cantidad) then
    return jsonb_build_object('ok', false, 'error', 'cantidad_invalida');
  end if;
  v_base := case v_nivel
              when 'tienda'      then v_p.precio_tienda
              when 'restaurante' then v_p.precio_restaurante
              when 'mayorista'   then coalesce(nullif(v_p.precio_mayorista, 0), v_p.precio_tienda)
              when 'mostrador'   then v_p.precio_mostrador
              else v_p.precio_consumidor end;
  if v_base is null then
    return jsonb_build_object('ok', false, 'error', 'producto_no_disponible');
  end if;
  v_pct   := coalesce(v_p.descuento_pct, 0);
  v_pcaja := case v_caja when 3 then v_p.precio_caja_3 when 6 then v_p.precio_caja_6 when 12 then v_p.precio_caja_12 else null end;
  if coalesce(v_pcaja, 0) <= 0 then v_pcaja := null; end if;
  if v_nivel in ('tienda', 'mayorista') and v_pcaja is not null and v_caja > 0 and mod(p_cantidad, v_caja) = 0 then
    v_sub  := round(p_cantidad / v_caja * v_pcaja, 2);
    v_unit := round(v_pcaja / v_caja, 2);
  else
    v_unit := case when v_pct > 0 then round(v_base * (1 - v_pct / 100.0)) else v_base end;
    v_sub  := round(p_cantidad * v_unit, 2);
  end if;

  -- La promocion compite y gana solo si deja el precio mas bajo (D2). Mismo
  -- `promocion_de_linea` que usa crear_pedido: si el editor cotizara distinto,
  -- editar un pedido le cambiaria el precio al cliente sin motivo.
  select m.id_promocion, m.precio_unitario, m.subtotal into v_promo_id, v_promo_unit, v_promo_sub
    from public.promocion_de_linea(v_p.id, v_nivel, p_cantidad, v_caja, v_unit, v_sub) m;
  if v_promo_id is not null then
    v_unit := v_promo_unit;
    v_sub  := v_promo_sub;
  end if;
  return jsonb_build_object(
    'ok', true, 'idProducto', v_p.id::text, 'sabor', v_p.sabor, 'presentacion', v_p.presentacion,
    'tipoVenta', 'Por Pieza', 'cantidad', p_cantidad, 'gramos', 0,
    'precioUnitario', v_unit, 'subtotal', v_sub,
    'descuento', greatest(0, round(p_cantidad * v_base, 2) - v_sub),
    'piezasPorCaja', case when v_nivel in ('tienda', 'mayorista') and v_caja > 0 then v_caja else null end,
    'idPromocion', v_promo_id);
end $function$;


CREATE OR REPLACE FUNCTION public.catalogo_promociones(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_nivel text := lower(coalesce(p_data->>'nivel', 'consumidor'));
  v_tel   text;
  v_cli   bigint;
begin
  -- El cliente sale de SU sesion, nunca de un id que mande el navegador: un
  -- id a mano seria «dime las promociones de otra persona».
  v_tel := public.resolver_sesion_cliente(p_data->>'tokenCliente');
  if v_tel is not null then
    select c.id into v_cli from public.clientes c
     where right(regexp_replace(coalesce(c.telefono,''), '\D', '', 'g'), 10)
         = right(regexp_replace(v_tel, '\D', '', 'g'), 10)
     limit 1;
  end if;

  return (
    with vivas as (
      select p.id        as id_producto,
             m.id_promocion,
             m.precio_unitario,
             pr.tipo, pr.valor, pr.nombre, pr.aterriza_en, pr.hasta
        from public.productos p
        cross join lateral public.promocion_mejor(p.id, v_nivel, current_date, v_cli) m
        join public.promociones pr on pr.id = m.id_promocion
       where coalesce(p.activo, true) and not coalesce(p.descontinuado, false)
         and m.id_promocion is not null
    ),
    -- Las de CAJA van aparte: su precio es el de la caja entera y depende del tamaño.
    encaja as (
      select p.id as id_producto, n.piezas, m.id_promocion, m.precio_caja,
             pr.tipo, pr.valor, pr.nombre, pr.aterriza_en, pr.hasta, pr.cajas
        from public.productos p
        cross join (values (3), (6), (12)) n(piezas)
        cross join lateral public.promocion_mejor_caja(p.id, v_nivel, n.piezas, current_date, v_cli) m
        join public.promociones pr on pr.id = m.id_promocion
       where v_nivel = 'tienda' and coalesce(p.activo, true) and not coalesce(p.descontinuado, false)
    )
    select jsonb_build_object(
      'ok', true, 'nivel', v_nivel,
      -- Lo de siempre: que paga cada producto.
      'promos', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'idProducto', v.id_producto, 'idPromocion', v.id_promocion,
                 'precio', v.precio_unitario,
                 'tipo', v.tipo,
                 'pct', case when v.tipo = 'porcentaje' then round(v.valor, 0) end,
                 'nombre', v.nombre))
          from vivas v), '[]'::jsonb),
      'cajas', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'idProducto', e.id_producto, 'piezas', e.piezas, 'idPromocion', e.id_promocion,
                 'precio', e.precio_caja, 'tipo', e.tipo,
                 'pct', case when e.tipo = 'porcentaje' then round(e.valor, 0) end,
                 'nombre', e.nombre) order by e.id_producto, e.piezas)
          from encaja e), '[]'::jsonb),
      -- Una fila por promocion viva: para el banner que apunta por id y para
      -- la banda de la pestaña «En promocion».
      'promociones', coalesce((
        select jsonb_agg(distinct jsonb_build_object(
                 'id', v.id_promocion, 'nombre', v.nombre,
                 'aterriza', coalesce(v.aterriza_en, 'promocion'),
                 'tipo', v.tipo,
                 'pct', case when v.tipo = 'porcentaje' then round(v.valor, 0) end,
                 'hasta', v.hasta, 'cajas', v.cajas))
          from (select id_promocion, nombre, aterriza_en, tipo, valor, hasta, null::integer[] as cajas from vivas
                union all
                select id_promocion, nombre, aterriza_en, tipo, valor, hasta, cajas from encaja) v), '[]'::jsonb))
  );
end;
$function$;


-- Cambia lo que devuelve (columna `piezas`), asi que hay que tirarla y volver a cerrarla.
drop function public.promocion_margen(bigint);
CREATE OR REPLACE FUNCTION public.promocion_margen(p_promocion bigint)
 RETURNS TABLE(id_producto bigint, sabor text, presentacion text, canal text, precio_lista numeric, precio_promo numeric, costo numeric, margen_pct numeric, piezas integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  pr public.promociones%rowtype;
begin
  select * into pr from public.promociones where id = p_promocion;
  if pr.id is null then return; end if;

  return query
  with canales as (
    -- 27 nov 2026: FALTABA EL RESTAURANTE. `promocion_mejor` si le servia
    -- promociones -con `precio_restaurante`- y aqui no se comprobaba su
    -- margen: se cobraba a un canal cuyo piso nadie habia mirado. No hacia
    -- daño porque hoy su precio esta entre 7.7 % y 10.4 % POR ENCIMA del de
    -- tienda, pero eso es suerte, no una garantia.
    select c.canal from (values ('consumidor'), ('tienda'), ('restaurante')) as c(canal)
    where (pr.publico = 'todos')
       or (pr.publico = 'consumidores'  and c.canal = 'consumidor')
       or (pr.publico = 'tiendas'       and c.canal = 'tienda')
       or (pr.publico = 'restaurantes'  and c.canal = 'restaurante')
  ),
  skus as (
    select distinct p.*
      from public.promocion_items i
      join public.productos p
        on (i.id_producto is not null and p.id = i.id_producto)
        or (i.id_producto is null
            and (coalesce(i.sabor, '') = '' or p.sabor = i.sabor)
            and (coalesce(i.presentacion, '') = '' or p.presentacion = i.presentacion))
     where i.id_promocion = p_promocion
       and coalesce(p.activo, true) and not coalesce(p.descontinuado, false)
  ),
  base as (
    select s.id, s.sabor, s.presentacion, c.canal,
           case c.canal when 'tienda'      then s.precio_tienda
                        when 'restaurante' then s.precio_restaurante
                        else s.precio_consumidor end as lista,
           null::integer as pz
      from skus s cross join canales c
     where pr.cajas is null
    union all
    -- POR CAJA: la «lista» es el precio de la caja y el costo, el de todas sus piezas. Un producto sin precio de
    -- caja de ese tamaño no sale: la promocion no lo toca.
    select s.id, s.sabor, s.presentacion, 'tienda', k.precio, k.pz
      from skus s
      cross join lateral (values (3, s.precio_caja_3), (6, s.precio_caja_6), (12, s.precio_caja_12)) k(pz, precio)
     where k.pz = any(pr.cajas) and k.precio > 0
  )
  select b.id, b.sabor, b.presentacion, b.canal,
         round(b.lista, 2) as precio_lista,
         v.promo as precio_promo,
         round(ct.costo, 2) as costo,
         case when v.promo > 0 and ct.costo is not null
              then round((v.promo - ct.costo) / v.promo * 100, 1) end as margen_pct,
         b.pz
    from base b
    -- El MISMO precio que se va a cobrar. Antes aqui habia un `round(...,2)`
    -- propio, y por eso la consola enseñaba $30.40 de un producto que se
    -- cobra a $30: el margen salia calculado sobre un precio inexistente.
    cross join lateral (select public.precio_promocional(b.lista, pr.tipo, pr.valor) as promo) v
    cross join lateral (select public.costo_sku(b.id, current_date) * coalesce(b.pz, 1) as costo) ct
   where b.lista is not null;
end;
$function$;
revoke all on function public.promocion_margen(bigint) from public, anon, authenticated;
grant execute on function public.promocion_margen(bigint) to service_role;


CREATE OR REPLACE FUNCTION public.promociones_admin(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_piso numeric;
begin
  if not public.sesion_es_dueno(p_data->>'token') then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  select coalesce((valor->>'piso_margen')::numeric, 15) into v_piso
    from public.config_produccion where clave = 'promociones';

  return jsonb_build_object(
    'ok', true,
    'piso_margen', coalesce(v_piso, 15),
    'promociones', coalesce((
      select jsonb_agg(x order by x->>'nombre')
        from (
          select jsonb_build_object(
                   'id', pr.id, 'clave', pr.clave, 'nombre', pr.nombre, 'descripcion', pr.descripcion,
                   'imagen', pr.imagen, 'tipo', pr.tipo, 'valor', pr.valor,
                   'publico', pr.publico, 'cajas', pr.cajas, 'desde', pr.desde, 'hasta', pr.hasta,
                   'activa', pr.activa, 'acumulable_con_cupon', pr.acumulable_con_cupon,
                   'es_gancho', pr.es_gancho, 'aterriza_en', pr.aterriza_en,
                   'limitePorCliente', pr.limite_por_cliente,
                   'limiteTotal', pr.limite_total,
                   'presupuesto', pr.presupuesto,
                   -- Lo gastado viaja con la promocion, como el margen: es el
                   -- dato con el que se decide si todavia sirve.
                   'consumo', (select to_jsonb(c) from public.promocion_consumo(pr.id) c),
                   'items', coalesce((select jsonb_agg(jsonb_build_object(
                              'id', i.id, 'idProducto', i.id_producto, 'sabor', i.sabor,
                              'presentacion', i.presentacion, 'cantidad', i.cantidad))
                              from public.promocion_items i where i.id_promocion = pr.id), '[]'::jsonb),
                   'tramos', coalesce((select jsonb_agg(jsonb_build_object(
                              'desdeMonto', t.desde_monto, 'valor', t.valor) order by t.desde_monto)
                              from public.promocion_tramos t where t.id_promocion = pr.id), '[]'::jsonb),
                   'margen', coalesce((select jsonb_agg(jsonb_build_object(
                              'idProducto', m.id_producto, 'sabor', m.sabor,
                              'presentacion', m.presentacion, 'canal', m.canal,
                              'precioLista', m.precio_lista, 'precioPromo', m.precio_promo,
                              'costo', m.costo, 'margenPct', m.margen_pct, 'piezas', m.piezas))
                              from public.promocion_margen(pr.id) m), '[]'::jsonb),
                   'usada', exists (select 1 from public.ordenes_detalle d where d.id_promocion = pr.id)
                 ) as x
            from public.promociones pr
        ) s), '[]'::jsonb));
end;
$function$;


CREATE OR REPLACE FUNCTION public.guardar_promocion(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j        jsonb := p_data->'promocion';
  v_id     bigint;
  v_act    public.promociones%rowtype;
  v_nombre text; v_tipo text; v_valor numeric; v_pub text; v_desde date; v_hasta date;
  v_clave  text;
  v_activa boolean; v_acum boolean; v_gancho boolean; v_aterriza text; v_desc text; v_img text;
  v_items  jsonb; v_tramos jsonb; v_item jsonb;
  v_piso   numeric; v_peor numeric; v_actor text;
  v_lpc integer; v_lt integer; v_pres numeric;
  v_n      integer;
  v_cajas  integer[];   -- tamaños de caja; NULL = por pieza
begin
  if not public.sesion_es_dueno(p_data->>'token') then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if j is null or jsonb_typeof(j) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'falta', 'mensaje', 'Falta la promoción.');
  end if;

  v_id := nullif(j->>'id', '')::bigint;
  if v_id is not null then
    select * into v_act from public.promociones where id = v_id;
    if v_act.id is null then return jsonb_build_object('ok', false, 'error', 'no_existe', 'mensaje', 'Esa promoción no existe.'); end if;
  end if;

  v_nombre   := coalesce(nullif(trim(j->>'nombre'), ''), v_act.nombre);
  v_desc     := coalesce(j->>'descripcion', v_act.descripcion, '');
  v_img      := coalesce(nullif(trim(j->>'imagen'), ''), v_act.imagen);
  v_tipo     := coalesce(nullif(lower(trim(j->>'tipo')), ''), v_act.tipo);
  v_pub      := coalesce(nullif(lower(trim(j->>'publico')), ''), v_act.publico, 'todos');
  v_aterriza := coalesce(nullif(lower(trim(j->>'aterrizaEn')), ''), v_act.aterriza_en, 'promocion');
  v_activa   := coalesce((j->>'activa')::boolean, v_act.activa, true);
  v_acum     := coalesce((j->>'acumulableConCupon')::boolean, v_act.acumulable_con_cupon, false);
  v_gancho   := coalesce((j->>'esGancho')::boolean, v_act.es_gancho, false);
  begin v_valor := coalesce(nullif(j->>'valor', '')::numeric, v_act.valor); exception when others then v_valor := null; end;
  -- Los tres topes. Mandar la clave vacia los QUITA (sin tope); no mandarla
  -- los deja como estaban, que es lo que hace el resto de esta funcion.
  begin
    v_lpc  := case when j ? 'limitePorCliente' then nullif(j->>'limitePorCliente','')::integer else v_act.limite_por_cliente end;
    v_lt   := case when j ? 'limiteTotal'      then nullif(j->>'limiteTotal','')::integer      else v_act.limite_total end;
    v_pres := case when j ? 'presupuesto'      then nullif(j->>'presupuesto','')::numeric      else v_act.presupuesto end;
  exception when others then
    v_lpc := v_act.limite_por_cliente; v_lt := v_act.limite_total; v_pres := v_act.presupuesto;
  end;
  if v_lpc is not null and v_lpc <= 0 then return jsonb_build_object('ok', false, 'error', 'limite', 'mensaje', 'El limite por cliente debe ser mayor que 0.'); end if;
  if v_lt  is not null and v_lt  <= 0 then return jsonb_build_object('ok', false, 'error', 'limite', 'mensaje', 'El limite total debe ser mayor que 0.'); end if;
  if v_pres is not null and v_pres <= 0 then return jsonb_build_object('ok', false, 'error', 'limite', 'mensaje', 'El presupuesto debe ser mayor que 0.'); end if;
  begin
    v_desde := coalesce(nullif(j->>'desde', '')::date, v_act.desde);
    v_hasta := coalesce(nullif(j->>'hasta', '')::date, v_act.hasta);
  exception when others then v_desde := null; v_hasta := null; end;

  -- La clave va DESPUES de leer la fecha: antes se calculaba con `v_desde` todavia vacia y una promocion de febrero
  -- guardada en enero salia con clave de enero.
  -- La clave es la IDENTIDAD de la promocion. Si no viene, se genera; si la
  -- promocion ya tenia una, se conserva: cambiarla seria crear otra cosa.
  -- Lo que se escribe es la CAMPAÑA; la letra del canal la pone el servidor.
  -- Asi dos promociones de la misma idea en canales distintos comparten el
  -- tronco de la clave y se pueden sumar despues.
  v_clave    := public.promocion_clave_nueva(
                  v_desde, v_pub, coalesce(nullif(btrim(j->>'clave'), ''), v_act.clave));
  if v_nombre is null then return jsonb_build_object('ok', false, 'error', 'nombre', 'mensaje', 'Ponle nombre.'); end if;
  -- El publico se valida AQUI con un mensaje que se entiende. Sin esto, un
  -- valor raro revienta contra el `check` de la tabla y la pantalla enseña un
  -- error de Postgres.
  if v_pub not in ('consumidores', 'tiendas', 'restaurantes', 'todos') then
    return jsonb_build_object('ok', false, 'error', 'publico',
      'mensaje', 'El publico vale consumidores, tiendas, restaurantes o todos. ' ||
                 'El mayorista nunca entra en promociones.');
  end if;
  -- POR CAJA. Mandar la clave vacia la vuelve por pieza; no mandarla la deja como estaba.
  v_cajas := v_act.cajas;
  if j ? 'cajas' then
    begin
      select array_agg(distinct x::integer order by x::integer) into v_cajas
        from jsonb_array_elements_text(case when jsonb_typeof(j->'cajas') = 'array' then j->'cajas' else '[]'::jsonb end) x;
    exception when others then v_cajas := array[0]; end;
  end if;
  if v_cajas is not null then
    if not (v_cajas <@ array[3, 6, 12]) then
      return jsonb_build_object('ok', false, 'error', 'cajas', 'mensaje', 'La caja es de 3, 6 o 12 piezas.');
    end if;
    if v_pub <> 'tiendas' then
      return jsonb_build_object('ok', false, 'error', 'cajas',
        'mensaje', 'Una promoción por caja es solo para tiendas: los demás no compran por caja.');
    end if;
    if v_tipo = 'paquete' then
      return jsonb_build_object('ok', false, 'error', 'cajas', 'mensaje', 'Un paquete no puede ser por caja.');
    end if;
    if v_tipo = 'precio_fijo' and cardinality(v_cajas) > 1 then
      return jsonb_build_object('ok', false, 'error', 'cajas',
        'mensaje', 'Con precio fijo elige un solo tamaño de caja: el precio es de la caja entera.');
    end if;
  end if;
  if v_tipo is null or v_tipo not in ('porcentaje', 'precio_fijo', 'paquete') then
    return jsonb_build_object('ok', false, 'error', 'tipo', 'mensaje', 'Tipo: porcentaje, precio_fijo o paquete.');
  end if;
  if v_valor is null or v_valor <= 0 then return jsonb_build_object('ok', false, 'error', 'valor', 'mensaje', 'El valor debe ser mayor que 0.'); end if;
  if v_tipo in ('porcentaje', 'paquete') and v_valor > 100 then
    return jsonb_build_object('ok', false, 'error', 'valor', 'mensaje', 'Un porcentaje no pasa de 100.');
  end if;
  if v_desde is null or v_hasta is null or v_hasta < v_desde then
    return jsonb_build_object('ok', false, 'error', 'fechas', 'mensaje', 'Fechas AAAA-MM-DD, y «hasta» no antes de «desde».');
  end if;

  v_items  := coalesce(j->'items', '[]'::jsonb);
  v_tramos := coalesce(j->'tramos', '[]'::jsonb);
  if jsonb_typeof(v_items) <> 'array' then v_items := '[]'::jsonb; end if;

  -- Si no vienen items y la promocion ya existe, se conservan los suyos.
  if jsonb_array_length(v_items) = 0 and v_id is not null then
    v_items := coalesce((select jsonb_agg(jsonb_build_object(
                 'idProducto', i.id_producto, 'sabor', i.sabor,
                 'presentacion', i.presentacion, 'cantidad', i.cantidad))
                 from public.promocion_items i where i.id_promocion = v_id), '[]'::jsonb);
  end if;
  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('ok', false, 'error', 'items', 'mensaje', 'Di a qué productos aplica.');
  end if;
  if v_tipo = 'paquete' and jsonb_array_length(v_items) < 2 then
    return jsonb_build_object('ok', false, 'error', 'items', 'mensaje', 'Un paquete lleva al menos dos productos.');
  end if;

  -- Cada item, contra la base. Mismo criterio que /api/banners: un nombre que
  -- no existe no se guarda, porque falla en silencio meses despues.
  for v_item in select * from jsonb_array_elements(v_items) loop
    if nullif(v_item->>'idProducto', '') is not null then
      if not exists (select 1 from public.productos p where p.id = (v_item->>'idProducto')::bigint
                       and coalesce(p.activo, true) and not coalesce(p.descontinuado, false)) then
        return jsonb_build_object('ok', false, 'error', 'item', 'mensaje', 'Un producto de la lista no existe o está dado de baja.');
      end if;
    elsif v_tipo = 'paquete' then
      return jsonb_build_object('ok', false, 'error', 'item', 'mensaje', 'En un paquete cada producto se elige uno por uno.');
    else
      if coalesce(v_item->>'sabor', '') <> '' and not exists (select 1 from public.productos p where p.sabor = v_item->>'sabor') then
        return jsonb_build_object('ok', false, 'error', 'item', 'mensaje', 'El sabor «' || (v_item->>'sabor') || '» no existe en el catálogo.');
      end if;
      if coalesce(v_item->>'presentacion', '') <> '' and not exists (select 1 from public.productos p where p.presentacion = v_item->>'presentacion') then
        return jsonb_build_object('ok', false, 'error', 'item', 'mensaje', 'La presentación «' || (v_item->>'presentacion') || '» no existe.');
      end if;
    end if;
  end loop;

  select coalesce(v.nombre, 'alguien') into v_actor
    from public.resolver_sesion_vendedor(p_data->>'token') s
    join public.vendedores v on v.id = s.id_vendedor;

  if v_id is null then
  -- Dos promociones no pueden compartir clave: es una identidad. Si la
  -- calculada ya es de otra, se dice en vez de reventar contra el indice.
  if exists (select 1 from public.promociones pr
              where pr.clave = v_clave and pr.id is distinct from v_id) then
    return jsonb_build_object('ok', false, 'error', 'clave_ocupada',
      'mensaje', 'La clave ' || v_clave || ' ya es de otra promocion. ' ||
                 'Cambia la campaña o el canal.');
  end if;

    insert into public.promociones (clave, nombre, descripcion, imagen, tipo, valor, publico, desde, hasta,
                                    activa, acumulable_con_cupon, es_gancho, aterriza_en, creado_por,
                                    limite_por_cliente, limite_total, presupuesto, cajas)
    values (v_clave, v_nombre, v_desc, v_img, v_tipo, v_valor, v_pub, v_desde, v_hasta,
            v_activa, v_acum, v_gancho, v_aterriza, v_actor,
            v_lpc, v_lt, v_pres, v_cajas)
    returning id into v_id;
  else
    update public.promociones
       set clave = v_clave,
           nombre = v_nombre, descripcion = v_desc, imagen = v_img, tipo = v_tipo, valor = v_valor,
           publico = v_pub, desde = v_desde, hasta = v_hasta, activa = v_activa,
           acumulable_con_cupon = v_acum, es_gancho = v_gancho, aterriza_en = v_aterriza,
           limite_por_cliente = v_lpc, limite_total = v_lt, presupuesto = v_pres, cajas = v_cajas,
           actualizado_en = now()
     where id = v_id;
  end if;

  delete from public.promocion_items where id_promocion = v_id;
  insert into public.promocion_items (id_promocion, id_producto, sabor, presentacion, cantidad)
  select v_id, nullif(e->>'idProducto', '')::bigint, nullif(e->>'sabor', ''), nullif(e->>'presentacion', ''),
         greatest(1, coalesce(nullif(e->>'cantidad', '')::integer, 1))
    from jsonb_array_elements(v_items) e;

  delete from public.promocion_tramos where id_promocion = v_id;
  if jsonb_typeof(v_tramos) = 'array' then
    insert into public.promocion_tramos (id_promocion, desde_monto, valor)
    select v_id, (e->>'desdeMonto')::numeric, (e->>'valor')::numeric
      from jsonb_array_elements(v_tramos) e
     where nullif(e->>'desdeMonto','') is not null and nullif(e->>'valor','') is not null;
  end if;

  -- D4: el margen se mira SIEMPRE, y manda. Se calcula despues de guardar los
  -- items porque es lo que define que SKU toca; si no pasa el piso, se
  -- deshace la transaccion entera.
  select coalesce((valor->>'piso_margen')::numeric, 15) into v_piso
    from public.config_produccion where clave = 'promociones';
  v_piso := coalesce(v_piso, 15);
  select min(m.margen_pct), count(*) into v_peor, v_n from public.promocion_margen(v_id) m;

  if v_n = 0 then
    raise exception '%', case when v_cajas is null then 'sin_skus' else 'sin_caja' end;
  end if;
  if not v_gancho and v_peor is not null and v_peor < v_piso then
    raise exception 'margen_bajo:%:%', round(v_peor, 1), v_piso;
  end if;

  select pr.clave into v_clave from public.promociones pr where pr.id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'clave', v_clave, 'peorMargen', v_peor, 'pisoMargen', v_piso,
    'limitePorCliente', v_lpc, 'limiteTotal', v_lt, 'presupuesto', v_pres,
    'margen', coalesce((select jsonb_agg(jsonb_build_object(
        'idProducto', m.id_producto, 'sabor', m.sabor, 'presentacion', m.presentacion,
        'canal', m.canal, 'precioLista', m.precio_lista, 'precioPromo', m.precio_promo,
        'costo', m.costo, 'margenPct', m.margen_pct, 'piezas', m.piezas)) from public.promocion_margen(v_id) m), '[]'::jsonb));
exception
  when others then
    if sqlerrm like 'margen_bajo:%' then
      return jsonb_build_object('ok', false, 'error', 'margen_bajo',
        'mensaje', 'Deja ' || split_part(sqlerrm, ':', 2) || ' % de margen y el piso es ' ||
                   split_part(sqlerrm, ':', 3) || ' %. Si es a propósito, márcala como promoción de gancho.');
    elsif sqlerrm = 'sin_skus' then
      return jsonb_build_object('ok', false, 'error', 'sin_skus', 'mensaje', 'Esa selección no toca ningún producto activo.');
    elsif sqlerrm = 'sin_caja' then
      return jsonb_build_object('ok', false, 'error', 'sin_caja',
        'mensaje', 'Ninguno de esos productos tiene precio de caja de ese tamaño. Se pone en Productos.');
    end if;
    raise;
end;
$function$;


CREATE OR REPLACE FUNCTION public.promociones_importar(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_filas  jsonb   := coalesce(p_data->'filas', '[]'::jsonb);
  -- Por omision NO escribe. Un valor por omision que escribe es un valor por
  -- omision que muerde.
  v_probar boolean := coalesce((p_data->>'probar')::boolean, true);
  v_rep    jsonb   := '[]'::jsonb;
  v_malas  jsonb   := '[]'::jsonb;
  v_nuevas int := 0; v_edit int := 0;
  f        record;
  g        record;
  v_id     bigint;
  v_r      jsonb;
  v_n      int := 0;
begin
  if not public.sesion_es_dueno(p_data->>'token') then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if jsonb_typeof(v_filas) <> 'array' or jsonb_array_length(v_filas) = 0 then
    return jsonb_build_object('ok', false, 'error', 'vacio', 'mensaje', 'El archivo no trae filas.');
  end if;
  if jsonb_array_length(v_filas) > 500 then
    return jsonb_build_object('ok', false, 'error', 'muchas', 'mensaje', 'Mas de 500 filas. Partelo en dos archivos.');
  end if;

  drop table if exists _imp;
  create temp table _imp (
    -- `clave` es la LLAVE DE AGRUPACION (lo que decide que filas son la misma
    -- promocion); `clave_dada` es la que escribio la persona, o NULL. Son dos
    -- cosas distintas y mezclarlas fue la tentacion: agrupar por nombre cuando
    -- no hay clave sigue haciendo falta.
    n int, nombre text, clave text, clave_dada text, id_prod bigint,
    desde date, hasta date, sku text, item jsonb,
    pct numeric, canal text, segmento text, presupuesto numeric,
    lpc int, lt int, gancho boolean, err text, cajas int[]
  ) on commit drop;

  -- ── 4a. Cada celda, leida y juzgada ─────────────────────────────────────
  for f in select e.valor, e.n from jsonb_array_elements(v_filas) with ordinality e(valor, n) loop
    declare
      r_nombre text := nullif(btrim(coalesce(public.promocion_col(f.valor, array['nombre','promocion','nombredelapromocion']), '')), '');
      r_desde  text := public.promocion_col(f.valor, array['desde','vigenciadesde','inicio','vigencia','desdefecha']);
      r_hasta  text := public.promocion_col(f.valor, array['hasta','vigenciahasta','fin','hastafecha']);
      r_sku    text := public.promocion_col(f.valor, array['sku','producto','skuproducto','productos']);
      -- OJO: aqui NO vale un 'id' a secas. En esta hoja «id» es el del
      -- PRODUCTO, y aceptarlo para las dos cosas convertiria un id de producto
      -- en la identidad de la promocion.
      r_clave  text := public.promocion_col(f.valor, array['clave','clavepromocion','idpromocion','codigo','codigopromocion']);
      r_idprod text := public.promocion_col(f.valor, array['idproducto','idprod','idsku','productoid']);
      r_pct    text := public.promocion_col(f.valor, array['descuento','descuentopct','pctdescuento','porcentaje','descuentoporcentaje','pct']);
      r_canal  text := public.promocion_col(f.valor, array['canal','publico','canalventa']);
      r_seg    text := public.promocion_col(f.valor, array['segmento','segmentacion','segmentocliente']);
      r_pres   text := public.promocion_col(f.valor, array['presupuesto','presupuestomax','presupuestoasociado']);
      r_lpc    text := public.promocion_col(f.valor, array['limiteporcliente','limitecliente','maxporcliente','topeporcliente']);
      r_lt     text := public.promocion_col(f.valor, array['limitetotal','maxtotal','topetotal','limitepromocionestotales']);
      r_gancho text := public.promocion_col(f.valor, array['gancho','esgancho','promociondegancho']);
      -- «12», «6 y 12», «todas». Vacia = por pieza.
      r_cajas  text := public.promocion_col(f.valor, array['caja','cajas','porcaja','tamanodecaja','piezasporcaja']);
      e_cajas  int[];
      e_desde  date; e_hasta date; e_pct numeric; e_pres numeric; e_lpc int; e_lt int;
      e_item   jsonb; e_canal text; e_err text := ''; e_gancho boolean := false;
      e_idprod bigint; e_real text;
    begin
      -- Una fila completamente vacia no es un error: se salta.
      if r_nombre is null and r_sku is null and r_pct is null and r_desde is null then
        continue;
      end if;

      if r_nombre is null then e_err := e_err || 'sin nombre; '; end if;

      e_desde := public.promocion_fecha(r_desde);
      e_hasta := public.promocion_fecha(r_hasta);
      if e_desde is null then e_err := e_err || 'fecha «desde» que no se entiende (AAAA-MM-DD); '; end if;
      if e_hasta is null then e_err := e_err || 'fecha «hasta» que no se entiende (AAAA-MM-DD); '; end if;
      if e_desde is not null and e_hasta is not null and e_hasta < e_desde then
        e_err := e_err || '«hasta» antes de «desde»; ';
      end if;

      begin e_pct := nullif(btrim(replace(coalesce(r_pct, ''), '%', '')), '')::numeric;
      exception when others then e_pct := null; end;
      if e_pct is null then e_err := e_err || 'descuento vacio o que no es un numero; ';
      elsif e_pct <= 0 or e_pct > 100 then e_err := e_err || 'el descuento va entre 0 y 100; '; end if;

      -- EL ID MANDA Y EL SKU ES TESTIGO. Lo valioso de llevar los dos no es
      -- tener el dato dos veces: es que TIENEN QUE COINCIDIR. Dos campos que
      -- deben concordar cazan la fila copiada a medias; uno solo, no.
      begin e_idprod := nullif(btrim(coalesce(r_idprod, '')), '')::bigint;
      exception when others then e_idprod := null;
        e_err := e_err || 'el id de producto no es un numero; '; end;

      if e_idprod is not null then
        select p.sabor || ' ' || p.presentacion into e_real
          from public.productos p
         where p.id = e_idprod and coalesce(p.activo, true) and not coalesce(p.descontinuado, false);
        if e_real is null then
          e_err := e_err || 'el id de producto ' || e_idprod || ' no esta en el catalogo activo; ';
        else
          e_item := jsonb_build_object('idProducto', e_idprod);
          -- El testigo. Si el texto no es el de ese id, la fila NO se aplica a
          -- ninguno de los dos: se para y se dice cual es cual.
          if r_sku is not null and lower(btrim(r_sku)) <> lower(e_real) then
            e_err := e_err || 'el id ' || e_idprod || ' es «' || e_real ||
                     '», no «' || r_sku || '»; ';
          end if;
        end if;
      elsif r_sku is null then
        e_err := e_err || 'sin sku ni id de producto; ';
      else
        -- Sin id, vale lo de siempre: un id, «Sabor Presentacion», un sabor
        -- entero o una presentacion entera. Las reglas POR SABOR no tienen id,
        -- asi que la columna nueva no puede ser obligatoria.
        e_item := public.promocion_sku_a_item(r_sku);
        if e_item is null then
          e_err := e_err || 'el sku «' || r_sku || '» no esta en el catalogo activo; ';
        end if;
      end if;

      e_canal := case lower(coalesce(btrim(r_canal), 'todos'))
                   when '' then 'todos'
                   when 'todos' then 'todos' when 'ambos' then 'todos' when 'todo' then 'todos'
                   when 'consumidor' then 'consumidores' when 'consumidores' then 'consumidores'
                   when 'web' then 'consumidores' when 'mostrador' then 'consumidores'
                   when 'tienda' then 'tiendas' when 'tiendas' then 'tiendas'
                   -- 27 nov 2026: el restaurante deja de viajar con las
                   -- tiendas. «Cada uno es independiente» -Abraham-, y es
                   -- verdad: otro precio de lista, otro margen, otra forma de
                   -- comprar. «b2b» ya no vale: ahora es ambiguo, y adivinar
                   -- cual de los dos queria decir seria elegirle el precio.
                   when 'restaurante' then 'restaurantes'
                   when 'restaurantes' then 'restaurantes'
                   else null end;
      if e_canal is null then
        if lower(btrim(coalesce(r_canal, ''))) = 'mayorista' then
          e_err := e_err || 'el mayorista nunca entra en promociones (ya compra al precio mas bajo); ';
        else
          e_err := e_err || 'canal «' || r_canal ||
                   '»: vale consumidor, tienda, restaurante o todos; ';
        end if;
      end if;

      if r_seg is not null and lower(btrim(r_seg)) not in ('todos', 'todo', 'general', '-') then
        e_err := e_err || 'la segmentacion por cliente todavia no existe: por ahora solo «todos»; ';
      end if;

      begin e_pres := nullif(btrim(replace(replace(coalesce(r_pres, ''), '$', ''), ',', '')), '')::numeric;
      exception when others then e_pres := null; e_err := e_err || 'presupuesto que no es un numero; '; end;
      if e_pres is not null and e_pres <= 0 then e_err := e_err || 'el presupuesto debe ser mayor que 0; '; end if;

      begin e_lpc := nullif(btrim(coalesce(r_lpc, '')), '')::int;
      exception when others then e_lpc := null; e_err := e_err || 'limite por cliente que no es entero; '; end;
      begin e_lt := nullif(btrim(coalesce(r_lt, '')), '')::int;
      exception when others then e_lt := null; e_err := e_err || 'limite total que no es entero; '; end;
      if e_lpc is not null and e_lpc <= 0 then e_err := e_err || 'el limite por cliente debe ser mayor que 0; '; end if;
      if e_lt  is not null and e_lt  <= 0 then e_err := e_err || 'el limite total debe ser mayor que 0; '; end if;

      if r_cajas is not null and lower(btrim(r_cajas)) not in ('no', '-', 'pieza', 'por pieza') then
        if lower(btrim(r_cajas)) in ('todas', 'todos', 'si', 'sí') then
          e_cajas := array[3, 6, 12];
        else
          select array_agg(distinct x[1]::int order by x[1]::int) into e_cajas
            from regexp_matches(r_cajas, '[0-9]{1,4}', 'g') x;
          if e_cajas is null or not (e_cajas <@ array[3, 6, 12]) then
            e_err := e_err || 'caja «' || r_cajas || '»: vale 3, 6, 12 o «todas» (vacia = por pieza); ';
            e_cajas := null;
          end if;
        end if;
        if e_cajas is not null and e_canal is distinct from 'tiendas' then
          e_err := e_err || 'una promocion por caja es solo para el canal tienda; ';
        end if;
      end if;

      e_gancho := lower(btrim(coalesce(r_gancho, ''))) in ('si', 'sí', 'x', 'true', 'verdadero', '1');

      -- La llave de agrupacion es la CLAVE si la hay, y si no el nombre. Asi
      -- una hoja sin claves se sigue comportando como siempre.
      -- El CANAL entra en la llave de agrupacion. Sin esto, escribir la misma
      -- campaña para consumidor y para tienda -que es justo para lo que sirve-
      -- las juntaba en una sola promocion y saltaba «las filas no dicen lo
      -- mismo». Ahora son dos promociones hermanas.
      insert into _imp values (f.n, r_nombre,
                               lower(btrim(coalesce(nullif(btrim(coalesce(r_clave, '')), ''), r_nombre, '')))
                                 || '|' || coalesce(e_canal, '~'),
                               nullif(btrim(coalesce(r_clave, '')), ''), e_idprod,
                               e_desde, e_hasta,
                               r_sku, e_item, e_pct, e_canal, r_seg, e_pres, e_lpc, e_lt, e_gancho,
                               nullif(btrim(trim(trailing '; ' from e_err)), ''), e_cajas);
    end;
  end loop;

  select count(*) into v_n from _imp;
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'error', 'vacio', 'mensaje', 'Todas las filas estan vacias.');
  end if;

  -- ── 4b. Errores de forma, TODOS juntos ──────────────────────────────────
  select coalesce(jsonb_agg(jsonb_build_object('fila', n, 'nombre', nombre, 'mensaje', err) order by n), '[]'::jsonb)
    into v_malas from _imp where err is not null;

  -- ── 4c. Las filas de una misma promocion tienen que decir lo MISMO ──────
  -- Si dos filas de «Octubre Habanero» dicen 5 % y 7 %, elegir una en silencio
  -- seria cobrar un precio que nadie escribio.
  for g in
    select clave, min(clave_dada) as clave_dada, count(distinct clave_dada) as d9,
           min(n) as n, min(nombre) as nombre, count(*) as filas,
           count(distinct coalesce(desde::text, '~'))       as d1,
           count(distinct coalesce(hasta::text, '~'))       as d2,
           count(distinct coalesce(pct::text, '~'))         as d3,
           count(distinct coalesce(canal, '~'))             as d4,
           count(distinct coalesce(presupuesto::text, '~')) as d5,
           count(distinct coalesce(lpc::text, '~'))         as d6,
           count(distinct coalesce(lt::text, '~'))          as d7,
           count(distinct gancho::text)                     as d8,
           count(distinct coalesce(cajas::text, '~'))       as d10
      from _imp group by clave
  loop
    if greatest(g.d1, g.d2, g.d3, g.d4, g.d5, g.d6, g.d7, g.d8, g.d9, g.d10) > 1 then
      v_malas := v_malas || jsonb_build_array(jsonb_build_object(
        'fila', g.n, 'nombre', g.nombre,
        'mensaje', 'las ' || g.filas || ' filas de esta promocion no dicen lo mismo en vigencias, descuento, canal, caja o topes: solo el sku puede cambiar entre ellas'));
    end if;
  end loop;

  -- ── 4d. Guardar, delegando en guardar_promocion ─────────────────────────
  if jsonb_array_length(v_malas) = 0 then
    for g in
      select clave, min(clave_dada) as clave_dada,
             min(n) as n, min(nombre) as nombre, min(desde) as desde, max(hasta) as hasta,
             min(pct) as pct, min(canal) as canal, min(presupuesto) as presupuesto,
             min(lpc) as lpc, min(lt) as lt, bool_or(gancho) as gancho, min(cajas) as cajas,
             jsonb_agg(distinct item) as items, count(*) as filas
        from _imp group by clave order by min(n)
    loop
      -- Por CLAVE primero: es la identidad. El nombre es el respaldo para las
      -- promociones de antes del 27 nov 2026, que todavia no tienen una, y
      -- para una hoja escrita sin la columna.
      v_id := null;
      if g.clave_dada is not null then
        select pr.id into v_id from public.promociones pr
         where lower(btrim(pr.clave)) = lower(btrim(g.clave_dada)) limit 1;
      end if;
      if v_id is null then
        -- Por nombre Y publico: dos hermanas de canales distintos pueden
        -- llamarse igual, y sin el publico las dos encontrarian la misma.
        select pr.id into v_id from public.promociones pr
         where lower(btrim(pr.nombre)) = lower(btrim(g.nombre))
           and pr.publico = g.canal
         order by pr.id limit 1;
      end if;

      v_r := public.guardar_promocion(jsonb_build_object(
        'token', p_data->>'token',
        'promocion', jsonb_build_object(
          'id', v_id, 'clave', g.clave_dada,
          'nombre', g.nombre, 'tipo', 'porcentaje', 'valor', g.pct,
          'publico', g.canal, 'desde', g.desde, 'hasta', g.hasta,
          'activa', true, 'esGancho', g.gancho, 'cajas', to_jsonb(g.cajas),
          'limitePorCliente', g.lpc, 'limiteTotal', g.lt, 'presupuesto', g.presupuesto,
          'items', g.items)));

      if coalesce((v_r->>'ok')::boolean, false) then
        if v_id is null then v_nuevas := v_nuevas + 1; else v_edit := v_edit + 1; end if;
        v_rep := v_rep || jsonb_build_array(jsonb_build_object(
          'fila', g.n, 'nombre', g.nombre,
          -- La clave que QUEDO, no la que se mando: si la genero el servidor,
          -- esta es la unica forma de enterarse.
          'clave', v_r->>'clave',
          'accion', case when v_id is null then 'nueva' else 'actualizada' end,
          -- `reglas` son las filas de item; `skus` son los PRODUCTOS que tocan.
          -- Antes aqui se enseñaba el numero de reglas con el nombre «skus», y
          -- una promo por sabor decia «1» moviendo cinco precios.
          'reglas', jsonb_array_length(g.items),
          -- OJO: el id de la promocion RECIEN guardada sale de la respuesta,
          -- no de `v_id`, que vale NULL cuando la promocion es nueva. Con
          -- `v_id` aqui, toda promocion nueva habria dicho «0 SKU».
          'skus', (select count(distinct m.id_producto) from public.promocion_margen((v_r->>'id')::bigint) m
                    where m.canal = (case g.canal when 'consumidores' then 'consumidor'
                                                  when 'tiendas' then 'tienda'
                                                  when 'restaurantes' then 'restaurante'
                                                  else 'consumidor' end)),
          'filas', g.filas,
          'pct', g.pct, 'canal', g.canal, 'desde', g.desde, 'hasta', g.hasta,
          'limitePorCliente', g.lpc, 'limiteTotal', g.lt, 'presupuesto', g.presupuesto,
          'gancho', g.gancho, 'cajas', to_jsonb(g.cajas), 'peorMargen', v_r->'peorMargen'));
      else
        v_malas := v_malas || jsonb_build_array(jsonb_build_object(
          'fila', g.n, 'nombre', g.nombre,
          'mensaje', coalesce(v_r->>'mensaje', v_r->>'error', 'el servidor la rechazo sin decir por que')));
      end if;
    end loop;
  end if;

  -- ── 4e. Todo o nada, y el ensayo ────────────────────────────────────────
  if jsonb_array_length(v_malas) > 0 then
    raise exception 'cp_deshacer';
  elsif v_probar then
    raise exception 'cp_ensayo';
  end if;

  return jsonb_build_object('ok', true, 'ensayo', false,
    'resumen', jsonb_build_object('filas', v_n, 'promociones', jsonb_array_length(v_rep),
                                  'nuevas', v_nuevas, 'actualizadas', v_edit),
    'promociones', v_rep, 'errores', '[]'::jsonb);

exception
  when others then
    -- Las dos salidas deliberadas. El RAISE deshace TODO lo que escribio el
    -- bucle; las variables no se deshacen, asi que el informe sobrevive.
    if sqlerrm = 'cp_deshacer' then
      return jsonb_build_object('ok', false, 'error', 'filas', 'ensayo', true,
        'mensaje', 'No se escribio nada: ' || jsonb_array_length(v_malas) || ' problema(s).',
        'resumen', jsonb_build_object('filas', v_n, 'promociones', jsonb_array_length(v_rep),
                                      'nuevas', v_nuevas, 'actualizadas', v_edit),
        'promociones', v_rep, 'errores', v_malas);
    elsif sqlerrm = 'cp_ensayo' then
      return jsonb_build_object('ok', true, 'ensayo', true,
        'mensaje', 'Ensayo: esto es lo que haria, y no se escribio nada.',
        'resumen', jsonb_build_object('filas', v_n, 'promociones', jsonb_array_length(v_rep),
                                      'nuevas', v_nuevas, 'actualizadas', v_edit),
        'promociones', v_rep, 'errores', '[]'::jsonb);
    end if;
    raise;
end;
$function$;
