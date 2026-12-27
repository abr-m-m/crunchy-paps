// api/_calculo.js — que tanto se disparo un video contra lo normal de su cuenta.
// Aparte de api/ig-radar.js porque tambien lo usa el agente de WhatsApp, que no debe cargar con lo demas.
// ── Los umbrales ────────────────────────────────────────────────────────────
// Un reel destaca si tiene 3 veces la mediana de SU PROPIA cuenta.
const UMBRAL_RAZON = 3;
// Y se sospecha pagado si ademas su interaccion cae por debajo del 35 % de lo normal de esa cuenta.
//
// Nacieron a ojo en 2.5 y 0.5. Se ajustaron el 26 dic 2026 con 1,366 videos de 45 cuentas reales: a 3 veces
// quedan 183 en 150 dias. La sospecha sigue siendo sospecha: Meta no dice que se pago.
const UMBRAL_TASA = 0.35;

// ── El calculo ──────────────────────────────────────────────────────────────
function mediana(nums) {
  if (!Array.isArray(nums) || nums.length === 0) return 0;
  const v = nums.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// Mediana y no media, a proposito: a la media la arrastra hacia arriba el propio
// pico que queremos detectar, y entonces el hallazgo se ve mas chico de lo que
// es. Con los 8 reels de @crunchy.papsmx, el del anaquel sale en 3.200x contra
// la mediana (479) y en 2.557x contra la media (599.5), raspando el umbral.
// Es D5 del diseno, y la prueba lo cubre con esos numeros.
function analizarCuenta(medios, umbrales) {
  const U = Object.assign({ razon: UMBRAL_RAZON, tasa: UMBRAL_TASA }, umbrales || {});
  const lista = Array.isArray(medios) ? medios : [];

  const medianaVistas = mediana(lista.map((m) => Number(m && m.vistas) || 0));

  const medianaTasa = mediana(
    lista
      .filter((m) => (Number(m && m.vistas) || 0) > 0 && m.meGusta != null)
      .map((m) => (Number(m.meGusta) || 0) / (Number(m.vistas) || 1))
  );

  const salida = lista.map((m) => {
    const v = Number(m && m.vistas) || 0;
    const g = Number(m && m.meGusta) || 0;
    const razon = medianaVistas > 0 ? v / medianaVistas : 0;
    const tasa  = v > 0 ? g / v : 0;
    const destaca = razon >= U.razon;
    // Sin pico no hay sospecha: una cuenta con poca interaccion en TODO no es
    // una cuenta que compra vistas, es una cuenta con poca interaccion.
    // «Me gusta» escondidos = no se sabe, y con eso no se acusa a nadie.
    const sospechaPago = destaca && m.meGusta != null && medianaTasa > 0 && tasa < U.tasa * medianaTasa;
    return Object.assign({}, m, { vistas: v, meGusta: m && m.meGusta != null ? g : null, razon, tasa, destaca, sospechaPago });
  });

  return { medianaVistas, medianaTasa, medios: salida };
}

module.exports = { mediana, analizarCuenta, UMBRAL_RAZON, UMBRAL_TASA };
