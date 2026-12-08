import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { useToast } from './ToastContext';

const UploadContext = createContext(null);

const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB per chunk

export function UploadProvider({ children }) {
  const { showToast } = useToast();
  const [queue, setQueue] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const listenersRef = useRef(new Set());
  const cancelledRef = useRef(new Set());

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
      xhr.send(blob);
    });
  };

  const processFile = useCallback(
    async (localId, file, folderId) => {
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      let uploadId = null;

      try {
        const initRes = await apiFetch('/files/upload/init', {
          method: 'POST',
          body: {
            folderId: folderId || null,
            name: file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            totalChunks,
          },
        });
        uploadId = initRes.uploadId;
        updateJob(localId, { uploadId, phase: 'Uploading to Server' });

        const startTime = Date.now();
        let uploadedBase = 0;

        for (let idx = 0; idx < totalChunks; idx++) {
          if (cancelledRef.current.has(localId)) {
            await apiFetch(`/files/upload/${uploadId}`, { method: 'DELETE' }).catch(() => {});
            return;
          }
          const start = idx * CHUNK_SIZE;
          const end = Math.min(file.size, start + CHUNK_SIZE);
          const slice = file.slice(start, end);

          await uploadSingleChunk(uploadId, idx, slice, (loadedInChunk) => {
            const totalUploaded = uploadedBase + loadedInChunk;
            const elapsedSec = Math.max(0.2, (Date.now() - startTime) / 1000);
            const speedBps = totalUploaded / elapsedSec;
            const pct = file.size > 0 ? Math.min(100, Math.round((totalUploaded / file.size) * 100)) : 100;
            const remainingBytes = Math.max(0, file.size - totalUploaded);
            const etaSec = speedBps > 0 ? Math.round(remainingBytes / speedBps) : 0;

            updateJob(localId, {
              uploadedBytes: totalUploaded,
              percent: pct,
              speedBps,
              etaSec,
            });
          });

          uploadedBase = end;
          updateJob(localId, {
            uploadedBytes: uploadedBase,
            percent: file.size > 0 ? Math.round((uploadedBase / file.size) * 100) : 100,
          });
        }

        if (cancelledRef.current.has(localId)) return;

        updateJob(localId, { phase: 'Syncing to TeleDrive Cloud', percent: 100, cloudPercent: 5 });
        const compRes = await apiFetch(`/files/upload/${uploadId}/complete`, { method: 'POST' });

        if (compRes.status === 'done') {
          updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: compRes.file });
          notifyComplete(compRes.file);
          showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
          return;
        }

        // Poll until Telegram MTProto transfer finishes
        let done = false;
        while (!done && !cancelledRef.current.has(localId)) {
          await new Promise((r) => setTimeout(r, 900));
          const st = await apiFetch(`/files/upload/${uploadId}/status`);
          if (st.status === 'done') {
            done = true;
            updateJob(localId, { status: 'done', phase: 'Completed', cloudPercent: 100, file: st.file });
            notifyComplete(st.file);
            showToast(`${file.name} uploaded to TeleDrive Cloud`, 'success');
          } else if (st.status === 'error') {
            throw new Error(st.error || 'Cloud transfer failed');
          } else {
            updateJob(localId, {
              phase: `Syncing to TeleDrive Cloud (${st.tgProgress || 0}%)`,
              cloudPercent: st.tgProgress || 0,
            });
          }
        }
      } catch (err) {
        if (!cancelledRef.current.has(localId)) {
          updateJob(localId, { status: 'error', phase: err.message || 'Upload failed', error: err.message });
          showToast(`Upload failed: ${err.message}`, 'error');
        }
      }
    },
    [notifyComplete, showToast, updateJob]
  );

  const startUploads = useCallback(
    (fileList, folderId = null) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;

      const newJobs = files.map((file) => ({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        size: file.size,
        uploadedBytes: 0,
        percent: 0,
        cloudPercent: 0,
        speedBps: 0,
        etaSec: 0,
        status: 'uploading', // uploading | done | error | cancelled
        phase: 'Queued',
        error: null,
        uploadId: null,
        file: null,
      }));

      setQueue((prev) => [...newJobs, ...prev]);
      newJobs.forEach((job, idx) => {
        processFile(job.localId, files[idx], folderId);
      });
    },
    [processFile]
  );

  const cancelJob = useCallback(
    async (localId) => {
      cancelledRef.current.add(localId);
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
