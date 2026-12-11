import { isNativeApp, nativeSetTransferSettings } from './nativeBridge';

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 10;
export const DEFAULT_CONCURRENCY = 3;
export const TRANSFER_SETTINGS_EVENT = 'teledrive-transfer-settings-changed';

const KEY_MAX_UPLOADS = 'td_max_concurrent_uploads';
const KEY_MAX_DOWNLOADS = 'td_max_concurrent_downloads';

export function clampConcurrency(val) {
  const n = parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return DEFAULT_CONCURRENCY;
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, n));
}

export function getTransferSettings() {
  try {
    const rawUp = typeof window !== 'undefined' ? localStorage.getItem(KEY_MAX_UPLOADS) : null;
    const rawDl = typeof window !== 'undefined' ? localStorage.getItem(KEY_MAX_DOWNLOADS) : null;
    return {
      maxUploads: rawUp !== null ? clampConcurrency(rawUp) : DEFAULT_CONCURRENCY,
      maxDownloads: rawDl !== null ? clampConcurrency(rawDl) : DEFAULT_CONCURRENCY,
    };
  } catch {
    return {
      maxUploads: DEFAULT_CONCURRENCY,
      maxDownloads: DEFAULT_CONCURRENCY,
    };
  }
}

export async function saveTransferSettings({ maxUploads, maxDownloads }) {
  const current = getTransferSettings();
  const next = {
    maxUploads: clampConcurrency(maxUploads ?? current.maxUploads),
    maxDownloads: clampConcurrency(maxDownloads ?? current.maxDownloads),
  };

  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(KEY_MAX_UPLOADS, String(next.maxUploads));
      localStorage.setItem(KEY_MAX_DOWNLOADS, String(next.maxDownloads));
    }
  } catch {
    // ignore storage restrictions
  }

  if (isNativeApp()) {
    await nativeSetTransferSettings(next);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TRANSFER_SETTINGS_EVENT, { detail: next }));
  }

  return next;
}

export async function syncTransferSettingsToNative() {
  if (!isNativeApp()) return;
  const settings = getTransferSettings();
  await nativeSetTransferSettings(settings);
}
