const SHELL = 'app-v35';
const SHARED = 'compartido';
const FILES = ['/', '/app.js', '/motion.js', '/style.css', '/manifest.webmanifest', '/icon-192.png', '/inter.woff2'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (![SHELL, SHARED].includes(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  if (event.request.method === 'POST' && url.pathname === '/compartir') {
    event.respondWith(receiveShare(event.request));
  } else if (event.request.method === 'GET' && FILES.includes(url.pathname)) {
    // Primero la red, aunque un nginx intermedio haya dicho al móvil que guarde los archivos durante horas; sin conexión, la copia guardada.
    event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => caches.match(url.pathname)));
  }
});

// Guarda lo compartido en el móvil para que no se pierda si falla la red o hay que iniciar sesión.
async function receiveShare(request) {
  try {
    const form = await request.formData();
    await caches.delete(SHARED);
    const cache = await caches.open(SHARED);
    const files = form.getAll('images').filter((f) => f instanceof File && f.size).slice(0, 5);
    for (const [i, file] of files.entries()) await cache.put(`/compartido/${i}`, new Response(file));
    const field = (name) => String(form.get(name) ?? '');
    await cache.put(
      '/compartido/datos',
      Response.json({ title: field('title'), text: field('text'), url: field('url'), images: files.length }),
    );
    return Response.redirect('/', 303);
  } catch {
    return Response.redirect('/?error=compartir', 303);
  }
}
