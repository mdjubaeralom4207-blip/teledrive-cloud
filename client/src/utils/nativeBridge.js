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

export async function nativeStartNotice({ jobId = 'web_default', title, text, progress = 0 }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.startForegroundNotice({ jobId, title, text, progress });
  } catch {
    // ignore
  }
}

export async function nativeUpdateNotice({ jobId = 'web_default', title, text, progress = 0, indeterminate = false, isPaused = false }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.updateForegroundNotice({ jobId, title, text, progress, indeterminate, isPaused });
  } catch {
    // ignore
  }
}

export async function nativeFinishNotice({ jobId = '', title, text }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.finishForegroundNotice({ jobId, title, text });
  } catch {
    // ignore
  }
}

export async function nativeStartDownload({ url, fileName, mimeType = 'application/octet-stream' }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.startDownload !== 'function') return false;
  try {
    await plugin.startDownload({ url, fileName, mimeType });
    return true;
  } catch {
    return false;
  }
}

export async function nativeGetAppVersion() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.getAppVersion !== 'function') {
    return { versionCode: 1, versionName: '1.0' };
  }
  try {
    const res = await plugin.getAppVersion();
    return {
      versionCode: Number(res?.versionCode || 1),
      versionName: String(res?.versionName || '1.0'),
    };
  } catch {
    return { versionCode: 1, versionName: '1.0' };
  }
}

export async function nativePickBackgroundUpload(folderId = '') {
  const plugin = getPlugin();
  if (!plugin) return { started: false, count: 0 };
  return plugin.pickAndUploadInBackground({ folderId: folderId || '' });
}

export async function nativePickAndUploadFolder(folderId = '') {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.pickAndUploadFolder !== 'function') {
    return { unsupported: true, started: false, folderName: '' };
  }
  return plugin.pickAndUploadFolder({ folderId: folderId || '' });
}

export async function nativeGetUploads() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.getNativeUploads !== 'function') return { jobs: [], paused: false };
  try {
    const res = await plugin.getNativeUploads();
    const jobs = res?.jobsJson ? JSON.parse(res.jobsJson) : [];
    return { jobs: Array.isArray(jobs) ? jobs : [], paused: Boolean(res?.paused) };
  } catch {
    return { jobs: [], paused: false };
  }
}

export async function nativePauseUpload(jobId = '') {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.pauseNativeUpload !== 'function') return;
  try {
    await plugin.pauseNativeUpload({ jobId: jobId || '' });
  } catch {
    // ignore
  }
}

export async function nativeResumeUpload(jobId = '') {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.resumeNativeUpload !== 'function') return;
  try {
    await plugin.resumeNativeUpload({ jobId: jobId || '' });
  } catch {
    // ignore
  }
}

export async function nativeCancelUpload(jobId = '') {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.cancelNativeUpload !== 'function') return;
  try {
    await plugin.cancelNativeUpload({ jobId: jobId || '' });
  } catch {
    // ignore
  }
}

export async function nativeRetryUpload(jobId = '') {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.retryNativeUpload !== 'function') return false;
  try {
    await plugin.retryNativeUpload({ jobId: jobId || '' });
    return true;
  } catch {
    return false;
  }
}

export async function nativeSetTransferSettings({ maxUploads, maxDownloads }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.setTransferSettings !== 'function') return false;
  try {
    await plugin.setTransferSettings({ maxUploads, maxDownloads });
    return true;
  } catch {
    return false;
  }
}

export async function nativeGetTransferSettings() {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.getTransferSettings !== 'function') return null;
  try {
    const res = await plugin.getTransferSettings();
    return {
      maxUploads: Number(res?.maxUploads || 3),
      maxDownloads: Number(res?.maxDownloads || 3),
    };
  } catch {
    return null;
  }
}

export async function nativeResolveUploadConflict({ jobId, action, newName = '' }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.resolveNativeConflict !== 'function') return false;
  try {
    await plugin.resolveNativeConflict({
      jobId: jobId || '',
      action: action || 'cancel',
      newName: newName || '',
    });
    return true;
  } catch {
    return false;
  }
}

export function hasNativeDirectDownload() {
  const plugin = getPlugin();
  return Boolean(plugin && typeof plugin.beginDirectDownload === 'function');
}

export async function nativeBeginDirectDownload({ fileName, mimeType = 'application/octet-stream' }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.beginDirectDownload !== 'function') {
    throw new Error('Native direct download is unavailable in this APK version');
  }
  return plugin.beginDirectDownload({ fileName, mimeType });
}

export async function nativeAppendDirectDownloadChunk({ downloadId, base64Data }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.appendDirectDownloadChunk !== 'function') {
    throw new Error('Native direct download is unavailable');
  }
  return plugin.appendDirectDownloadChunk({ downloadId, base64Data });
}

export async function nativeFinishDirectDownload({ downloadId, success = true }) {
  const plugin = getPlugin();
  if (!plugin || typeof plugin.finishDirectDownload !== 'function') return;
  try {
    await plugin.finishDirectDownload({ downloadId, success });
  } catch {
    // ignore
  }
}
