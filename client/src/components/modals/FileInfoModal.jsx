import React from 'react';
import { X, Info } from 'lucide-react';
import { formatBytes, formatDateShort, formatDuration } from '../../utils/format';

export default function FileInfoModal({ file, onClose }) {
  if (!file) return null;

  const dur = formatDuration(file.duration);

  const rows = [
    ['File Name', file.name],
    ['Size', formatBytes(file.size)],
    ['MIME Type', file.mime_type || 'Unknown'],
    ['Storage Backend', file.storage_type === 'telegram_import' ? 'Telegram Cloud Stream (Imported)' : file.storage_type === 'telegram' ? 'Telegram MTProto Cloud' : 'Server Local Storage'],
    ['Link Access', file.share_access === 'public' ? 'Public (Anyone with link)' : 'Restricted'],
    ['Created', formatDateShort(file.created_at)],
    ...(dur ? [['Duration', dur]] : []),
    ...(file.tg_channel_username ? [['Source Channel', `@${file.tg_channel_username}`]] : []),
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">File Info &amp; Details</h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map(([label, val]) => (
            <div key={label} className="py-2.5 flex items-start justify-between gap-4 text-xs">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-right break-all">
                {val}
              </span>
            </div>
          ))}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
