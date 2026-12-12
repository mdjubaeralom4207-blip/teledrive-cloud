import { streamTelegramToPort } from './browserStream';

let swReady = false;
let bridgeInitialized = false;

async function pingServiceWorker(reg) {
  const sw = reg?.active || navigator.serviceWorker?.controller;
  if (!sw) return false;
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 1500);
    ch.port1.onmessage = (ev) => {
      clearTimeout(timer);
      resolve(Boolean(ev?.data?.type === 'SW_PONG' && ev.data.version >= 2));
    };
    try {
      sw.postMessage({ type: 'SW_PING' }, [ch.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

export function initSwStreamBridge() {
  if (bridgeInitialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  bridgeInitialized = true;

  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event?.data;
    if (!data || data.type !== 'TG_STREAM_REQUEST') return;
    const port = event.ports?.[0];
    if (!port) return;
    streamTelegramToPort({
      fileId: data.fileId,
      download: Boolean(data.download),
      rangeHeader: data.rangeHeader || '',
      chunkMb: data.chunkMb || null,
      port,
    });
  });

  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (navigator.serviceWorker.controller) {
      const ok = await pingServiceWorker(null);
      swReady = ok;
    }
  });

  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then(async (reg) => {
      if (navigator.serviceWorker.controller) {
        swReady = await pingServiceWorker(reg);
      }
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    })
    .catch(() => {});
}

export function isDirectStreamSwReady() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  return Boolean(navigator.serviceWorker.controller) && swReady;
}

export function getDirectStreamUrl(file) {
  if (!file) return '';
  if (file.storage_type === 'local') {
    return `/api/stream/${file.id}`;
  }
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    return `/tg-stream/${file.id}`;
  }
  return `/api/stream/${file.id}`;
}

export function getDirectDownloadUrl(file) {
  if (!file) return '';
  const safeName = encodeURIComponent(file.name || 'file');
  if (file.storage_type === 'local') {
    return `/api/download/${file.id}/${safeName}`;
  }
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    return `/tg-download/${file.id}/${safeName}`;
  }
  return `/api/download/${file.id}/${safeName}`;
}
