-- ============================================================================
--  El asiento de caja que nunca se escribía (29 nov 2026)
--
--  QUÉ PASABA. `caja_movimiento_por_pedido` es un trigger BEFORE y, para un
--  pedido en efectivo SIN VENDEDOR, pone `NEW.estatus_caja := 'confirmado'`
--  él mismo (su comentario dice «si es mostrador, confirmado de una vez»; un
--  pedido sin vendedor cae por esa misma rama). Pero el trigger que ESCRIBE
--  el asiento era:
--
--      AFTER INSERT OR UPDATE **OF estatus_caja** ON ordenes
--
--  y en Postgres ese `OF` mira LAS COLUMNAS QUE EL UPDATE NOMBRA, no las que
--  acabaron cambiando. El UPDATE de `actualizar_estatus_pedido_interno` no
--  nombra `estatus_caja` —la cambia el BEFORE como efecto lateral—, así que
--  el AFTER no disparaba nunca por ese camino.
--
--  Resultado: un pedido de consumidor web, sin vendedor y pagado en efectivo,
--  quedaba marcado como DINERO CONTADO y nunca entraba al libro de caja. Y
--  era un callejón sin salida: al estar ya en 'confirmado',
--  `confirmar_caja_pedido` responde «Pedido ya estaba confirmado», así que no
--  había forma de asentarlo después.
--
--  POR QUÉ NADIE LO VIO. En el INSERT sí dispara (ahí no hay lista de
--  columnas), y ese es el camino del mostrador. Los otros dos caminos vivos
--  nombran `estatus_caja` al confirmar: el consumidor paga con Stripe
--  (`pendiente_confirmacion`) y el efectivo entra por un vendedor
--  (`pendiente_entrega`). La combinación que falla —web, sin vendedor,
--  efectivo— no se había dado. Medido el 29 nov 2026:
--
--      producción  0 pedidos confirmados sin asiento, 60 con asiento
--      staging     5 sin asiento ($945 fuera del libro), 1 con asiento
--
--  El checkout del consumidor SÍ ofrece Efectivo, así que era un agujero
--  esperando. El mecanismo ya estaba escrito, como rodeo, en un comentario de
--  `tools/probar-caja-asiento.mjs`: se sabía, y se trataba como «confirmar es
--  un paso aparte» en vez de como un fallo.
--
--  EL ARREGLO. Quitar el `OF`. No se toca NINGÚN cuerpo de función: la guarda
--  que decide ya vive dentro de `caja_generar_movimiento_al_confirmar`, y es
--  más estricta que el `OF`:
--
--      IF coalesce(NEW.estatus_caja,'') <> 'confirmado' THEN RETURN NEW;
--      IF TG_OP='UPDATE' AND coalesce(OLD.estatus_caja,'')='confirmado' THEN RETURN NEW;
--      IF coalesce(NEW.total,0) <= 0 ... IF tipo_interno <> '' ...
--      IF EXISTS (SELECT 1 FROM caja_movimientos WHERE id_orden = NEW.id) ...
--
--  EL RIESGO, dicho en voz alta: el trigger pasa a correr en CADA UPDATE de
--  `ordenes`. Lo sostienen las dos primeras guardas (una comparación de texto)
--  y la de idempotencia. Es el mismo patrón que ya usan sus hermanos
--  `trg_otorgar_puntos` y `trg_revertir_caja`, los dos `AFTER ... UPDATE` sin
--  `OF`. La prueba `tools/probar-caja-confirmar.mjs` tiene un caso dedicado a
--  esto (caso 4: cinco updates más y sigue habiendo UN asiento).
--
--  NO REESCRIBE EL PASADO. En producción no hay nada que reparar (0 casos).
--  Los 5 de staging son restos de pruebas viejas y se quedan: `caja_movimientos`
--  es un ledger de solo-altas y rellenarlo hacia atrás sería inventar cuándo
--  se contó ese dinero.
--
--  Prueba: tools/probar-caja-confirmar.mjs — casos 1 y 2 en ROJO contra el
--  trigger viejo y en VERDE contra este; los casos 3 a 6, verdes en los dos.
--  Detalle: cambios/2026-11-29-caja-asiento-sin-of.md
-- ============================================================================

drop trigger if exists trg_caja_confirmar_pedido on public.ordenes;

create trigger trg_caja_confirmar_pedido
after insert or update on public.ordenes
for each row
execute function public.caja_generar_movimiento_al_confirmar();
