// ============================================================================
//  Simulador de temporada — clientes sintéticos comprando en STAGING
//
//  La app lleva 80 días sin un pedido. Todo lo construido desde septiembre
//  —promociones, topes, puntos, canje, caja, lote— está probado pieza a pieza
//  y NUNCA con volumen ni con varios clientes a la vez. Esto lo arregla.
//
//  QUÉ NO ES: no simula el mercado. No dice cuánta gente compraría. Lo que
//  mide es si la APP aguanta que la usen, y si las cuentas cuadran después.
//
//  TRES REGLAS QUE NO SE NEGOCIAN
//  ------------------------------
//  1. SOLO STAGING. El ref de producción está escrito aquí para RECHAZARLO.
//     Dos pedidos de prueba en producción costaron una tarde de reparar
//     asientos de caja en septiembre (`cambios/2026-09-22-caja-asiento-fantasma.md`).
//  2. TODO POR LA PUERTA DE VERDAD. Los pedidos los crea `crear_pedido`, no un
//     INSERT. Una prueba que escribe las filas a mano solo demuestra que sabe
//     escribir filas (regla 4).
//  3. EL SIMULADOR NO CALCULA DINERO. Manda un total deliberadamente malo,
//     el servidor lo rechaza con `precio_cambiado` y DICE el correcto, y
//     entonces se manda otra vez con ese. Así no hay una segunda copia de la
//     regla de precio que pueda desviarse de la primera (regla 63).
//
//  LA ÚNICA PUERTA QUE SE SALTA, dicha en voz alta: la verificación por SMS.
//  Las sesiones de cliente se escriben directamente en `sesiones_cliente`, que
//  es lo que haría el OTP al terminar. Mandar SMS de verdad costaría dinero y
//  quemaría la cuota de Twilio.
//
//  LAS TRES PIEZAS EN UN MISMO PEDIDO (29 nov 2026)
//  -------------------------------------------------
//  Hasta hoy esto compraba normal. Lo que nadie habia ejercitado nunca es la
//  COMBINACION: un mismo pedido con una PROMOCION vigente, una linea de CANJE
//  de puntos y un RETO en marcha. Las tres tocan el precio y los puntos del
//  MISMO pedido; cada una esta probada sola.
//
//  La fase §2b crea su propia promocion y su propio reto POR LA PUERTA DE
//  VERDAD (`guardar_promocion`, `guardar_reto`, que exigen sesion de dueño),
//  un cliente que gana puntos comprando, y entonces cuatro pedidos:
//
//    #1  promocion + canje + el reto avanza   → cobrado, entregado, caja
//    #2  promocion + canje + el reto CRUZA    → cobrado, entregado, caja
//    #3  el tope por cliente esta agotado     → la promocion ya no se aplica
//    cancelar #2                              → puntos, canje y caja vuelven
//    #4  el tope se libero al cancelar        → la promocion revive
//
//  NI UN NUMERO DE DINERO LO PONE ESTE SCRIPT. Antes de cada pedido le
//  pregunta al servidor `promocion_mejor` —la MISMA funcion que cobra
//  `crear_pedido`, no una copia (regla 63)— y guarda su respuesta en
//  `sim_esperado`. Despues compara la linea contra esa respuesta (regla 56:
//  comprobar el valor que VUELVE). Los puntos del canje los dice el servidor
//  igual: se manda el pedido sin ellos, responde `puntos_cambiados` con
//  `puntosCorrectos`, y se reenvia con ese.
//
//  Tres tablas de trabajo, solo en staging, que `--limpiar` tira:
//    sim_contexto     que promocion, que reto, que cliente, que SKU
//    sim_esperado     lo que el servidor dijo ANTES de cada pedido
//    sim_comprobacion el veredicto de cada paso, en el momento
//
//    node tools/simular-temporada.mjs                  12 clientes · 14 días
//    node tools/simular-temporada.mjs --clientes 40 --dias 90
//    node tools/simular-temporada.mjs --solo-juntas    solo la fase §2b
//    node tools/simular-temporada.mjs --limpiar        borra lo que creó
//
//  PARA VERLA FALLAR (regla 54: una prueba que no se ha visto fallar no
//  prueba nada). `--sabotear X` estropea una comprobacion a proposito:
//    precio  la promocion esperada se guarda con un peso de mas
//    canje   los puntos esperados, con un punto de mas
//    puntos  la base de la generacion, con un peso de mas
//    reto    el bono esperado, con un punto de mas
//    caja    el monto esperado del asiento, con un peso de mas
//  Y tres que no tocan las cifras esperadas sino LA APP, que es la unica
//  forma de ver en rojo las comprobaciones que no comparan un numero propio:
//    tope      la promocion nace con limite 99 en vez de 2: el pedido #3 si
//              lleva la promocion, y el borde del tope tiene que cazarlo
//    reversion el #2 NO se cancela: las cuatro comprobaciones de la
//              cancelacion -puntos, canje, caja y uso liberado- a rojo
//    global    la promocion nace tambien con limite TOTAL 2, asi que al
//              agotarse deja de ofrecerse a TODOS: lo tiene que cazar la
//              comprobacion de que el tope es POR CLIENTE
// ============================================================================
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const STAGING = 'dkwatbsaidlfjqjnfyrk';
const PRODUCCION = 'xbyzarzyxiugrucyjwfn';

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i > 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : d;
};
const CLIENTES = arg('--clientes', 12);
const DIAS = arg('--dias', 14);
const SEMILLA = arg('--semilla', 0.42);        // misma semilla, misma temporada
const LIMPIAR = process.argv.includes('--limpiar');
const SOLO_JUNTAS = process.argv.includes('--solo-juntas');
const SABOTEAR = process.argv.includes('--sabotear')
  ? String(process.argv[process.argv.indexOf('--sabotear') + 1] || '') : '';
const SABOTAJES = ['precio', 'canje', 'puntos', 'reto', 'caja', 'tope', 'reversion', 'global'];
if (SABOTEAR && !SABOTAJES.includes(SABOTEAR)) {
  console.error(`\n  --sabotear vale: ${SABOTAJES.join(', ')}\n`);
  process.exit(2);
}
// El sabotaje mueve UNA cifra esperada en una unidad. Vale 0 cuando no se pide,
// asi que la corrida normal compara contra lo que el servidor dijo, tal cual.
const S = (q) => (SABOTEAR === q ? 1 : 0);
const REF = process.argv.includes('--ref') ? process.argv[process.argv.indexOf('--ref') + 1] : STAGING;

if (REF === PRODUCCION) {
  console.error('\n  NO. Esto no se corre contra producción, nunca.\n');
  process.exit(2);
}

const sql = (consulta) => {
  // El PID va en el nombre, y no solo el reloj. `tools/mapa-trabajo.py` acaba
  // de costar tres corridas con tres sintomas distintos por esto mismo
  // (73e96cf): con dos sesiones sobre el mismo checkout, un temporal de
  // nombre fijo es una variable global entre procesos y cada CLI corre la
  // consulta de la ajena. Alli revento por suerte, porque las columnas no
  // coincidian; dos consultas parecidas habrian devuelto filas plausibles.
  const f = path.join(os.tmpdir(), `sim-${process.pid}-${Date.now()}.sql`);
  writeFileSync(f, consulta, 'utf8');
  const salida = execFileSync('supabase',
    ['db', 'query', '--linked', '--project-ref', REF, '-f', f],
    { encoding: 'utf8', maxBuffer: 1 << 28 });
  const i = salida.indexOf('{'), j = salida.lastIndexOf('}');
  if (i < 0) return [];
  try { return JSON.parse(salida.slice(i, j + 1)).rows || []; } catch { return []; }
};

