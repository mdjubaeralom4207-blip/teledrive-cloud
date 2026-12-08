import React, { useState } from 'react';
import { X, Share2, Download, Star, Loader2, FileText } from 'lucide-react';
import { formatBytes, getFileKind } from '../../utils/format';

export default function MediaPlayerModal({ file, onClose, onShare, onToggleStar }) {
  const [buffering, setBuffering] = useState(true);

  if (!file) return null;

  const kind = getFileKind(file.mime_type);
  const streamUrl = `/api/stream/${file.id}`;
  const downloadUrl = `/api/download/${file.id}`;

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col">
      {/* Top Bar */}
      <div className="h-14 px-3 sm:px-5 border-b border-slate-800 bg-[#080d1a] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="px-2 py-0.5 rounded bg-blue-600/20 text-blue-400 text-[10px] font-bold uppercase shrink-0">
            {kind}
          </span>
          <h3 className="text-xs sm:text-sm font-semibold text-white truncate">{file.name}</h3>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            onClick={() => onToggleStar?.(file)}
            className="p-2 rounded-lg text-slate-300 hover:text-amber-400 hover:bg-slate-800 transition"
            title="Star"
          >
            <Star className={`w-4 h-4 ${file.is_starred ? 'fill-amber-400 text-amber-400' : ''}`} />
          </button>
          <button
            onClick={() => onShare?.(file)}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            title="Share"
          >
            <Share2 className="w-4 h-4" />
          </button>
          <a
            href={downloadUrl}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            title="Download"
          >
            <Download className="w-4 h-4" />
          </a>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Player Body */}
      <div className="flex-1 flex items-center justify-center p-2 sm:p-6 relative overflow-hidden">
        {kind === 'video' ? (
          <div className="relative w-full max-w-5xl flex items-center justify-center">
            {buffering && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 z-10 pointer-events-none gap-2.5 rounded-xl">
                <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                <span className="text-xs font-medium text-slate-200">
                  Buffering Partial Stream (206)...
                </span>
              </div>
            )}
            <video
              controls
              autoPlay
              playsInline
              src={streamUrl}
              onLoadStart={() => setBuffering(true)}
              onWaiting={() => setBuffering(true)}
              onCanPlay={() => setBuffering(false)}
              onPlaying={() => setBuffering(false)}
              className="w-full max-h-[82vh] rounded-xl bg-black shadow-2xl"
            />
          </div>
        ) : kind === 'audio' ? (
          <div className="w-full max-w-md p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
            <div className="text-sm font-semibold text-white break-all">{file.name}</div>
            <audio
              controls
              autoPlay
              src={streamUrl}
              onCanPlay={() => setBuffering(false)}
              className="w-full"
            />
          </div>
        ) : kind === 'photo' ? (
          <img
            src={streamUrl}
            alt={file.name}
            onLoad={() => setBuffering(false)}
            className="max-w-full max-h-[84vh] object-contain rounded-lg"
          />
        ) : file.mime_type === 'application/pdf' || file.mime_type?.startsWith('text/') ? (
          <iframe
            src={streamUrl}
            title={file.name}
            className="w-full max-w-5xl h-[82vh] rounded-xl bg-white"
          />
        ) : (
          <div className="max-w-md w-full p-8 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
            <FileText className="w-12 h-12 text-blue-400 mx-auto" />
            <div className="text-sm font-semibold text-white break-all">{file.name}</div>
            <div className="text-xs text-slate-400">
              {file.mime_type} • {formatBytes(file.size)}
            </div>
            <a
              href={downloadUrl}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
            >
              <Download className="w-4 h-4" />
              Download File
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
