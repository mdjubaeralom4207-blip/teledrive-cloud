import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { useToast } from './ToastContext';
import { extractMediaMeta } from '../utils/thumbnail';
import {
  isNativeApp,
  nativeStartNotice,
  nativeUpdateNotice,
  nativeFinishNotice,
  nativeGetUploads,
  nativePauseUpload,
  nativeResumeUpload,
  nativeCancelUpload,
  nativeRetryUpload,
} from '../utils/nativeBridge';

const UploadContext = createContext(null);

const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB = 4 * 512 KB (aligned to Telegram MTProto part size)
const CHUNK_CONCURRENCY = 2;
const MAX_CONCURRENT_FILES = 1;
const MAX_CHUNK_RETRIES = 8;
const MAX_SESSION_RESTARTS = 2;

function isTransientError(err) {
  if (!err) return false;
  const code = err.code || err.data?.code;
  const retryAfter = Number(err.retryAfter || err.data?.retryAfter || 0);
  if (code === 'FLOOD_WAIT' && (retryAfter > 20 || retryAfter === 0)) {
    return false;
  }
  const status = Number(err.status || 0);
  if (status === 408 || status === 429 || status >= 500) return true;
  const msg = String(err.message || '');
  return /502|503|504|429|network|failed to fetch|timed out|timeout|load failed/i.test(msg);
}

function isSessionExpiredError(err) {
  if (!err) return false;
  if (err.code === 'SESSION_EXPIRED' || err.data?.code === 'SESSION_EXPIRED') return true;
  return /upload session not found/i.test(String(err.message || ''));
}

async function sendSystemNotification(title, body, tag = 'teledrive-upload') {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag,
          renotify: true,
        });
        return;
      }
    }
    new Notification(title, { body, icon: '/icon.svg', tag });
  } catch {
    // ignore browser notification restrictions
  }
}

