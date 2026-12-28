-- ════════════════════════════════════════════════════════════════════════════
--  EL TEXTO DE LOS DÍAS POR TANDA, EN LA PANTALLA DE COSTOS
--
--  Decía «si se embolsa el mismo día es 1, y la mano de obra por kilo se parte a
--  la mitad». Era cierto con 2 días a $350; con los 2.75 medidos (…000005) no.
--  Ahora dice los días y el pago que trae la receta de esa fecha, sin suponer.
--
--  Solo cambia ese texto: el resto es el cuerpo que corre en producción, leído
--  el 27 dic 2026. `create or replace` con la misma firma conserva los permisos.
-- ════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.costos_resumen(p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_fecha   date := coalesce(nullif(p_data->>'fecha','')::date, current_date);
  v_receta  bigint;
  v_rinde   numeric;
  v_base    numeric;
  v_lineas  jsonb;
  v_pres    jsonb;
  v_avisos  jsonb;
begin
  if not public.sesion_es_dueno(p_data->>'token') then
    return jsonb_build_object('ok', false, 'error', 'Solo el dueño');
  end if;

  select r.id, r.rinde_cantidad into v_receta, v_rinde
    from public.recetas r
   where r.tipo = 'base' and r.activa and r.vigente_desde <= v_fecha
   order by r.vigente_desde desc limit 1;

  if v_receta is null then
    return jsonb_build_object('ok', false, 'error', 'No hay receta base vigente en esa fecha');
  end if;

  v_base := public.costo_base_kg(v_fecha);

  -- El desglose de la base: cada insumo, cuanto pone por kilo de producto y
  -- que porcentaje del total es. El porcentaje es lo que dice donde mirar.
  select jsonb_agg(jsonb_build_object(
           'concepto',  x.nombre,
           'cantidad',  x.cantidad,
           'unidad',    x.unidad,
           'unitario',  x.unitario,
           'por_tanda', round(x.cantidad * x.unitario, 2),
           'por_kg',    round(x.cantidad * x.unitario / v_rinde, 4),
           'pct',       case when v_base is null or v_base = 0 then null
                             else round(x.cantidad * x.unitario / v_rinde / v_base * 100, 1) end,
           'fuente',    x.fuente,
           'nota',      x.nota)
           order by x.cantidad * x.unitario desc)
    into v_lineas
    from (select i.nombre, l.cantidad, l.unidad,
                 public.costo_insumo(l.id_insumo, v_fecha) unitario,
                 (select c.fuente from public.insumos_costos c
                   where c.id_insumo = i.id and c.vigente_desde <= v_fecha
                   order by c.vigente_desde desc limit 1) fuente,
                 (select c.nota from public.insumos_costos c
                   where c.id_insumo = i.id and c.vigente_desde <= v_fecha
                   order by c.vigente_desde desc limit 1) nota
            from public.receta_lineas l
            join public.insumos i on i.id = l.id_insumo
           where l.id_receta = v_receta) x;

  -- Una fila por presentacion. Los precios se agrupan: si una presentacion
  -- tuviera dos precios distintos entre sabores saldrian DOS filas, y eso se
  -- veria -en vez de promediarse y desaparecer-.
  select jsonb_agg(jsonb_build_object(
           'presentacion', y.presentacion,
           'gramos',       y.gramos,
           'sabores',      y.sabores,
           'costo',        y.costo,
           'base',         y.c_base,
           'empaque',      y.c_empaque,
           'precios',      jsonb_build_object(
                             'tienda', y.p_t, 'mayorista', y.p_my,
                             'restaurante', y.p_re, 'consumidor', y.p_co,
                             'mostrador', y.p_mo),
           'margenes',     jsonb_build_object(
                             'tienda',      public.pct_margen(y.costo, y.p_t),
                             'mayorista',   public.pct_margen(y.costo, y.p_my),
                             'restaurante', public.pct_margen(y.costo, y.p_re),
                             'consumidor',  public.pct_margen(y.costo, y.p_co),
                             'mostrador',   public.pct_margen(y.costo, y.p_mo)))
           order by y.gramos)
    into v_pres
    from (select p.presentacion, max(p.gramos) gramos, count(*) sabores,
                 round(max(public.costo_sku(p.id, v_fecha)), 2) costo,
                 round(max(r.kg_base) * v_base, 2) c_base,
                 round(max(public.costo_sku(p.id, v_fecha)) - max(r.kg_base) * v_base, 2) c_empaque,
                 p.precio_tienda p_t, p.precio_mayorista p_my,
                 p.precio_restaurante p_re, p.precio_consumidor p_co,
                 p.precio_mostrador p_mo
            from public.productos p
            join public.recetas r on r.tipo = 'sku' and r.id_producto = p.id and r.activa
                                 and r.vigente_desde <= v_fecha
           where p.activo and public.costo_sku(p.id, v_fecha) is not null
           group by p.presentacion, p.precio_tienda, p.precio_mayorista,
                    p.precio_restaurante, p.precio_consumidor, p.precio_mostrador) y;

  -- LOS AVISOS. Todo costo `reconstruido` es un numero que nadie midio en una
  -- factura: tiene que viajar con el numero, no en un documento aparte.
  select jsonb_agg(jsonb_build_object('concepto', i.nombre, 'nota', c.nota)
                   order by i.nombre)
    into v_avisos
    from public.insumos i
    join public.insumos_costos c on c.id_insumo = i.id
   where c.fuente = 'reconstruido' and i.activo
     and c.vigente_desde = (select max(c2.vigente_desde) from public.insumos_costos c2
                             where c2.id_insumo = i.id and c2.vigente_desde <= v_fecha);

  return jsonb_build_object(
    'ok', true,
    'fecha', v_fecha,
    'base', jsonb_build_object(
      'por_kg', v_base,
      'rinde',  v_rinde,
      'lineas', coalesce(v_lineas, '[]'::jsonb)),
    'presentaciones', coalesce(v_pres, '[]'::jsonb),
    'avisos', coalesce(v_avisos, '[]'::jsonb),
    -- El lever que mas mueve el numero, dicho donde se ve el numero.
    'lever', (select jsonb_build_object(
                'concepto', 'Días pagados por tanda',
                'valor',    l.cantidad,
                'nota',     'La receta paga ' || l.cantidad || ' días por tanda, a $'
                         || round(public.costo_insumo(l.id_insumo, v_fecha), 2)
                         || ' en promedio: uno de freír y el resto de embolsar. '
                         || 'Con menos días, baja el costo de la bolsa.')
                from public.receta_lineas l
                join public.insumos i on i.id = l.id_insumo
               where l.id_receta = v_receta and i.nombre = 'Mano de obra' limit 1));
end $function$;
