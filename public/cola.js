/*
 * La cola de la ruta — 28 nov 2026
 *
 * LA DECISION QUE LA ORIGINA, de Abraham, el 28 nov 2026: la cola va EN EL
 * DATO, no en el service worker. Razon: quiere dejar marcado el camino hacia
 * una app nativa (Play Store / App Store) para que migrar no empiece de cero.
 * Un service worker no existe en nativo y se tiraria entero; una lista de cosas
 * por mandar que se vacia cuando vuelve la red es la MISMA en web y en nativo.
 * Mismo esfuerzo, uno sobrevive y el otro no.
 *
 * Por eso este archivo no sabe nada de `fetch`, de Supabase ni de pantallas:
 * recibe una funcion que manda y se encarga del resto. Lo unico del navegador
 * que toca lo toca a traves de `cpGuardado`. Portarlo a nativo es cambiar ese
 * archivo, no este.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * LO QUE HACE QUE ESTO SEA SEGURO Y NO UN DUPLICADOR DE PEDIDOS
 *
 * `crear_pedido` acepta `idempotencyKey` desde el principio —`ordenes` tiene un
 * UNIQUE en esa columna—, asi que mandar dos veces el mismo pedido devuelve el
 * que ya existe en vez de crear otro. ESA es la pieza que hace seguro guardar y
 * reintentar, y ya estaba hecha: sin ella, una cola seria una maquina de
 * duplicar ventas. Quien encole algo nuevo tiene que traer su propia llave; si
 * no la trae, no se encola.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * LAS TRES REGLAS DE COMO SE VACIA, Y POR QUE CADA UNA
 *
 * 1. EN ORDEN, Y SE PARA EN EL PRIMER FALLO DE RED. El dia del vendedor es una
 *    secuencia: visito, levanto pedido, visito. Mandarlo desordenado deja un
 *    historial que no paso asi. Y si la red se cayo, los nueve siguientes van a
 *    fallar igual: insistir solo gasta bateria.
 *
 * 2. UN RECHAZO DEL SERVIDOR NO SE REINTENTA. Es lo contrario de un fallo de
 *    red. Si el servidor contesto «precio_cambiado» o «Sesion invalida», pedirlo
 *    otra vez da lo mismo mil veces. Se marca RECHAZADO, se queda en la lista y
 *    sale en la pantalla, porque un pedido que no entro tiene que verse
 *    (regla 11). Lo que NO se hace es borrarlo en silencio: eso es perder una
 *    venta sin que nadie se entere.
 *
 * 3. NADA SE TIRA POR VIEJO. Si un pedido lleva dos dias sin poder salir, el
 *    problema es que nadie lo mira, no que sobre. Caduca la LIBRETA —los
 *    nombres y los puntos de los clientes, que son lo que se lleva un telefono
 *    robado—, no el trabajo del vendedor. `viejos()` los senala para que la
 *    pantalla los grite; borrarlos es decision de una persona.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * UNA SOLA VACIADA A LA VEZ. Dos vaciadas en paralelo mandarian el mismo
 * elemento dos veces. No duplicaria el pedido —`idempotencyKey` lo impide— pero
 * si gastaria dos llamadas y dejaria dos asientos de error distintos. El cierre
 * `vaciando` es el que lo evita, y vale porque el JavaScript del navegador es de
 * un solo hilo: entre leer la bandera y ponerla no se cuela nadie.
 */
