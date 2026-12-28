-- ════════════════════════════════════════════════════════════════════════════
--  LA MANO DE OBRA DE UNA TANDA, CON LOS DÍAS CONTADOS
--
--  La receta base pagaba 2 días a $350 = $700 por tanda. Abraham dio el pago
--  real el 27 dic 2026 -$350 el día de freír, $250 el de embolsar- y los días
--  salieron de los registros: 1.75 de embolsar por cada uno de freír
--    · 35 por 20 en los pagos de 2025 (cuadran al peso)
--    · 12 por 7 en la app, del 8 jun al 21 jul de 2026 (1.71)
--  → 1 × $350 + 1.75 × $250 = $787.50 por tanda.
--
--  UNA SOLA LÍNEA «Mano de obra», no dos insumos: `punto_equilibrio` lee de ESA
--  línea los días y el pago que se pueden mover en pantalla. Con un segundo
--  insumo, embolsar caería en «otros» y mover los días dejaría de contarlo. Por
--  eso van 2.75 días al pago promedio (787.50 / 2.75).
--
--  CON FECHA, Y SIN TOCAR LO ANTERIOR. Receta nueva y costo nuevo vigentes desde
--  el 27 dic 2026: lo ya vendido conserva el costo con el que se registró, y
--  pedir el costo a una fecha vieja sigue dando el de entonces.
--
--  Se puede correr dos veces: la segunda no hace nada.
-- ════════════════════════════════════════════════════════════════════════════

do $$
declare
  v_desde  constant date := '2026-12-27';
  v_vieja  bigint;
  v_nueva  bigint;
  v_mo     bigint;
  v_antes  numeric;
  v_ahora  numeric;
  v_rinde  numeric;
begin
  if exists (select 1 from public.recetas where tipo = 'base' and vigente_desde = v_desde) then
    raise notice 'Ya hay una receta base desde %: no se hace nada', v_desde;
    return;
  end if;

  select id into strict v_mo from public.insumos where nombre = 'Mano de obra';

  select r.id, r.rinde_cantidad into strict v_vieja, v_rinde
    from public.recetas r
   where r.tipo = 'base' and r.activa and r.vigente_desde <= v_desde
   order by r.vigente_desde desc limit 1;

  -- Solo se corrige lo que se fue a corregir. Si alguien ya la cambió, se para.
  if not exists (select 1 from public.receta_lineas
                  where id_receta = v_vieja and id_insumo = v_mo and cantidad = 2)
     or public.costo_insumo(v_mo, v_desde) is distinct from 350 then
    raise exception 'La receta base % ya no paga 2 días a $350: revisar antes de corregir', v_vieja;
  end if;
  v_antes := public.costo_base_kg(v_desde);

  insert into public.insumos_costos (id_insumo, costo_unidad, vigente_desde, fuente, nota)
  values (v_mo, round(787.50 / 2.75, 6), v_desde, 'reconstruido',
          'Promedio por día: $350 el de freír y $250 el de embolsar (Abraham, 27 dic 2026), con 1.75 días de embolsar por cada uno de freír.');

  insert into public.recetas (tipo, rinde_cantidad, rinde_unidad, vigente_desde, activa, nota)
  select tipo, rinde_cantidad, rinde_unidad, v_desde, true,
         'Igual que la del 9 ene 2026 (un costal de 60 kg, rinde 15.02 kg), con la mano de obra medida: 1 día de freír a $350 y 1.75 de embolsar a $250 = $787.50 por tanda. Antes, 2 días a $350 = $700.'
    from public.recetas where id = v_vieja
  returning id into v_nueva;

  insert into public.receta_lineas (id_receta, id_insumo, cantidad, unidad)
  select v_nueva, id_insumo, case when id_insumo = v_mo then 2.75 else cantidad end, unidad
    from public.receta_lineas where id_receta = v_vieja;

  -- La única diferencia tiene que ser la mano de obra: $87.50 entre los kilos de la tanda.
  v_ahora := public.costo_base_kg(v_desde);
  if v_ahora is null or abs((v_ahora - v_antes) - 87.50 / v_rinde) > 0.001 then
    raise exception 'El kilo pasó de % a %: no es la diferencia esperada', v_antes, v_ahora;
  end if;
  raise notice 'Receta base %: el kilo pasa de % a %', v_nueva, v_antes, v_ahora;
end $$;
