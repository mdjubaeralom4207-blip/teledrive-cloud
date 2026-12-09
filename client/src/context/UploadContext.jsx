import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { useToast } from './ToastContext';

const UploadContext = createContext(null);

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB = 8 * 512 KB (aligned to Telegram MTProto part size)
const CHUNK_CONCURRENCY = 2;
const MAX_CONCURRENT_FILES = 2;
const MAX_CHUNK_RETRIES = 4;

export function UploadProvider({ children }) {
  const { showToast } = useToast();
  const [queue, setQueue] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const listenersRef = useRef(new Set());
  const cancelledRef = useRef(new Set());
  const pendingTasksRef = useRef([]);
  const runningCountRef = useRef(0);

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
          try {
            errMsg = JSON.parse(xhr.responseText)?.error || errMsg;
          } catch {}
          reject(new Error(errMsg));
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
        attempt += 1;
        if (attempt > MAX_CHUNK_RETRIES || cancelledRef.current.has(localId)) {
          throw err;
        }
        onProgress(0);
        updateJob(localId, {
          phase: `Retrying chunk ${chunkIndex + 1} (${attempt}/${MAX_CHUNK_RETRIES})...`,
        });
        await new Promise((r) => setTimeout(r, Math.min(6000, 1000 * attempt)));
      }
    }
  };

  const processFile = useCallback(
    async (localId, file, folderId) => {
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      let uploadId = null;

      try {
        updateJob(localId, { phase: 'Initializing Cloud Stream' });
        const initRes = await apiFetch('/files/upload/init', {
          method: 'POST',
          body: {
            folderId: folderId || null,
            name: file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            totalChunks,
            chunkSize: CHUNK_SIZE,
          },
        });
        uploadId = initRes.uploadId;
        updateJob(localId, { uploadId, phase: 'Uploading directly to Cloud' });

        const startTime = Date.now();
        const chunkBytes = new Map();

        const reportProgress = () => {
          let totalUploaded = 0;
          for (const v of chunkBytes.values()) totalUploaded += v;
          totalUploaded = Math.min(file.size, totalUploaded);

          const elapsedSec = Math.max(0.25, (Date.now() - startTime) / 1000);
          const speedBps = totalUploaded / elapsedSec;
          const pct = file.size > 0 ? Math.min(99, Math.round((totalUploaded / file.size) * 100)) : 100;
          const remainingBytes = Math.max(0, file.size - totalUploaded);
          const etaSec = speedBps > 0 ? Math.round(remainingBytes / speedBps) : 0;

          updateJob(localId, {
            uploadedBytes: totalUploaded,
            percent: pct,
            speedBps,
            etaSec,
          });
        };

        let nextChunkIdx = 0;
        const worker = async () => {
          while (true) {
            if (cancelledRef.current.has(localId)) return;
            const idx = nextChunkIdx;
            nextChunkIdx += 1;
            if (idx >= totalChunks) return;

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

        const compRes = await apiFetch(`/files/upload/${uploadId}/complete`, { method: 'POST' });

        if (compRes.status === 'done') {
          updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: compRes.file });
          notifyComplete(compRes.file);
          showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
          return;
        }

        // Poll if finalizing asynchronously
        let done = false;
        while (!done && !cancelledRef.current.has(localId)) {
          await new Promise((r) => setTimeout(r, 800));
          const st = await apiFetch(`/files/upload/${uploadId}/status`);
          if (st.status === 'done') {
            done = true;
            updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: st.file });
            notifyComplete(st.file);
            showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
          } else if (st.status === 'error') {
            throw new Error(st.error || 'Cloud transfer failed');
          }
        }
      } catch (err) {
        if (uploadId && cancelledRef.current.has(localId)) {
          await apiFetch(`/files/upload/${uploadId}`, { method: 'DELETE' }).catch(() => {});
        }
        if (!cancelledRef.current.has(localId)) {
          updateJob(localId, { status: 'error', phase: err.message || 'Upload failed', error: err.message });
          showToast(`Upload failed (${file.name}): ${err.message}`, 'error');
        }
      }
    },
    [notifyComplete, showToast, updateJob]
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

  // Full Folder Upload (creates nested subfolders top-down then queues all files)
  const startFolderUpload = useCallback(
    async (fileList, rootParentFolderId = null) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;

      const folderCache = new Map(); // relativeDirPath -> folderId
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
          const created = await apiFetch('/folders', {
            method: 'POST',
            body: { name: segment, color: '#2563eb', parentId },
          });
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
        notifyComplete(null); // refresh folders in workspace right away
        enqueueItems(items);
      } catch (err) {
        showToast(err.message || 'Failed to prepare folder upload', 'error');
      }
    },
    [enqueueItems, notifyComplete, showToast]
  );

  const cancelJob = useCallback(
    async (localId) => {
      cancelledRef.current.add(localId);
      pendingTasksRef.current = pendingTasksRef.current.filter((t) => t.localId !== localId);
      const target = queue.find((j) => j.localId === localId);
      if (target?.uploadId) {
        await apiFetch(`/files/upload/${target.uploadId}`, { method: 'DELETE' }).catch(() => {});
      }
      setQueue((prev) => prev.filter((j) => j.localId !== localId));
    },
    [queue]
  );

  const cancelAll = useCallback(async () => {
    const active = queue.filter((j) => j.status === 'uploading');
    pendingTasksRef.current = [];
    for (const j of active) {
      cancelledRef.current.add(j.localId);
      if (j.uploadId) {
        await apiFetch(`/files/upload/${j.uploadId}`, { method: 'DELETE' }).catch(() => {});
      }
    }
    setQueue((prev) => prev.filter((j) => j.status === 'done'));
  }, [queue]);

  const clearCompleted = useCallback(() => {
    setQueue((prev) => prev.filter((j) => j.status === 'uploading'));
  }, []);

  const activeCount = queue.filter((j) => j.status === 'uploading').length;

  return (
    <UploadContext.Provider
      value={{
        queue,
        activeCount,
        isModalOpen,
        setIsModalOpen,
        startUploads,
        startFolderUpload,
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
