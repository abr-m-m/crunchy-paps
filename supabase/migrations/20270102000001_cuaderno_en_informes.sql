-- 20270102000001_cuaderno_en_informes.sql
-- Abraham, 2 ene 2027: «por que no integramos la informacion de la app anterior y cuaderno a la app actual, como
-- referencia para los informes». La app anterior ya estaba (20261226000005); faltaba lo que SOLO esta en el cuaderno
-- y los depositos sin pedido. Diseno: cambios/2027-01-02-el-cuaderno-en-los-informes.md
--
-- SIN DATOS: el repo es publico. Los carga historico/cargar_cuaderno.py.
-- No son filas de `ordenes`, a proposito: ahi moverian lote, caja, puntos y «por cobrar».
create table if not exists historico.cuaderno_ventas (
  id int primary key, fecha date not null, cliente text, vendedor text,
  fuente text not null check (fuente in ('cuaderno', 'deposito'))
);
create table if not exists historico.cuaderno_lineas (
  id_venta int not null references historico.cuaderno_ventas(id) on delete cascade,
  sabor text not null, presentacion text, tipo_venta text not null, cantidad numeric, gramos numeric, total numeric(12,2) not null
);
create index if not exists cuaderno_lineas_venta_idx on historico.cuaderno_lineas (id_venta);
alter table historico.cuaderno_ventas enable row level security;
alter table historico.cuaderno_lineas enable row level security;
revoke all on historico.cuaderno_ventas, historico.cuaderno_lineas from public, anon, authenticated;
grant select, insert, update, delete on historico.cuaderno_ventas, historico.cuaderno_lineas to service_role;

-- Las dos vistas que leen los informes y el agente: se les suma una tercera fuente, y dicen de cual viene cada fila.
-- Id: -(1000000 + id), para no chocar con los de la app anterior, que son -id.
-- `id_cliente` va vacio: un nombre del cuaderno no es identidad.
create or replace view bi.ordenes_con_historia as
SELECT o.id,
    o.id_cliente,
    o.id_vendedor,
    o.nombre_vendedor,
    o.estatus_pago,
    o.estatus_pedido,
    o.total,
    o.subtotal,
    o.descuento,
    o.envio,
    o.descuento_envio,
    o.tipo_interno,
    o.fecha_orden,
    false AS es_historia,
    'app'::text AS fuente
   FROM ordenes o
UNION ALL
 SELECT (- (b.id)::bigint) AS id,
        CASE
            WHEN (b.volteado OR (b.cliente ~~* 'mostrador%'::text)) THEN NULL::bigint
            ELSE COALESCE(b.id_cliente, (- (b.id_app_cliente)::bigint))
        END AS id_cliente,
    v.id AS id_vendedor,
    COALESCE(v.nombre, b.quien_vendio, 'Sin vendedor'::text) AS nombre_vendedor,
    'Pagado'::text AS estatus_pago,
    'Entregado'::text AS estatus_pedido,
    l.t AS total,
    l.t AS subtotal,
    (0)::numeric AS descuento,
    (0)::numeric AS envio,
    (0)::numeric AS descuento_envio,
    NULL::text AS tipo_interno,
    ((b.fecha + '12:00:00'::time without time zone) AT TIME ZONE 'America/Mexico_City'::text) AS fecha_orden,
    true AS es_historia,
    'app anterior'::text AS fuente
   FROM ((bi.h_app_base b
     JOIN ( SELECT app_lineas.id_orden,
            sum(COALESCE(app_lineas.total, (0)::numeric)) AS t
           FROM historico.app_lineas
          GROUP BY app_lineas.id_orden) l ON ((l.id_orden = b.id)))
     LEFT JOIN LATERAL ( SELECT v_1.id,
            v_1.nombre
           FROM vendedores v_1
          WHERE ((lower(btrim(v_1.nombre)) = lower(btrim(b.quien_vendio))) OR (b.volteado AND (lower(split_part(v_1.nombre, ' '::text, 1)) = lower(b.quien_vendio))))
          ORDER BY v_1.id
         LIMIT 1) v ON (true))
  WHERE (b.fecha >= '2025-01-01'::date)
UNION ALL
 SELECT (-(1000000 + c.id))::bigint, NULL::bigint, v.id, COALESCE(v.nombre, 'Sin vendedor'::text), 'Pagado'::text, 'Entregado'::text,
    l.t, l.t, 0::numeric, 0::numeric, 0::numeric, NULL::text,
    (c.fecha + '12:00:00'::time) AT TIME ZONE 'America/Mexico_City'::text, true, c.fuente
   FROM historico.cuaderno_ventas c
     JOIN (SELECT id_venta, sum(total) AS t FROM historico.cuaderno_lineas GROUP BY id_venta) l ON l.id_venta = c.id
     LEFT JOIN LATERAL (SELECT x.id, x.nombre FROM vendedores x
          WHERE lower(btrim(x.nombre)) = lower(c.vendedor) OR lower(split_part(x.nombre, ' '::text, 1)) = lower(c.vendedor)
          ORDER BY x.id LIMIT 1) v ON true;

create or replace view bi.detalle_con_historia as
SELECT d.id_orden,
    d.sabor,
    d.presentacion,
    d.tipo_venta,
    d.cantidad,
    d.gramos_vendidos,
    d.subtotal,
    d.descuento,
    d.puntos_canje,
    false AS es_historia,
    'app'::text AS fuente
   FROM ordenes_detalle d
