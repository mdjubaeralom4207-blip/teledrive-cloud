import React, { useRef, useState } from 'react';
import { X, UploadCloud, FolderUp, File, CheckCircle2, AlertCircle, Trash2 } from 'lucide-react';
import { useUpload } from '../../context/UploadContext';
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
            reader.readEntries((batch) => {
              if (!batch || batch.length === 0) return resolve(all);
              all.push(...batch);
              step();
            }, () => resolve(all));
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
    startUploads,
    startFolderUpload,
    cancelJob,
    cancelAll,
    clearCompleted,
  } = useUpload();
  const [dragOver, setDragOver] = useState(false);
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
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Zero-disk parallel streaming • Up to 2.0 GB per file
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-white p-1"
          >
            <X className="w-4 h-4" />
          </button>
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
            Supports videos, photos, PDFs, HTML, audio &amp; nested folders up to 2GB per file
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
              onClick={() => folderInputRef.current?.click()}
              className="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 transition"
            >
              <FolderUp className="w-3.5 h-3.5 text-blue-500" />
              Upload Folder
            </button>
          </div>
        </div>

        {/* Queue */}
        {queue.length > 0 && (
          <div className="mt-4 flex-1 overflow-y-auto space-y-2.5 pr-1">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
              <span>Queue ({queue.length} {queue.length === 1 ? 'file' : 'files'})</span>
              <div className="flex items-center gap-3">
                {activeCount > 0 && (
                  <button onClick={cancelAll} className="text-rose-500 hover:underline">
                    Cancel All
                  </button>
                )}
                {queue.some((q) => q.status !== 'uploading') && (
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
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {job.status === 'done' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Done
                      </span>
                    ) : job.status === 'error' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-500">
                        <AlertCircle className="w-3.5 h-3.5" /> Error
                      </span>
                    ) : (
                      <>
                        <span className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                          {job.percent}%
                        </span>
                        <button
                          onClick={() => cancelJob(job.localId)}
                          className="text-slate-400 hover:text-rose-500"
                          title="Cancel"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {job.status === 'uploading' && (
                  <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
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
