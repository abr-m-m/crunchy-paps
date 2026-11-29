#!/usr/bin/env node
// tools/probar-xss.mjs — que nadie vuelva a pegar texto de fuera dentro de HTML.
//
//   node tools/probar-xss.mjs
//
// POR QUE EXISTE. El 29 nov 2026 se demostró —no se dedujo— que el panel tenía
// un agujero de los de verdad: `pintarDetallePedido` metía el nombre del
// cliente en `innerHTML` sin escaparlo, y ese nombre lo escribe CUALQUIERA que
// haga un pedido en la web. Con un nombre como `Ana<img src=x onerror=…>`, al
// abrir el pedido en el panel el código se ejecutaba, y en pantalla solo se
// leía «Ana»: el ataque era invisible. El premio era `cp_session`, o sea el
// token del panel y la identidad de cliente de 60 días.
//
// QUÉ VIGILA ESTA PRUEBA, Y POR QUÉ NO ES UNA PRUEBA DE LA FUNCIÓN. Escapar
// bien ya lo sabe hacer `escaparHTML`; el riesgo real no es que esa función
// falle, es que MAÑANA ALGUIEN AÑADA EL SITIO 38 sin escapar. Así que esto no
// prueba el escapador: recorre el código y falla si encuentra texto que viene
// de fuera pegado dentro de HTML sin pasar por él.
//
// Es, a propósito, una prueba sobre la FORMA del código. La regla 53 avisa de
// que eso suele ser una mala prueba — y aquí es justo lo contrario, porque la
// propiedad que importa ES del código: «no existe ninguna interpolación sin
// escapar». Lo que sí se probó por el camino de verdad, a mano y en staging,
// fue el agujero y su arreglo; eso está en `cambios/2026-11-29-xss.md`.
//
// SE HA VISTO EN ROJO: contra el código del 28 nov encontraba 37 sitios.
import { readFileSync } from 'node:fs';

// Campos que escribe alguien de fuera, o que llegan de la base como texto.
const CAMPOS = [
  'nombre_cliente', 'nombreCliente', 'direccion', 'colonia', 'municipio',
  'codigo_postal', 'codigoPostal', 'nombre_negocio', 'nombreNegocio',
  'notas', 'nota', 'contacto_nombre', 'nombre_contacto', 'referencias', 'telefono',
];
const ESCAPADORES = ['escHTML(', 'escaparHTML(', 'rutaEsc(', 'epEsc(', 'encodeURIComponent('];

// Lo que NO es HTML y por eso no se escapa. Cada excepción lleva su motivo:
// escapar aquí no protegería de nada y sí rompería lo que el usuario recibe.
const PERDONADAS = [
  { archivo: 'src/app.js', lineas: [/\*Tel:\*/, /\*Colonia:\*/, /\*Notas:\*/],
    motivo: 'arma el mensaje de WhatsApp: es texto plano, no HTML' },
  { archivo: 'src/panel.js', lineas: [/wa\.me\/52\$\{String\(c\.telefono/],
    motivo: 'va a un href de wa.me y ya pasa por replace(/\\D/g,"") — solo quedan dígitos' },
];

function perdonada(archivo, linea) {
  for (const p of PERDONADAS) {
    if (p.archivo !== archivo) continue;
    if (p.lineas.some((re) => re.test(linea))) return p.motivo;
  }
  return null;
}

let hallazgos = [];
let perdonadas = 0;
for (const archivo of ['src/app.js', 'src/panel.js']) {
  const lineas = readFileSync(archivo, 'utf8').split('\n');
  lineas.forEach((l, i) => {
    for (const m of l.matchAll(/\$\{([^}]{0,160})\}/g)) {
      const dentro = m[1];
      if (!CAMPOS.some((c) => dentro.includes(c))) continue;
      if (ESCAPADORES.some((e) => dentro.includes(e))) continue;
      // Un ternario que solo elige entre dos literales no pinta el campo.
      if (/^\s*[\w.]+\s*\?\s*'[^']*'\s*:\s*'[^']*'\s*$/.test(dentro)) continue;
      const motivo = perdonada(archivo, l);
      if (motivo) { perdonadas++; continue; }
      hallazgos.push({ archivo, linea: i + 1, texto: dentro.trim().slice(0, 70) });
    }
  });
}

console.log('\n  Interpolaciones de texto de fuera dentro de HTML, sin escapar:');
if (hallazgos.length === 0) {
  console.log('    ninguna.');
} else {
  for (const h of hallazgos) console.log(`    ${h.archivo}:${h.linea}  \${${h.texto}}`);
}
console.log(`\n  (${perdonadas} perdonadas por no ser HTML, con su motivo escrito en este archivo)`);
console.log(`\n${hallazgos.length === 0 ? 'TODO BIEN' : 'HAY ' + hallazgos.length + ' SIN ESCAPAR'}\n`);
process.exit(hallazgos.length === 0 ? 0 : 1);
