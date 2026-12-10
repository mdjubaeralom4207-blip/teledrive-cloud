import React, { useRef, useState } from 'react';
import {
  X,
  UploadCloud,
  FolderUp,
  File,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Bell,
  AlertTriangle,
  Smartphone,
  Pause,
  Play,
  RotateCw,
} from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useUpload } from '../../context/UploadContext';
import { useToast } from '../../context/ToastContext';
import {
  isNativeApp,
  nativePickBackgroundUpload,
  nativePickAndUploadFolder,
} from '../../utils/nativeBridge';
import { formatBytes } from '../../utils/format';

async function readDroppedEntries(dataTransferItems) {
  const files = [];
  let hasDirectory = false;

  const traverseEntry = async (entry, prefix = '') => {
    if (!entry) return;
    if (entry.isFile) {
      await new Promise((resolve) => {
        entry.file(
          (f) => {
            const rel = prefix ? `${prefix}/${f.name}` : f.name;
            Object.defineProperty(f, '_relativePath', { value: rel, configurable: true });
            files.push(f);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      hasDirectory = true;
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const readAll = () =>
        new Promise((resolve) => {
          const all = [];
          const step = () => {
            reader.readEntries(
              (batch) => {
                if (!batch || batch.length === 0) return resolve(all);
                all.push(...batch);
                step();
              },
              () => resolve(all)
            );
          };
          step();
        });
      const children = await readAll();
      for (const child of children) {
        await traverseEntry(child, nextPrefix);
      }
    }
  };

  const entries = [];
  for (const item of Array.from(dataTransferItems || [])) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  for (const entry of entries) {
    await traverseEntry(entry, '');
  }
  return { files, hasDirectory };
}

export default function UploadModal({ open, onClose, folderId }) {
  const {
    queue,
    activeCount,
    failedCount,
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
  } = useUpload();

  const { showToast } = useToast();
  const [dragOver, setDragOver] = useState(false);
  const [duplicatePrompt, setDuplicatePrompt] = useState(null); // { files, duplicates }
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);

  if (!open) return null;

  const checkAndStartFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    try {
      const res = await apiFetch('/files/check-duplicates', {
        method: 'POST',
        body: { folderId: folderId || null, names: files.map((f) => f.name) },
      });
      if (res.duplicates?.length > 0) {
        setDuplicatePrompt({ files, duplicates: res.duplicates });
        return;
      }
    } catch {
      // proceed if check fails
    }

    startUploads(files, folderId);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      const { files, hasDirectory } = await readDroppedEntries(e.dataTransfer.items);
      if (files.length > 0) {
        if (hasDirectory) {
          startFolderUpload(files, folderId);
        } else {
          checkAndStartFiles(files);
        }
        return;
      }
    }
    if (e.dataTransfer.files?.length) {
      checkAndStartFiles(e.dataTransfer.files);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 sm:p-6 max-h-[88vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              Upload Files &amp; Folders to Cloud
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Resumable zero-disk streaming • Real thumbnails • Up to 2.0 GB/file
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {notifPermission === 'default' && (
              <button
                type="button"
                onClick={requestNotificationPermission}
                className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 text-[11px] font-semibold inline-flex items-center gap-1 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                title="Show OS upload notifications"
              >
                <Bell className="w-3 h-3" />
                Notify Me
              </button>
            )}
            <button
              onClick={onClose}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-white p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Duplicate Warning Banner */}
        {duplicatePrompt && (
          <div className="mb-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 text-xs space-y-2">
            <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300 font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {duplicatePrompt.duplicates.length} file(s) already exist in this folder:{' '}
                {duplicatePrompt.duplicates.slice(0, 3).join(', ')}
                {duplicatePrompt.duplicates.length > 3 ? '...' : ''}
              </span>
            </div>
            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => {
                  const dupSet = new Set(duplicatePrompt.duplicates.map((d) => d.toLowerCase()));
                  const filtered = duplicatePrompt.files.filter(
                    (f) => !dupSet.has(f.name.toLowerCase())
                  );
                  setDuplicatePrompt(null);
                  if (filtered.length > 0) startUploads(filtered, folderId);
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-semibold"
              >
                Skip Duplicates
              </button>
              <button
                type="button"
                onClick={() => {
                  const allFiles = duplicatePrompt.files;
                  setDuplicatePrompt(null);
                  startUploads(allFiles, folderId);
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold"
              >
                Upload Anyway
              </button>
            </div>
          </div>
        )}

        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`border-2 border-dashed rounded-2xl p-5 text-center transition ${
            dragOver
              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/30'
              : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) checkAndStartFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            webkitdirectory=""
            directory=""
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) startFolderUpload(e.target.files, folderId);
              e.target.value = '';
            }}
          />

          <div className="w-11 h-11 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto mb-2.5">
            <UploadCloud className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Drag &amp; drop files or an entire folder here
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 mb-4">
            If Wi-Fi drops mid-upload, re-selecting the same file resumes automatically!
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              Choose Files
            </button>
            <button
              type="button"
              onClick={async () => {
                if (isNativeApp()) {
                  try {
                    const res = await nativePickAndUploadFolder(folderId || '');
                    if (res?.unsupported) {
                      showToast(
                        'Please install TeleDrive APK v2.1 to upload folders on mobile.',
                        'info',
                        5000
                      );
                    } else if (res?.started) {
                      showToast(
                        `Uploading folder "${res.folderName || 'Selected Folder'}" in background...`,
                        'success'
                      );
                    }
                  } catch (err) {
                    showToast(err?.message || 'Failed to pick folder', 'error');
                  }
                } else {
                  folderInputRef.current?.click();
                }
              }}
              className="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 transition"
            >
              <FolderUp className="w-3.5 h-3.5 text-blue-500" />
              Upload Folder
            </button>
            {isNativeApp() && (
              <button
                type="button"
                onClick={async () => {
                  const res = await nativePickBackgroundUpload(folderId || '');
                  if (res?.started) {
                    showToast(
                      `Background upload started for ${res.count} file(s)! Check your notification bar.`,
                      'success'
                    );
                    onClose();
                  }
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition"
              >
                <Smartphone className="w-3.5 h-3.5" />
                Background Upload (Survives App Close)
              </button>
            )}
          </div>
        </div>

        {/* Queue */}
        {queue.length > 0 && (
          <div className="mt-4 flex-1 overflow-y-auto space-y-2.5 pr-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
              <span>
                Queue ({queue.length} {queue.length === 1 ? 'file' : 'files'})
              </span>
              <div className="flex items-center gap-3">
                {failedCount > 0 && (
                  <button
                    type="button"
                    onClick={retryAllFailed}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-semibold transition"
                  >
                    <RotateCw className="w-3 h-3" />
                    Retry All Failed ({failedCount})
                  </button>
                )}
                {activeCount > 0 && (
                  <button onClick={cancelAll} className="text-rose-500 hover:underline">
                    Cancel All
                  </button>
                )}
                {queue.some((q) => q.status === 'done') && (
                  <button onClick={clearCompleted} className="text-slate-400 hover:text-slate-600">
                    Clear Done
                  </button>
                )}
              </div>
            </div>

            {queue.map((job) => (
              <div
                key={job.localId}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <File className="w-4 h-4 text-blue-500 shrink-0" />
                    <span
                      title={job.displayPath || job.name}
                      className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate"
                    >
                      {job.displayPath || job.name}
                    </span>
                    {job.source === 'native' && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-400 text-[10px] font-semibold">
                        Native BG
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {job.status === 'done' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Done
                      </span>
                    ) : job.status === 'error' ? (
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-500">
                          <AlertCircle className="w-3.5 h-3.5" /> Error
                        </span>
                        <button
                          type="button"
                          onClick={() => retryJob(job.localId)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold transition"
                          title="Retry upload"
                        >
                          <RotateCw className="w-3 h-3" />
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => dismissJob(job.localId)}
                          className="p-1 rounded-md text-slate-400 hover:text-rose-500"
                          title="Remove from queue"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <span
                          className={`text-[11px] font-semibold ${
                            job.status === 'paused'
                              ? 'text-amber-500'
                              : 'text-blue-600 dark:text-blue-400'
                          }`}
                        >
                          {job.status === 'paused' ? `Paused ${job.percent}%` : `${job.percent}%`}
                        </span>
                        {job.status === 'paused' ? (
                          <button
                            onClick={() => resumeJob(job.localId)}
                            className="p-1 rounded-md text-emerald-500 hover:bg-emerald-500/10"
                            title="Resume upload"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            onClick={() => pauseJob(job.localId)}
                            className="p-1 rounded-md text-amber-500 hover:bg-amber-500/10"
                            title="Pause upload"
                          >
                            <Pause className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => cancelJob(job.localId)}
                          className="p-1 rounded-md text-slate-400 hover:text-rose-500"
                          title="Cancel"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {(job.status === 'uploading' || job.status === 'paused') && (
                  <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        job.status === 'paused' ? 'bg-amber-500' : 'bg-blue-600'
                      }`}
                      style={{ width: `${job.percent}%` }}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    {formatBytes(job.uploadedBytes)} of {formatBytes(job.size)}
                    {job.status === 'uploading' && job.speedBps > 0 && ` • ${formatBytes(job.speedBps)}/s`}
                  </span>
                  <span className="truncate ml-2">{job.phase}</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Footer */}
        <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2.5">
          {activeCount > 0 ? (
            <button
              onClick={onClose}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-md shadow-blue-600/25 transition"
            >
              Keep Uploading in Background
            </button>
          ) : (
            <button
              onClick={onClose}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-md shadow-blue-600/25 transition"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
