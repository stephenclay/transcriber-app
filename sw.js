// Offline support: serves the app and its models from the phone once downloaded.
// It also adds the two headers that let the transcription use several processor cores
// (GitHub Pages can't send them itself).
const SHELL = 'shell-v3';     // bump when app code changes
const MODELS = 'models-v1';   // bump only when model files change (they are large)
const SHELL_FILES = [
  './', 'index.html', 'app.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/store.js', 'js/roll.js', 'js/synth.js', 'js/midi.js', 'js/bpnotes.js', 'js/bp.js',
  'js/transkun.js', 'js/fft.js', 'js/tk-worker.js', 'js/models.js', 'js/recorder.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== SHELL && k !== MODELS) await caches.delete(k);
    await self.clients.claim();
  })());
});

function isolate(resp) {
  if (!resp || resp.status === 0 || resp.type === 'opaque') return resp;
  const h = new Headers(resp.headers);
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isModel = url.pathname.includes('/models/') || url.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cacheName = isModel ? MODELS : SHELL;
    const cache = await caches.open(cacheName);
    const key = e.request.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.href.split('#')[0];
    let hit = await cache.match(key, { ignoreSearch: true });
    if (!hit && e.request.mode === 'navigate') hit = await cache.match('./');
    if (hit) {
      if (!isModel) cache.add(key).catch(() => {}); // refresh app code in the background when online
      return isolate(hit);
    }
    try {
      const resp = await fetch(e.request.mode === 'navigate' ? key : e.request);
      if (resp.ok) await cache.put(key, resp.clone());
      return isolate(resp);
    } catch (err) {
      return new Response('Offline and not downloaded yet', { status: 503 });
    }
  })());
});
