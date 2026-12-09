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

export async function nativeUpdateNotice({ title, text, progress = 0, indeterminate = false, isPaused = false }) {
  const plugin = getPlugin();
  if (!plugin) return;
  try {
    await plugin.updateForegroundNotice({ title, text, progress, indeterminate, isPaused });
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
