import React, { useEffect, useState } from 'react';
import {
  X,
  Share2,
  Download,
  Star,
  Loader2,
  FileText,
  ExternalLink,
  RotateCw,
  AlertTriangle,
} from 'lucide-react';
import { formatBytes, getFileKind } from '../../utils/format';

export default function MediaPlayerModal({ file, onClose, onShare, onToggleStar }) {
  const [buffering, setBuffering] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    setBuffering(true);
    setLoadError(false);
    setRetryKey(0);
  }, [file?.id]);

  if (!file) return null;

  const kind = getFileKind(file.mime_type);
  const isPdf = file.mime_type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const isHtml = file.mime_type === 'text/html' || /\.(html|htm)$/i.test(file.name);
  const isText = !isHtml && (file.mime_type?.startsWith('text/') || /\.(txt|md|json|csv|log)$/i.test(file.name));

  const streamUrl = `/api/stream/${file.id}${retryKey ? `?r=${retryKey}` : ''}`;
  const downloadUrl = `/api/download/${file.id}`;

  const renderErrorFallback = (msg) => (
    <div className="max-w-md w-full p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
      <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
      <div className="text-sm font-semibold text-white">{msg}</div>
      <div className="text-xs text-slate-400">
        {file.name} • {formatBytes(file.size)}
      </div>
      <div className="flex items-center justify-center gap-2.5">
        <button
          onClick={() => {
            setLoadError(false);
            setBuffering(true);
            setRetryKey((k) => k + 1);
          }}
          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <RotateCw className="w-3.5 h-3.5" />
          Retry
        </button>
        <a
          href={downloadUrl}
          className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" />
          Download
        </a>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/95 flex flex-col">
      {/* Top Bar */}
      <div className="h-14 px-3 sm:px-5 border-b border-slate-800 bg-[#080d1a] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="px-2 py-0.5 rounded bg-blue-600/20 text-blue-400 text-[10px] font-bold uppercase shrink-0">
            {isPdf ? 'PDF' : isHtml ? 'HTML' : kind}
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
      <div className="flex-1 flex flex-col items-center justify-center p-2 sm:p-5 relative overflow-hidden">
        {loadError ? (
          renderErrorFallback('Unable to load preview')
        ) : kind === 'video' ? (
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
              key={retryKey}
              controls
              autoPlay
              playsInline
              src={streamUrl}
              onLoadStart={() => setBuffering(true)}
              onWaiting={() => setBuffering(true)}
              onCanPlay={() => setBuffering(false)}
              onPlaying={() => setBuffering(false)}
              onError={() => {
                setBuffering(false);
                setLoadError(true);
              }}
              className="w-full max-h-[82vh] rounded-xl bg-black shadow-2xl"
            />
          </div>
        ) : kind === 'audio' ? (
          <div className="w-full max-w-md p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
            <div className="text-sm font-semibold text-white break-all">{file.name}</div>
            <audio
              key={retryKey}
              controls
              autoPlay
              src={streamUrl}
              onCanPlay={() => setBuffering(false)}
              onError={() => setLoadError(true)}
              className="w-full"
            />
          </div>
        ) : kind === 'photo' ? (
          <div className="relative flex items-center justify-center max-w-full max-h-[84vh]">
            {buffering && (
              <div className="flex items-center gap-2 text-slate-300 text-xs">
                <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
                Loading image...
              </div>
            )}
            <img
              key={retryKey}
              src={streamUrl}
              alt={file.name}
              onLoad={() => setBuffering(false)}
              onError={() => {
                setBuffering(false);
                setLoadError(true);
              }}
              className={`max-w-full max-h-[84vh] object-contain rounded-lg ${buffering ? 'hidden' : 'block'}`}
            />
          </div>
        ) : isPdf || isHtml || isText ? (
          <div className="w-full max-w-5xl flex flex-col h-[84vh] gap-2.5">
            {/* Helpful action bar especially for mobile browsers where inline PDF iframes are restricted */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs">
              <span className="text-slate-300">
                {isPdf
                  ? 'If your mobile browser cannot display PDF inline, tap Open in Browser:'
                  : isHtml
                  ? 'HTML Preview (Sandboxed):'
                  : 'Text Document Preview:'}
              </span>
              <div className="flex items-center gap-2">
                <a
                  href={streamUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open in Browser
                </a>
                <a
                  href={downloadUrl}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
              </div>
            </div>
            <iframe
              key={retryKey}
              src={streamUrl}
              title={file.name}
              sandbox={isHtml ? 'allow-same-origin' : undefined}
              className="w-full flex-1 rounded-xl bg-white"
            />
          </div>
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