// ── Limpiar ─────────────────────────────────────────────────────────────────
if (LIMPIAR) {
  // EL ORDEN IMPORTA, y hasta hoy no se habia notado porque la simulacion
  // nunca habia llegado a cobrar ni a cancelar nada:
  //   · `canje_devoluciones.id_orden -> ordenes` es NO ACTION, asi que un
  //     pedido con canje cancelado hace FALLAR el delete de `ordenes`.
  //   · `caja_movimientos` y `lealtad_movimientos` NO tienen clave ajena a
  //     `ordenes`: borrar el pedido les deja un `id_orden` apuntando a nada.
  //     Eso ya pasaba antes y nadie lo veia, porque la simulacion generaba
  //     puntos pero jamas asientos de caja.
  const r = sql(`
    with ped as (select id from public.ordenes where idempotency_key like 'sim-%'),
         cli as (select id from public.clientes where nombre like 'SIM %'),
         dev as (delete from public.canje_devoluciones where id_orden in (select id from ped) returning 1),
         cj  as (delete from public.caja_movimientos  where id_orden in (select id from ped) returning 1),
         lp  as (delete from public.lealtad_movimientos
                  where id_orden in (select id from ped) or id_cliente in (select id from cli) returning 1),
         b   as (delete from public.ordenes where id in (select id from ped) returning 1),
         c   as (delete from public.clientes where id in (select id from cli) returning 1),
         s   as (delete from public.sesiones_cliente where telefono like '55999%' returning 1),
         pr  as (delete from public.promociones where nombre like 'SIM %' returning 1),
         rt  as (delete from public.retos where nombre like 'SIM %' returning 1)
    select (select count(*) from b) || ' pedidos, ' || (select count(*) from c) || ' clientes, ' ||
           (select count(*) from s) || ' sesiones, ' || (select count(*) from cj) || ' asientos de caja, ' ||
           (select count(*) from lp) || ' de puntos, ' || (select count(*) from dev) || ' devoluciones, ' ||
           (select count(*) from pr) || ' promociones, ' || (select count(*) from rt) || ' retos' as v`);
  sql(`drop table if exists public.sim_comprobacion;
       drop table if exists public.sim_esperado;
       drop table if exists public.sim_contexto;
       select 'listo' as v;`);
  console.log('\n  Borrado: ' + (r[0]?.v || '?') + ', y las tres tablas de trabajo\n');
  process.exit(0);
}

// Un token por cliente. El hash va a la base; el token se queda aquí.
const SELLO = Date.now().toString(36);
// Cambiar el estatus de un pedido es cosa de vendedor, no de cliente: hace
// falta su sesion. En la primera corrida se llamaba sin token y con `perform`,
// que tira la respuesta, asi que CERO pedidos se entregaron y el informe no
// dijo ni una palabra (regla 13: un script que no mira la respuesta supone).
const TOK_VEND = randomBytes(24).toString('hex');
const HASH_VEND = createHash('sha256').update(TOK_VEND).digest('hex');
const clientes = Array.from({ length: CLIENTES }, (_, i) => {
  const tok = randomBytes(24).toString('hex');
  // Tres perfiles, en la proporción que tiene el negocio hoy: casi todo
  // consumidor, unas pocas tiendas (medido: 35 consumidores y 5 tiendas).
  const perfil = i % 7 === 0 ? 'tienda' : (i % 11 === 0 ? 'restaurante' : 'consumidor');
  return {
    i, tok, perfil,
    hash: createHash('sha256').update(tok).digest('hex'),
    tel: '55999' + String(100000 + i).slice(-5),
    nombre: `SIM ${perfil} ${i + 1}`,
  };
});

console.log(`\n  SIMULADOR DE TEMPORADA · ${CLIENTES} clientes · ${DIAS} días · staging\n`);

// ── 1. Los clientes, por el RPC de verdad ───────────────────────────────────
sql(clientes.map((c) => `
  select public.registrar_o_actualizar_cliente($j$${JSON.stringify({
    telefono: c.tel, nombre: c.nombre, tipo: c.perfil === 'consumidor' ? 'Consumidor' : 'Tienda',
    cp: '03100', colonia: 'Del Valle', municipio: 'Benito Juárez', estado: 'CDMX',
  })}$j$::jsonb);`).join('\n') + '\n' +
  clientes.map((c) => `
  insert into public.sesiones_cliente (token_hash, telefono, expira_en, revocada)
  values ('${c.hash}', '${c.tel}', now() + interval '2 hours', false)
  on conflict (token_hash) do nothing;`).join('\n') +
  // La sesion de vendedor es la del DUEÑO, y se dice en voz alta por que:
  // `guardar_promocion` y `guardar_reto` exigen `sesion_es_dueno`, y
  // `confirmar_caja_pedido` exige la seccion `caja`. Antes se cogia el primer
  // vendedor activo por id y funcionaba por casualidad -resulto ser el Admin-;
  // con otro orden de filas la fase §2b se habria quedado sin poder crear sus
  // utiles, y «no autorizado» se lee como un fallo de la app.
  `\ninsert into public.sesiones_vendedor (id_vendedor, rol, token_hash, expira_en, revocada)
     select v.id, v.rol, '${HASH_VEND}', now() + interval '2 hours', false
       from public.vendedores v where v.activo
        and lower(trim(v.rol)) in ('admin','administrador')
      order by v.id limit 1
     on conflict (token_hash) do nothing;` +
  `\nselect public.sesion_es_dueno('${TOK_VEND}')::text as v;`);
console.log(`  ok     ${CLIENTES} clientes y sus sesiones`);
const ES_DUENO = (sql(`select public.sesion_es_dueno('${TOK_VEND}')::text as v`)[0]?.v === 'true');
if (!ES_DUENO) {
  console.error('\n  La sesion de vendedor no es de dueño: §2b no puede crear su promocion\n' +
                '  ni su reto. Mira que haya un vendedor activo con rol Admin.\n');
  process.exit(2);
}

