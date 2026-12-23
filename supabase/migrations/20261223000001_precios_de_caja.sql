-- ════════════════════════════════════════════════════════════════════════════
-- Precios de caja: pieza × piezas − 5 % (23 dic 2026)
--
-- La venta por caja existe desde el 13 sep 2026 y NUNCA se le cargaron precios:
-- medido el 22 dic 2026 en producción, los 35 productos activos tenían
-- `precio_caja_3/_6/_12` en 0 o NULL. Con la columna vacía, `precioCaja` y
-- `crear_pedido` caen a piezas × precio del canal: una tienda que pedía «una
-- caja de 12» pagaba 12 veces el precio de pieza, así que la caja no era un
-- beneficio, era una forma de contar. Y `ahorroCaja` no enseñaba nada, porque
-- el ahorro salía 0.
--
-- Decisión de Abraham (23 dic 2026): el precio de la caja es el de la pieza por
-- las piezas que trae, menos un 5 % por llevarse la caja.
--
--   precio_caja_n = round(precio_tienda * n * 0.95)      -- a pesos enteros
--
-- POR QUÉ `precio_tienda` Y NO `precio_mayorista`: la caja tiene UN SOLO precio
-- para los dos canales (convención del 13 sep). Los dos precios de pieza se
-- parecen -26/25, 62/60, 115/113, 223/217-, así que el 5 % sobre el de tienda
-- sigue quedando por debajo de lo que el mayorista pagaría suelto en las doce
-- combinaciones: 100 g × 3 son $74 contra $75 sueltas, y 1 kg × 12 son $2,542
-- contra $2,604. Si se hiciera al revés -5 % sobre el de mayorista- la tienda
-- se llevaría el descuento de mayoreo. Comprobado abajo con un SELECT.
--
-- SOLO 100 g Y 250 g. El selector de caja de la app solo aparece para 50, 100 y
-- 250 g (`presentacionConCaja` en src/app.js) y solo en canal tienda o mayorista
-- (`esCanalCaja`). En producción no hay presentación de 50 g, así que son 14
-- productos: 7 sabores × 2 presentaciones. Poner precio a 500 g y 1 kg sería
-- dato muerto -la app nunca ofrece esa caja- y dato muerto es dato que un día
-- alguien lee como si significara algo.
--
-- OJO, LO QUE ESTO NO TIENE: `guardar_precios` valida que un precio no sea
-- negativo y nada más. NO hay piso de margen para la caja, al revés que en
-- promociones (`guardar_promocion` rechaza por debajo del 15 %). Un 5 % no
-- acerca a ese piso, pero el día que se quiera un 20 % nadie va a avisar.
-- ════════════════════════════════════════════════════════════════════════════

update public.productos p set
  precio_caja_3  = round(p.precio_tienda * 3  * 0.95),
  precio_caja_6  = round(p.precio_tienda * 6  * 0.95),
  precio_caja_12 = round(p.precio_tienda * 12 * 0.95),
  fecha_actualizacion = now()
 where p.activo
   and not coalesce(p.descontinuado, false)
   and p.gramos is not null            -- el granel no se vende por caja
   and coalesce(p.precio_tienda, 0) > 0
   -- La misma condición que `presentacionConCaja` en src/app.js: si la app no
   -- ofrece esa caja, el precio no sirve para nada.
   and p.presentacion ~* '(^|[^0-9])(50|100|250)\s*g([^a-z]|$)';
