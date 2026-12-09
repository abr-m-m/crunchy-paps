-- ============================================================================
--  El gasto del agente: las CUATRO cosas que se pagan, no dos
--
--  EL FALLO. `wa_costo` calculaba la entrada asi:
--
--      greatest(0, entrada - cacheLeido) * precio_entrada
--
--  Esa resta solo tiene sentido si `entrada` INCLUYE los tokens leidos de
--  cache. En la API de Anthropic NO los incluye: `input_tokens`,
--  `cache_read_input_tokens` y `cache_creation_input_tokens` son tres cifras
--  separadas, y `api/whatsapp.js` las guarda por separado (lineas 1452 y
--  1461-1462). Con los numeros reales del agente -entrada 2,787 y cache leido
--  3,665 de media- la resta da NEGATIVO y el `greatest(0, ...)` la deja en
--  cero: la entrada nueva no se cobraba nunca.
--
--  Y la ESCRITURA de cache no aparecia en la formula en absoluto.
--
--  O sea: de las cuatro cosas que se pagan, se cobraban dos. La pantalla de
--  /agente enseñaba un PISO, no la factura.
--
--  POR QUE IMPORTA, que no es por la magnitud: son pesos al mes. Importa
--  porque Abraham mira ese numero para decidir si sube o baja un tope, y un
--  numero que miente se usa igual que uno que no (la leccion del 15 nov, en la
--  migracion de al lado: «un numero que miente es peor que no tenerlo, porque
--  se usa para decidir»).
--
--  LO QUE SE ASUME Y HAY QUE DECIRLO: el precio de ESCRIBIR cache es 1.25x el
--  de la entrada. Es la tarifa estandar de Anthropic para la cache de 5
--  minutos, pero NO sale de ninguna medicion nuestra. Si algun dia se compara
--  contra una factura de verdad y no cuadra, se cambia aqui y solo aqui.
--  Por eso entra como un precio mas en `wa_precios()`, visible y editable, y
--  no como un 1.25 escondido dentro de la formula.
--
--  Nadie mas cambia: `wa_resumen` y `wa_agente_admin` llaman a `wa_costo` con
--  la misma firma.
--
--  Aplicar: staging primero, probar, produccion con aprobacion aparte.
-- ============================================================================

-- Precios en USD por millon de tokens. Si cambian, se cambian AQUI y en
-- POR_DEFECTO de api/whatsapp.js, que es donde el agente los documenta.
-- `cache` es LEER de cache; `cache_escr` es ESCRIBIRLA.
create or replace function public.wa_precios()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'claude-opus-5-5',   jsonb_build_object('entrada', 4.0,  'salida', 20.0, 'cache', 0.20, 'cache_escr', 5.0),
    'claude-sonnet-5-5', jsonb_build_object('entrada', 2.0,  'salida', 10.0, 'cache', 0.10, 'cache_escr', 2.5),
    'claude-haiku-5-5',  jsonb_build_object('entrada', 0.10, 'salida', 0.50, 'cache', 0.01, 'cache_escr', 0.125)
  );
$$;

grant execute on function public.wa_precios() to anon, authenticated, service_role;

-- Cuatro sumandos, uno por cada cosa que se paga. Sin restas: cada cifra viene
-- ya separada de la API y se cobra a su precio.
create or replace function public.wa_costo(p_herr jsonb)
returns numeric
language sql
immutable
as $$
  with p as (
    select coalesce(
             public.wa_precios() -> coalesce(p_herr->>'modelo', 'claude-opus-5-5'),
             public.wa_precios() -> 'claude-opus-5-5'
           ) as t
  )
  select case when p_herr is null or not (p_herr ? 'entrada') then 0 else (
      coalesce((p_herr->>'entrada')::numeric, 0)      * (p.t->>'entrada')::numeric
    + coalesce((p_herr->>'salida')::numeric, 0)       * (p.t->>'salida')::numeric
    + coalesce((p_herr->>'cacheLeido')::numeric, 0)   * (p.t->>'cache')::numeric
    -- Si una fila vieja se guardo con un precio sin `cache_escr`, se cae al
    -- 1.25x de la entrada en vez de cobrar cero: fallar hacia ARRIBA en una
    -- cuenta de gasto es lo prudente.
    + coalesce((p_herr->>'cacheEscrito')::numeric, 0) * coalesce((p.t->>'cache_escr')::numeric,
                                                                 (p.t->>'entrada')::numeric * 1.25)
    ) / 1000000 end
  from p;
$$;

grant execute on function public.wa_costo(jsonb) to anon, authenticated, service_role;