(function () {
  'use strict';

  var NOMBRE = 'cola';
  var TOPE = 200;           // cortafuegos: una cola que crece sin freno llena el almacen
  var VIEJO_MS = 24 * 60 * 60 * 1000;

  var enviadores = {};      // tipo -> funcion que manda
  var oyentes = [];
  var vaciando = false;

  function G() { return window.cpGuardado; }
  function R() { return window.cpRed; }

  function leer() {
    var g = G();
    if (!g) return [];
    var v = g.sacar(NOMBRE);
    return Array.isArray(v) ? v : [];
  }

  // Sin caducidad a proposito: ver la regla 3 de la cabecera.
  function escribir(lista) {
    var g = G();
    if (!g) return false;
    return g.poner(NOMBRE, lista);
  }

  function avisar() {
    var n = cuantos();
    oyentes.forEach(function (cb) { try { cb(n); } catch (e) {} });
  }

  /* `llave` es obligatoria y es la de idempotencia del servidor. Si quien llama
   * no la trae, encolar seria preparar un duplicado para cuando vuelva la red,
   * asi que se niega en vez de aceptar a medias. */
  function encolar(tipo, payload, llave) {
    if (!tipo || !payload) return null;
    if (!llave) return null;
    if (!G() || !G().disponible()) return null;
    var l = leer();
    // Ya encolado: encolar dos veces lo mismo es el mismo pedido, no dos.
    for (var i = 0; i < l.length; i++) if (l[i].llave === llave) return l[i].id;
    if (l.length >= TOPE) return null;
    var it = {
      id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      tipo: String(tipo),
      llave: String(llave),
      payload: payload,
      creadoEn: Date.now(),
      intentos: 0,
      estado: 'pendiente',
      error: ''
    };
    l.push(it);
    if (!escribir(l)) return null;
    avisar();
    return it.id;
  }

  function pendientes(tipo) {
    return leer().filter(function (x) {
      return x.estado === 'pendiente' && (!tipo || x.tipo === tipo);
    });
  }

  function rechazados() {
    return leer().filter(function (x) { return x.estado === 'rechazado'; });
  }

  function viejos() {
    var corte = Date.now() - VIEJO_MS;
    return leer().filter(function (x) { return x.creadoEn < corte; });
  }

  function cuantos() { return pendientes().length; }
  function todos() { return leer(); }

  function quitarId(id) {
    var l = leer().filter(function (x) { return x.id !== id; });
    escribir(l);
    avisar();
  }

  function marcar(id, estado, error) {
    var l = leer();
    for (var i = 0; i < l.length; i++) {
      if (l[i].id === id) {
        l[i].estado = estado;
        l[i].error = String(error || '').slice(0, 300);
        l[i].intentos = (l[i].intentos || 0) + 1;
      }
    }
    escribir(l);
    avisar();
  }

  /* `enviar(payload)` devuelve una promesa. Resolver = entro, se borra de la
   * cola. Lanzar = no entro, y `cpRed.esFalloDeRed` decide si se reintenta o si
   * se marca rechazado. Quien registra NO decide eso: si cada enganche tuviera
   * su propia idea de que es un fallo de red, uno de ellos se equivocaria y
   * seria el que muerde (regla 59). */
  function registrar(tipo, enviar) {
    if (tipo && typeof enviar === 'function') enviadores[String(tipo)] = enviar;
  }

  async function vaciar() {
    if (vaciando) return { ok: true, yaCorriendo: true };
    var l = pendientes();
    if (!l.length) return { ok: true, enviados: 0, parado: false };
    vaciando = true;
    var enviados = 0, parado = false, rechazadosN = 0;
    try {
      for (var i = 0; i < l.length; i++) {
        var it = l[i];
        var enviar = enviadores[it.tipo];
        // Sin enviador registrado no se puede mandar ni se puede juzgar: se
        // queda. Pasa si la cola tiene algo de una pantalla que no esta
        // cargada (el panel se carga bajo demanda).
        if (!enviar) continue;
        try {
          await enviar(it.payload, it);
          quitarId(it.id);
          if (R()) R().anotarExito();
          enviados++;
        } catch (e) {
          if (R() && R().anotarFallo(e)) { parado = true; break; }  // regla 1
          marcar(it.id, 'rechazado', (e && e.message) || e);        // regla 2
          rechazadosN++;
        }
      }
    } finally {
      vaciando = false;
    }
    return { ok: true, enviados: enviados, rechazados: rechazadosN, parado: parado };
  }

  function alCambiar(cb) { if (typeof cb === 'function') oyentes.push(cb); }

  /* Reintentar a mano uno rechazado: lo devuelve a pendiente. Lo pide la
   * pantalla, no un temporizador — un rechazo del servidor no se arregla
   * esperando, se arregla cuando alguien cambia algo. */
  function reintentar(id) {
    var l = leer();
    for (var i = 0; i < l.length; i++) if (l[i].id === id) { l[i].estado = 'pendiente'; l[i].error = ''; }
    escribir(l);
    avisar();
  }

  function olvidar(id) { quitarId(id); }

  window.cpCola = {
    encolar: encolar,
    registrar: registrar,
    vaciar: vaciar,
    pendientes: pendientes,
    rechazados: rechazados,
    viejos: viejos,
    todos: todos,
    cuantos: cuantos,
    reintentar: reintentar,
    olvidar: olvidar,
    alCambiar: alCambiar,
    NOMBRE: NOMBRE
  };

  // Al volver la red, vaciar. Es el momento que justifica todo lo anterior.
  if (R()) R().alCambiar(function (hayRed) { if (hayRed) vaciar(); });
})();
