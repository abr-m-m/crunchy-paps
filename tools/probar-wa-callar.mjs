#!/usr/bin/env node
// tools/probar-wa-callar.mjs — el silencio tras pasar con una persona.
//
// Sin red y sin base: lo que se prueba aqui es la DECISION de callarse, que es
// pura. Que la fila se escriba de verdad se comprueba aparte, contra staging y
// con una lectura distinta de la que hizo el cambio (regla 58).
//
// Lo que vigila, y por que importa cada cosa:
//
//   - Que un valor ROTO en `callado_hasta` NO calle al agente. El silencio es
//     lo peligroso de esta entrega: un cliente callado no recibe nada y no sabe
//     si el numero existe. Si la columna trae basura, la direccion segura es
//     contestar, no enmudecer para siempre. Por eso el fallo es ABIERTO, y hay
//     una asercion por cada forma de basura que se nos ocurrio.
//
//   - Que `bloqueado` y `callado_hasta` sean INDEPENDIENTES. Son dos cosas:
//     el mudo manual permanente, y el silencio temporal del escalado. El dia
//     que alguien los junte «porque hacen lo mismo», esta prueba lo caza.
//
//   - Que el silencio por omision exista y este dentro del rango que valida
//     `wa_rangos()`. Un valor por defecto fuera de rango se guarda bien la
//     primera vez y revienta la primera vez que alguien toca el formulario.
//
// ── 13 dic 2026: el acuse ───────────────────────────────────────────────────
// Lo de arriba comprueba que el agente SE CALLA. Lo que faltaba es que el
// cliente se entere de que se callo. El 10 dic, Diego escribio dos veces
// despues del escalado y no recibio nada; desde su lado no se distingue de que
// le colgaron (cambios/2026-12-13-cuatro-huecos-del-agente.md).
//
// Y como una funcion pura que nadie llama no prueba nada (regla 8), ademas de
// la DECISION se comprueba el SITIO: que la puerta del silencio, en el handler,
// de verdad la llame. Esa parte se lee del fuente, y acepta una ruta por
// argumento para poder verla fallar contra el codigo viejo (regla 54):
//
//   git show HEAD:api/whatsapp.js > viejo.js
//   node tools/probar-wa-callar.mjs viejo.js     → las del acuse FALLAN
//
// Diseno: cambios/2026-11-18-wa-callar-al-escalar.md (D7, enmienda del 13 dic)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const require = createRequire(import.meta.url);
const {
  sigueCallado, hastaCuando, POR_DEFECTO, usarAjustesDePrueba, tocaAcusar,
} = require('../api/whatsapp.js');

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RUTA_FUENTE = process.argv[2] || path.join(AQUI, '..', 'api', 'whatsapp.js');
const FUENTE = readFileSync(RUTA_FUENTE, 'utf8');

let fallos = 0;
const ok = (c, m) => { console.log((c ? '  ok    ' : '  FALLA ') + m); if (!c) fallos++; };

// Un instante fijo, para que la prueba no dependa de cuando se corre.
const AHORA = new Date('2026-11-18T18:00:00.000Z');
const EN_UNA_HORA  = new Date('2026-11-18T19:00:00.000Z').toISOString();
const HACE_UNA_HORA = new Date('2026-11-18T17:00:00.000Z').toISOString();

console.log('\nsigueCallado — cuando SI se calla');
ok(sigueCallado(EN_UNA_HORA, AHORA) === true, 'una fecha futura calla al agente');
ok(sigueCallado(new Date('2026-11-21T18:00:00.000Z').toISOString(), AHORA) === true,
  'tres dias por delante tambien');

console.log('\nsigueCallado — cuando NO se calla');
ok(sigueCallado(null, AHORA) === false, 'null: la conversacion nunca se escalo');
ok(sigueCallado(undefined, AHORA) === false, 'undefined (la columna no vino en el select)');
ok(sigueCallado('', AHORA) === false, 'cadena vacia');
ok(sigueCallado(HACE_UNA_HORA, AHORA) === false, 'una fecha pasada: el silencio ya caduco');
ok(sigueCallado(AHORA.toISOString(), AHORA) === false,
  'justo el instante del limite NO calla: el silencio es hasta, no incluido');

console.log('\nsigueCallado — la basura falla ABIERTO (contesta), no cerrado');
// Si cualquiera de estas callara al agente, un dato corrupto dejaria a un
// cliente sin respuesta y sin forma de saber por que.
for (const basura of ['ayer', '2026-13-45', {}, [], 0, NaN, true, 'null']) {
  const r = sigueCallado(basura, AHORA);
  ok(r === false, `${JSON.stringify(basura)} no calla al agente (dio ${r})`);
}

