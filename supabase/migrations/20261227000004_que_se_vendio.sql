-- 20261227000004_que_se_vendio.sql
-- El 27 dic 2026 el dueño pregunto que se vendio y el agente no pudo decirlo; antes le dijo que «de junio en
-- adelante hay muy poco», y eran $12,215. La historia se corta en mayo y la leyo como caida.
-- `wa_negocio` gana el tema `productos` (mes a mes, por producto y por presentacion) y `historia` dice hasta donde
-- llega. Es el cuerpo de produccion con esas adiciones. Los permisos no cambian.
CREATE OR REPLACE FUNCTION public.wa_negocio(p_telefono text, p_tema text, p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_hoy   date := (now() at time zone 'America/Mexico_City')::date;
  v_hasta date := coalesce(p_hasta, (now() at time zone 'America/Mexico_City')::date);
  v_desde date := coalesce(p_desde, coalesce(p_hasta, (now() at time zone 'America/Mexico_City')::date) - 89);
  v_tmp   date;
  v_d     jsonb;
begin
  if coalesce(public.wa_identidad(p_telefono)->>'esDueno', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if v_desde > v_hasta then v_tmp := v_desde; v_desde := v_hasta; v_hasta := v_tmp; end if;

  case p_tema
  when 'produccion' then
    select jsonb_build_object(
      'nota', 'Se produce todo en base natural y el sabor se arma por pedido: el inventario real son los kg del lote. Un disponible NEGATIVO es que se vendio mas de lo que se registro producido.',
      'loteActivo', (select jsonb_build_object('lote', id_lote, 'fecha', fecha, 'kgProducidos', kilos_totales,
                       'kgVendidos', kilos_vendidos, 'kgDisponibles', kilos_disponibles)
                       from lotes_produccion where lower(estatus) = 'activo' order by fecha desc limit 1),
      'diasDesdeUltimoLote', (select v_hoy - max(fecha) from lotes_produccion),
      'lotesDelPeriodo', (select count(*) from lotes_produccion where fecha between v_desde and v_hasta),
      'kgDelPeriodo', (select coalesce(sum(kilos_totales), 0) from lotes_produccion where fecha between v_desde and v_hasta),
      'ultimosLotes', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('fecha', fecha, 'kg', kilos_totales, 'disponibles', kilos_disponibles, 'estatus', estatus) x
            from lotes_produccion order by fecha desc limit 5) t),
      'porArmar', (select count(*) from ordenes where estatus_pedido = 'En proceso' and armado_en is null)
    ) into v_d;

  when 'equipo' then
    select jsonb_build_object(
      'nota', 'Solo personas activas. No hay nomina ni sueldos en el sistema.',
      'personas', coalesce(jsonb_agg(x order by neto desc, nombre), '[]'::jsonb)) into v_d
    from (
      select v.nombre, coalesce(o.neto, 0) neto, jsonb_build_object(
        'nombre', v.nombre, 'rol', v.rol, 'pedidos', coalesce(o.n, 0), 'ventaNeta', coalesce(o.neto, 0),
        'jornadas', (select count(*) from jornadas j where j.id_vendedor = v.id and j.fecha between v_desde and v_hasta),
        'ultimaJornada', (select max(fecha) from jornadas j where j.id_vendedor = v.id),
        'visitas', (select count(*) from visitas w where w.id_vendedor = v.id
                     and (w.creada_en at time zone 'America/Mexico_City')::date between v_desde and v_hasta)) x
      from vendedores v
      left join lateral (
        select count(*) n, sum(coalesce(subtotal,0) - coalesce(descuento,0)) neto from ordenes
         where id_vendedor = v.id and coalesce(tipo_interno,'') = '' and estatus_pedido <> 'Cancelado'
           and (fecha_orden at time zone 'America/Mexico_City')::date between v_desde and v_hasta) o on true
      where v.activo and v.nombre <> 'Agente WhatsApp') t;

  when 'clientes' then
    select jsonb_build_object(
      'porTipo', (select jsonb_object_agg(tipo, n) from (select coalesce(tipo,'sin tipo') tipo, count(*) n from clientes group by 1) t),
      'nuevosDelPeriodo', (select count(*) from clientes where (fecha_creacion at time zone 'America/Mexico_City')::date between v_desde and v_hasta),
      'mejoresDelPeriodo', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('nombre', c.nombre, 'tipo', c.tipo, 'pedidos', count(*),
                   'neto', sum(coalesce(o.subtotal,0) - coalesce(o.descuento,0))) x
            from ordenes o join clientes c on c.id = o.id_cliente
           where coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado'
             and (o.fecha_orden at time zone 'America/Mexico_City')::date between v_desde and v_hasta
           group by c.id, c.nombre, c.tipo order by sum(coalesce(o.subtotal,0) - coalesce(o.descuento,0)) desc limit 5) t),
      'tiendas', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('nombre', c.nombre, 'aprobada', c.aprobado_b2b, 'ultimaCompra',
                   (select max((o.fecha_orden at time zone 'America/Mexico_City')::date) from ordenes o
                     where o.id_cliente = c.id and coalesce(o.tipo_interno,'') = '' and o.estatus_pedido <> 'Cancelado')) x
            from clientes c where c.tipo_id in (2,3,4) order by c.nombre limit 20) t)
    ) into v_d;

  when 'gastos' then
    select jsonb_build_object(
      'nota', 'Solo lo registrado. Renta, luz y sueldos no se capturan, asi que esto NO es el gasto total del negocio.',
      'total', coalesce(sum(monto), 0), 'registros', count(*),
      'porCategoria', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('categoria', categoria, 'monto', sum(monto)) x from gastos
           where fecha between v_desde and v_hasta and coalesce(estatus,'') <> 'rechazado'
           group by categoria order by sum(monto) desc limit 8) t),
      'ultimos', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('fecha', fecha, 'categoria', categoria, 'monto', monto, 'proveedor', proveedor, 'estatus', estatus) x
            from gastos order by fecha desc, id desc limit 5) t)) into v_d
    from gastos where fecha between v_desde and v_hasta and coalesce(estatus,'') <> 'rechazado';

  when 'caja' then
    select jsonb_build_object(
      'nota', 'Movimientos registrados en caja, no un conteo fisico del efectivo.',
      'porTipo', (select coalesce(jsonb_object_agg(tipo, monto), '{}'::jsonb) from (
          select tipo, sum(monto) monto from caja_movimientos
           where (fecha at time zone 'America/Mexico_City')::date between v_desde and v_hasta group by tipo) t),
      'cajasSinCerrar', (select count(*) from caja_dias where estatus = 'abierta' and fecha < v_hoy),
      'ultimaCajaCerrada', (select max(fecha) from caja_dias where estatus = 'cerrada')
    ) into v_d;

  when 'reparto' then
    select jsonb_build_object(
      'porEntregar', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('pedido', consecutivo, 'cliente', nombre_cliente, 'estatus', estatus_pedido,
                   'entrega', (fecha_entrega at time zone 'America/Mexico_City')::date, 'total', total, 'pago', estatus_pago) x
            from ordenes where coalesce(tipo_interno,'') = '' and estatus_pedido in ('Pendiente','En proceso','En camino')
           order by fecha_entrega nulls last limit 15) t),
      'rutas', (select coalesce(jsonb_agg(jsonb_build_object('ruta', r.nombre, 'dias', r.dias, 'vendedor', v.nombre) order by r.nombre), '[]'::jsonb)
                  from rutas r left join vendedores v on v.id = r.id_vendedor where r.activa),
      'diasDeRuta', '0 domingo, 1 lunes, 2 martes, 3 miercoles, 4 jueves, 5 viernes, 6 sabado',
      'salidasDelPeriodo', (select count(*) from repartos where fecha between v_desde and v_hasta),
      'faltanteLiquidado', (select coalesce(sum(diferencia), 0) from repartos where fecha between v_desde and v_hasta and estatus = 'cerrado')
    ) into v_d;

  when 'prospeccion' then
    select jsonb_build_object(
      'prospectosPorEstatus', (select jsonb_object_agg(e, n) from (select coalesce(estatus,'sin estatus') e, count(*) n from prospectos group by 1) t),
      'visitasDelPeriodo', (select count(*) from visitas where (creada_en at time zone 'America/Mexico_City')::date between v_desde and v_hasta),
      'visitasEnTotal', (select count(*) from visitas),
      'resultados', (select coalesce(jsonb_object_agg(r, n), '{}'::jsonb) from (select coalesce(resultado,'sin resultado') r, count(*) n
                       from visitas where (creada_en at time zone 'America/Mexico_City')::date between v_desde and v_hasta group by 1) t)
    ) into v_d;

  when 'historia' then
    select jsonb_build_object(
      'nota', 'Ventas de la app vieja: ene 2025 a may 2026, sin registros de sep a dic 2025. Se corta en may 2026 porque ahi cambio la app, NO porque dejara de haber ventas: el mes a mes hasta hoy esta en el tema `productos`. NO sumar con el cuaderno: de ene a may 2026 son las mismas ventas. Sin fechas trae todo el periodo. En 2026 parte de los clientes finales no se anoto: no concluyas que alguien dejo de comprar solo porque no salga.',
      'porMes', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('mes', to_char(fecha,'YYYY-MM'), 'ordenes', count(*), 'venta', sum(venta), 'mostrador', sum(venta) filter (where es_mostrador)) x
            from bi.h_app_ventas where not fecha_dudosa and (p_desde is null or fecha >= p_desde) and (p_hasta is null or fecha <= p_hasta)
           group by to_char(fecha,'YYYY-MM') order by to_char(fecha,'YYYY-MM')) t),
      'porVendedor', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('anio', anio, 'vendedor', coalesce(split_part(vendedor,' ',1), 'sin vendedor'), 'venta', sum(venta)) x
            from bi.h_app_ventas where not fecha_dudosa and (p_desde is null or fecha >= p_desde) and (p_hasta is null or fecha <= p_hasta)
           group by anio, coalesce(split_part(vendedor,' ',1), 'sin vendedor') order by anio, sum(venta) desc) t),
      'mejoresClientes', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('cliente', cliente, 'ordenes', count(*), 'venta', sum(venta), 'ultima', max(fecha)) x
            from bi.h_app_ventas where not es_mostrador and cliente is not null and not fecha_dudosa
             and (p_desde is null or fecha >= p_desde) and (p_hasta is null or fecha <= p_hasta)
           group by cliente order by sum(venta) desc limit 12) t),
      'desde', (select min(fecha) from bi.h_app_ventas where not fecha_dudosa and (p_desde is null or fecha >= p_desde)),
      'hasta', (select max(fecha) from bi.h_app_ventas where not fecha_dudosa and (p_hasta is null or fecha <= p_hasta)),
      'egresos2025', (select jsonb_build_object('total', sum(importe), 'de', min(fecha), 'a', max(fecha)) from historico.app_egresos)
    ) into v_d;

  when 'insumos' then
    select jsonb_build_object(
      'nota', 'Costos vigentes por insumo. `confianza` reconstruido = estimado, no salido de un ticket. Existencias vacias = NADIE las ha capturado en Produccion > Insumos; no significa que haya cero.',
      'costos', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
          select jsonb_build_object('insumo', i.nombre, 'unidad', i.unidad, 'costo', c.costo_unidad,
                   'desde', c.vigente_desde, 'confianza', c.fuente) x
            from insumos i
            left join lateral (select costo_unidad, vigente_desde, fuente from insumos_costos
                                where id_insumo = i.id and vigente_desde <= v_hoy
                                order by vigente_desde desc, id desc limit 1) c on true
           where i.activo order by i.tipo, i.nombre) t),
      'existencias', (select coalesce(jsonb_object_agg(grupo || '.' || clave, valor), '{}'::jsonb) from insumos_estado),
      'existenciasActualizadas', (select max(actualizado) from insumos_estado),
      'usosDelPeriodo', (select count(*) from uso_insumos where (fecha at time zone 'America/Mexico_City')::date between v_desde and v_hasta)
    ) into v_d;

  when 'margen' then
    select jsonb_build_object(
      'nota', 'Margen de contribucion: venta menos costo del producto. NO descuenta renta, sueldos ni otros fijos. `lineasSinCostear` mayor que 0 significa que el margen sale mejor de lo que es.',
      'porMes', coalesce(jsonb_agg(jsonb_build_object('mes', to_char(mes, 'YYYY-MM'), 'neto', neto_mes, 'costo', costo_mes,
                  'margen', margen_contribucion, 'lineasSinCostear', lineas_sin_costear) order by mes), '[]'::jsonb)) into v_d
    from bi.v_punto_equilibrio where mes between date_trunc('month', v_desde)::date and v_hasta;

  when 'productos' then
    with o as (
      select id, (fecha_orden at time zone 'America/Mexico_City')::date dia, coalesce(subtotal,0) - coalesce(descuento,0) neto
        from bi.ordenes_con_historia
       where coalesce(tipo_interno,'') = '' and estatus_pedido <> 'Cancelado'
         and (p_desde is null or (fecha_orden at time zone 'America/Mexico_City')::date >= p_desde)
         and (p_hasta is null or (fecha_orden at time zone 'America/Mexico_City')::date <= p_hasta)
    ), l as (
      select to_char(o.dia,'YYYY-MM') mes, coalesce(d.subtotal,0) venta, coalesce(d.cantidad,0) piezas, d.tipo_venta = 'A granel' granel,
        -- Los pedidos de junio y julio de 2026 guardaron el nombre de antes.
        case d.sabor when 'Natural' then 'Naturales' when 'Adobada' then 'Adobada Hot' else d.sabor end sabor,
        case when d.tipo_venta = 'A granel' then 'Granel' else d.presentacion end presentacion,
        case when d.tipo_venta = 'A granel' then coalesce(d.gramos_vendidos,0) / 1000.0
             when d.presentacion ~ '^[0-9]+g$' then coalesce(d.cantidad,0) * rtrim(d.presentacion,'g')::numeric / 1000
             when d.presentacion = '1kg' then coalesce(d.cantidad,0) end kg
        from o join bi.detalle_con_historia d on d.id_orden = o.id
    ), m as (select to_char(dia,'YYYY-MM') mes, count(*) pedidos, sum(neto) neto from o group by 1)
    select jsonb_build_object(
      'nota', 'Todas las ventas desde ene 2025, de la app anterior y de esta, sin repetir. Sin fechas trae TODO. El `neto` del mes ya descuenta cupones; la `venta` por producto no, por eso puede sumar un poco mas. `kg` vacio = no es papa. Un mes que no sale es un mes sin ventas registradas; de sep a dic 2025 casi no hay registros. Las piezas no incluyen granel.',
      'desde', (select min(dia) from o), 'hasta', (select max(dia) from o),
      'neto', (select coalesce(sum(neto),0) from o), 'pedidos', (select count(*) from o),
      'porMes', (select coalesce(jsonb_agg(jsonb_build_object('mes', m.mes, 'pedidos', m.pedidos, 'neto', round(m.neto,2), 'kg', k.kg) order by m.mes), '[]'::jsonb)
                   from m left join (select mes, round(sum(kg),1) kg from l group by 1) k using (mes)),
      'porProducto', (select coalesce(jsonb_agg(jsonb_build_object('producto', sabor, 'venta', v, 'kg', kg, 'piezas', pz) order by v desc), '[]'::jsonb) from (
          select sabor, round(sum(venta),2) v, round(sum(kg),1) kg, sum(piezas) filter (where not granel) pz from l group by 1 order by 2 desc limit 15) t),
      'porPresentacion', (select coalesce(jsonb_agg(jsonb_build_object('presentacion', presentacion, 'venta', v, 'kg', kg, 'piezas', pz) order by v desc), '[]'::jsonb) from (
          select presentacion, round(sum(venta),2) v, round(sum(kg),1) kg, sum(piezas) filter (where not granel) pz from l where kg is not null group by 1) t)
    ) into v_d;

  else
    return jsonb_build_object('ok', false, 'error', 'tema_desconocido');
  end case;

  return jsonb_build_object('ok', true, 'tema', p_tema, 'desde', v_desde, 'hasta', v_hasta) || v_d;
end;
$function$;
