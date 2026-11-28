/*
 * El almacen del aparato — 28 nov 2026
 *
 * POR QUE ESTE ARCHIVO EXISTE. Abraham decidio el 28 nov 2026, al disenar el
 * modo sin senal, que la cola de la ruta va EN EL DATO y no en el service
 * worker, porque quiere dejar marcado el camino a una app nativa: un service
 * worker NO EXISTE en nativo y se tiraria entero, mientras que una cola que se
 * vacia cuando vuelve la red funciona igual en las dos. Mismo esfuerzo, uno
 * sobrevive y el otro no.
 *
 * De ahi sale la regla que este archivo estrena: CADA CAPACIDAD DEL APARATO SE
 * TOCA EN UN SOLO SITIO, nunca desde el codigo de la funcion. Ya lo hacen
 * `aparato.js` (el codigo del aparato) y `entrar.js` (la sesion de las
 * consolas). Medido el 28 nov 2026 en `src/`: 31 usos de `localStorage`, 33 de
 * `navigator.`, 7 de `serviceWorker` y 3 de `Notification`, todos sueltos. El
 * dia que la app sea nativa, cada uno de esos es una busqueda a mano; con un
 * envoltorio son un archivo. Este envuelve el ALMACEN, y solo lo usa lo que el
 * modo sin senal necesita: no se reescriben los 31 de golpe, se deja el patron.
 *
 * LO QUE ESTE ARCHIVO NO TOCA, Y ES SU PROPIEDAD MAS IMPORTANTE: `cp_session`.
 * Ahi viven el carrito, los puntos y la identidad de cliente, que dura 60 dias
 * porque rehacerla CUESTA un SMS de Twilio. `olvidarTodo()` borra solo lo que
 * este archivo escribio —lleva su propio indice de llaves— asi que cerrar la
 * sesion de vendedor no le tira el carrito a nadie. Es la misma leccion de
 * `entrar.js`: se funde, no se pisa.
 *
 * CADUCIDAD. Cada cosa guardada lleva su fecha de muerte y se comprueba AL
 * LEER, no con un temporizador: un telefono que estuvo apagado ocho horas no
 * corrio ningun temporizador, y lo que importa es que al abrirlo el dato viejo
 * no se use. Lo caducado se borra en el momento en que alguien lo pide.
 *
 * Y LO QUE ESTO NO ES: no es seguridad. Quien tenga el telefono en la mano
 * puede leer el `localStorage` entero, caducado o no. Lo unico que esto hace es
 * que la app no USE un dato viejo y que quede poco guardado. Contra un aparato
 * robado lo que sirve es guardar poco, que caduque pronto y Find My Device.
 */
(function () {
  'use strict';

  var PREFIJO = 'cp_g:';
  var INDICE = 'cp_g_indice';

  function leerIndice() {
    try {
      var v = JSON.parse(localStorage.getItem(INDICE) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }

  function escribirIndice(lista) {
    try { localStorage.setItem(INDICE, JSON.stringify(lista)); } catch (e) {}
  }

  function anotar(nombre) {
    var l = leerIndice();
    if (l.indexOf(nombre) === -1) { l.push(nombre); escribirIndice(l); }
  }

  function desanotar(nombre) {
    var l = leerIndice();
    var i = l.indexOf(nombre);
    if (i !== -1) { l.splice(i, 1); escribirIndice(l); }
  }

  /* `hasta` es un instante en milisegundos; `duracionMs`, un plazo desde ahora.
   * Sin ninguno de los dos no caduca nunca, y eso solo lo pide la cola: lo que
   * el vendedor hizo y no se ha podido mandar no se tira por viejo (seria
   * perder una venta), se avisa. */
  function poner(nombre, dato, opciones) {
    var o = opciones || {};
    var hasta = null;
    if (typeof o.hasta === 'number') hasta = o.hasta;
    else if (typeof o.duracionMs === 'number') hasta = Date.now() + o.duracionMs;
    try {
      localStorage.setItem(PREFIJO + nombre, JSON.stringify({
        v: 1, puesto: Date.now(), hasta: hasta, dato: dato
      }));
      anotar(nombre);
      return true;
    } catch (e) {
      // Navegacion privada, cuota llena o datos bloqueados. Guardar es un
      // extra: si no se puede, la app sigue funcionando CON red. Lo que no se
      // puede hacer es fingir que se guardo, porque entonces la pantalla diria
      // «guardado» de algo que no esta.
      return false;
    }
  }

  function sacar(nombre) {
    var raw;
    try { raw = localStorage.getItem(PREFIJO + nombre); } catch (e) { return null; }
    if (!raw) return null;
    var o;
    try { o = JSON.parse(raw); } catch (e) { quitar(nombre); return null; }
    if (!o || typeof o !== 'object') { quitar(nombre); return null; }
    if (typeof o.hasta === 'number' && Date.now() > o.hasta) { quitar(nombre); return null; }
    return o.dato === undefined ? null : o.dato;
  }

  /* Cuando se puso y cuando muere, sin el dato. Lo usa la pantalla para decir
   * «la ruta que ves es de hace 40 minutos», que es la diferencia entre un dato
   * viejo y una mentira. */
  function ficha(nombre) {
    var raw;
    try { raw = localStorage.getItem(PREFIJO + nombre); } catch (e) { return null; }
    if (!raw) return null;
    try {
      var o = JSON.parse(raw);
      if (!o) return null;
      return { puesto: o.puesto || null, hasta: (typeof o.hasta === 'number' ? o.hasta : null) };
    } catch (e) { return null; }
  }

  function quitar(nombre) {
    try { localStorage.removeItem(PREFIJO + nombre); } catch (e) {}
    desanotar(nombre);
  }

  /* Borra TODO lo que este archivo escribio y nada mas. `salvo` deja fuera lo
   * que debe sobrevivir —la cola, cuando se cae el privilegio de vendedor pero
   * queda trabajo sin mandar—. */
  function olvidarTodo(salvo) {
    var exentos = salvo || [];
    var quedan = [];
    leerIndice().forEach(function (n) {
      if (exentos.indexOf(n) !== -1) { quedan.push(n); return; }
      try { localStorage.removeItem(PREFIJO + n); } catch (e) {}
    });
    escribirIndice(quedan);
    return quedan;
  }

  /* Si el almacen no se puede escribir hay que DECIRLO en la pantalla, no
   * descubrirlo cuando el vendedor pierda un pedido. Se prueba escribiendo, no
   * preguntando: en navegacion privada `localStorage` existe y falla al
   * escribir. */
  function disponible() {
    try {
      localStorage.setItem(PREFIJO + '__prueba', '1');
      localStorage.removeItem(PREFIJO + '__prueba');
      return true;
    } catch (e) { return false; }
  }

  window.cpGuardado = {
    poner: poner,
    sacar: sacar,
    ficha: ficha,
    quitar: quitar,
    olvidarTodo: olvidarTodo,
    disponible: disponible,
    PREFIJO: PREFIJO
  };
})();