// ── 2. La temporada ─────────────────────────────────────────────────────────
// Un DO block que, por cada día y cada cliente, tira un dado y compra. El
// precio NO lo calcula: manda 1 peso, lee `totalCorrecto` del rechazo y repite.
const temporada = `
do $sim$
declare
  v_prod    record;
  v_cli     record;
  v_r       jsonb;
  v_total   numeric;
  v_clave   text;
  v_cant    int;
  v_r2      jsonb;
  v_id_cli  bigint;
  v_pedidos int := 0;
  v_rech    int := 0;
  v_entregados   int := 0;
  v_sin_entregar int := 0;
  v_sin_caja     int := 0;
  v_cobrados     int := 0;
  v_motivo  text;
  v_id_vend bigint;
  v_r3      jsonb;
begin
  perform setseed(${SEMILLA});
  -- El vendedor al que se atribuyen los pedidos: el mismo de la sesion.
  select s.id_vendedor into v_id_vend from public.resolver_sesion_vendedor('${TOK_VEND}') s;
  create temp table if not exists _sim_cli (tel text, tok text, perfil text) on commit drop;
  truncate _sim_cli;
  ${clientes.map((c) => `insert into _sim_cli values ('${c.tel}','${c.tok}','${c.perfil}');`).join('\n  ')}

  for d in 0..${DIAS - 1} loop
    for v_cli in select * from _sim_cli loop
      -- Una tienda compra menos veces pero más cantidad; un consumidor al revés.
      continue when random() > (case v_cli.perfil when 'consumidor' then 0.22 else 0.10 end);

      select p.id, p.sabor, p.presentacion into v_prod
        from public.productos p
       where coalesce(p.activo, true) and not coalesce(p.descontinuado, false)
         and p.gramos is not null and p.sabor not like 'EDIT%' and p.sabor not like 'CAJA%'
       order by random() limit 1;
      continue when v_prod.id is null;

      v_cant  := case v_cli.perfil when 'consumidor' then 1 + floor(random() * 3)::int
                                   else 6 * (1 + floor(random() * 2)::int) end;
      v_clave := 'sim-${SELLO}-' || d || '-' || v_cli.tel || '-' || v_prod.id;
      -- crear_pedido toma el id del cliente del PAYLOAD, igual que se lo manda
      -- la app. Sin el, el pedido se guarda SIN dueño: sin puntos, sin salir en
      -- «mis pedidos» y sin contar para los retos. La primera corrida no lo
      -- mandaba y 13 pedidos pagados generaron CERO puntos; eso lo delato.
      select c.id into v_id_cli from public.clientes c
       where right(regexp_replace(coalesce(c.telefono,''), '[^0-9]', '', 'g'), 10) = right(v_cli.tel, 10)
       limit 1;

      -- Paso 1: un total imposible. El servidor dice cual es el bueno.
      v_r := public.crear_pedido(jsonb_build_object(
        'tokenCliente', v_cli.tok, 'tipoCliente', v_cli.perfil, 'canal', 'web',
        'telefono', v_cli.tel, 'nombreCliente', 'SIM', 'idempotencyKey', v_clave,
        'idCliente', v_id_cli,
        -- metodoPago NO EXISTE. crear_pedido lee tipoPagoId y tipoPago
        -- (:389), las mismas claves que manda la app (src/app.js:4015). Con la
        -- clave inventada los 45 pedidos de la primera temporada nacieron con
        -- tipo_pago_id = 0 y tipo_pago NULL -un metodo de pago que no esta
        -- en el catalogo-, y de ahi salia que la caja no se tocara nunca. Es
        -- el mismo fallo que estatus por estatusPedido, dos lineas abajo:
        -- una clave que no existe no puede fallar, y por eso no se queja nadie.
        'metodoEntrega', 'domicilio', 'tipoPagoId', 1, 'tipoPago', 'Efectivo',
        -- El pedido va atribuido a un vendedor, como en el negocio de verdad
        -- («toda tienda con vendedor»). Importa para la caja: con vendedor el
        -- cobro en efectivo queda pendiente_entrega y se confirma al cerrar
        -- la ruta, que es el camino que escribe el asiento.
        'idVendedor', v_id_vend, 'total', 1,
        'productos', jsonb_build_array(jsonb_build_object(
          'idProducto', v_prod.id::text, 'sabor', v_prod.sabor, 'presentacion', v_prod.presentacion,
          'tipoVenta', 'Por Pieza', 'cantidad', v_cant, 'gramos', 0, 'precio', 1, 'subtotal', 1))));

      if (v_r->>'error') <> 'precio_cambiado' then
        v_rech := v_rech + 1;
        continue;                      -- otra cosa lo rechazo: se cuenta y sigue
      end if;
      v_total := (v_r->>'totalCorrecto')::numeric;

      -- Paso 2: el mismo pedido al precio que dijo el servidor.
      v_r := public.crear_pedido(jsonb_build_object(
        'tokenCliente', v_cli.tok, 'tipoCliente', v_cli.perfil, 'canal', 'web',
        'telefono', v_cli.tel, 'nombreCliente', 'SIM', 'idempotencyKey', v_clave,
        'idCliente', v_id_cli,
        'metodoEntrega', 'domicilio', 'tipoPagoId', 1, 'tipoPago', 'Efectivo',
        'idVendedor', v_id_vend, 'total', v_total,
        'productos', jsonb_build_array(jsonb_build_object(
          'idProducto', v_prod.id::text, 'sabor', v_prod.sabor, 'presentacion', v_prod.presentacion,
          'tipoVenta', 'Por Pieza', 'cantidad', v_cant, 'gramos', 0,
          'precio', round(v_total / v_cant, 2), 'subtotal', v_total))));

      if coalesce((v_r->>'ok')::boolean, false) then
        v_pedidos := v_pedidos + 1;
        -- Dos de cada tres se cobran y entregan; el resto se queda en el aire,
        -- que es como se comporta un negocio de verdad.
        if random() < 0.66 then
          v_r2 := public.actualizar_estatus_pedido(jsonb_build_object(
            -- La clave es estatusPedido. En la primera corrida se mando
            -- «estatus», el RPC la ignoro -no la lee-, aplico solo el pago y
            -- devolvio ok. No es un fallo suyo: una clave que no existe no
            -- puede fallar. El informe decia «13 entregados» y la foto «0»,
            -- y esa contradiccion fue la que lo delato.
            'token', '${TOK_VEND}', 'idOrden', (v_r->>'idOrden')::bigint,
            'actualizadoPor', 'simulador',
            'estatusPedido', 'Entregado', 'estatusPago', 'Pagado'));
          if coalesce((v_r2->>'ok')::boolean, false) then
            v_entregados := v_entregados + 1;
            -- Y por CAJA, que es un paso aparte del vendedor: el pago deja el
            -- pedido en pendiente_entrega y alguien lo confirma al cerrar.
            -- Sin esta llamada ningun pedido de la simulacion llegaba nunca a
            -- confirmado, asi que el invariante «todo pedido cobrado tiene
            -- su asiento» miraba CERO filas y cantaba verde desde el 26 nov.
            v_r3 := public.confirmar_caja_pedido(jsonb_build_object(
              'token', '${TOK_VEND}', 'idOrden', (v_r->>'idOrden')::bigint, 'actor', 'simulador'));
            if coalesce((v_r3->>'ok')::boolean, false) then
              v_cobrados := v_cobrados + 1;
            else
              v_sin_caja := v_sin_caja + 1;
              if v_motivo is null then v_motivo := coalesce(v_r3->>'mensaje', v_r3->>'error'); end if;
            end if;
          else
            v_sin_entregar := v_sin_entregar + 1;
            if v_motivo is null then v_motivo := coalesce(v_r2->>'mensaje', v_r2->>'error'); end if;
          end if;
        end if;
      else
        v_rech := v_rech + 1;
      end if;
    end loop;
  end loop;

  create temp table if not exists _sim_res (k text, v text) on commit drop;
  truncate _sim_res;
  insert into _sim_res values
    ('pedidos creados', v_pedidos::text),
    ('rechazados al crear', v_rech::text),
    ('entregados y cobrados', v_entregados::text),
    ('pasados por caja', v_cobrados::text),
    ('fallaron al entregar', v_sin_entregar::text),
    ('fallaron en caja', v_sin_caja::text || coalesce(' · ' || v_motivo, ''));
end $sim$;
select k as v, v as n from _sim_res;
`;
const res = SOLO_JUNTAS ? [] : sql(temporada);
if (SOLO_JUNTAS) console.log('  —      temporada saltada (--solo-juntas)');
for (const r of res) console.log(`  ok     ${r.v}: ${r.n}`);

