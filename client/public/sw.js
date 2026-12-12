const CACHE_NAME = 'teledrive-shell-v2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event?.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'SW_PING' && event.ports?.[0]) {
    event.ports[0].postMessage({ type: 'SW_PONG', version: 2 });
  }
});

async function resolveTargetWindowClient(clientId) {
  if (clientId) {
    const direct = await self.clients.get(clientId).catch(() => null);
    if (direct) return direct;
  }
  const controlled = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
  if (controlled.length > 0) {
    return controlled.find((c) => c.focused || c.visibilityState === 'visible') || controlled[0];
  }
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.find((c) => c.focused || c.visibilityState === 'visible') || all[0] || null;
}

function handleDirectTelegramStream(event, url) {
  const isDownload = url.pathname.startsWith('/tg-download/');
  const prefix = isDownload ? '/tg-download/' : '/tg-stream/';
  const rest = url.pathname.slice(prefix.length);
  const fileId = decodeURIComponent(rest.split('/')[0] || '');
  if (!fileId) {
    return new Response('Missing file ID', { status: 400 });
  }

  const chunkMb = url.searchParams.get('chunkMb');
  const rangeHeader = event.request.headers.get('range') || '';

  return (async () => {
    const winClient = await resolveTargetWindowClient(event.clientId);
    if (!winClient) {
      return fetch(
        isDownload
          ? `/api/download/${encodeURIComponent(fileId)}${url.search}`
          : `/api/stream/${encodeURIComponent(fileId)}${url.search}`,
        {
          headers: rangeHeader ? { Range: rangeHeader } : undefined,
          credentials: 'include',
        }
      );
    }

    const channel = new MessageChannel();
    const port1 = channel.port1;

    return new Promise((resolveResponse) => {
      let headersResolved = false;
      let streamController = null;
      let closed = false;

      const timeout = setTimeout(() => {
        if (!headersResolved) {
          headersResolved = true;
          port1.onmessage = null;
          try {
            port1.postMessage({ type: 'cancel' });
          } catch {}
          resolveResponse(new Response('Telegram direct stream timed out', { status: 504 }));
        }
      }, 45000);

      port1.onmessage = (ev) => {
        const msg = ev?.data;
        if (!msg) return;

        if (!headersResolved) {
          if (msg.type === 'fallback' && msg.url) {
            headersResolved = true;
            clearTimeout(timeout);
            port1.onmessage = null;
            resolveResponse(
              fetch(msg.url, {
                headers: rangeHeader ? { Range: rangeHeader } : undefined,
                credentials: 'include',
              })
            );
            return;
          }

          if (msg.type === 'error') {
            headersResolved = true;
            clearTimeout(timeout);
            port1.onmessage = null;
            resolveResponse(
              new Response(msg.message || 'Streaming error', {
                status: Number(msg.status) || 502,
                headers: msg.headers || { 'Content-Type': 'text/plain; charset=utf-8' },
              })
            );
            return;
          }

          if (msg.type === 'headers') {
            headersResolved = true;
            clearTimeout(timeout);
            const stream = new ReadableStream({
              start(controller) {
                streamController = controller;
              },
              cancel() {
                closed = true;
                port1.onmessage = null;
                try {
                  port1.postMessage({ type: 'cancel' });
                } catch {}
              },
            });

            resolveResponse(
              new Response(stream, {
                status: Number(msg.status) || 200,
                headers: msg.headers || {},
              })
            );
            return;
          }
        }

        if (msg.type === 'chunk' && streamController && !closed) {
          try {
            streamController.enqueue(new Uint8Array(msg.buffer));
          } catch {
            closed = true;
          }
        } else if (msg.type === 'end') {
          if (streamController && !closed) {
            closed = true;
            try {
              streamController.close();
            } catch {}
          }
          port1.onmessage = null;
        } else if (msg.type === 'error') {
          if (streamController && !closed) {
            closed = true;
            try {
              streamController.error(new Error(msg.message || 'Stream aborted'));
            } catch {}
          }
          port1.onmessage = null;
        }
      };

      winClient.postMessage(
        {
          type: 'TG_STREAM_REQUEST',
          fileId,
          download: isDownload,
          rangeHeader,
          chunkMb,
        },
        [channel.port2]
      );
    });
  })();
}

// Intercept /tg-stream/* and /tg-download/* for direct Browser <-> Telegram MTProto streaming;
// never intercept /api/ requests so metadata APIs and local demo streams pass through cleanly.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && event.request.method === 'GET') {
    if (url.pathname.startsWith('/tg-stream/') || url.pathname.startsWith('/tg-download/')) {
      event.respondWith(handleDirectTelegramStream(event, url));
      return;
    }
  }
  if (url.pathname.startsWith('/api/') || event.request.method !== 'GET') {
    return;
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/drive');
    })
  );
});
