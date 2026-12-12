import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  PictureInPicture2,
  Captions,
  RotateCcw,
  RotateCw as ForwardIcon,
  Settings,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { formatBytes, formatDuration, getFileKind } from '../../utils/format';
import {
  isNativeApp,
  nativeStartDownload,
  hasNativeDirectDownload,
} from '../../utils/nativeBridge';
import {
  registerFilesForStreaming,
  downloadTelegramFileFallback,
  downloadTelegramFileToNative,
} from '../../telegram/browserStream';
import {
  getDirectStreamUrl,
  getDirectDownloadUrl,
  isDirectStreamSwReady,
} from '../../telegram/swStreamBridge';

function convertSrtToVtt(srtText) {
  const normalized = String(srtText || '')
    .replace(/\r+/g, '')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${normalized}`;
}

function getSavedPosition(fileId) {
  try {
    const map = JSON.parse(localStorage.getItem('td_playback_pos') || '{}');
    return Number(map[fileId] || 0);
  } catch {
    return 0;
  }
}

function savePosition(fileId, seconds, duration) {
  try {
    const map = JSON.parse(localStorage.getItem('td_playback_pos') || '{}');
    if (duration > 0 && seconds / duration > 0.95) {
      delete map[fileId];
    } else if (seconds > 5) {
      map[fileId] = Math.floor(seconds);
    }
    localStorage.setItem('td_playback_pos', JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export default function MediaPlayerModal({
  file,
  files = [],
  onSelectFile,
  onClose,
  onShare,
  onToggleStar,
  streamUrlOverride,
  downloadUrlOverride,
  getStreamUrl,
  getDownloadUrl,
}) {
  const [buffering, setBuffering] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [dragOffset, setDragOffset] = useState(0);

  // Video Pro controls state
  const videoRef = useRef(null);
  const subInputRef = useRef(null);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [subtitleUrl, setSubtitleUrl] = useState(null);
  const subtitleUrlRef = useRef(null);
  const [subtitleLabel, setSubtitleLabel] = useState('');
  const [resumedFrom, setResumedFrom] = useState(0);
  const [streamChunkMb, setStreamChunkMb] = useState(() => {
    try {
      const saved = localStorage.getItem('td_stream_chunk_mb');
      if (saved === '4' || saved === '12' || saved === '32') return saved;
      if (saved === '1') return '4';
      if (saved === '8') return '32';
      return '12';
    } catch {
      return '12';
    }
  });
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [nativeResLabel, setNativeResLabel] = useState('');
  const didResumeRef = useRef(false);
  const pendingSeekRef = useRef(null);
  const lastSaveRef = useRef(0);
  const swipeRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    lockedHorizontal: false,
    rejected: false,
  });

  const currentIndex =
    Array.isArray(files) && file ? files.findIndex((f) => f.id === file.id) : -1;
  const canNavigate =
    typeof onSelectFile === 'function' && currentIndex >= 0 && files.length > 1;
  const hasPrev = canNavigate && currentIndex > 0;
  const hasNext = canNavigate && currentIndex < files.length - 1;

  const resolveBaseStream = useCallback(
    (targetFile) => {
      if (!targetFile) return '';
      if (typeof getStreamUrl === 'function') return getStreamUrl(targetFile);
      if (file && targetFile.id === file.id && streamUrlOverride) return streamUrlOverride;
      return getDirectStreamUrl(targetFile);
    },
    [file, getStreamUrl, streamUrlOverride]
  );

  const resolveDownloadUrl = useCallback(
    (targetFile) => {
      if (!targetFile) return '';
      if (typeof getDownloadUrl === 'function') return getDownloadUrl(targetFile);
      if (file && targetFile.id === file.id && downloadUrlOverride) return downloadUrlOverride;
      return getDirectDownloadUrl(targetFile);
    },
    [file, getDownloadUrl, downloadUrlOverride]
  );

  useEffect(() => {
    const list = Array.isArray(files) && files.length ? files : file ? [file] : [];
    if (list.length) {
      registerFilesForStreaming(list);
    }
  }, [file, files]);

  const goToIndex = useCallback(
    (nextIdx) => {
      if (!canNavigate || nextIdx < 0 || nextIdx >= files.length) return;
      const v = videoRef.current;
      if (v && file) {
        savePosition(file.id, v.currentTime, v.duration || 0);
      }
      setDragOffset(0);
      onSelectFile(files[nextIdx]);
    },
    [canNavigate, files, file, onSelectFile]
  );

  const goPrev = useCallback(() => {
    if (hasPrev) goToIndex(currentIndex - 1);
  }, [hasPrev, goToIndex, currentIndex]);

  const goNext = useCallback(() => {
    if (hasNext) goToIndex(currentIndex + 1);
  }, [hasNext, goToIndex, currentIndex]);

  useEffect(() => {
    subtitleUrlRef.current = subtitleUrl;
  }, [subtitleUrl]);

  useEffect(() => {
    return () => {
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setBuffering(true);
    setLoadError(false);
    setRetryKey(0);
    setDragOffset(0);
    setPlaybackRate(1);
    setResumedFrom(0);
    setNativeResLabel('');
    setQualityMenuOpen(false);
    didResumeRef.current = false;
    pendingSeekRef.current = null;
    lastSaveRef.current = 0;
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setSubtitleUrl(null);
    setSubtitleLabel('');
  }, [file?.id]);

  // Preload adjacent photos for instant swipe transitions
  useEffect(() => {
    if (!canNavigate) return;
    const neighbors = [files[currentIndex - 1], files[currentIndex + 1]].filter(Boolean);
    neighbors.forEach((n) => {
      if (getFileKind(n.mime_type) === 'photo') {
        const img = new Image();
        img.src = resolveBaseStream(n);
      }
    });
  }, [canNavigate, currentIndex, files, resolveBaseStream]);

  // Keyboard shortcuts for media player & gallery navigation
  useEffect(() => {
    if (!file) return undefined;
    const kindForKey = getFileKind(file.mime_type);
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

      if ((e.shiftKey && e.key === 'ArrowLeft') || e.key === '[') {
        if (canNavigate) {
          e.preventDefault();
          goPrev();
        }
        return;
      }
      if ((e.shiftKey && e.key === 'ArrowRight') || e.key === ']') {
        if (canNavigate) {
          e.preventDefault();
          goNext();
        }
        return;
      }

      if (kindForKey !== 'video') {
        if (e.key === 'ArrowLeft' && canNavigate) {
          e.preventDefault();
          goPrev();
          return;
        }
        if (e.key === 'ArrowRight' && canNavigate) {
          e.preventDefault();
          goNext();
          return;
        }
      }

      const v = videoRef.current;
      if (!v) return;

      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
      } else if (e.key.toLowerCase() === 'm') {
        v.muted = !v.muted;
      } else if (e.key.toLowerCase() === 'f') {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else v.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [file, onClose, canNavigate, goPrev, goNext]);

  if (!file) return null;

  const kind = getFileKind(file.mime_type);
  const isPdf = file.mime_type === 'application/pdf' || /\.pdf$/i.test(file.name);
  const isHtml = file.mime_type === 'text/html' || /\.(html|htm)$/i.test(file.name);
  const isText =
    !isHtml && (file.mime_type?.startsWith('text/') || /\.(txt|md|json|csv|log)$/i.test(file.name));

  const baseStream = resolveBaseStream(file);
  const streamParams = [];
  if (kind === 'video') streamParams.push(`chunkMb=${streamChunkMb}`);
  if (retryKey) streamParams.push(`r=${retryKey}`);
  const streamUrl = streamParams.length
    ? `${baseStream}${baseStream.includes('?') ? '&' : '?'}${streamParams.join('&')}`
    : baseStream;
  const downloadUrl = resolveDownloadUrl(file);

  const handleTouchStart = (e) => {
    if (!canNavigate || e.touches.length !== 1) return;
    const target = e.target;
    if (target?.closest?.('button, a, input, select, audio, [data-no-swipe]')) return;
    const vid = target?.closest?.('video');
    if (vid) {
      const rect = vid.getBoundingClientRect();
      if (e.touches[0].clientY >= rect.bottom - 65) return;
    }
    swipeRef.current = {
      active: true,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      startTime: Date.now(),
      lockedHorizontal: false,
      rejected: false,
    };
  };

  const handleTouchMove = (e) => {
    const s = swipeRef.current;
    if (!s.active || s.rejected) return;
    if (e.touches.length !== 1) {
      s.rejected = true;
      setDragOffset(0);
      return;
    }
    const dx = e.touches[0].clientX - s.startX;
    const dy = e.touches[0].clientY - s.startY;
    if (!s.lockedHorizontal) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
        s.rejected = true;
        setDragOffset(0);
        return;
      }
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        s.lockedHorizontal = true;
      } else {
        return;
      }
    }
    const atEdge = (dx > 0 && !hasPrev) || (dx < 0 && !hasNext);
    const clamped = atEdge ? dx * 0.22 : Math.max(-180, Math.min(180, dx));
    setDragOffset(clamped);
  };

  const handleTouchEnd = (e) => {
    const s = swipeRef.current;
    if (!s.active) return;
    const locked = s.lockedHorizontal;
    const dx =
      e.changedTouches && e.changedTouches[0]
        ? e.changedTouches[0].clientX - s.startX
        : dragOffset;
    const elapsed = Date.now() - s.startTime;
    s.active = false;
    setDragOffset(0);
    if (!locked) return;
    const committed = Math.abs(dx) > 60 || (Math.abs(dx) > 35 && elapsed < 260);
    if (!committed) return;
    if (dx < 0 && hasNext) {
      goNext();
    } else if (dx > 0 && hasPrev) {
      goPrev();
    }
  };

  const handleDownloadClick = (e) => {
    if (isNativeApp()) {
      e.preventDefault();
      if (
        !downloadUrlOverride &&
        typeof getDownloadUrl !== 'function' &&
        file?.storage_type !== 'local'
      ) {
        const dlFn = hasNativeDirectDownload()
          ? downloadTelegramFileToNative
          : downloadTelegramFileFallback;
        dlFn(file).catch(() => {});
        return;
      }
      nativeStartDownload({
        url: downloadUrl,
        fileName: file.name,
        mimeType: file.mime_type || 'application/octet-stream',
      });
      return;
    }
    if (
      !downloadUrlOverride &&
      typeof getDownloadUrl !== 'function' &&
      file?.storage_type !== 'local' &&
      !isDirectStreamSwReady()
    ) {
      e.preventDefault();
      downloadTelegramFileFallback(file).catch(() => {});
    }
  };

  const handleSelectStreamMode = (nextMb) => {
    const v = videoRef.current;
    if (v) {
      pendingSeekRef.current = {
        time: Number.isFinite(v.currentTime) ? v.currentTime : 0,
        paused: v.paused,
      };
    }
    try {
      localStorage.setItem('td_stream_chunk_mb', nextMb);
    } catch {
      // ignore storage quota errors
    }
    setStreamChunkMb(nextMb);
    setBuffering(true);
    setLoadError(false);
    setQualityMenuOpen(false);
  };

  const handleSpeedChange = (rate) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  };

  const handleTogglePiP = async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (videoRef.current?.requestPictureInPicture) {
        await videoRef.current.requestPictureInPicture();
      }
    } catch {
      // ignore PiP error
    }
  };

  const handleSubtitleFile = async (e) => {
    const subFile = e.target.files?.[0];
    e.target.value = '';
    if (!subFile) return;
    const raw = await subFile.text();
    const vtt = /\.srt$/i.test(subFile.name) ? convertSrtToVtt(raw) : raw;
    if (subtitleUrl) URL.revokeObjectURL(subtitleUrl);
    const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    setSubtitleUrl(blobUrl);
    setSubtitleLabel(subFile.name);
  };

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
          download={file.name}
          onClick={handleDownloadClick}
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
          {canNavigate && (
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-semibold tabular-nums shrink-0">
              {currentIndex + 1} / {files.length}
            </span>
          )}
          {nativeResLabel && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold shrink-0">
              {nativeResLabel}
            </span>
          )}
          <h3 className="text-xs sm:text-sm font-semibold text-white truncate">{file.name}</h3>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {onToggleStar && (
            <button
              onClick={() => onToggleStar?.(file)}
              className="p-2 rounded-lg text-slate-300 hover:text-amber-400 hover:bg-slate-800 transition"
              title="Star"
            >
              <Star className={`w-4 h-4 ${file.is_starred ? 'fill-amber-400 text-amber-400' : ''}`} />
            </button>
          )}
          {onShare && (
            <button
              onClick={() => onShare?.(file)}
              className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition"
              title="Share"
            >
              <Share2 className="w-4 h-4" />
            </button>
          )}
          <a
            href={downloadUrl}
            download={file.name}
            onClick={handleDownloadClick}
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
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className="flex-1 flex flex-col items-center justify-center p-2 sm:p-5 relative overflow-hidden touch-pan-y select-none"
      >
        {canNavigate && hasPrev && (
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous file"
            title="Previous file"
            className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 text-white items-center justify-center shadow-xl backdrop-blur-md transition"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}
        {canNavigate && hasNext && (
          <button
            type="button"
            onClick={goNext}
            aria-label="Next file"
            title="Next file"
            className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 text-white items-center justify-center shadow-xl backdrop-blur-md transition"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
        <div
          style={{
            transform: dragOffset ? `translateX(${dragOffset}px)` : undefined,
            transition: dragOffset ? 'none' : 'transform 180ms ease-out',
          }}
          className="w-full flex flex-col items-center justify-center"
        >
        {loadError ? (
          renderErrorFallback('Unable to load preview')
        ) : kind === 'video' ? (
          <div className="w-full max-w-5xl flex flex-col gap-2.5">
            <div className="relative w-full flex items-center justify-center bg-black rounded-xl overflow-hidden">
              {buffering && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 z-10 pointer-events-none gap-2.5">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                  <span className="text-xs font-medium text-slate-200">
                    Buffering Partial Stream (206)...
                  </span>
                </div>
              )}

              {resumedFrom > 5 && (
                <div className="absolute top-3 left-3 z-20 px-3 py-1.5 rounded-full bg-slate-900/90 border border-slate-700 text-[11px] text-slate-200 flex items-center gap-2">
                  <span>Resumed from {formatDuration(resumedFrom)}</span>
                  <button
                    onClick={() => {
                      if (videoRef.current) videoRef.current.currentTime = 0;
                      setResumedFrom(0);
                    }}
                    className="text-blue-400 font-semibold hover:underline"
                  >
                    Start Over
                  </button>
                </div>
              )}

              <video
                ref={videoRef}
                key={`${file.id}-${retryKey}-${streamChunkMb}`}
                controls
                autoPlay
                preload="auto"
                playsInline
                crossOrigin="anonymous"
                src={streamUrl}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  v.playbackRate = playbackRate;
                  const h = v.videoHeight || 0;
                  if (h >= 2160) setNativeResLabel('4K UHD');
                  else if (h >= 1440) setNativeResLabel('2K QHD');
                  else if (h >= 1080) setNativeResLabel('1080p HD');
                  else if (h >= 720) setNativeResLabel('720p HD');
                  else if (h >= 480) setNativeResLabel('480p');
                  else if (h > 0) setNativeResLabel(`${h}p`);

                  if (pendingSeekRef.current) {
                    const target = pendingSeekRef.current;
                    pendingSeekRef.current = null;
                    if (target.time > 0 && (!v.duration || target.time < v.duration)) {
                      v.currentTime = target.time;
                    }
                    if (!target.paused) v.play().catch(() => {});
                    return;
                  }

                  if (!didResumeRef.current) {
                    didResumeRef.current = true;
                    const saved = getSavedPosition(file.id);
                    if (saved > 5 && v.duration && saved < v.duration - 5) {
                      v.currentTime = saved;
                      setResumedFrom(saved);
                    }
                  }
                }}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  const now = Date.now();
                  if (now - lastSaveRef.current > 4000) {
                    lastSaveRef.current = now;
                    savePosition(file.id, v.currentTime, v.duration || 0);
                  }
                }}
                onLoadStart={() => setBuffering(true)}
                onWaiting={() => setBuffering(true)}
                onCanPlay={() => setBuffering(false)}
                onPlaying={() => setBuffering(false)}
                onError={() => {
                  setBuffering(false);
                  setLoadError(true);
                }}
                className="w-full max-h-[75vh] bg-black"
              >
                {subtitleUrl && (
                  <track
                    default
                    kind="subtitles"
                    src={subtitleUrl}
                    srcLang="en"
                    label={subtitleLabel || 'Subtitles'}
                  />
                )}
              </video>
            </div>

            {/* Pro Movie Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/90 border border-slate-800 text-xs">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  onClick={() => {
                    if (videoRef.current)
                      videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  -10s
                </button>
                <button
                  onClick={() => {
                    if (videoRef.current) videoRef.current.currentTime += 10;
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1"
                >
                  +10s
                  <ForwardIcon className="w-3.5 h-3.5" />
                </button>

                <div className="flex items-center gap-1 ml-1">
                  {[0.5, 1, 1.25, 1.5, 2].map((rate) => (
                    <button
                      key={rate}
                      onClick={() => handleSpeedChange(rate)}
                      className={`px-2 py-1 rounded-md font-semibold transition ${
                        playbackRate === rate
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 relative">
                <div className="relative">
                  <button
                    onClick={() => setQualityMenuOpen((v) => !v)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                    title="Stream Buffer / Quality Settings"
                  >
                    <Settings className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {streamChunkMb === '4'
                        ? 'Data Saver'
                        : streamChunkMb === '32'
                        ? 'Fast 4K'
                        : 'Auto Buffer'}
                    </span>
                  </button>
                  {qualityMenuOpen && (
                    <div className="fixed left-3 right-3 bottom-20 sm:absolute sm:left-0 sm:right-auto sm:bottom-11 sm:w-64 z-40 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl p-2 space-y-1">
                      <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center justify-between">
                        <span>Stream Mode</span>
                        {nativeResLabel && <span className="text-emerald-400">{nativeResLabel} Source</span>}
                      </div>
                      {[
                        { id: '12', title: 'Auto (12 MB Balanced)', desc: 'Best for smooth Wi-Fi & 4G playback' },
                        { id: '4', title: 'Data Saver (4 MB Low Buffer)', desc: 'Fastest start on slow mobile data' },
                        { id: '32', title: 'Fast 4K Direct (32 MB)', desc: 'Pre-buffers large windows for 1080p/4K' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => handleSelectStreamMode(opt.id)}
                          className={`w-full text-left px-2.5 py-2 rounded-lg transition ${
                            streamChunkMb === opt.id
                              ? 'bg-blue-600/20 border border-blue-500/40 text-white'
                              : 'hover:bg-slate-800 text-slate-300'
                          }`}
                        >
                          <div className="text-xs font-semibold">{opt.title}</div>
                          <div className="text-[10px] text-slate-400">{opt.desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input
                  ref={subInputRef}
                  type="file"
                  accept=".srt,.vtt"
                  hidden
                  onChange={handleSubtitleFile}
                />
                <button
                  onClick={() => subInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                >
                  <Captions className="w-3.5 h-3.5 text-blue-400" />
                  {subtitleLabel ? 'Subtitle Loaded' : 'Load .SRT / .VTT'}
                </button>
                {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
                  <button
                    onClick={handleTogglePiP}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                  >
                    <PictureInPicture2 className="w-3.5 h-3.5 text-cyan-400" />
                    PiP
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : kind === 'audio' ? (
          <div className="w-full max-w-md p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
            <div className="text-sm font-semibold text-white break-all">{file.name}</div>
            <audio
              key={`${file.id}-${retryKey}`}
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
              key={`${file.id}-${retryKey}`}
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
                  download={file.name}
                  onClick={handleDownloadClick}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
              </div>
            </div>
            <iframe
              key={`${file.id}-${retryKey}`}
              src={streamUrl}
              title={file.name}
              sandbox={isHtml ? '' : undefined}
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
              download={file.name}
              onClick={handleDownloadClick}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
            >
              <Download className="w-4 h-4" />
              Download File
            </a>
          </div>
        )}
        </div>
      </div>

      {canNavigate && (
        <div
          data-no-swipe="true"
          className="sm:hidden h-14 px-4 border-t border-slate-800 bg-[#080d1a] flex items-center justify-between gap-3 shrink-0"
        >
          <button
            type="button"
            onClick={goPrev}
            disabled={!hasPrev}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-100 text-xs font-semibold inline-flex items-center gap-1 transition"
          >
            <ChevronLeft className="w-4 h-4" />
            Prev
          </button>
          <span className="text-[11px] font-semibold text-slate-400 tabular-nums">
            {currentIndex + 1} / {files.length} • Swipe
          </span>
          <button
            type="button"
            onClick={goNext}
            disabled={!hasNext}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-35 text-slate-100 text-xs font-semibold inline-flex items-center gap-1 transition"
          >
            Next
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
