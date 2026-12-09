export function isNativeApp() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform()
  );
}

function getPlugin() {
  if (!isNativeApp()) return null;
  return window.Capacitor?.Plugins?.TeleDriveNative || null;
}

export async function nativeRequestNotifPermission() {
  const plugin = getPlugin();
  if (!plugin) return false;
  try {
    await plugin.requestNotificationPermission();
    return true;
  } catch {
    return false;
  }
}

export async function nativeStartNotice({ title, text, progress = 0 }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.startForegroundNotice({ title, text, progress });
  } catch {
    // ignore
  }
}

export async function nativeUpdateNotice({ title, text, progress = 0, indeterminate = false }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.updateForegroundNotice({ title, text, progress, indeterminate });
  } catch {
    // ignore
  }
}

export async function nativeFinishNotice({ title, text }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.finishForegroundNotice({ title, text });
  } catch {
    // ignore
  }
}

export async function nativePickBackgroundUpload(folderId = '') {
  const plugin = getPlugin();
  if (!plugin) return { started: false, count: 0 };
  return plugin.pickAndUploadInBackground({ folderId: folderId || '' });
}