UNION ALL
 SELECT (- (l.id_orden)::bigint) AS id_orden,
        CASE s.n
            WHEN 'natural'::text THEN 'Naturales'::text
            WHEN 'adobada hot'::text THEN 'Adobada Hot'::text
            WHEN 'mix'::text THEN 'Crunchy Mix'::text
            WHEN 'crunchy mix'::text THEN 'Crunchy Mix'::text
            WHEN 'queso'::text THEN 'Queso Cheddar'::text
            WHEN 'queso jalapeño'::text THEN 'Queso Jalapeño'::text
            WHEN 'feroz'::text THEN 'Feroz'::text
            WHEN 'habanero'::text THEN 'Habanero'::text
            ELSE btrim(l.sabor)
        END AS sabor,
        CASE
            WHEN (lower(l.presentacion) = 'pet'::text) THEN 'PET'::text
            ELSE l.presentacion
        END AS presentacion,
    l.tipo_venta,
        CASE
            WHEN (l.tipo_venta = 'A granel'::text) THEN (1)::numeric
            ELSE l.cantidad
        END AS cantidad,
        CASE
            WHEN ((l.tipo_venta = 'A granel'::text) AND (l.precio > (0)::numeric)) THEN round(((l.total / l.precio) * (1000)::numeric), 1)
            ELSE (0)::numeric
        END AS gramos_vendidos,
    COALESCE(l.total, (0)::numeric) AS subtotal,
    (0)::numeric AS descuento,
    0 AS puntos_canje,
    true AS es_historia,
    'app anterior'::text AS fuente
   FROM (historico.app_lineas l
     CROSS JOIN LATERAL ( SELECT lower(btrim(regexp_replace(COALESCE(l.sabor, ''::text), '^abts\s+'::text, ''::text, 'i'::text))) AS n) s)
UNION ALL
 SELECT (-(1000000 + l.id_venta))::bigint, l.sabor, l.presentacion, l.tipo_venta, l.cantidad, COALESCE(l.gramos, 0::numeric), l.total,
    0::numeric, 0, true, c.fuente
   FROM historico.cuaderno_lineas l JOIN historico.cuaderno_ventas c ON c.id = l.id_venta;
revoke all on bi.ordenes_con_historia, bi.detalle_con_historia from public, anon, authenticated;

-- Los informes dicen de donde sale cada parte, y el agente tambien. Se cambian solo estos trozos de cada funcion; si
-- alguno ya no esta como se espera, la migracion se detiene entera.
do $do$
declare d text; c text[]; n int;
begin
  foreach c slice 1 in array array[
    ['public.dashboard_resumen_interno(jsonb)', 'o.estatus_pago, o.estatus_pedido, o.es_historia, o.total,', 'o.estatus_pago, o.estatus_pedido, o.es_historia, o.fuente, o.total,'],
    -- Un deposito no trae piezas: sin esto, su vacio ordena ANTES que todos y sale como el sabor mas vendido.
    ['public.dashboard_resumen_interno(jsonb)', $a$where coalesce(d.sabor, '') <> ''$a$, $a$where coalesce(d.sabor, '') <> '' and coalesce(d.cantidad, 0) > 0$a$],
    ['public.dashboard_resumen_interno(jsonb)', $a$'hasta', max(f)) from ord where es_historia),$a$,
     $a$'hasta', max(f)) from ord where fuente = 'app anterior'),
    'cuaderno', (select jsonb_build_object('pedidos', count(*), 'neto', coalesce(sum(neto),0)) from ord where fuente = 'cuaderno'),
    'depositos', (select jsonb_build_object('pedidos', count(*), 'neto', coalesce(sum(neto),0)) from ord where fuente = 'deposito'),$a$],
    ['public.resultados_tendencia(jsonb)', 'from bi.ordenes_con_historia o where o.es_historia and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)),',
     $a$from bi.ordenes_con_historia o where o.fuente = 'app anterior' and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)),
    'cuaderno', (select coalesce(sum(o.subtotal),0) from bi.ordenes_con_historia o where o.fuente = 'cuaderno' and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)),
    'depositos', (select coalesce(sum(o.subtotal),0) from bi.ordenes_con_historia o where o.fuente = 'deposito' and o.fecha_orden >= v_desde and o.fecha_orden < (v_hasta + 1)),$a$],
    ['public.wa_negocio(text,text,date,date)', 'Todas las ventas desde ene 2025, de la app anterior y de esta, sin repetir.',
     'Todas las ventas desde ene 2025, sin repetir: la app anterior, esta, lo que solo se anoto en el cuaderno (ene a jul 2026) y los depositos sin pedido. «Sin desglose» = deposito: se sabe cuanto entro, no que se llevaron.'],
    ['public.wa_negocio(text,text,date,date)', 'de sep a dic 2025 casi no hay registros.', 'de sep a dic 2025 casi todo son depositos sin pedido.'],
    ['public.wa_negocio(text,text,date,date)', 'NO sumar con el cuaderno: de ene a may 2026 son las mismas ventas.',
     'NO le sumes el cuaderno: lo que solo estaba ahi ya esta contado en `productos` y en `ventas`.']
  ] loop
    d := pg_get_functiondef(c[1]::regprocedure);
    if position(c[3] in d) > 0 then continue; end if;
    n := (length(d) - length(replace(d, c[2], ''))) / length(c[2]);
    if n <> 1 then raise exception '%: esperaba una vez «%» y hay %', c[1], c[2], n; end if;
    execute replace(d, c[2], c[3]);
  end loop;
end $do$;
