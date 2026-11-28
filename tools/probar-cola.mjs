/*
 * Prueba del modo sin senal — 28 nov 2026
 *
 *   node tools/probar-cola.mjs
 *
 * QUE PRUEBA Y POR QUE ASI. Los tres archivos de `public/` —`guardado.js`,
 * `red.js` y `cola.js`— son logica pura mas un almacen. No hacen `fetch`, no
 * tocan el DOM y no saben que existe Supabase: eso fue a proposito, para que la
 * cola viva en el dato y pueda viajar a una app nativa. El efecto lateral es que
 * se pueden correr en Node con un `localStorage` y un `window` de mentira, y
 * probar lo que de verdad decide si un pedido se pierde:
 *
 *   - que lo caducado no se lea,
 *   - que borrar la libreta NO borre `cp_session` (ahi vive el carrito y la
 *     identidad de cliente, que cuesta un SMS rehacer),
 *   - que un fallo de RED pare la cola y la deje intacta,
 *   - que un rechazo del SERVIDOR no se reintente y SE VEA,
 *   - y que nada se mande dos veces.
 *
 * LO QUE ESTA PRUEBA NO PRUEBA, dicho para que nadie se confie: no prueba el
 * enganche con `crear_pedido` ni con `registrar_visita`. Eso es el tramo
 * cliente -> servidor y se prueba contra staging por el camino del navegador,
 * como se hizo con el aparato el 27 nov.
 *
 * SE HA VISTO FALLAR. Antes de darla por buena se rompieron a mano tres cosas
 * —`olvidarTodo` borrando todo el localStorage, la cola siguiendo despues de un
 * fallo de red, y un rechazo del servidor borrandose en silencio— y la prueba
 * las caza (ver la evidencia en `cambios/2026-11-28-modo-sin-senal.md`). Una
 * prueba que no se ha visto fallar no prueba nada (regla 54).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');

let fallos = 0, pasos = 0;
function ok(cond, texto) {
  pasos++;
  if (cond) { console.log(`   ok   ${texto}`); return true; }
  fallos++; console.log(`   FALLO ${texto}`);
  return false;
}
function igual(a, b, texto) { return ok(a === b, `${texto} (esperado ${JSON.stringify(b)}, fue ${JSON.stringify(a)})`); }

// ── Un aparato de mentira ────────────────────────────────────────────────────
// `localStorage` real: un mapa con el mismo contrato, incluido que guarda
// cadenas. `lleno` simula la navegacion privada, donde setItem LANZA.
function aparato({ lleno = false, onLine = true } = {}) {
  const almacen = new Map();
  const localStorage = {
    getItem: (k) => (almacen.has(k) ? almacen.get(k) : null),
    setItem: (k, v) => { if (lleno) throw new Error('QuotaExceededError'); almacen.set(k, String(v)); },
    removeItem: (k) => { almacen.delete(k); },
    get length() { return almacen.size; },
  };
  const oyentes = {};
  const window = {
    localStorage,
    navigator: { onLine },
    addEventListener: (ev, cb) => { (oyentes[ev] = oyentes[ev] || []).push(cb); },
    TypeError,
  };
  window.window = window;
  const ctx = vm.createContext(window);
  for (const f of ['public/guardado.js', 'public/red.js', 'public/cola.js']) {
    vm.runInContext(readFileSync(join(RAIZ, f), 'utf8'), ctx, { filename: f });
  }
  return {
    g: window.cpGuardado, red: window.cpRed, cola: window.cpCola,
    almacen, window,
    disparar: (ev) => (oyentes[ev] || []).forEach((cb) => cb()),
    setOnLine: (v) => { window.navigator.onLine = v; },
  };
}

console.log('\n=== 1. El almacen guarda, caduca al LEER y no miente ===');
{
  const a = aparato();
  a.g.poner('x', { hola: 1 });
  igual(JSON.stringify(a.g.sacar('x')), JSON.stringify({ hola: 1 }), 'lo guardado se lee igual');
  igual(a.g.sacar('noexiste'), null, 'lo que no existe da null');

  // Caducado: el plazo ya paso. Se comprueba AL LEER, no con temporizador,
  // porque un telefono apagado ocho horas no corrio ningun temporizador.
  a.g.poner('viejo', 'dato', { hasta: Date.now() - 1 });
  igual(a.g.sacar('viejo'), null, 'lo caducado NO se lee');
  igual(a.almacen.has('cp_g:viejo'), false, 'y al leerlo se BORRA, no se queda ocupando');

  a.g.poner('vivo', 'dato', { duracionMs: 60000 });
  igual(a.g.sacar('vivo'), 'dato', 'lo que aun no caduca si se lee');

  igual(a.g.disponible(), true, 'el almacen se declara disponible cuando lo esta');
}

console.log('\n=== 2. Navegacion privada: se niega, no finge ===');
{
  const a = aparato({ lleno: true });
  igual(a.g.disponible(), false, 'un almacen que no deja escribir se declara NO disponible');
  igual(a.g.poner('x', 1), false, 'poner devuelve false en vez de fingir que guardo');
  igual(a.cola.encolar('pedido', { a: 1 }, 'k1'), null, 'y la cola se niega a encolar: no promete lo que no puede');
}

console.log('\n=== 3. Borrar la libreta NO borra cp_session ===');
{
  const a = aparato();
  // cp_session la escribe la app, no este archivo. Ahi viven el carrito y la
  // identidad de cliente, que dura 60 dias porque rehacerla cuesta un SMS.
  a.window.localStorage.setItem('cp_session', JSON.stringify({ carrito: { x: 2 }, expira: 1 }));
  a.window.localStorage.setItem('cp_aparato', 'abc12345');
  a.g.poner('libreta', { paradas: [1, 2, 3] });
  a.g.poner('cola', [{ id: 'c1' }]);

  a.g.olvidarTodo();
  ok(a.almacen.has('cp_session'), 'cp_session SIGUE AHI despues de olvidarTodo');
  ok(a.almacen.has('cp_aparato'), 'cp_aparato sigue ahi: el aparato no cambia porque caduque una sesion');
  igual(a.g.sacar('libreta'), null, 'la libreta si se fue');
  igual(a.g.sacar('cola'), null, 'y la cola tambien, cuando no se la exime');
}

console.log('\n=== 4. olvidarTodo puede eximir la cola ===');
{
  const a = aparato();
  a.g.poner('libreta', { paradas: [1] });
  a.cola.encolar('pedido', { total: 100 }, 'k-exime');
  a.g.olvidarTodo(['cola']);
  igual(a.g.sacar('libreta'), null, 'la libreta se fue al caer el privilegio');
  igual(a.cola.cuantos(), 1, 'el pedido sin mandar SOBREVIVE: tirarlo seria perder una venta');
}

console.log('\n=== 5. La cola exige llave de idempotencia y no duplica ===');
{
  const a = aparato();
  igual(a.cola.encolar('pedido', { total: 1 }, null), null, 'sin llave NO se encola: seria preparar un duplicado');
  const id1 = a.cola.encolar('pedido', { total: 1 }, 'misma-llave');
  const id2 = a.cola.encolar('pedido', { total: 1 }, 'misma-llave');
  ok(id1 !== null, 'con llave si se encola');
  igual(id2, id1, 'encolar dos veces la misma llave devuelve el MISMO elemento');
  igual(a.cola.cuantos(), 1, 'y la cola tiene uno, no dos');
}

console.log('\n=== 6. esFalloDeRed distingue la red del servidor ===');
{
  const a = aparato();
  ok(a.red.esFalloDeRed(new TypeError('Failed to fetch')), 'un TypeError de fetch es la RED');
  ok(a.red.esFalloDeRed({ status: 503 }), 'un 503 de un intermediario cuenta como red: reintentarlo es correcto');
  ok(a.red.esFalloDeRed(new Error('Load failed')), 'el «Load failed» de Safari es la red');
  ok(!a.red.esFalloDeRed(new Error('precio_cambiado')), 'precio_cambiado NO es la red: lo dijo el servidor');
  ok(!a.red.esFalloDeRed(new Error('Sesión inválida o expirada')), 'una sesion caducada NO es la red');
  a.setOnLine(false);
  ok(a.red.esFalloDeRed(new Error('precio_cambiado')), 'sin interfaz, cualquier fallo es de red (onLine=false SI es de fiar)');
}

console.log('\n=== 7. Se vacia EN ORDEN y se borra lo que entro ===');
{
  const a = aparato();
  const mandados = [];
  a.cola.registrar('pedido', async (p) => { mandados.push(p.n); });
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  a.cola.encolar('pedido', { n: 2 }, 'k2');
  a.cola.encolar('pedido', { n: 3 }, 'k3');
  const r = await a.cola.vaciar();
  igual(mandados.join(','), '1,2,3', 'se mandan en el orden en que ocurrieron, no al azar');
  igual(r.enviados, 3, 'los tres entraron');
  igual(a.cola.cuantos(), 0, 'y la cola queda vacia');
}

console.log('\n=== 8. Un fallo de RED para la cola y no pierde nada ===');
{
  const a = aparato();
  const intentos = [];
  a.cola.registrar('pedido', async (p) => {
    intentos.push(p.n);
    if (p.n === 2) throw new TypeError('Failed to fetch');
  });
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  a.cola.encolar('pedido', { n: 2 }, 'k2');
  a.cola.encolar('pedido', { n: 3 }, 'k3');
  const r = await a.cola.vaciar();
  igual(intentos.join(','), '1,2', 'se PARA en el primer fallo de red: insistir con la red caida gasta bateria');
  ok(r.parado, 'y lo dice');
  igual(a.cola.cuantos(), 2, 'los dos que no entraron SIGUEN en la cola');
  igual(a.red.hay(), false, 'la red queda marcada como caida');

  // Vuelve la red: se vacia desde donde se quedo, sin repetir el 1.
  intentos.length = 0;
  a.cola.registrar('pedido', async (p) => { intentos.push(p.n); });
  await a.cola.vaciar();
  igual(intentos.join(','), '2,3', 'al volver la red sigue por el 2: el 1 NO se manda otra vez');
  igual(a.cola.cuantos(), 0, 'y acaba vacia');
  igual(a.red.hay(), true, 'un envio bueno levanta la bandera de la red');
}

console.log('\n=== 9. Un rechazo del SERVIDOR no se reintenta y SE VE ===');
{
  const a = aparato();
  let veces = 0;
  a.cola.registrar('pedido', async (p) => {
    veces++;
    if (p.n === 1) throw new Error('precio_cambiado');
  });
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  a.cola.encolar('pedido', { n: 2 }, 'k2');
  const r = await a.cola.vaciar();
  igual(r.rechazados, 1, 'el rechazado se cuenta como rechazado, no como fallo de red');
  igual(r.enviados, 1, 'y el siguiente SI se manda: un rechazo no para la cola');
  igual(a.cola.rechazados().length, 1, 'el rechazado SIGUE en la lista para que la pantalla lo grite (regla 11)');
  // Sin el `|| {}` una lista vacia hace que la prueba REVIENTE en vez de
  // informar, y una prueba que se cae a mitad deja de comprobar lo que venia
  // despues: parece que paso (regla 54, el primo del `every` sobre un vacio).
  igual((a.cola.rechazados()[0] || {}).error, 'precio_cambiado', 'con el motivo que dio el servidor, no uno inventado');
  igual(a.cola.cuantos(), 0, 'no cuenta como pendiente: no se va a reintentar solo');

  const antes = veces;
  await a.cola.vaciar();
  igual(veces, antes, 'una segunda vaciada NO lo vuelve a intentar');

  a.cola.reintentar(a.cola.rechazados()[0].id);
  igual(a.cola.cuantos(), 1, 'reintentar a mano lo devuelve a pendiente');
}

console.log('\n=== 10. Nada se tira por viejo; se senala ===');
{
  const a = aparato();
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  // Envejecer el elemento a mano, 30 h atras.
  const l = a.g.sacar('cola');
  l[0].creadoEn = Date.now() - 30 * 60 * 60 * 1000;
  a.g.poner('cola', l);
  igual(a.cola.viejos().length, 1, 'un pedido de hace 30 h sale como VIEJO');
  igual(a.cola.cuantos(), 1, 'pero sigue pendiente: borrarlo es decision de una persona');
}

console.log('\n=== 11. Dos vaciadas a la vez no mandan lo mismo dos veces ===');
{
  const a = aparato();
  let veces = 0;
  let suelta;
  const espera = new Promise((res) => { suelta = res; });
  a.cola.registrar('pedido', async () => { veces++; await espera; });
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  const p1 = a.cola.vaciar();
  const r2 = await a.cola.vaciar();         // entra mientras la primera espera
  ok(r2.yaCorriendo, 'la segunda vaciada se retira en vez de solaparse');
  suelta();
  await p1;
  igual(veces, 1, 'el pedido se mando UNA vez');
}

console.log('\n=== 12. El evento `online` del navegador despierta la cola ===');
{
  const a = aparato({ onLine: false });
  const mandados = [];
  a.cola.registrar('pedido', async (p) => { mandados.push(p.n); });
  a.cola.encolar('pedido', { n: 1 }, 'k1');
  igual(a.red.hay(), false, 'arranca sin red');
  a.setOnLine(true);
  a.disparar('online');
  await new Promise((r) => setImmediate(r));
  igual(mandados.join(','), '1', 'al volver la red la cola se vacia sola, sin que nadie pulse nada');
}

console.log(`\n${fallos === 0 ? 'TODO BIEN' : 'HAY FALLOS'}: ${pasos - fallos} de ${pasos} comprobaciones.\n`);
process.exit(fallos === 0 ? 0 : 1);