console.log('\nhastaCuando — cuando termina el silencio');
{
  const h = hastaCuando(8, AHORA);
  ok(h === '2026-11-19T02:00:00.000Z', `8 horas desde las 18:00 dan las 02:00 (dio ${h})`);
  ok(sigueCallado(h, AHORA) === true, 'y lo que devuelve, efectivamente calla');
  ok(sigueCallado(h, new Date('2026-11-19T03:00:00.000Z')) === false,
    'y deja de callar cuando pasa la hora');
}
ok(hastaCuando(1, AHORA) === '2026-11-18T19:00:00.000Z', 'una hora');
ok(hastaCuando(72, AHORA) === '2026-11-21T18:00:00.000Z', 'setenta y dos horas');

console.log('\nhastaCuando — un ajuste roto no produce una fecha invalida');
// El ajuste viene de la base y lo edita una persona. Si llega basura, el
// silencio dura lo de siempre; lo que NO puede pasar es que salga
// "Invalid Date" y se escriba en la columna.
for (const malo of [null, undefined, 0, -5, 'ocho', NaN, {}]) {
  const h = hastaCuando(malo, AHORA);
  ok(h === '2026-11-19T02:00:00.000Z',
    `${JSON.stringify(malo)} cae al valor por omision, 8 h (dio ${h})`);
}

console.log('\nEl ajuste por omision');
ok(POR_DEFECTO.callar_horas === 8, `callar_horas por omision es 8 (es ${POR_DEFECTO.callar_horas})`);
// El rango vive en wa_rangos() y es 1..72. Un valor por omision fuera de ese
// rango se guarda bien hasta que alguien abre el formulario, y entonces falla.
ok(POR_DEFECTO.callar_horas >= 1 && POR_DEFECTO.callar_horas <= 72,
  'y cae dentro del rango que valida wa_rangos()');

console.log('\nEl ajuste se puede cambiar sin desplegar');
{
  const AJ = usarAjustesDePrueba({ callar_horas: 2 });
  ok(AJ.callar_horas === 2, 'un ajuste de la base pisa al del codigo');
  ok(hastaCuando(AJ.callar_horas, AHORA) === '2026-11-18T20:00:00.000Z',
    'y manda sobre la duracion del silencio');
  usarAjustesDePrueba({});
}

console.log('\nbloqueado y callado_hasta son DOS cosas');
// No hay funcion que las combine a proposito: el handler las mira por separado,
// una tras otra. Esta prueba fija esa separacion para que no se "simplifique".
ok(sigueCallado(null, AHORA) === false,
  'una conversacion bloqueada a mano NO necesita callado_hasta para callarse');
ok(sigueCallado(EN_UNA_HORA, AHORA) === true,
  'y una callada por escalado NO necesita estar bloqueada');

// ════════════════════════════════════════════════════════════════════════════
//  EL ACUSE — que el cliente se entere de que el agente se callo
// ════════════════════════════════════════════════════════════════════════════

console.log('\ntocaAcusar — solo durante el silencio');
ok(tocaAcusar(EN_UNA_HORA, 0, AHORA) === true,
  'en silencio y sin acuse previo: se acusa');
ok(tocaAcusar(HACE_UNA_HORA, 0, AHORA) === false,
  'silencio caducado: NO se acusa (el agente ya contesta normal)');
ok(tocaAcusar(null, 0, AHORA) === false,
  'conversacion que nunca se escalo: no hay nada que acusar');
for (const basura of ['ayer', '2026-13-45', {}, [], 0, NaN, true]) {
  ok(tocaAcusar(basura, 0, AHORA) === false,
    `${JSON.stringify(basura)} en callado_hasta no dispara un acuse`);
}

console.log('\ntocaAcusar — UNA vez por ventana, no una por mensaje');
// Diez mensajes molestos no merecen diez veces la misma frase: eso es peor que
// el silencio. La primera explica lo que pasa; las demas son un robot.
ok(tocaAcusar(EN_UNA_HORA, 1, AHORA) === false, 'con un acuse ya mandado, no se repite');
ok(tocaAcusar(EN_UNA_HORA, 2, AHORA) === false, 'ni con dos');
ok(tocaAcusar(EN_UNA_HORA, 9, AHORA) === false, 'ni con nueve');