// ── 2b. LAS TRES PIEZAS EN UN MISMO PEDIDO ──────────────────────────────────
// Promocion + canje + reto, en el mismo pedido, y los bordes donde se cruzan.
// Lo que este bloque NO hace: calcular un precio, unos puntos o un bono. Cada
// cifra esperada se le pregunta al servidor —a la MISMA funcion que decide— y
// se guarda; despues se compara. Si alguna vez las dos se separan, es que el
// servidor cambio de opinion entre decir y cobrar, que es justo el fallo que
// una copia de la regla no puede ver (reglas 56 y 63).
console.log('');
const TOK_A = randomBytes(24).toString('hex');
const TOK_B = randomBytes(24).toString('hex');
const juntas = `
do $combi$
declare
  v_tok_v   text := '${TOK_VEND}';
  v_tok_a   text := '${TOK_A}';
  v_id_vend bigint;
  v_sello   text := '${SELLO}';
  v_prod    bigint; v_sab_p text; v_pre_p text;   -- el SKU con promocion, comprado
  v_canje   bigint; v_sab_c text; v_pre_c text;   -- el SKU que se canjea con puntos
  v_otro    bigint; v_sab_o text; v_pre_o text;   -- el SKU con que se ganan puntos
  v_lista   numeric; v_mejor numeric; v_fijo numeric;
  v_promo   bigint; v_reto bigint; v_bono_reto int := 50;
  v_cli_a   bigint; v_cli_b bigint;
  v_tel_a   text := '5599999001'; v_tel_b text := '5599999002';
  v_pts_u   int; v_saldo int; v_vueltas int := 0;
  v_av0     numeric; v_av numeric; v_bono int; v_meta numeric;
  v_av_esp  numeric; v_bono_esp int;
  v_caso    record; v_lineas jsonb; v_base jsonb;
  v_promo_esp bigint; v_precio_esp numeric; v_pts_esp int; v_pts int;
  v_total   numeric; v_id_ord bigint; v_ord2 bigint;
  v_r jsonb; v_r2 jsonb; v_r3 jsonb;
  v_neto_caja numeric; v_dev int; v_pareja int;
begin
  select s.id_vendedor into v_id_vend from public.resolver_sesion_vendedor(v_tok_v) s;
  -- ── Las tres tablas de trabajo. Se rehacen enteras: son estado de ESTA
  -- corrida, y una tabla vieja con otras columnas miente mas que no existir.
  drop table if exists public.sim_comprobacion;
  drop table if exists public.sim_esperado;
  drop table if exists public.sim_contexto;
  create table public.sim_contexto (clave text primary key, valor text);
  create table public.sim_esperado (
    caso text primary key, id_orden bigint, consecutivo text,
    comprobar_promo boolean default false,
    promo_esperada bigint, precio_esperado numeric,
    pts_canje_esperados integer, base_puntos_esperada numeric, caja_esperada numeric,
    nota text);
  create table public.sim_comprobacion (
    n serial primary key, paso text, esperado text, obtenido text, ok boolean);

  -- ── Tres SKU distintos, y por que cada uno ─────────────────────────────
  -- El de la promocion NO puede ser el que gana los puntos: cada pedido de
  -- esos gastaria un uso del tope por cliente y el borde no se podria probar.
  select p.id, p.sabor, p.presentacion into v_prod, v_sab_p, v_pre_p
    from public.productos p
   where coalesce(p.activo,true) and not coalesce(p.descontinuado,false)
     and p.gramos is not null and p.sabor not like 'EDIT%' and p.sabor not like 'CAJA%'
     and coalesce(p.precio_consumidor,0) > 0
   order by p.precio_consumidor asc, p.id asc limit 1;
  select p.id, p.sabor, p.presentacion into v_canje, v_sab_c, v_pre_c
    from public.productos p
   where coalesce(p.canje_activo,false) and coalesce(p.activo,true)
     and not coalesce(p.descontinuado,false) and p.id <> v_prod
   order by public.puntos_de_canje(p.id) asc, p.id asc limit 1;
  select p.id, p.sabor, p.presentacion into v_otro, v_sab_o, v_pre_o
    from public.productos p
   where coalesce(p.activo,true) and not coalesce(p.descontinuado,false)
     and p.gramos is not null and p.sabor not like 'EDIT%' and p.sabor not like 'CAJA%'
     and p.id not in (v_prod, v_canje)
   order by p.precio_consumidor desc, p.id asc limit 1;
  if v_prod is null or v_canje is null or v_otro is null then
    raise exception 'faltan SKU: promo=% canje=% ganar=%', v_prod, v_canje, v_otro;
  end if;
  v_pts_u := public.puntos_de_canje(v_canje);

  -- ── La promocion, por guardar_promocion (exige sesion de dueño) ────────
  -- El precio fijo no se inventa: se pone UN PESO POR DEBAJO de lo mas barato
  -- que el servidor ofrece hoy por ese SKU, para que esta promocion gane
  -- siempre. Staging tiene otras promociones vivas -una del 80 %-, y con un
  -- numero a mano el borde del tope habria medido la promocion de otro.
  delete from public.promociones where nombre like 'SIM %';
  delete from public.retos where nombre like 'SIM %';
  select p.precio_consumidor into v_lista from public.productos p where p.id = v_prod;
  select m.precio_unitario into v_mejor
    from public.promocion_mejor(v_prod, 'consumidor', current_date, null) m;
  v_fijo := greatest(1, floor(least(v_lista, coalesce(v_mejor, v_lista))) - 1);

  v_r := public.guardar_promocion(jsonb_build_object(
    'token', v_tok_v,
    'promocion', jsonb_build_object(
      'nombre', 'SIM promo combinada', 'clave', 'SIMJUNTAS',
      'tipo', 'precio_fijo', 'valor', v_fijo,
      'publico', 'todos',
      -- De gancho a proposito: un precio por debajo de lo mas barato de hoy no
      -- pasa el piso de margen, y guardar_promocion lo rechazaria. Marcarla
      -- es el camino que el propio servidor ofrece, no un rodeo.
      'esGancho', true,
      'desde', to_char(current_date, 'YYYY-MM-DD'),
      'hasta', to_char(current_date + 30, 'YYYY-MM-DD'),
      'limitePorCliente', ${SABOTEAR === 'tope' ? 99 : 2},
      ${SABOTEAR === 'global' ? "'limiteTotal', 2," : ''}
      'items', jsonb_build_array(jsonb_build_object('idProducto', v_prod::text)))));
  if not coalesce((v_r->>'ok')::boolean, false) then
    raise exception 'guardar_promocion: %', v_r::text;
  end if;
  v_promo := (v_r->>'id')::bigint;

  -- ── Los dos clientes, consumidores, por el RPC de verdad ───────────────
  perform public.registrar_o_actualizar_cliente(jsonb_build_object(
    'telefono', v_tel_a, 'nombre', 'SIM combi A', 'tipo', 'Consumidor',
    'cp', '03100', 'colonia', 'Del Valle', 'municipio', 'Benito Juarez', 'estado', 'CDMX'));
  perform public.registrar_o_actualizar_cliente(jsonb_build_object(
    'telefono', v_tel_b, 'nombre', 'SIM combi B', 'tipo', 'Consumidor',
    'cp', '03100', 'colonia', 'Del Valle', 'municipio', 'Benito Juarez', 'estado', 'CDMX'));
  select c.id into v_cli_a from public.clientes c
   where right(regexp_replace(coalesce(c.telefono,''), '[^0-9]', '', 'g'), 10) = right(v_tel_a, 10) limit 1;
  select c.id into v_cli_b from public.clientes c
   where right(regexp_replace(coalesce(c.telefono,''), '[^0-9]', '', 'g'), 10) = right(v_tel_b, 10) limit 1;
  insert into public.sesiones_cliente (token_hash, telefono, expira_en, revocada)
  values (encode(sha256(v_tok_a::bytea), 'hex'), v_tel_a, now() + interval '2 hours', false)
  on conflict (token_hash) do nothing;
  insert into public.sesiones_cliente (token_hash, telefono, expira_en, revocada)
  values (encode(sha256('${TOK_B}'::bytea), 'hex'), v_tel_b, now() + interval '2 hours', false)
  on conflict (token_hash) do nothing;

  -- ── A gana puntos comprando, hasta que le alcancen DOS canjes ──────────
  -- No se le regalan puntos con un INSERT: los gana como los gana un cliente,
  -- y el saldo lo dice el ledger, no este script. Se compra el SKU mas caro
  -- para que sean pocas vueltas, y se mira el saldo entre una y otra.
  loop
    select coalesce(sum(l.puntos), 0) into v_saldo
      from public.lealtad_movimientos l where l.id_cliente = v_cli_a;
    exit when v_saldo >= (2 * v_pts_u + 2) or v_vueltas >= 12;
    v_vueltas := v_vueltas + 1;
    v_base := jsonb_build_object(
      'tokenCliente', v_tok_a, 'tipoCliente', 'consumidor', 'canal', 'web',
      'telefono', v_tel_a, 'nombreCliente', 'SIM combi A', 'idCliente', v_cli_a,
      'metodoEntrega', 'domicilio', 'tipoPagoId', 1, 'tipoPago', 'Efectivo',
      'idVendedor', v_id_vend,
      'idempotencyKey', 'sim-' || v_sello || '-ganar-' || v_vueltas,
      'productos', jsonb_build_array(jsonb_build_object(
        'idProducto', v_otro::text, 'sabor', v_sab_o, 'presentacion', v_pre_o,
        'tipoVenta', 'Por Pieza', 'cantidad', 40, 'gramos', 0, 'precio', 1, 'subtotal', 1)));
    v_r := public.crear_pedido(v_base || jsonb_build_object('total', 1));
    if (v_r->>'error') <> 'precio_cambiado' then
      raise exception 'ganar puntos, vuelta %: esperaba precio_cambiado y vino %', v_vueltas, v_r::text;
    end if;
    v_total := (v_r->>'totalCorrecto')::numeric;
    v_r := public.crear_pedido(v_base || jsonb_build_object('total', v_total));
    if not coalesce((v_r->>'ok')::boolean, false) then
      raise exception 'ganar puntos, vuelta %: %', v_vueltas, v_r::text;
    end if;
    v_r2 := public.actualizar_estatus_pedido(jsonb_build_object(
      'token', v_tok_v, 'idOrden', (v_r->>'idOrden')::bigint, 'actualizadoPor', 'simulador',
      'estatusPedido', 'Entregado', 'estatusPago', 'Pagado'));
    if not coalesce((v_r2->>'ok')::boolean, false) then
      raise exception 'ganar puntos, cobrar vuelta %: %', v_vueltas, v_r2::text;
    end if;
  end loop;
  select coalesce(sum(l.puntos), 0) into v_saldo
    from public.lealtad_movimientos l where l.id_cliente = v_cli_a;
  if v_saldo < 2 * v_pts_u then
    raise exception 'A no junto puntos: saldo % y un canje cuesta % (12 vueltas)', v_saldo, v_pts_u;
  end if;

  -- ── El reto, por guardar_reto, con la meta puesta DESPUES ──────────────
  -- Un reto de frecuencia cuenta TODOS los pedidos que ya dan puntos, y A
  -- acaba de hacer varios para ganarlos. Asi que primero se crea con una meta
  -- inalcanzable, se le pregunta al servidor cuanto lleva ya, y entonces se
  -- fija la meta en «lo que lleva + 2»: el pedido #1 la acerca y el #2 la
  -- cruza. Con la meta puesta a mano, el bono habria saltado antes del primer
  -- pedido combinado y la prueba habria leido en falso.
  v_r := public.guardar_reto(jsonb_build_object('token', v_tok_v, 'reto', jsonb_build_object(
    'nombre', 'SIM reto combinado', 'descripcion', 'Reto del simulador',
    'tipo', 'frecuencia', 'meta', 999999, 'bono', v_bono_reto,
    'publico', 'consumidores', 'activo', true,
    'desde', to_char(current_date - 1, 'YYYY-MM-DD'),
    'hasta', to_char(current_date + 30, 'YYYY-MM-DD'))));
  if not coalesce((v_r->>'ok')::boolean, false) then raise exception 'guardar_reto: %', v_r::text; end if;
  -- guardar_reto devuelve la FILA entera en 'reto', no un 'id' arriba (a
  -- diferencia de guardar_promocion, que si). Leerlo como 'id' daba null, la
  -- segunda llamada se tomaba por un reto nuevo y respondia «ponle nombre».
  v_reto := (v_r->'reto'->>'id')::bigint;
  if v_reto is null then raise exception 'guardar_reto no devolvio id: %', v_r::text; end if;
  v_av0  := public.avance_reto(v_reto, v_cli_a);
  v_meta := v_av0 + 2;
  v_r := public.guardar_reto(jsonb_build_object('token', v_tok_v, 'reto', jsonb_build_object(
    'id', v_reto::text, 'meta', v_meta)));
  if not coalesce((v_r->>'ok')::boolean, false) then raise exception 'meta del reto: %', v_r::text; end if;

  insert into public.sim_contexto (clave, valor) values
    ('promocion', v_promo::text), ('promocion_precio_fijo', v_fijo::text),
    ('reto', v_reto::text), ('reto_meta', v_meta::text), ('reto_bono', v_bono_reto::text),
    ('cliente_a', v_cli_a::text), ('cliente_b', v_cli_b::text),
    ('sku_promo', v_prod::text), ('sku_canje', v_canje::text), ('sku_ganar', v_otro::text),
    ('puntos_por_pieza_canjeada', v_pts_u::text), ('saldo_tras_ganar', v_saldo::text),
    ('vueltas_para_ganar', v_vueltas::text), ('avance_de_partida', v_av0::text),
    ('sabotaje', '${SABOTEAR || '(ninguno)'}');

  -- ── Los cuatro pedidos y la cancelacion, en orden ──────────────────────
  for v_caso in
    select * from (values
      (1, 'combi1',   true,  true),   -- promo + canje, el reto se acerca
      (2, 'combi2',   true,  true),   -- promo + canje, el reto CRUZA
      (3, 'tope',     false, false),  -- el tope por cliente ya esta agotado
      (4, 'cancelar', false, false),  -- se cancela el #2
      (5, 'revive',   false, false)   -- cancelar libero un uso: vuelve
    ) t(n, caso, con_canje, cobrar) order by t.n
  loop
    -- ── La cancelacion no crea pedido: deshace el #2 ──────────────────────
    if v_caso.caso = 'cancelar' then
      select e.id_orden into v_ord2 from public.sim_esperado e where e.caso = 'combi2';
      if '${SABOTEAR}' <> 'reversion' then
        v_r2 := public.actualizar_estatus_pedido(jsonb_build_object(
          'token', v_tok_v, 'idOrden', v_ord2, 'actualizadoPor', 'simulador',
          'estatusPedido', 'Cancelado'));
        if not coalesce((v_r2->>'ok')::boolean, false) then
          raise exception 'cancelar combi2: %', v_r2::text;
        end if;
      end if;
      -- Puntos: el neto de generacion y reversion del pedido queda en cero.
      insert into public.sim_comprobacion (paso, esperado, obtenido, ok)
      select 'cancelar: los puntos generados vuelven (neto 0)', '0', q.n::text, q.n = 0
        from (select coalesce(sum(l.puntos), 0) n from public.lealtad_movimientos l
               where l.id_orden = v_ord2 and l.tipo in ('generacion','reversion')) q;
      -- Canje: NO regresa solo. Queda una solicitud por validar (Abraham, 18 sep).
      select coalesce(sum(d.puntos), 0) into v_dev
        from public.canje_devoluciones d where d.id_orden = v_ord2;
      insert into public.sim_comprobacion (paso, esperado, obtenido, ok)
      select 'cancelar: el canje queda en canje_devoluciones, no devuelto',
             e.pts_canje_esperados::text, v_dev::text, v_dev = e.pts_canje_esperados
        from public.sim_esperado e where e.caso = 'combi2';
      -- Caja: asiento negativo del mismo tipo y punto, emparejado, neto cero.
      select coalesce(sum(m.monto), 0) into v_neto_caja
        from public.caja_movimientos m where m.id_orden = v_ord2 and m.tipo like 'venta_%';
      select count(*) into v_pareja from public.caja_movimientos m
       where m.id_orden = v_ord2 and m.monto < 0 and m.id_mov_pareja is not null;
      insert into public.sim_comprobacion (paso, esperado, obtenido, ok) values
        ('cancelar: la caja se devuelve (neto de venta_% en 0)', '0', v_neto_caja::text, v_neto_caja = 0),
        ('cancelar: el asiento negativo va emparejado', '1', v_pareja::text, v_pareja = 1);
      -- El uso de la promocion se libera: un cancelado no cuenta.
      insert into public.sim_comprobacion (paso, esperado, obtenido, ok)
      select 'cancelar: el uso de la promocion se libera', '1', q.n::text, q.n = 1
        from (select public.promocion_usos_de(v_promo, v_cli_a) n) q;
      continue;
    end if;

    -- ── Lo que el servidor DICE que va a cobrar, antes de crear el pedido ─
    v_promo_esp := null; v_precio_esp := null;
    select m.id_promocion, m.precio_unitario into v_promo_esp, v_precio_esp
      from public.promocion_mejor(v_prod, 'consumidor', current_date, v_cli_a) m;
    v_pts_esp := case when v_caso.con_canje
                      then public.puntos_de_canje(v_canje) + ${S('canje')} else null end;
    insert into public.sim_esperado
      (caso, comprobar_promo, promo_esperada, precio_esperado, pts_canje_esperados, nota)
    values (v_caso.caso, true, v_promo_esp, v_precio_esp + ${S('precio')},
            v_pts_esp, 'lo dijo promocion_mejor antes del pedido');

    -- Y en el momento: ¿es MI promocion la que gana, o ya no?
    insert into public.sim_comprobacion (paso, esperado, obtenido, ok) values
      (v_caso.caso || ': promocion que ofrece el servidor',
       case v_caso.caso when 'tope' then 'cualquiera menos ' || v_promo else v_promo::text end,
       coalesce(v_promo_esp::text, '(ninguna)'),
       case v_caso.caso when 'tope' then v_promo_esp is distinct from v_promo
                        else v_promo_esp = v_promo end);

    -- ── El pedido. Dos lineas cuando lleva canje; el precio, basura ───────
    v_lineas := jsonb_build_array(jsonb_build_object(
      'idProducto', v_prod::text, 'sabor', v_sab_p, 'presentacion', v_pre_p,
      'tipoVenta', 'Por Pieza', 'cantidad', 2, 'gramos', 0, 'precio', 1, 'subtotal', 1));
    if v_caso.con_canje then
      v_lineas := v_lineas || jsonb_build_array(jsonb_build_object(
        'idProducto', v_canje::text, 'sabor', v_sab_c, 'presentacion', v_pre_c,
        'canje', true, 'tipoVenta', 'Por Pieza', 'cantidad', 1, 'gramos', 0,
        'precio', 0, 'subtotal', 0));
    end if;
    v_base := jsonb_build_object(
      'tokenCliente', v_tok_a, 'tipoCliente', 'consumidor', 'canal', 'web',
      'telefono', v_tel_a, 'nombreCliente', 'SIM combi A', 'idCliente', v_cli_a,
      'metodoEntrega', 'domicilio', 'tipoPagoId', 1, 'tipoPago', 'Efectivo',
      'idVendedor', v_id_vend,
      'idempotencyKey', 'sim-' || v_sello || '-juntas-' || v_caso.caso,
      'productos', v_lineas);

    -- Paso 1, solo con canje: sin mandar los puntos, el servidor los DICE.
    v_pts := null;
    if v_caso.con_canje then
      v_r := public.crear_pedido(v_base || jsonb_build_object('total', 1));
      if (v_r->>'error') <> 'puntos_cambiados' then
        raise exception '%: esperaba puntos_cambiados y vino %', v_caso.caso, v_r::text;
      end if;
      v_pts := (v_r->>'puntosCorrectos')::int;
      insert into public.sim_comprobacion (paso, esperado, obtenido, ok) values
        (v_caso.caso || ': los puntos del canje que dice crear_pedido',
         v_pts_esp::text, v_pts::text, v_pts = v_pts_esp);
    end if;

    -- Paso 2: con los puntos buenos y un total imposible, dice el total.
    v_r := public.crear_pedido(v_base || jsonb_build_object('total', 1, 'puntosCanje', v_pts));
    if (v_r->>'error') <> 'precio_cambiado' then
      raise exception '%: esperaba precio_cambiado y vino %', v_caso.caso, v_r::text;
    end if;
    v_total := (v_r->>'totalCorrecto')::numeric;

    -- Paso 3: el mismo pedido a lo que dijo el servidor.
    v_r := public.crear_pedido(v_base || jsonb_build_object('total', v_total, 'puntosCanje', v_pts));
    if not coalesce((v_r->>'ok')::boolean, false) then
      raise exception '%: %', v_caso.caso, v_r::text;
    end if;
    v_id_ord := (v_r->>'idOrden')::bigint;
    update public.sim_esperado
       set id_orden = v_id_ord, consecutivo = v_r->>'consecutivo' where caso = v_caso.caso;

    -- ── Cobrar, entregar y PASAR POR CAJA ────────────────────────────────
    -- La caja es lo que la simulacion no habia tocado nunca: ningun pedido
    -- suyo llego jamas a estatus_caja = confirmado, asi que el invariante
    -- del asiento miraba cero filas y cantaba verde. Cobrar es un paso de
    -- vendedor aparte -confirmar_caja_pedido-, no cae con el pago.
    if v_caso.cobrar then
      v_r2 := public.actualizar_estatus_pedido(jsonb_build_object(
        'token', v_tok_v, 'idOrden', v_id_ord, 'actualizadoPor', 'simulador',
        'estatusPedido', 'Entregado', 'estatusPago', 'Pagado'));
      if not coalesce((v_r2->>'ok')::boolean, false) then
        raise exception '% entregar: %', v_caso.caso, v_r2::text;
      end if;
      v_r3 := public.confirmar_caja_pedido(jsonb_build_object(
        'token', v_tok_v, 'idOrden', v_id_ord, 'actor', 'simulador'));
      if not coalesce((v_r3->>'ok')::boolean, false) then
        raise exception '% caja: %', v_caso.caso, v_r3::text;
      end if;
      -- Lo esperado de los puntos y de la caja sale de lo que el PEDIDO
      -- guarda, no de una cuenta de este script: la base de la generacion
      -- tiene que ser el neto del pedido, y el asiento de caja su total.
      update public.sim_esperado e
         set base_puntos_esperada = (select round(o.subtotal - coalesce(o.descuento,0), 2)
                                       from public.ordenes o where o.id = v_id_ord) + ${S('puntos')},
             caja_esperada = (select o.total from public.ordenes o where o.id = v_id_ord) + ${S('caja')}
       where e.caso = v_caso.caso;
    end if;

    -- ── El reto, en el momento: avance y bono ────────────────────────────
    v_av := public.avance_reto(v_reto, v_cli_a);
    select coalesce(sum(l.puntos), 0) into v_bono from public.lealtad_movimientos l
     where l.id_cliente = v_cli_a and l.tipo = 'reto' and l.id_premio = v_reto;
    -- Lo que se espera del reto en cada paso. La primera version decia
    -- «combi1 suma uno, los demas dos» y daba FALLA en «revive»: al cancelar
    -- el #2 el avance BAJA, que es justo lo que tiene que pasar. El codigo
    -- estaba bien y la tabla de esperados mal (como los dos casos falsos de
    -- cambios/2026-11-24-promocion-topes.md).
    --   combi1  av0+1  sin bono, la meta es av0+2
    --   combi2  av0+2  cruza: bono
    --   tope    av0+2  sin pagar, no cuenta; el bono sigue
    --   revive  av0+1  el #2 ya esta cancelado: el bono se retiro
    v_av_esp := v_av0 + case v_caso.caso when 'combi1' then 1
                                         when 'revive' then 1 else 2 end;
    v_bono_esp := case v_caso.caso when 'combi1' then 0
                                   when 'revive' then 0
                                   else v_bono_reto + ${S('reto')} end;
    insert into public.sim_comprobacion (paso, esperado, obtenido, ok) values
      (v_caso.caso || ': avance del reto', v_av_esp::text, v_av::text, v_av = v_av_esp),
      (v_caso.caso || ': bono del reto (' || v_meta::text || ' de meta)',
       v_bono_esp::text, v_bono::text, v_bono = v_bono_esp);
  end loop;

  -- ── Y un ultimo cruce: el tope es POR CLIENTE, no global ───────────────
  -- Si al agotarse para A dejara de ofrecerse a B, el tope seria global y
  -- nadie se enteraria: la pantalla de A y la de B dicen lo mismo.
  select m.id_promocion into v_promo_esp
    from public.promocion_mejor(v_prod, 'consumidor', current_date, v_cli_b) m;
  insert into public.sim_comprobacion (paso, esperado, obtenido, ok) values
    ('el tope es por cliente: a B se le sigue ofreciendo', v_promo::text,
     coalesce(v_promo_esp::text, '(ninguna)'), v_promo_esp = v_promo);
end $combi$;
select c.paso as v, case when c.ok then 'ok' else 'FALLA' end as n,
       c.esperado as e, c.obtenido as o
  from public.sim_comprobacion c order by c.n;
`;
const pasos = sql(juntas);
const ctx = Object.fromEntries(sql(`select clave as v, valor as n from public.sim_contexto`)
  .map((r) => [r.v, r.n]));
