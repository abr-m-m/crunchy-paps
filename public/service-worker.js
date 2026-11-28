// Crunchy Paps — Service Worker
//
// v3 (19 sep 2026): index.html se sirve DESDE CACHÉ y se revalida en segundo
// plano (stale-while-revalidate). Antes era network-first sin caché de HTML
// «para que siempre tomen la versión más reciente»; el precio era una pantalla
// en blanco con red lenta y ninguna app sin red (diagnóstico del 19 sep 2026,
// cambios/2026-09-19-rendimiento-diagnostico.md). Decisión de Abraham: la
// última que bajaste abre al instante; si al revalidar llegó una distinta, la
// página recibe {versionNueva:true} y enseña «Hay una versión nueva ·
// Actualizar». Nunca se recarga sola.
//
// Subir la versión obliga a los clientes instalados a tomar este worker y
// borra las cachés anteriores (activate).
// v4 (20 sep 2026): el build de Vite emite assets con hash en el nombre
// (`/assets/index-<hash>.js`, `index-<hash>.css`, `panel-<hash>.js`). Como el
// nombre cambia con el contenido, son inmutables: se sirven de caché y se
// guardan al PRIMER uso (no en `install`: pre-cargar `panel-*.js` costaría
// 340 kB a cada consumidor que nunca abre el panel). Al cambiar de versión, los
// que ya no nombra el index se podan.
const CACHE_NAME = 'crunchy-paps-v5';
const ASSETS_CACHE = [
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.json',
  // ── v5, 28 nov 2026: los tres archivos del modo sin señal ───────────────
  // ENCONTRADO AL CONSTRUIRLO, y es el fallo que lo habría dejado inservible.
  // Estos tres no son un `/assets/` con hash (no pasan por Vite: se sirven tal
  // cual desde `public/`), así que caían en la última rama del `fetch`:
  // «network-first y, si falla, mira la caché». Pero esa rama NUNCA GUARDA
  // nada, así que la caché siempre estaba vacía para ellos. Resultado: con red
  // cargaban bien y sin red no cargaban, y `window.cpCola` quedaba `undefined`
  // exactamente el día que hacía falta. Una cola para cuando no hay red cuyos
  // propios archivos necesitan red es un adorno.
  // Aquí arriba se precachean al instalar y se sirven caché primero, como los
  // iconos. El precio: una versión nueva de estos tres no entra hasta que suba
  // `CACHE_NAME`, que es justo lo que este comentario está haciendo.
  '/guardado.js',
  '/red.js',
  '/cola.js',
];
// Una sola copia de index.html para cualquier navegación a la raíz: `/?ir=armado`,
// `/?track=…` y los UTM comparten el mismo archivo. La página sigue viendo su URL.
const CLAVE_INDEX = '/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.all([
      cache.addAll(ASSETS_CACHE),
      // Precarga de index.html para que la SEGUNDA apertura ya salga de caché
      // (la primera la sirve el worker anterior o ninguno). Si falla, no
      // impide instalar: la navegación siguiente lo guardará.
      cache.add(CLAVE_INDEX).catch(() => {}),
    ]))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function esIndex(request, url) {
  return request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html');
}

function esHTMLValido(resp) {
  return !!resp && resp.ok && /text\/html/.test(resp.headers.get('content-type') || '');
}

// ¿Cambió index.html? Con ETag (Vercel lo manda) basta compararlos; sin ETag
// (el servidor local de staging) se compara el cuerpo.
async function esDistinta(guardada, nueva) {
  const e1 = guardada.headers.get('etag'), e2 = nueva.headers.get('etag');
  if (e1 && e2) return e1 !== e2;
  const [t1, t2] = await Promise.all([guardada.text(), nueva.text()]);
  return t1 !== t2;
}

