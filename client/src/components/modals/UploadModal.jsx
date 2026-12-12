import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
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
  SlidersHorizontal,
} from 'lucide-react';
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
    conflictCount,
    maxConcurrentUploads,
    notifPermission,
    requestNotificationPermission,
    startUploads,
    startFolderUpload,
    pauseJob,
    resumeJob,
    retryJob,
    retryAllFailed,
    resolveConflict,
    resolveAllConflicts,
    dismissJob,
    cancelJob,
    cancelAll,
    clearCompleted,
  } = useUpload();

  const { showToast } = useToast();
  const [dragOver, setDragOver] = useState(false);
  const [renameInputs, setRenameInputs] = useState({});
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);

  if (!open) return null;

  const handleDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      const { files, hasDirectory } = await readDroppedEntries(e.dataTransfer.items);
      if (files.length > 0) {
        if (hasDirectory) {
          startFolderUpload(files, folderId);
        } else {
          startUploads(files, folderId);
        }
        return;
      }
    }
    if (e.dataTransfer.files?.length) {
      startUploads(e.dataTransfer.files, folderId);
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
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>Resumable zero-disk streaming • Up to 2.0 GB/file</span>
              <Link
                to="/settings?tab=transfers"
                onClick={onClose}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 font-semibold hover:underline"
              >
                <SlidersHorizontal className="w-3 h-3" />
                Max {maxConcurrentUploads} parallel
              </Link>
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
              if (e.target.files?.length) startUploads(e.target.files, folderId);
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

            {conflictCount > 1 && (
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300/70 dark:border-amber-600/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-amber-800 dark:text-amber-300 inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  {conflictCount} duplicates paused
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => resolveAllConflicts('rename')}
                    className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold"
                  >
                    Rename All
                  </button>
                  <button
                    type="button"
                    onClick={() => resolveAllConflicts('replace')}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold"
                  >
                    Replace All (Instant)
                  </button>
                  <button
                    type="button"
                    onClick={() => resolveAllConflicts('cancel')}
                    className="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold"
                  >
                    Remove All
                  </button>
                </div>
              </div>
            )}

            {queue.map((job) => {
              const isConflict = job.status === 'conflict';
              const renameValue =
                renameInputs[job.localId] ?? job.conflict?.suggestedName ?? job.name;
              return (
              <div
                key={job.localId}
                className={`p-3 rounded-xl border space-y-2 ${
                  isConflict
                    ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-400/70 dark:border-amber-500/50'
                    : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700/80'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {isConflict ? (
                      <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    ) : (
                      <File className="w-4 h-4 text-blue-500 shrink-0" />
                    )}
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
                    {isConflict ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                        {job.conflict?.type === 'folder' ? 'Duplicate Folder' : 'Duplicate File'}
                      </span>
                    ) : job.status === 'done' ? (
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

                {isConflict ? (
                  <div className="space-y-2 pt-1">
                    <div className="text-[11px] text-amber-800 dark:text-amber-300">
                      {job.conflict?.type === 'folder'
                        ? 'Folder already exists in destination — upload is paused. Choose an action:'
                        : `Already exists in "${job.conflict?.existingFolderName || 'My Drive (Root)'}" — Replace instantly (no re-upload) or Rename:`}
                    </div>
                    <input
                      type="text"
                      value={renameValue}
                      onChange={(e) =>
                        setRenameInputs((prev) => ({ ...prev, [job.localId]: e.target.value }))
                      }
                      placeholder="New name..."
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-amber-300 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => resolveConflict(job.localId, 'rename', renameValue)}
                        className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold"
                      >
                        Rename &amp; Upload
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveConflict(job.localId, 'replace')}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold"
                      >
                        {job.conflict?.type === 'folder' ? 'Replace Existing' : 'Replace (Instant)'}
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveConflict(job.localId, 'cancel')}
                        className="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-700 hover:bg-rose-600 hover:text-white text-slate-700 dark:text-slate-200 text-[11px] font-semibold transition"
                      >
                        Remove / Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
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
                  </>
                )}
              </div>
              );
            })}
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
