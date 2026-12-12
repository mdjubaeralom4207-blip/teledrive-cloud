import React, { useState } from 'react';
import { X, Link2, Sparkles, ArrowRight, Loader2 } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { importTelegramLinkDirect } from '../../telegram/browserClient';
import { registerFilesForStreaming } from '../../telegram/browserStream';

export default function ImportLinkModal({ open, onClose, folderId, onImported }) {
  const { showToast } = useToast();
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!url.trim()) return;
    setImporting(true);
    try {
      const res = await importTelegramLinkDirect({
        url: url.trim(),
        folderId: folderId || null,
      });
      if (res?.file) {
        registerFilesForStreaming([res.file]);
      }
      showToast(`Imported "${res.file.name}" from ${res.sourceTitle}`, 'success');
      setUrl('');
      onImported?.(res.file);
      onClose();
    } catch (err) {
      showToast(err.message || 'Failed to import Telegram link', 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Import via Cloud Stream Link
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Direct stream videos, PDFs, &amp; files from subscribed channels
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-white p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Stream / Channel Post Link
            </label>
            <input
              type="text"
              autoFocus
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://t.me/channel_name/123 or https://t.me/c/..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border-2 border-blue-500/70 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
              Tip: Copy post link from your Telegram channel or bot &amp; paste here to stream directly.
            </p>
          </div>

          <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-xs text-slate-700 dark:text-blue-200 space-y-1">
            <div className="flex items-center gap-1.5 font-bold text-blue-700 dark:text-blue-300">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Zero-Wait Instant Streaming</span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-blue-200/80">
              The media will be added to your current Drive folder instantly without downloading or
              re-uploading. You can play videos with seeking, view PDFs, and view photos directly
              inside the website!
            </p>
          </div>

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={importing || !url.trim()}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-md shadow-blue-600/25 inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {importing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Fetching Media...
                </>
              ) : (
                <>
                  Import &amp; Add to Drive
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
