/*
 * La red del aparato — 28 nov 2026
 *
 * POR QUE EXISTE. Medido el 28 nov 2026 en todo `src/`: CERO menciones de
 * `navigator.onLine`, de `online` y de `offline`. La app no sabe que se le fue
 * la red; simplemente falla. En una ruta de CDMX la senal se cae en sotanos,
 * mercados y bodegas, asi que eso no es un caso raro: es el martes.
 *
 * Y POR QUE EN UN SOLO ARCHIVO: misma regla que `guardado.js` y por la misma
 * razon. En nativo el estado de la red se pregunta de otra forma; si lo
 * pregunta una sola linea de codigo, migrar es cambiar esa linea.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * LO QUE HAY QUE SABER ANTES DE CREERLE A `navigator.onLine`
 *
 * No es simetrico, y esta es la razon de que este archivo tenga logica en vez
 * de devolver la propiedad del navegador:
 *
 *   - `onLine === false` es DE FIAR: el sistema dice que no hay interfaz.
 *   - `onLine === true` NO es de fiar: significa «hay una tarjeta conectada a
 *     algo», no «se llega a Supabase». Un wifi de bodega sin salida, un portal
 *     cautivo o dos barras de 3G que no cursan datos dan `true`.
 *
 * Asi que la verdad la da el ultimo intento REAL contra el servidor. Este
 * archivo junta las dos cosas: `onLine` para enterarse rapido, y el resultado
 * de las llamadas de verdad para no mentir.
 *
 * Y LA OTRA MITAD, que es la que se olvida: hay que distinguir «fallo la red»
 * de «el servidor dijo no». Son lo contrario. Un fallo de red se REINTENTA; un
 * rechazo del servidor NO se reintenta nunca —reintentarlo es pedirle mil veces
 * lo mismo a quien ya contesto— y tiene que llegar a la pantalla (regla 11: si
 * el servidor rechaza, la app tiene que enterarse). `esFalloDeRed` es el UNICO
 * sitio donde se decide eso, para que la cola y las pantallas no tengan cada
 * una su propia idea.
 */
(function () {
  'use strict';

  var caido = false;        // lo dice un intento real que fallo por red
  var oyentes = [];
  var avisado = null;       // lo ultimo que se dijo a los oyentes

  function hay() {
    if (navigator.onLine === false) return false;   // esto si es de fiar
    return !caido;
  }

  /* Avisa solo cuando el estado DE VERDAD cambia, y el estado sale de DOS
   * fuentes: `navigator.onLine` y el ultimo intento real. Mirar solo una de las
   * dos es el fallo que cazo la prueba 12 el 28 nov 2026: la app abierta ya sin
   * senal tiene `caido = false` —nadie ha intentado nada todavia— asi que el
   * evento `online` no veia ningun cambio que anunciar y la cola no se vaciaba
   * nunca. Y abrir la app en un sotano no es el caso raro: es el caso. */
  function avisar() {
    var v = hay();
    if (v === avisado) return;
    avisado = v;
    oyentes.forEach(function (cb) { try { cb(v); } catch (e) {} });
  }

  /* `fetch` rechaza con un TypeError cuando no hubo respuesta: DNS, sin ruta,
   * conexion cortada a medias, CORS que no llego a negociarse. Si el servidor
   * contesto cualquier cosa —incluido un 500— `fetch` RESUELVE, y entonces no
   * es la red: es el servidor, y eso no se reintenta a ciegas.
   *
   * Un 502/503/504 de un intermediario es el caso incomodo: hubo respuesta,
   * pero no la dio Supabase. Cuenta como red, porque reintentarlo es lo
   * correcto y no duplica nada (el pedido viaja con `idempotencyKey`). */
  function esFalloDeRed(e) {
    if (!e) return false;
    if (navigator.onLine === false) return true;
    if (typeof e === 'object' && typeof e.status === 'number') {
      return e.status === 502 || e.status === 503 || e.status === 504 || e.status === 0;
    }
    if (e instanceof TypeError) return true;
    var m = String(e && e.message || e).toLowerCase();
    return m.indexOf('failed to fetch') !== -1
        || m.indexOf('networkerror') !== -1
        || m.indexOf('network request failed') !== -1
        || m.indexOf('load failed') !== -1          // Safari dice esto
        || m.indexOf('timeout') !== -1
        || m.indexOf('conexion') !== -1;
  }

  /* Lo llama quien hace una llamada de verdad. No hay sonda propia a proposito:
   * una sonda cada N segundos gasta bateria y datos para contestar algo que las
   * llamadas que ya se hacen contestan gratis. Y una sonda que va a otro sitio
   * que el que importa puede decir «hay red» cuando a Supabase no se llega. */
  function anotarExito() {
    caido = false;
    avisar();
  }

  function anotarFallo(e) {
    if (!esFalloDeRed(e)) return false;   // fue el servidor: no es asunto de aqui
    caido = true;
    avisar();
    return true;
  }

  function alCambiar(cb) {
    if (typeof cb === 'function') oyentes.push(cb);
  }

  /* El evento `online` del navegador es una PISTA, no una promesa: dice que hay
   * interfaz otra vez, no que se llegue al servidor. Asi que levantar la
   * bandera aqui es a proposito OPTIMISTA —despierta a quien quiera reintentar—
   * y si el reintento vuelve a fallar, `anotarFallo` la baja de nuevo. Es mejor
   * intentar y fallar que quedarse esperando: lo que no se puede hacer es
   * decirle al vendedor que ya se mando cuando no se mando. */
  window.addEventListener('online', function () { caido = false; avisar(); });
  window.addEventListener('offline', function () { avisar(); });

  // El estado de partida, para que el primer cambio de verdad sea un cambio.
  avisado = hay();

  window.cpRed = {
    hay: hay,
    esFalloDeRed: esFalloDeRed,
    anotarExito: anotarExito,
    anotarFallo: anotarFallo,
    alCambiar: alCambiar
  };
})();
