/* public/sw.js — Unified Taildrive Range Streaming Proxy + COOP/COEP Fallback */

const BASE_PATH = new URL('./', self.location.href).pathname;
const STREAM_PREFIX = `${BASE_PATH}__taildrive`;
const PWA_CACHE = 'tailbox-pwa-v2';
const ASSETS_CACHE = 'tailbox-assets-v4';
const PWA_ASSETS = [
  `${BASE_PATH}manifest.webmanifest?v=2`,
  `${BASE_PATH}icons/tailbox.svg?v=2`,
  `${BASE_PATH}icons/icon-192.png?v=2`,
  `${BASE_PATH}icons/icon-512.png?v=2`,
  `${BASE_PATH}icons/icon-maskable-512.png?v=2`,
  `${BASE_PATH}icons/apple-touch-icon.png?v=2`,
];
let sessionToken = '';
let activeClientId = '';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(PWA_CACHE)
      .then((cache) => cache.addAll(PWA_ASSETS).catch(() => undefined))
      .finally(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                (k !== PWA_CACHE && k.startsWith('tailbox-pwa-')) ||
                (k !== ASSETS_CACHE && k.startsWith('tailbox-assets-')),
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .finally(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'REGISTER_CLIENT') {
    sessionToken = msg.sessionToken || '';
    if (event.source && event.source.id) {
      activeClientId = event.source.id;
    }
    event.ports?.[0]?.postMessage({ ok: true, clientId: activeClientId });
  }
});

function addIsolationHeaders(response) {
  if (!response || response.status === 0 || response.type === 'opaque') {
    return response;
  }
  const hasCoop = response.headers.get('Cross-Origin-Opener-Policy');
  const hasCoep = response.headers.get('Cross-Origin-Embedder-Policy');
  if (hasCoop && hasCoep) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleTaildriveStream(event) {
  const req = event.request;
  const url = new URL(req.url);

  if (sessionToken) {
    const token = url.searchParams.get('t') || req.headers.get('x-session-token') || '';
    if (token !== sessionToken) {
      return new Response('Invalid Taildrive session token', { status: 403 });
    }
  }

  let client = activeClientId ? await self.clients.get(activeClientId) : null;
  if (!client) {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
    client = all[0] || null;
  }
  if (!client) {
    return new Response('No active Taildrive browser tab connected', { status: 503 });
  }

  const taildrivePath = url.pathname.slice(STREAM_PREFIX.length) || '/';
  const isDownload = url.searchParams.get('download') === '1';
  const reqHeaders = {};
  for (const name of ['range', 'if-none-match', 'if-modified-since']) {
    const val = req.headers.get(name);
    if (val) reqHeaders[name] = val;
  }

  const channel = new MessageChannel();
  const port = channel.port1;

  return new Promise((resolve) => {
    let streamController = null;
    let settled = false;

    const finishResponse = (res) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };

    const bodyStream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
      cancel() {
        try {
          port.postMessage({ type: 'CANCEL' });
          port.close();
        } catch {
          // ignore
        }
      },
    });

    port.onmessage = (ev) => {
      const m = ev.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'HEAD') {
        const headers = new Headers();
        if (m.headers && typeof m.headers === 'object') {
          for (const [k, v] of Object.entries(m.headers)) {
            if (typeof v === 'string') {
              headers.set(k, v);
            }
          }
        }
        headers.set('Cross-Origin-Resource-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        headers.set('Accept-Ranges', headers.get('Accept-Ranges') || 'bytes');
        if (isDownload) {
          const segs = taildrivePath.split('/').filter(Boolean);
          const rawName = decodeURIComponent(segs[segs.length - 1] || 'download');
          const safeName = rawName.replace(/["\\\r\n]/g, '_');
          headers.set('Content-Disposition', `attachment; filename="${safeName}"`);
        }
        const noBody = req.method === 'HEAD' || m.status === 204 || m.status === 304;
        finishResponse(
          new Response(noBody ? null : bodyStream, {
            status: m.status || 200,
            statusText: m.statusText || '',
            headers,
          }),
        );
        if (noBody) {
          try {
            port.close();
          } catch {
            // ignore
          }
        }
      } else if (m.type === 'CHUNK') {
        if (streamController && m.chunk) {
          try {
            streamController.enqueue(new Uint8Array(m.chunk));
          } catch {
            port.postMessage({ type: 'CANCEL' });
          }
        }
      } else if (m.type === 'END') {
        try {
          streamController?.close();
        } catch {
          // already closed
        }
        try {
          port.close();
        } catch {
          // ignore
        }
      } else if (m.type === 'ERROR') {
        if (!settled) {
          finishResponse(new Response(m.message || 'Taildrive stream error', { status: m.status || 502 }));
        } else {
          try {
            streamController?.error(new Error(m.message || 'Taildrive stream error'));
          } catch {
            // ignore
          }
        }
        try {
          port.close();
        } catch {
          // ignore
        }
      }
    };

    client.postMessage(
      {
        type: 'SW_STREAM_OPEN',
        method: req.method,
        path: taildrivePath,
        headers: reqHeaders,
      },
      [channel.port2],
    );
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname.startsWith(STREAM_PREFIX + '/')) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      event.respondWith(handleTaildriveStream(event));
      return;
    }
  }

  // Cache-first for content-hashed Vite assets (FFmpeg/unkernel Wasm, JS, CSS) and static rootfs image.
  // Bypass cache for Range requests so 206 partial-content reads on .erofs images never get a cached 200.
  if (
    url.pathname.startsWith(`${BASE_PATH}assets/`) ||
    (url.pathname.startsWith(`${BASE_PATH}images/`) && url.pathname.endsWith('.erofs'))
  ) {
    if (req.headers.has('range')) {
      event.respondWith(fetch(req).then(addIsolationHeaders));
      return;
    }
    event.respondWith(
      caches.open(ASSETS_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return addIsolationHeaders(hit);
        const res = await fetch(req);
        if (res.ok && res.status === 200) {
          const isolated = addIsolationHeaders(res);
          void cache.put(req, isolated.clone()).catch(() => undefined);
          return isolated;
        }
        return addIsolationHeaders(res);
      }),
    );
    return;
  }

  // Network-first cache for PWA manifest & icons so installability works smoothly on iOS/Android
  if (
    url.pathname === `${BASE_PATH}manifest.webmanifest` ||
    url.pathname.startsWith(`${BASE_PATH}icons/`)
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(PWA_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(async () => (await caches.match(req)) || new Response('Offline', { status: 503 })),
    );
    return;
  }

  // Automatic COOP/COEP fallback strictly for navigation requests on static hosts without _headers
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).then(addIsolationHeaders));
  }
});