let fallos = 0;
console.log(`  LAS TRES PIEZAS JUNTAS · promocion ${ctx.promocion} a $${ctx.promocion_precio_fijo} · ` +
            `reto ${ctx.reto} (meta ${ctx.reto_meta}, bono ${ctx.reto_bono}) · ` +
            `canje de ${ctx.puntos_por_pieza_canjeada} pts` +
            (SABOTEAR ? `  · SABOTAJE: ${SABOTEAR}` : '') + '\n');
for (const p of pasos) {
  if (p.n !== 'ok') fallos++;
  console.log('  ' + (p.n === 'ok' ? 'ok    ' : 'FALLA ') + ' ' + p.v +
              (p.n === 'ok' ? '' : `  → esperaba ${p.e}, obtuvo ${p.o}`));
}

// ── 3. Las cuentas, que es para lo que existe esto ──────────────────────────
const INVARIANTES = [
  ['caja: todo pedido cobrado tiene su asiento, y solo uno',
   `select count(*) from public.ordenes o
     where o.idempotency_key like 'sim-%' and o.estatus_caja = 'confirmado'
       and (select count(*) from public.caja_movimientos m
             where m.id_orden = o.id and m.tipo like 'venta_%') <> 1`],
  // Un CANCELADO queda sin `estatus_caja` -lo pone a NULL el trigger BEFORE-
  // pero conserva su asiento y la pareja negativa, con neto cero. Eso es lo
  // correcto y no un fantasma: lo que delata al fantasma es un pedido sin
  // cobrar con dinero NETO en el libro.
  ['caja: ningun pedido SIN cobrar deja dinero en el libro (el fantasma de septiembre)',
   `select count(*) from public.ordenes o
     where o.idempotency_key like 'sim-%' and coalesce(o.estatus_caja,'') <> 'confirmado'
       and coalesce((select sum(m.monto) from public.caja_movimientos m
                      where m.id_orden = o.id and m.tipo like 'venta_%'), 0) <> 0`],
  ['puntos: el saldo del ledger nunca es negativo',
   `select count(*) from (
      select l.id_cliente, sum(l.puntos) s from public.lealtad_movimientos l
       join public.clientes c on c.id = l.id_cliente
       where c.nombre like 'SIM %' group by 1) q where q.s < 0`],
  // OJO CON EL ALCANCE. La primera version miraba TODOS los lotes de staging y
  // canto 40 descuadrados... de los que la simulacion habia tocado CERO: era
  // basura de meses de pruebas. Un invariante que acusa de lo que ya estaba
  // roto enseña a ignorarlo. Solo se miran los lotes que ESTA corrida movio.
  ['lote: lo descontado por linea cuadra con el lote (solo los que tocó)',
   `select count(*) from public.lotes_produccion lp
     where lp.id_lote in (select distinct d.id_lote_descontado from public.ordenes_detalle d
                            join public.ordenes o on o.id = d.id_orden
                           where o.idempotency_key like 'sim-%' and d.id_lote_descontado is not null)
       and abs(coalesce(lp.kilos_vendidos,0) -
         coalesce((select sum(d.kg_descontado_lote) from public.ordenes_detalle d
                    where d.id_lote_descontado = lp.id_lote), 0)) > 0.001`],
  ['promociones: ningun tope se paso de la raya',
   `select count(*) from public.promociones pr
     cross join lateral public.promocion_consumo(pr.id) c
     where (pr.limite_total is not null and c.usos > pr.limite_total)
        or (pr.presupuesto  is not null and c.gastado > pr.presupuesto)`],
  ['consecutivos: ninguno repetido',
   `select count(*) from (select consecutivo from public.ordenes
      group by consecutivo having count(*) > 1) q`],

  // ── Las cuatro cosas que tienen que cuadrar en un pedido con las tres
  // piezas juntas. Se leen al FINAL y de la base, asi que se pueden volver a
  // correr mañana sobre los mismos pedidos sin repetir la simulacion.
  // Las dos mitades van en UN invariante a proposito. Separadas, la mitad
  // «el servidor dijo que no habia promocion» sale VACIA en cuanto staging
  // tiene cualquier otra promocion viva -y la tiene-, y un VACIO se cuenta
  // como fallo. Juntas, el universo son los cuatro pedidos de la fase.
  ['juntas · precio: la linea cobra lo que dijo promocion_mejor, y lleva esa promocion',
   `select count(*) from public.sim_esperado e
      join public.ordenes_detalle d on d.id_orden = e.id_orden
     where e.comprobar_promo and e.id_orden is not null
       and coalesce(d.puntos_canje,0) = 0 and coalesce(d.cantidad,0) > 0
       and ((e.promo_esperada is not null
             and (d.id_promocion is distinct from e.promo_esperada
               or round(d.subtotal / d.cantidad, 2) <> e.precio_esperado))
         or (e.promo_esperada is null and d.id_promocion is not null))`],
  ['juntas · tope: ningun pedido vivo lleva la promocion mas veces del limite por cliente',
   `select count(*) from public.promociones pr
     where pr.limite_por_cliente is not null
       and exists (select 1 from public.ordenes o
                    where o.id_cliente is not null
                      and public.promocion_usos_de(pr.id, o.id_cliente) > pr.limite_por_cliente)`],
  ['juntas · canje: un solo asiento, por los puntos que dijo el servidor',
   `select count(*) from public.sim_esperado e
     where e.pts_canje_esperados is not null and e.id_orden is not null
       and ((select count(*) from public.lealtad_movimientos l
              where l.id_orden = e.id_orden and l.tipo = 'canje') <> 1
         or (select coalesce(-sum(l.puntos),0) from public.lealtad_movimientos l
              where l.id_orden = e.id_orden and l.tipo = 'canje') <> e.pts_canje_esperados
         or (select coalesce(sum(d.puntos_canje),0) from public.ordenes_detalle d
              where d.id_orden = e.id_orden) <> e.pts_canje_esperados
         or (select coalesce(o.puntos_canjeados,0) from public.ordenes o
              where o.id = e.id_orden) <> e.pts_canje_esperados)`],
  // ESTE INVARIANTE PEDIA ALGO FALSO en su primera version: que
  // `ordenes.descuento` incluyera `descuento_puntos`. No lo incluye, y hace
  // bien: la linea de canje vale CERO en el subtotal (crear_pedido:218), asi
  // que no hay nada que descontar. En el pedido medido, subtotal 12,
  // descuento 0 y descuento_puntos 39. El codigo estaba bien y el invariante
  // mal, como los dos casos falsos de cambios/2026-11-24-promocion-topes.md.
  // Lo que SI prueba que el canje no genera puntos es que sus lineas sumen 0
  // al subtotal, y eso se mira sin repetir ninguna formula.
  ['juntas · puntos: la generacion se calculo sobre el neto, y el canje suma cero',
   `select count(*) from public.sim_esperado e
      join public.ordenes o on o.id = e.id_orden
     where e.base_puntos_esperada is not null and o.estatus_pedido <> 'Cancelado'
       and ((select count(*) from public.lealtad_movimientos l
              where l.id_orden = o.id and l.tipo = 'generacion') <> 1
         or (select max(l.monto_origen) from public.lealtad_movimientos l
              where l.id_orden = o.id and l.tipo = 'generacion') <> e.base_puntos_esperada
         or (select max(l.puntos) from public.lealtad_movimientos l
              where l.id_orden = o.id and l.tipo = 'generacion') <= 0
         or coalesce(o.descuento_puntos,0) <= 0
         or coalesce((select sum(d.subtotal) from public.ordenes_detalle d
                       where d.id_orden = o.id and coalesce(d.puntos_canje,0) > 0), -1) <> 0
         or (select sum(d.subtotal) from public.ordenes_detalle d where d.id_orden = o.id)
            <> o.subtotal)`],
  ['juntas · caja: el asiento de venta vale el total del pedido, ni mas ni menos',
   `select count(*) from public.sim_esperado e
     where e.caja_esperada is not null and e.id_orden is not null
       and (select coalesce(sum(m.monto),0) from public.caja_movimientos m
             where m.id_orden = e.id_orden and m.tipo like 'venta_%')
           <> case when (select o.estatus_pedido from public.ordenes o where o.id = e.id_orden)
                        = 'Cancelado' then 0 else e.caja_esperada end`],
  ['juntas · reto: el bono vale lo que dice el reto, y solo si el avance llega a la meta',
   `select count(*) from public.retos r
     cross join (select (select valor::bigint from public.sim_contexto where clave='cliente_a') cli) q
     where r.nombre like 'SIM %' and q.cli is not null
       and (select coalesce(sum(l.puntos),0) from public.lealtad_movimientos l
             where l.id_cliente = q.cli and l.tipo = 'reto' and l.id_premio = r.id)
           <> case when public.avance_reto(r.id, q.cli) >= r.meta then r.bono else 0 end`],
];
// Cada invariante dice ademas SOBRE CUANTAS FILAS miro. Uno que pasa porque no
// habia nada que mirar no esta en verde: esta vacio, y decir «ok» ahi es la
// forma mas comoda de no enterarse de nada (regla 16: un 0 sin denominador no
// es un resultado).
// Cada invariante trae SU universo, no uno comun: el de caja mira los pedidos
// con la caja confirmada, que pueden ser cero aunque haya 18 pedidos. Con un
// universo compartido, ese invariante salia «ok» sin haber mirado nada.
const UNIVERSOS = [
  `select count(*) from public.ordenes where idempotency_key like 'sim-%' and estatus_caja = 'confirmado'`,
  `select count(*) from public.ordenes where idempotency_key like 'sim-%'`,
  `select count(*) from public.lealtad_movimientos l join public.clientes c on c.id = l.id_cliente where c.nombre like 'SIM %'`,
  `select count(distinct d.id_lote_descontado) from public.ordenes_detalle d join public.ordenes o on o.id = d.id_orden where o.idempotency_key like 'sim-%' and d.id_lote_descontado is not null`,
  `select count(*) from public.promociones where limite_total is not null or presupuesto is not null or limite_por_cliente is not null`,
  `select count(*) from public.ordenes where idempotency_key like 'sim-%'`,
  // Los siete de «juntas». Cada uno cuenta las filas de sim_esperado que
  // tienen algo que comprobar: si la fase §2b no llego a crear el pedido, el
  // invariante sale VACIO y no finge que paso.
  `select count(*) from public.sim_esperado where comprobar_promo and id_orden is not null`,
  `select count(*) from public.promociones where limite_por_cliente is not null`,
  `select count(*) from public.sim_esperado where pts_canje_esperados is not null and id_orden is not null`,
  `select count(*) from public.sim_esperado where base_puntos_esperada is not null and id_orden is not null`,
  `select count(*) from public.sim_esperado where caja_esperada is not null and id_orden is not null`,
  `select count(*) from public.retos where nombre like 'SIM %'`,
];
if (INVARIANTES.length !== UNIVERSOS.length) {
  // Un invariante sin universo se compara contra `undefined` y revienta el SQL;
  // uno con el universo de su vecino miente. Se dice aqui, no alla.
  console.error(`\n  ${INVARIANTES.length} invariantes y ${UNIVERSOS.length} universos: no cuadran.\n`);
  process.exit(2);
}
let vacios = 0;
console.log('');
const filas = sql(INVARIANTES.map(([n, q], i) =>
  `select ${i} as i, $t$${n}$t$ as v, (${q})::text as n, (${UNIVERSOS[i]})::text as u`).join(' union all ') + ' order by i');
