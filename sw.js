/* Test Maker service worker.
   Deliberately conservative so the app behaves exactly as it does without it:
   - It ONLY touches same-origin GET requests (your own files on GitHub Pages).
   - Firebase, Google sign-in, Google Drive, pdf.js (cdnjs) and analytics are cross-origin,
     so they are never intercepted and go straight to the network as before.
   - The page itself opens from the saved copy at once (no waiting for the network) and a newer copy is
     fetched in the background; when it differs, the page is told ('tm-update') and shows a "reload" message.
     The first ever open, or an empty cache, still goes to the network.
   Bump CACHE only if you change the precache list. */
const CACHE = 'testmaker-shell-v16';
const SHELL = ['./', './index.html', './manifest.webmanifest',
               './icon.png', './mapping.html', './mapping-data.js', './mapping-shapes.js', './pyq-data.js'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('testmaker-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // never touch third-party traffic

  if (req.mode === 'navigate') {                            // the app page: saved copy first, refreshed in the background
    e.respondWith(
      caches.match('./index.html').then(hit => {
        const net = fetch(req.url, { cache: 'no-cache' }).then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            const changed = !!hit && (hit.headers.get('etag') !== res.headers.get('etag') || hit.headers.get('last-modified') !== res.headers.get('last-modified'));
            caches.open(CACHE).then(c => c.put('./index.html', copy)).then(() => {
              if (changed) self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ type: 'tm-update' })));
            }).catch(() => {});
          }
          return res;
        });
        if (hit) { e.waitUntil(net.catch(() => {})); return hit; }   // open now, update behind the scenes
        return net.catch(() => caches.match('./'));                  // nothing saved yet: the network, as before
      })
    );
    return;
  }

  e.respondWith(                                            // own static files: cache, refresh in background
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