export function UploadProvider({ children }) {
  const { showToast } = useToast();
  const [queue, setQueue] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [notifPermission, setNotifPermission] = useState(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );

  const listenersRef = useRef(new Set());
  const cancelledRef = useRef(new Set());
  const pausedRef = useRef(new Set());
  const queueRef = useRef([]);
  const pendingTasksRef = useRef([]);
  const runningCountRef = useRef(0);
  const wakeLockRef = useRef(null);
  const lastNativeNoticeMapRef = useRef(new Map());
  const taskMetaMapRef = useRef(new Map());

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const mapNativeJob = useCallback((raw) => {
    if (!raw || !raw.localId) return null;
    const pct = Number(raw.progress || 0);
    const status =
      raw.status === 'queued'
        ? 'uploading'
        : raw.status === 'cancelled'
        ? 'cancelled'
        : raw.status || 'uploading';
    const phase =
      raw.status === 'queued'
        ? 'Native BG Queued'
        : raw.status === 'paused'
        ? 'Paused (Native BG)'
        : raw.status === 'done'
        ? 'Uploaded to Cloud'
        : raw.status === 'error'
        ? raw.error || 'Upload failed'
        : 'Native Background Upload';
    return {
      localId: raw.localId,
      name: raw.name || 'upload.bin',
      displayPath: raw.displayPath || raw.name || 'upload.bin',
      size: Number(raw.size || 0),
      uploadedBytes: Number(raw.uploadedBytes || 0),
      percent: pct,
      cloudPercent: pct,
      speedBps: Number(raw.speedBps || 0),
      etaSec: 0,
      status,
      phase,
      error: raw.error || null,
      source: 'native',
      folderId: raw.folderId || null,
    };
  }, []);

  useEffect(() => {
    const notifySubscribers = () => {
      listenersRef.current.forEach((fn) => {
        try {
          fn(null);
        } catch {}
      });
    };

    const onNativeDone = () => notifySubscribers();

    const onNativeProgress = (ev) => {
      const detail = ev?.detail || {};
      const single = detail.job ? mapNativeJob(detail.job) : null;
      const list = Array.isArray(detail.jobs) ? detail.jobs.map(mapNativeJob).filter(Boolean) : [];

      setQueue((prev) => {
        const nextMap = new Map(prev.map((item) => [item.localId, item]));
        list.forEach((nj) => nextMap.set(nj.localId, nj));
        if (single) {
          if (single.status === 'cancelled') {
            nextMap.delete(single.localId);
          } else {
            nextMap.set(single.localId, single);
          }
        }
        return Array.from(nextMap.values());
      });

      if (single?.status === 'done') {
        notifySubscribers();
      }
    };

    const onNativeControl = (ev) => {
      const command = ev?.detail?.command;
      const targetJobId = ev?.detail?.jobId || '';
      if (!command) return;
      const webJobs = queueRef.current.filter(
        (j) => j.source !== 'native' && (!targetJobId || j.localId === targetJobId)
      );
      if (command === 'pause') {
        webJobs.forEach((j) => {
          if (j.status === 'uploading') {
            pausedRef.current.add(j.localId);
          }
        });
        setQueue((prev) =>
          prev.map((j) =>
            j.source !== 'native' &&
            (!targetJobId || j.localId === targetJobId) &&
            j.status === 'uploading'
              ? { ...j, status: 'paused', phase: 'Paused from Notification', speedBps: 0 }
              : j
          )
        );
      } else if (command === 'resume') {
        webJobs.forEach((j) => pausedRef.current.delete(j.localId));
        setQueue((prev) =>
          prev.map((j) =>
            j.source !== 'native' &&
            (!targetJobId || j.localId === targetJobId) &&
            j.status === 'paused'
              ? { ...j, status: 'uploading', phase: 'Resuming...' }
              : j
          )
        );
      } else if (command === 'cancel') {
        const matchedIds = new Set();
        webJobs.forEach((j) => {
          if (j.status === 'uploading' || j.status === 'paused') {
            matchedIds.add(j.localId);
            cancelledRef.current.add(j.localId);
            pausedRef.current.delete(j.localId);
            if (j.uploadId) {
              apiFetch(`/files/upload/${j.uploadId}`, { method: 'DELETE' }).catch(() => {});
            }
          }
        });
        if (targetJobId) {
          pendingTasksRef.current = pendingTasksRef.current.filter((t) => t.localId !== targetJobId);
          setQueue((prev) => prev.filter((j) => j.localId !== targetJobId));
        } else {
          pendingTasksRef.current = [];
          setQueue((prev) => prev.filter((j) => j.source === 'native' || j.status === 'done'));
        }
      }
    };

    window.addEventListener('teledrive-native-upload-done', onNativeDone);
    window.addEventListener('teledrive-native-progress', onNativeProgress);
    window.addEventListener('teledrive-native-upload-control', onNativeControl);

    if (isNativeApp()) {
      nativeGetUploads().then(({ jobs }) => {
        const mapped = (jobs || []).map(mapNativeJob).filter(Boolean);
        if (mapped.length > 0) {
          setQueue((prev) => {
            const map = new Map(prev.map((x) => [x.localId, x]));
            mapped.forEach((mj) => map.set(mj.localId, mj));
            return Array.from(map.values());
          });
        }
      });
    }

    return () => {
      window.removeEventListener('teledrive-native-upload-done', onNativeDone);
      window.removeEventListener('teledrive-native-progress', onNativeProgress);
      window.removeEventListener('teledrive-native-upload-control', onNativeControl);
    };
  }, [mapNativeJob]);

  const requestNotificationPermission = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    const perm = await Notification.requestPermission();
    setNotifPermission(perm);
    if (perm === 'granted') {
      showToast('Upload notifications enabled!', 'success');
    } else if (perm === 'denied') {
      showToast('Notification permission blocked in browser settings', 'info');
    }
    return perm;
  }, [showToast]);

  const manageWakeLock = useCallback(async (shouldLock) => {
    try {
      if (shouldLock && !wakeLockRef.current && 'wakeLock' in navigator) {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      } else if (!shouldLock && wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    } catch {
      // ignore unsupported or battery saver wakeLock failures
    }
  }, []);

  useEffect(() => {
    const active = queue.some((j) => j.status === 'uploading');
    manageWakeLock(active);
  }, [queue, manageWakeLock]);

  const subscribeComplete = useCallback((fn) => {
    listenersRef.current.add(fn);
    return () => listenersRef.current.delete(fn);
  }, []);

  const notifyComplete = useCallback((file) => {
    listenersRef.current.forEach((fn) => {
      try {
        fn(file);
      } catch {
        // ignore
      }
    });
  }, []);

  const updateJob = useCallback((localId, patch) => {
    setQueue((prev) => prev.map((j) => (j.localId === localId ? { ...j, ...patch } : j)));
  }, []);

  const apiFetchWithRetry = useCallback(
    async (path, options, { localId = null, label = 'request', maxRetries = 8 } = {}) => {
      let attempt = 0;
      while (true) {
        if (localId && cancelledRef.current.has(localId)) {
          throw new Error('Cancelled');
        }
        while (localId && pausedRef.current.has(localId)) {
          if (cancelledRef.current.has(localId)) throw new Error('Cancelled');
          await new Promise((r) => setTimeout(r, 300));
        }
        try {
          return await apiFetch(path, options);
        } catch (err) {
          attempt += 1;
          if ((localId && cancelledRef.current.has(localId)) || !isTransientError(err) || attempt > maxRetries) {
            throw err;
          }
          const retryAfter = Number(err.retryAfter || err.data?.retryAfter || 0);
          const waitMs =
            Number(err.status) === 429 && retryAfter > 0 && retryAfter <= 20
              ? (retryAfter + 1) * 1000
              : Math.min(15000, 2000 * attempt);
          const waitSec = Math.round(waitMs / 1000);
          if (localId) {
            updateJob(localId, {
              phase: `Server busy (${err.status || 'retry'}) — retrying ${label} (${attempt}/${maxRetries}) in ${waitSec}s...`,
              speedBps: 0,
            });
          }
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    },
    [updateJob]
  );

  const uploadSingleChunk = (uploadId, chunkIndex, blob, onProgress) => {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/files/upload/${uploadId}/chunk?index=${chunkIndex}`);
      xhr.withCredentials = true;
      xhr.timeout = 120000;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(e.loaded);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText || '{}'));
        } else {
          let errMsg = `Chunk failed (${xhr.status})`;
          let errCode;
          let parsed = null;
          let retryAfter = Number(xhr.getResponseHeader('Retry-After') || 0);
          try {
            parsed = JSON.parse(xhr.responseText);
            errMsg = parsed?.error || errMsg;
            errCode = parsed?.code;
            if (parsed?.retryAfter) retryAfter = Number(parsed.retryAfter);
          } catch {}
          const err = new Error(errMsg);
          err.status = xhr.status;
          err.code = errCode;
          err.retryAfter = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0;
          err.data = parsed;
          reject(err);
        }
      };
      xhr.onerror = () => reject(new Error('Network error during chunk upload'));
      xhr.ontimeout = () => reject(new Error('Chunk upload timed out'));
      xhr.send(blob);
    });
  };

  const uploadChunkWithRetry = async (localId, uploadId, chunkIndex, blob, onProgress) => {
    let attempt = 0;
    while (true) {
      if (cancelledRef.current.has(localId)) {
        throw new Error('Cancelled');
      }
      try {
        return await uploadSingleChunk(uploadId, chunkIndex, blob, onProgress);
      } catch (err) {
        if (isSessionExpiredError(err)) {
          throw err;
        }
        attempt += 1;
        if (attempt > MAX_CHUNK_RETRIES || cancelledRef.current.has(localId) || !isTransientError(err)) {
          throw err;
        }
        onProgress(0);
        const retryAfter = Number(err.retryAfter || err.data?.retryAfter || 0);
        const waitMs =
          Number(err.status) === 429 && retryAfter > 0 && retryAfter <= 20
            ? (retryAfter + 1) * 1000
            : Math.min(15000, 2000 * attempt);
        const waitSec = Math.round(waitMs / 1000);
        updateJob(localId, {
          phase: `Retrying chunk ${chunkIndex + 1} (${attempt}/${MAX_CHUNK_RETRIES}) in ${waitSec}s...`,
          speedBps: 0,
        });
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  };

  const processFile = useCallback(
    async (localId, file, folderId) => {
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const fingerprint = `${file.name}:${file.size}:${file.lastModified}:${folderId || 'root'}`;
      let uploadId = null;

      try {
        updateJob(localId, { phase: 'Generating thumbnail & metadata...' });
        const { thumbnail, duration } = await extractMediaMeta(file);

        for (let sessionAttempt = 0; sessionAttempt <= MAX_SESSION_RESTARTS; sessionAttempt += 1) {
          if (cancelledRef.current.has(localId)) return;
          uploadId = null;

          updateJob(localId, {
            phase:
              sessionAttempt > 0
                ? 'Re-initializing Cloud Stream after server restart...'
                : 'Initializing Cloud Stream',
          });

          const initRes = await apiFetchWithRetry(
            '/files/upload/init',
            {
              method: 'POST',
              body: {
                folderId: folderId || null,
                name: file.name,
                size: file.size,
                mimeType: file.type || 'application/octet-stream',
                totalChunks,
                chunkSize: CHUNK_SIZE,
                fingerprint,
                thumbnail,
                duration,
              },
            },
            { localId, label: 'init' }
          );

          uploadId = initRes.uploadId;
          const alreadyDoneSet = new Set(initRes.uploadedChunks || []);
          const chunkBytes = new Map();

          for (const cIdx of alreadyDoneSet) {
            const s = cIdx * CHUNK_SIZE;
            const e = Math.min(file.size, s + CHUNK_SIZE);
            chunkBytes.set(cIdx, Math.max(0, e - s));
          }

          if (initRes.resumed && alreadyDoneSet.size > 0) {
            const resumedBytes = Array.from(chunkBytes.values()).reduce((a, b) => a + b, 0);
            const resumedPct = file.size > 0 ? Math.min(99, Math.round((resumedBytes / file.size) * 100)) : 0;
            showToast(`Resuming "${file.name}" from ${resumedPct}%`, 'info');
            updateJob(localId, {
              uploadId,
              uploadedBytes: resumedBytes,
              percent: resumedPct,
              phase: `Resumed from ${resumedPct}%`,
            });
            if (isNativeApp()) {
              nativeStartNotice({
                jobId: localId,
                title: `Resuming ${file.name}`,
                text: `Resumed from ${resumedPct}%`,
                progress: resumedPct,
              });
            }
          } else {
            updateJob(localId, { uploadId, phase: 'Uploading directly to Cloud' });
            if (sessionAttempt === 0) {
              sendSystemNotification('Uploading to TeleDrive Cloud', `Uploading ${file.name}...`, `upload-${localId}`);
            }
            if (isNativeApp()) {
              nativeStartNotice({
                jobId: localId,
                title: `Uploading ${file.name}`,
                text: 'Connecting to TeleDrive Cloud...',
                progress: 0,
              });
            }
          }

          const startTime = Date.now();
          const baseResumedBytes = Array.from(chunkBytes.values()).reduce((a, b) => a + b, 0);
          let lastNotifPct = -25;

          const reportProgress = () => {
            let totalUploaded = 0;
            for (const v of chunkBytes.values()) totalUploaded += v;
            totalUploaded = Math.min(file.size, totalUploaded);

            const newlyUploaded = Math.max(0, totalUploaded - baseResumedBytes);
            const elapsedSec = Math.max(0.25, (Date.now() - startTime) / 1000);
            const speedBps = newlyUploaded / elapsedSec;
            const pct = file.size > 0 ? Math.min(99, Math.round((totalUploaded / file.size) * 100)) : 100;
            const remainingBytes = Math.max(0, file.size - totalUploaded);
            const etaSec = speedBps > 0 ? Math.round(remainingBytes / speedBps) : 0;

            if (pct >= lastNotifPct + 25 && pct > 0 && pct < 100) {
              lastNotifPct = pct;
              sendSystemNotification(
                `Uploading ${pct}% — TeleDrive`,
                `${file.name} (${Math.round((speedBps / (1024 * 1024)) * 10) / 10} MB/s)`,
                `upload-${localId}`
              );
            }

            if (isNativeApp() && !pausedRef.current.has(localId)) {
              const nowTs = Date.now();
              const lastTs = lastNativeNoticeMapRef.current.get(localId) || 0;
              if (nowTs - lastTs > 600) {
                lastNativeNoticeMapRef.current.set(localId, nowTs);
                const mbDone = (totalUploaded / (1024 * 1024)).toFixed(1);
                const mbTotal = (file.size / (1024 * 1024)).toFixed(1);
                const mbSpeed = (speedBps / (1024 * 1024)).toFixed(1);
                nativeUpdateNotice({
                  jobId: localId,
                  title: `Uploading ${file.name}`,
                  text: `${pct}% • ${mbDone} / ${mbTotal} MB (${mbSpeed} MB/s)`,
                  progress: pct,
                  indeterminate: false,
                  isPaused: false,
                });
              }
            }

            updateJob(localId, {
              uploadedBytes: totalUploaded,
              percent: pct,
              speedBps: pausedRef.current.has(localId) ? 0 : speedBps,
              etaSec,
            });
          };

          let nextChunkIdx = 0;
          const worker = async () => {
            while (true) {
              while (pausedRef.current.has(localId)) {
                if (cancelledRef.current.has(localId)) return;
                await new Promise((r) => setTimeout(r, 300));
              }
              if (cancelledRef.current.has(localId)) return;
              const idx = nextChunkIdx;
              nextChunkIdx += 1;
              if (idx >= totalChunks) return;
              if (alreadyDoneSet.has(idx)) continue;

              const start = idx * CHUNK_SIZE;
              const end = Math.min(file.size, start + CHUNK_SIZE);
              const slice = file.slice(start, end);

              await uploadChunkWithRetry(localId, uploadId, idx, slice, (loaded) => {
                chunkBytes.set(idx, loaded);
                reportProgress();
              });
              chunkBytes.set(idx, end - start);
              reportProgress();
            }
          };

          try {
            const workers = Array.from({ length: Math.min(CHUNK_CONCURRENCY, totalChunks) }, () => worker());
            await Promise.all(workers);

            if (cancelledRef.current.has(localId)) {
              await apiFetch(`/files/upload/${uploadId}`, { method: 'DELETE' }).catch(() => {});
              return;
            }

            updateJob(localId, {
              phase: 'Finalizing Cloud Message',
              percent: 100,
              uploadedBytes: file.size,
            });

            const compRes = await apiFetchWithRetry(
              `/files/upload/${uploadId}/complete`,
              { method: 'POST' },
              { localId, label: 'finalize' }
            );

            if (compRes.status === 'done') {
              taskMetaMapRef.current.delete(localId);
              updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: compRes.file });
              notifyComplete(compRes.file);
              showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
              sendSystemNotification('Upload Complete ✓', `${file.name} is saved to TeleDrive Cloud.`, `upload-${localId}`);
              if (isNativeApp()) {
                lastNativeNoticeMapRef.current.delete(localId);
                nativeFinishNotice({
                  jobId: localId,
                  title: 'Upload Complete ✓',
                  text: `${file.name} saved to TeleDrive Cloud`,
                });
              }
              return;
            }

            let done = false;
            while (!done && !cancelledRef.current.has(localId)) {
              await new Promise((r) => setTimeout(r, 800));
              const st = await apiFetchWithRetry(
                `/files/upload/${uploadId}/status`,
                undefined,
                { localId, label: 'status' }
              );
              if (st.status === 'done') {
                done = true;
                taskMetaMapRef.current.delete(localId);
                updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: st.file });
                notifyComplete(st.file);
                showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
                sendSystemNotification('Upload Complete ✓', `${file.name} is saved to TeleDrive Cloud.`, `upload-${localId}`);
                if (isNativeApp()) {
                  lastNativeNoticeMapRef.current.delete(localId);
                  nativeFinishNotice({
                    jobId: localId,
                    title: 'Upload Complete ✓',
                    text: `${file.name} saved to TeleDrive Cloud`,
                  });
                }
                return;
              } else if (st.status === 'error') {
                throw new Error(st.error || 'Cloud transfer failed');
              }
            }
            return;
          } catch (sessionErr) {
            if (isSessionExpiredError(sessionErr) && sessionAttempt < MAX_SESSION_RESTARTS && !cancelledRef.current.has(localId)) {
              updateJob(localId, {
                uploadedBytes: 0,
                percent: 0,
                speedBps: 0,
                phase: 'Server restarted — restarting upload automatically...',
              });
              await new Promise((r) => setTimeout(r, 2500));
              continue;
            }
            throw sessionErr;
          }
        }
      } catch (err) {
        if (uploadId && cancelledRef.current.has(localId)) {
          await apiFetch(`/files/upload/${uploadId}`, { method: 'DELETE' }).catch(() => {});
        }
        if (!cancelledRef.current.has(localId)) {
          updateJob(localId, {
            status: 'error',
            phase: err.message || 'Upload failed',
            error: err.message,
            speedBps: 0,
          });
          showToast(`Upload failed (${file.name}): ${err.message}`, 'error');
          sendSystemNotification('Upload Failed', `${file.name}: ${err.message}`, `upload-${localId}`);
          if (isNativeApp()) {
            lastNativeNoticeMapRef.current.delete(localId);
            nativeFinishNotice({
              jobId: localId,
              title: 'Upload Failed',
              text: `${file.name}: ${err.message}`,
            });
          }
        }
      }
    },
    [apiFetchWithRetry, notifyComplete, showToast, updateJob]
  );

  const pumpQueue = useCallback(() => {
    while (runningCountRef.current < MAX_CONCURRENT_FILES && pendingTasksRef.current.length > 0) {
      const task = pendingTasksRef.current.shift();
      if (!task || cancelledRef.current.has(task.localId)) continue;
      runningCountRef.current += 1;
      processFile(task.localId, task.file, task.folderId).finally(() => {
        runningCountRef.current = Math.max(0, runningCountRef.current - 1);
        pumpQueue();
      });
    }
  }, [processFile]);

  const enqueueItems = useCallback(
    (items) => {
      if (!items.length) return;
      const newJobs = items.map(({ file, folderId, displayPath }) => ({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        displayPath: displayPath || file.name,
        size: file.size,
        uploadedBytes: 0,
        percent: 0,
        cloudPercent: 0,
        speedBps: 0,
        etaSec: 0,
        status: 'uploading',
        phase: 'Queued',
        error: null,
        uploadId: null,
        file: null,
      }));

      setQueue((prev) => [...newJobs, ...prev]);
      newJobs.forEach((job, idx) => {
        taskMetaMapRef.current.set(job.localId, {
          file: items[idx].file,
          folderId: items[idx].folderId,
          displayPath: job.displayPath,
        });
        pendingTasksRef.current.push({
          localId: job.localId,
          file: items[idx].file,
          folderId: items[idx].folderId,
        });
      });
      pumpQueue();
    },
    [pumpQueue]
  );

  const startUploads = useCallback(
    (fileList, folderId = null) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;
      enqueueItems(files.map((file) => ({ file, folderId: folderId || null, displayPath: file.name })));
    },
    [enqueueItems]
  );

  const startFolderUpload = useCallback(
    async (fileList, rootParentFolderId = null) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;

      const folderCache = new Map();
      folderCache.set('', rootParentFolderId || null);

      const getOrCreateFolderPath = async (dirPath) => {
        if (!dirPath) return rootParentFolderId || null;
        if (folderCache.has(dirPath)) return folderCache.get(dirPath);

        const parts = dirPath.split('/').filter(Boolean);
        let currentPath = '';
        let parentId = rootParentFolderId || null;

        for (const segment of parts) {
          currentPath = currentPath ? `${currentPath}/${segment}` : segment;
          if (folderCache.has(currentPath)) {
            parentId = folderCache.get(currentPath);
            continue;
          }
          const created = await apiFetchWithRetry(
            '/folders',
            {
              method: 'POST',
              body: { name: segment, color: '#2563eb', parentId },
            },
            { label: 'folder creation' }
          );
          parentId = created.folder.id;
          folderCache.set(currentPath, parentId);
        }
        return parentId;
      };

      try {
        showToast(`Preparing ${files.length} files from folder...`, 'info');
        const items = [];
        for (const file of files) {
          const relPath = file._relativePath || file.webkitRelativePath || file.name;
          const lastSlash = relPath.lastIndexOf('/');
          const dirPath = lastSlash > 0 ? relPath.slice(0, lastSlash) : '';
          const targetFolderId = await getOrCreateFolderPath(dirPath);
          items.push({ file, folderId: targetFolderId, displayPath: relPath });
        }
        notifyComplete(null);
        enqueueItems(items);
      } catch (err) {
        showToast(err.message || 'Failed to prepare folder upload', 'error');
      }
    },
    [apiFetchWithRetry, enqueueItems, notifyComplete, showToast]
  );

  const pauseJob = useCallback(
    async (localId) => {
      const target = queueRef.current.find((j) => j.localId === localId);
      if (!target) return;
      if (target.source === 'native') {
        await nativePauseUpload(localId);
        updateJob(localId, { status: 'paused', phase: 'Paused (Native BG)', speedBps: 0 });
        return;
      }
      pausedRef.current.add(localId);
      updateJob(localId, { status: 'paused', phase: 'Paused', speedBps: 0 });
      if (isNativeApp()) {
        nativeUpdateNotice({
          jobId: localId,
          title: `Uploading ${target.name}`,
          text: `${target.percent || 0}%`,
          progress: target.percent || 0,
          indeterminate: false,
          isPaused: true,
        });
      }
    },
    [updateJob]
  );

  const resumeJob = useCallback(
    async (localId) => {
      const target = queueRef.current.find((j) => j.localId === localId);
      if (!target) return;
      if (target.source === 'native') {
        await nativeResumeUpload(localId);
        updateJob(localId, { status: 'uploading', phase: 'Resuming (Native BG)...' });
        return;
      }
      pausedRef.current.delete(localId);
      updateJob(localId, { status: 'uploading', phase: 'Resuming upload...' });
      if (isNativeApp()) {
        nativeUpdateNotice({
          jobId: localId,
          title: `Uploading ${target.name}`,
          text: `${target.percent || 0}%`,
          progress: target.percent || 0,
          indeterminate: false,
          isPaused: false,
        });
      }
    },
    [updateJob]
  );

  const cancelJob = useCallback(
    async (localId) => {
      cancelledRef.current.add(localId);
      pausedRef.current.delete(localId);
      lastNativeNoticeMapRef.current.delete(localId);
      taskMetaMapRef.current.delete(localId);
      pendingTasksRef.current = pendingTasksRef.current.filter((t) => t.localId !== localId);
      const target = queueRef.current.find((j) => j.localId === localId);
      if (target?.source === 'native') {
        await nativeCancelUpload(localId);
        setQueue((prev) => prev.filter((j) => j.localId !== localId));
        return;
      }
      if (target?.uploadId) {
        await apiFetch(`/files/upload/${target.uploadId}`, { method: 'DELETE' }).catch(() => {});
      }
      if (isNativeApp()) {
        nativeFinishNotice({ jobId: localId, title: '', text: '' });
      }
      setQueue((prev) => prev.filter((j) => j.localId !== localId));
    },
    []
  );

  const retryJob = useCallback(
    async (localId) => {
      const target = queueRef.current.find((j) => j.localId === localId);
      if (!target) return;
      if (target.source === 'native') {
        const ok = await nativeRetryUpload(localId);
        if (ok) {
          updateJob(localId, {
            status: 'uploading',
            phase: 'Retrying (Native BG)...',
            error: null,
            speedBps: 0,
          });
        } else {
          showToast('Please update TeleDrive APK to retry native uploads, or re-pick the file.', 'info');
        }
        return;
      }
      const meta = taskMetaMapRef.current.get(localId);
      if (!meta?.file) {
        showToast('Please re-select this file to resume upload', 'info');
        return;
      }
      cancelledRef.current.delete(localId);
      pausedRef.current.delete(localId);
      updateJob(localId, {
        status: 'uploading',
        phase: 'Queued for retry...',
        error: null,
        speedBps: 0,
        uploadedBytes: 0,
        percent: 0,
      });
      pendingTasksRef.current = pendingTasksRef.current.filter((t) => t.localId !== localId);
      pendingTasksRef.current.push({
        localId,
        file: meta.file,
        folderId: meta.folderId,
      });
      pumpQueue();
    },
    [pumpQueue, showToast, updateJob]
  );

  const retryAllFailed = useCallback(async () => {
    const failed = queueRef.current.filter((j) => j.status === 'error');
    if (failed.length === 0) return;
    for (const job of failed) {
      await retryJob(job.localId);
    }
  }, [retryJob]);

  const dismissJob = useCallback((localId) => {
    taskMetaMapRef.current.delete(localId);
    cancelledRef.current.delete(localId);
    pausedRef.current.delete(localId);
    setQueue((prev) => prev.filter((j) => j.localId !== localId));
  }, []);

  const cancelAll = useCallback(async () => {
    const active = queueRef.current.filter((j) => j.status === 'uploading' || j.status === 'paused');
    pendingTasksRef.current = [];
    let hasNative = false;
    for (const j of active) {
      taskMetaMapRef.current.delete(j.localId);
      if (j.source === 'native') {
        hasNative = true;
        continue;
      }
      cancelledRef.current.add(j.localId);
      pausedRef.current.delete(j.localId);
      lastNativeNoticeMapRef.current.delete(j.localId);
      if (j.uploadId) {
        await apiFetch(`/files/upload/${j.uploadId}`, { method: 'DELETE' }).catch(() => {});
      }
      if (isNativeApp()) {
        nativeFinishNotice({ jobId: j.localId, title: '', text: '' });
      }
    }
    if (hasNative && isNativeApp()) {
      await nativeCancelUpload('');
    }
    setQueue((prev) => prev.filter((j) => j.status === 'done'));
  }, []);

  const clearCompleted = useCallback(() => {
    queueRef.current.forEach((j) => {
      if (j.status === 'done') {
        taskMetaMapRef.current.delete(j.localId);
      }
    });
    setQueue((prev) => prev.filter((j) => j.status !== 'done'));
  }, []);

  const activeCount = queue.filter((j) => j.status === 'uploading' || j.status === 'paused').length;
  const failedCount = queue.filter((j) => j.status === 'error').length;

  return (
    <UploadContext.Provider
      value={{
        queue,
        activeCount,
        failedCount,
        isModalOpen,
        setIsModalOpen,
        notifPermission,
        requestNotificationPermission,
        startUploads,
        startFolderUpload,
        pauseJob,
        resumeJob,
        retryJob,
        retryAllFailed,
        dismissJob,
        cancelJob,
        cancelAll,
        clearCompleted,
        subscribeComplete,
      }}
    >
      {children}
    </UploadContext.Provider>
  );
}

export function useUpload() {
  return useContext(UploadContext);
}