// Cualquier cadena entrecomillada que termine en .js o .css. Vite nombra un
// asset de TRES formas y esta las coge todas:
//   "/assets/index-<hash>.js"   en el HTML (src/href, siempre entrecomillado)
//   "./panel-<hash>.js"         en el `import()` de dentro de un chunk
//   "assets/panel-<hash>.css"   en `__vite__mapDeps([...])`, sin barra ni punto
// (la tercera aparece cuando un chunk perezoso arrastra dependencias propias:
// hoy el panel no arrastra ninguna, pero la Fase 2 —«CSS aparte»— pasa por ahí).
const RE_CANDIDATO = /["'`]([^"'`\s]+\.(?:js|css))["'`]/g;
const RAIZ = self.location.origin + '/';

// `./x.js` y `../x.js` cuelgan del fichero que los nombra; `/assets/x.js` y el
// `assets/x.css` de __vite__mapDeps cuelgan de la raíz del sitio (la `base` de
// Vite). Resolver con URL evita inventar rutas concatenando cadenas.
function anotarVivos(vivos, texto, base) {
  RE_CANDIDATO.lastIndex = 0;
  let m;
  while ((m = RE_CANDIDATO.exec(texto)) !== null) {
    let p;
    try { p = new URL(m[1], /^\.{1,2}\//.test(m[1]) ? base : RAIZ).pathname; } catch (_e) { continue; }
    if (p.startsWith('/assets/')) vivos.add(p);
  }
}

// Poda de assets con hash.
// Corre AL SERVIR el index, no al detectar la versión nueva: en el instante de
// detectarla la página vieja sigue viva en memoria y un vendedor que aún no
// cargó el panel podría pedir su `panel-<viejo>.js` justo después de borrarlo.
// Al servir, el HTML que se entrega es el que define qué assets viven.
async function podarAssets(cache, html, baseHtml) {
  const vivos = new Set();
  anotarVivos(vivos, html, baseHtml || RAIZ);
  const enCache = (await cache.keys())
    .map((req) => [req, new URL(req.url).pathname])
    .filter(([, p]) => p.startsWith('/assets/'));
  if (!enCache.some(([, p]) => !vivos.has(p))) return;   // nada que podar: ni se lee el entry
  // El HTML solo nombra el entry; los trozos bajo demanda viven DENTRO de él, y
  // un trozo puede nombrar a otro. Se expande hasta que `vivos` deja de crecer,
  // abriendo SOLO el texto de los .js que ya están vivos y en caché (a un
  // consumidor no se le lee nunca el `panel-*.js` de 340 kB: no está en vivos).
  // Tras un despliegue no hay ningún entry vivo en caché: se poda todo lo viejo.
  const leidos = new Set();
  let crecio = true;
  while (crecio) {
    crecio = false;
    for (const [req, p] of enCache) {
      if (leidos.has(p) || !vivos.has(p) || !p.endsWith('.js')) continue;
      leidos.add(p);
      const r = await cache.match(req);
      if (!r) continue;
      const antes = vivos.size;
      anotarVivos(vivos, await r.text(), req.url);
      if (vivos.size > antes) crecio = true;
    }
  }
  for (const [req, p] of enCache) if (!vivos.has(p)) await cache.delete(req);
}

function avisarVersionNueva() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lista) => {
    lista.forEach((c) => { try { c.postMessage({ versionNueva: true }); } catch (_e) {} });
  });
}

async function servirIndex(event) {
  const cache = await caches.open(CACHE_NAME);
  const guardada = await cache.match(CLAVE_INDEX);
  // Copia para comparar después: el cuerpo de `guardada` se lo lleva la página.
  const guardadaCopia = guardada ? guardada.clone() : null;

  const traer = fetch(event.request).then(async (resp) => {
    if (!esHTMLValido(resp)) return resp;   // un 404/500 nunca pisa la copia buena
    const paraCache = resp.clone();
    const paraComparar = resp.clone();
    await cache.put(CLAVE_INDEX, paraCache);
    if (guardadaCopia && await esDistinta(guardadaCopia, paraComparar)) await avisarVersionNueva();
    return resp;
  });

  if (guardada) {
    // Abre al instante con la copia; la revalidación sigue aunque la página ya pintó.
    const paraPodar = guardada.clone();
    event.waitUntil(traer.catch(() => {}));
    event.waitUntil(paraPodar.text().then((html) => podarAssets(cache, html, event.request.url)).catch(() => {}));
    return guardada;
  }
  // Sin copia: red, como siempre (si falla, falla a la vista, igual que antes).
  return traer.then((resp) => {
    if (esHTMLValido(resp)) {
      const paraPodar = resp.clone();
      event.waitUntil(paraPodar.text().then((html) => podarAssets(cache, html, event.request.url)).catch(() => {}));
    }
    return resp;
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Solo manejar GET
  if (event.request.method !== 'GET') return;

  // index.html: caché primero, revalidación en segundo plano.
  if (esIndex(event.request, url)) {
    event.respondWith(servirIndex(event));
    return;
  }

  // Assets con hash (Vite): inmutables → caché primero, se guardan al primer uso.
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.open(CACHE_NAME).then((cache) => cache.match(event.request).then((r) => r || fetch(event.request).then((resp) => {
      if (resp && resp.ok) event.waitUntil(cache.put(event.request, resp.clone()).catch(() => {}));
      return resp;
    }))));
    return;
  }

  // Para íconos y manifest: cache-first (cambian poco)
  if (ASSETS_CACHE.some(a => url.pathname.endsWith(a))) {
    event.respondWith(
      caches.match(event.request).then(r => r || fetch(event.request))
    );
    return;
  }

  // Para todo lo demás (/api/*, /planeador, /retos…): network-first, como antes.
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});

// ── Push «Pedido nuevo» (cola de pedidos, entrega 4) ──────────────────────
// El servidor manda {titulo, cuerpo, tag, url}. Si el cuerpo no es JSON,
// se enseña como texto. Al tocar la notificación se abre (o enfoca) la app
// en Armado.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_e) { d = { cuerpo: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.titulo || 'Crunchy Paps', {
    body: d.cuerpo || '',
    tag: d.tag || 'pedido',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: d.url || '/?ir=armado' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/?ir=armado';
  // Si la app ya está abierta se enfoca y se le AVISA por mensaje a dónde ir:
  // `navigate` solo funciona en ventanas que este worker controla, y tras un
  // despliegue la ventana abierta puede seguir siendo del worker anterior
  // (15 sep 2026: la notificación enfocaba la app y no llegaba a Armado).
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lista) => {
    const c = lista.find((w) => 'focus' in w);
    if (c) {
      return c.focus().then((w) => { try { (w || c).postMessage({ ir: 'armado' }); } catch (_e) {} return w; });
    }
    return self.clients.openWindow(url);
  }));
});