for (const f of filas) {
  const ok = f.n === '0';
  const vacio = f.u === '0';
  if (!ok) fallos++;
  if (vacio) vacios++;
  console.log('  ' + (!ok ? 'FALLA ' : vacio ? 'VACIO ' : 'ok    ') + ' ' + f.v +
              (ok ? '' : `  → ${f.n} caso(s)`) + (vacio ? '  (no había nada que mirar)' : ''));
}
// ROTO y VACIO no son lo mismo, y juntarlos en un numero le quita el filo a los
// dos. Un invariante VACIO no acusa a la app: dice que en staging no habia nada
// que mirar. El del lote, por ejemplo, porque el catalogo de staging llama a sus
// bolsas «Bolsa 100g» y kg_de_linea solo entiende 100g/250g/500g/1kg, asi que
// ninguna linea descuenta kilos. En produccion, con las presentaciones buenas,
// 143 de 183 lineas SI descuentan: es un desvio de los DATOS de staging, no un
// fallo de la app (medido el 29 nov 2026). Con el viejo `fallos++` la corrida
// terminaba en rojo para siempre por eso, y un rojo permanente es un rojo que se
// ignora -lo dice este mismo archivo mas arriba-. Asi que el codigo de salida
// distingue: 1 hay algo ROTO, 3 solo hay VACIOS, 0 todo mirado y cuadrado.