console.log('\ntocaAcusar — si no se pudo CONTAR, se habla');
// `acusesDeEsteSilencio` devuelve null cuando la lectura falla. Null no es
// cero: cero afirma que no se ha acusado, null dice que no se sabe. Ante la
// duda el cliente recibe algo, misma direccion que sigueCallado.
ok(tocaAcusar(EN_UNA_HORA, null, AHORA) === true, 'null (no se pudo contar): se acusa');
ok(tocaAcusar(EN_UNA_HORA, undefined, AHORA) === true, 'undefined: se acusa');
ok(tocaAcusar(EN_UNA_HORA, NaN, AHORA) === true, 'NaN: se acusa');
ok(tocaAcusar(EN_UNA_HORA, 'dos', AHORA) === true, 'texto que no es numero: se acusa');
// El contraste que da sentido a lo de arriba: lo que frena es haber acusado
// YA, no un contador en cero. Si esta se pusiera en rojo, `null` y `0` se
// estarian tratando igual y el valor "no se sabe" habria dejado de existir.
ok(tocaAcusar(EN_UNA_HORA, 0, AHORA) === true,
  'cero NO frena: cero significa "seguro que no se ha acusado"');

console.log('\nLa frase que recibe el cliente');
{
  const m = POR_DEFECTO.mensaje_en_espera;
  ok(typeof m === 'string' && m.length > 20, 'existe y no esta vacia');
  ok(/equipo|persona|alguien/i.test(m), 'dice que hay alguien del otro lado');
  ok(/no te contesto|no te respondo|hasta entonces/i.test(m),
    'y dice que el agente NO va a contestar: es lo que faltaba');
  ok(!/\d{1,2}\s*h|hora|minuto|manana/i.test(m),
    'y no promete una hora (D1: no hay bandeja, no se promete lo que no se cumple)');
  // Regla de Abraham del 13 sep: los mensajes de WhatsApp van sin emoji.
  ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(m), 'sin emoji');
}

console.log('\nEl sitio: la puerta del silencio LLAMA al acuse');
// Una funcion pura que nadie invoca no cambia nada. Esto lee el fuente porque
// el handler no se puede llamar sin un webhook de Meta firmado.
{
  const puerta = FUENTE.indexOf('if (sigueCallado(calladoHasta))');
  ok(puerta > 0, 'la puerta del silencio sigue existiendo en el handler');
  const bloque = FUENTE.slice(puerta, puerta + 600);
  ok(/acusarSilencio\(\s*msg\.telefono\s*,\s*calladoHasta\s*\)/.test(bloque),
    'y llama a acusarSilencio con el telefono y el callado_hasta de ESA conversacion');
  // OJO con el >= 0: sin el, `indexOf` devuelve -1 cuando la llamada NO esta y
  // -1 < cualquier cosa, asi que la asercion pasaba en verde contra el codigo
  // que no acusaba. Cazado el 13 dic al correr esta prueba contra HEAD. Regla
  // 53: una asercion que comprueba la forma en vez de la propiedad que importa.
  const iAcuse = bloque.indexOf('acusarSilencio');
  const iReturn = bloque.indexOf('return res.status(200)');
  ok(iAcuse >= 0 && iReturn > iAcuse,
    'ANTES del return: despues no se ejecutaria');
}

console.log('\nEl sello que hace exacta la cuenta');
// Sin estampar el `callado_hasta` en la fila del acuse, cambiar callar_horas
// entre el escalado y ahora haria acusar de mas o de menos.
ok(/tipo:\s*'acuse',\s*hasta:\s*calladoHasta/.test(FUENTE),
  'la fila del acuse se marca con tipo acuse Y con el callado_hasta al que pertenece');
ok(/herramientas->>hasta=eq\./.test(FUENTE),
  'y la cuenta filtra por ese mismo sello, no por una ventana deducida');

console.log('\nEl mudo manual sigue mudo (D2)');
// `bloqueado` es el interruptor permanente, y se usa justo con quien no se
// quiere ningun intercambio. Acusarle deshace lo que existe para hacer.
{
  const b = FUENTE.indexOf('if (bloqueado)');
  ok(b > 0, 'la puerta de bloqueado sigue existiendo');
  const bloque = FUENTE.slice(b, b + 300);
  ok(!/acusarSilencio|enviarWA/.test(bloque),
    'y NO manda nada: bloqueado y callado siguen siendo dos cosas');
}

console.log('\nLa frase del escalado avisa del silencio');
// La garantia es el acuse del servidor; esto solo hace que el aviso llegue en
// el mismo mensaje y no en el siguiente. Una instruccion al modelo no es una
// garantia (regla 9), por eso son dos cosas y no una.
{
  const r = FUENTE.match(/return 'Avisado\.[\s\S]{0,400}?;/);
  ok(!!r, 'la herramienta de escalado sigue devolviendo su instruccion');
  const t = r ? r[0] : '';
  ok(/no le vas a contestar|ya no .{0,20}contestar/i.test(t),
    'y ahora le dice al modelo que avise de que el agente se calla');
  ok(/sin prometer hora/.test(t), 'sin dejar de prohibir que prometa una hora');
}

console.log(fallos ? `\n${fallos} FALLAS` : '\nTodo en verde');
process.exit(fallos ? 1 : 0);