// ── 4. Lo que quedó, para poder mirarlo ─────────────────────────────────────
const foto = sql(`
  select 'pedidos de la simulacion' as v, count(*)::text as n from public.ordenes where idempotency_key like 'sim-%'
  union all select 'entregados', count(*)::text from public.ordenes where idempotency_key like 'sim-%' and estatus_pedido='Entregado'
  union all select 'vendido (neto)', coalesce(sum(o.subtotal - coalesce(o.descuento,0)),0)::text from public.ordenes o where o.idempotency_key like 'sim-%' and o.estatus_pedido <> 'Cancelado'
  union all select 'asientos de caja', count(*)::text from public.caja_movimientos m join public.ordenes o on o.id=m.id_orden where o.idempotency_key like 'sim-%'
  union all select 'puntos generados', coalesce(sum(l.puntos),0)::text from public.lealtad_movimientos l join public.clientes c on c.id=l.id_cliente where c.nombre like 'SIM %'`);
console.log('');
for (const f of foto) console.log('  ' + String(f.v).padEnd(28) + f.n);

// ── 5. Los cuatro pedidos con nombre y apellido ─────────────────────────────
// Un resumen en la terminal no es ver las compras. Estos cuatro son filas de
// verdad en staging: se abren en Pedidos y se miran el precio, los puntos y
// la caja, que es la unica forma de comprobar con un metodo distinto del que
// hizo el cambio (regla 58).
const juntasFoto = sql(`
  select e.caso as v,
         coalesce(e.consecutivo, '(sin pedido)') || '  ' ||
         coalesce(o.estatus_pedido, '-') || ' / ' || coalesce(o.estatus_pago, '-') ||
         '  total $' || coalesce(o.total, 0)::text ||
         '  promo ' || coalesce(e.promo_esperada::text, '(ninguna)') ||
         coalesce('  canje ' || e.pts_canje_esperados::text || ' pts', '') ||
         coalesce('  puntos +' || (select max(l.puntos)::text from public.lealtad_movimientos l
                                    where l.id_orden = e.id_orden and l.tipo = 'generacion'), '') ||
         coalesce('  caja $' || (select sum(m.monto)::text from public.caja_movimientos m
                                   where m.id_orden = e.id_orden and m.tipo like 'venta_%'), '') as n
    from public.sim_esperado e left join public.ordenes o on o.id = e.id_orden
   order by e.caso`);
console.log('\n  LOS CUATRO PEDIDOS, para abrirlos en staging:');
for (const f of juntasFoto) console.log('  ' + String(f.v).padEnd(10) + f.n);
console.log(`  cliente «SIM combi A» (${ctx.cliente_a}), tel 5599999001 · ` +
            `${ctx.vueltas_para_ganar} pedidos antes para juntar ${ctx.saldo_tras_ganar} puntos`);

console.log('\n  ' + (fallos
    ? `${fallos} COMPROBACION(ES) O INVARIANTE(S) ROTO(S)`
    : vacios ? 'Lo mirado cuadra.' : 'Las cuentas cuadran.') +
  (vacios ? `  ·  ${vacios} VACIO(S): en staging no habia nada que mirar ahi` : '') +
  '\n  Para borrarlo: node tools/simular-temporada.mjs --limpiar\n');
process.exit(fallos ? 1 : vacios ? 3 : 0);
