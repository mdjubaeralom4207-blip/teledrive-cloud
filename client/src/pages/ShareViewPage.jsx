import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Download,
  Lock,
  FileText,
  Send,
  Loader2,
  CheckCircle2,
  ShieldAlert,
  KeyRound,
  Folder,
  Play,
  Music,
} from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';
import MediaPlayerModal from '../components/modals/MediaPlayerModal';
import { apiFetch } from '../api/client';
import { formatBytes, formatDateShort, getFileKind } from '../utils/format';
import { useToast } from '../context/ToastContext';

export default function ShareViewPage({ isFolder = false }) {
  const { shareToken } = useParams();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [unlockToken, setUnlockToken] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  const [file, setFile] = useState(null);
  const [folderData, setFolderData] = useState(null);
  const [folderFiles, setFolderFiles] = useState([]);
  const [folderAccessToken, setFolderAccessToken] = useState('');
  const [playerFile, setPlayerFile] = useState(null);
  const [restrictedMeta, setRestrictedMeta] = useState(null);

  const [reqName, setReqName] = useState('');
  const [reqEmail, setReqEmail] = useState('');
  const [reqSent, setReqSent] = useState(false);
  const [buffering, setBuffering] = useState(false);

  const fetchShared = async (tokenToUse = unlockToken) => {
    setLoading(true);
    setError('');
    setExpired(false);
    try {
      const endpoint = isFolder
        ? `/share/public-folder/${shareToken}${tokenToUse ? `?unlock=${encodeURIComponent(tokenToUse)}` : ''}`
        : `/share/public/${shareToken}${tokenToUse ? `?unlock=${encodeURIComponent(tokenToUse)}` : ''}`;

      const res = await apiFetch(endpoint);
      if (res.restricted) {
        setRestricted(true);
        setPasswordRequired(false);
        setRestrictedMeta(res);
      } else if (res.passwordRequired) {
        setRestricted(false);
        setPasswordRequired(true);
        setRestrictedMeta(res);
      } else if (isFolder) {
        setRestricted(false);
        setPasswordRequired(false);
        setFolderData(res.folder);
        setFolderFiles(res.files || []);
        setFolderAccessToken(res.folderAccessToken || '');
      } else {
        setRestricted(false);
        setPasswordRequired(false);
        setFile(res.file);
        if (res.unlockToken) setUnlockToken(res.unlockToken);
      }
    } catch (err) {
      if (err.status === 410 || err.data?.expired) setExpired(true);
      setError(err.message || 'Shared link is invalid or expired');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchShared('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareToken, isFolder]);

  const handleUnlock = async (e) => {
    e.preventDefault();
    if (!passwordInput) return;
    setUnlocking(true);
    try {
      const endpoint = isFolder
        ? `/share/public-folder/${shareToken}/unlock`
        : `/share/public/${shareToken}/unlock`;
      const res = await apiFetch(endpoint, {
        method: 'POST',
        body: { password: passwordInput },
      });
      setUnlockToken(res.unlockToken);
      await fetchShared(res.unlockToken);
    } catch (err) {
      showToast(err.message || 'Incorrect password', 'error');
    } finally {
      setUnlocking(false);
    }
  };

  const handleRequestAccess = async (e) => {
    e.preventDefault();
    try {
      await apiFetch(`/share/public/${shareToken}/request`, {
        method: 'POST',
        body: { name: reqName, email: reqEmail },
      });
      setReqSent(true);
      showToast('Access request sent to file owner!', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to send request', 'error');
    }
  };

  const unlockSuffix = unlockToken ? `&unlock=${encodeURIComponent(unlockToken)}` : '';
  const streamUrl = file ? `/api/stream/${file.id}?shareToken=${encodeURIComponent(shareToken)}${unlockSuffix}` : '';
  const downloadUrl = file
    ? `/api/download/${file.id}/${encodeURIComponent(file.name)}?shareToken=${encodeURIComponent(shareToken)}${unlockSuffix}`
    : '';
  const kind = file ? getFileKind(file.mime_type) : 'other';

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100 flex flex-col">
      <header className="h-16 border-b border-slate-800/80 px-4 sm:px-8 flex items-center justify-between bg-[#090f20]/90 backdrop-blur-md">
        <Link to="/">
          <TeleDriveLogo size="sm" />
        </Link>
        {file && (
          <a
            href={downloadUrl}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition"
          >
            <Download className="w-4 h-4" />
            Download
          </a>
        )}
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        {loading ? (
          <div className="flex flex-col items-center gap-3 text-slate-400">
            <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
            <span className="text-sm">Loading shared {isFolder ? 'folder' : 'media'}...</span>
          </div>
        ) : error ? (
          <div className="max-w-md w-full p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-3">
            <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
            <h2 className="text-lg font-bold text-white">
              {expired ? 'Link Expired' : 'Link Unavailable'}
            </h2>
            <p className="text-sm text-slate-400">{error}</p>
            <Link
              to="/"
              className="inline-block px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold"
            >
              Go to TeleDrive Cloud
            </Link>
          </div>
        ) : passwordRequired ? (
          <div className="max-w-md w-full p-6 rounded-2xl bg-[#0d152a] border border-slate-800 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 mx-auto">
              <KeyRound className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h2 className="text-lg font-bold text-white">Password Protected</h2>
              <p className="text-xs text-slate-400 mt-1">
                Enter the password provided by <strong>{restrictedMeta?.ownerName}</strong> to access{' '}
                <strong>{restrictedMeta?.fileName || restrictedMeta?.folderName}</strong>.
              </p>
            </div>
            <form onSubmit={handleUnlock} className="space-y-3">
              <input
                type="password"
                required
                autoFocus
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Enter link password..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={unlocking}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition disabled:opacity-60"
              >
                {unlocking ? 'Unlocking...' : 'Unlock Content'}
              </button>
            </form>
          </div>
        ) : restricted ? (
          <div className="max-w-md w-full p-6 rounded-2xl bg-[#0d152a] border border-slate-800 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h2 className="text-lg font-bold text-white">You need access</h2>
              <p className="text-xs text-slate-400 mt-1">
                <strong>{restrictedMeta?.fileName || restrictedMeta?.folderName}</strong> is restricted
                by {restrictedMeta?.ownerName}.
              </p>
            </div>

            {!isFolder &&
              (reqSent ? (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-center text-xs text-emerald-300 space-y-1">
                  <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-400" />
                  <div className="font-semibold">Access request sent!</div>
                </div>
              ) : (
                <form onSubmit={handleRequestAccess} className="space-y-3">
                  <input
                    type="text"
                    required
                    value={reqName}
                    onChange={(e) => setReqName(e.target.value)}
                    placeholder="Your Name"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                  <input
                    type="email"
                    required
                    value={reqEmail}
                    onChange={(e) => setReqEmail(e.target.value)}
                    placeholder="Your Email Address"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="submit"
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition"
                  >
                    <Send className="w-4 h-4" />
                    Request Access
                  </button>
                </form>
              ))}
          </div>
        ) : isFolder && folderData ? (
          <div className="max-w-5xl w-full space-y-5 self-start">
            <div className="p-5 rounded-2xl bg-[#0d152a] border border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Folder
                  className="w-9 h-9 fill-current"
                  style={{ color: folderData.color || '#2563eb' }}
                />
                <div>
                  <h1 className="text-lg font-bold text-white">{folderData.name}</h1>
                  <p className="text-xs text-slate-400">
                    Shared folder by {folderData.owner_name} • {folderFiles.length} files
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold">
                Public Folder Gallery
              </span>
            </div>

            {folderFiles.length === 0 ? (
              <div className="p-12 rounded-2xl bg-[#0d152a] border border-slate-800 text-center text-sm text-slate-400">
                This shared folder has no files yet.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4">
                {folderFiles.map((f) => {
                  const fKind = getFileKind(f.mime_type);
                  return (
                    <div
                      key={f.id}
                      onClick={() => setPlayerFile(f)}
                      className="rounded-2xl bg-[#0d152a] border border-slate-800 hover:border-blue-500 transition cursor-pointer overflow-hidden flex flex-col"
                    >
                      <div className="aspect-[16/10] bg-[#060b19] flex items-center justify-center overflow-hidden">
                        {f.thumbnail ? (
                          <img src={f.thumbnail} alt={f.name} className="w-full h-full object-cover" />
                        ) : fKind === 'video' ? (
                          <Play className="w-7 h-7 text-white fill-white/80" />
                        ) : fKind === 'audio' ? (
                          <Music className="w-7 h-7 text-amber-400" />
                        ) : (
                          <FileText className="w-7 h-7 text-blue-400" />
                        )}
                      </div>
                      <div className="p-3">
                        <div className="text-xs font-semibold text-white truncate">{f.name}</div>
                        <div className="text-[11px] text-slate-400 mt-1 flex justify-between">
                          <span>{formatBytes(f.size)}</span>
                          <a
                            href={`/api/download/${f.id}/${encodeURIComponent(f.name)}?folderToken=${encodeURIComponent(folderAccessToken)}`}
                            onClick={(e) => e.stopPropagation()}
                            className="text-blue-400 hover:underline"
                          >
                            Download
                          </a>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="max-w-4xl w-full rounded-2xl bg-[#0b1224] border border-slate-800 overflow-hidden shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-base sm:text-lg font-bold text-white break-all">{file.name}</h1>
                <p className="text-xs text-slate-400 mt-0.5">
                  Shared by {file.owner_name} • {formatBytes(file.size)} • {formatDateShort(file.created_at)}
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold">
                Public Stream Active
              </span>
            </div>

            <div className="bg-black min-h-[320px] flex items-center justify-center relative">
              {kind === 'video' ? (
                <>
                  {buffering && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 z-10 pointer-events-none gap-2">
                      <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                      <span className="text-xs text-slate-300">Buffering Partial Stream (206)...</span>
                    </div>
                  )}
                  <video
                    controls
                    playsInline
                    src={streamUrl}
                    onWaiting={() => setBuffering(true)}
                    onPlaying={() => setBuffering(false)}
                    onCanPlay={() => setBuffering(false)}
                    className="w-full max-h-[70vh] object-contain"
                  />
                </>
              ) : kind === 'audio' ? (
                <div className="p-10 w-full max-w-lg">
                  <audio controls src={streamUrl} className="w-full" />
                </div>
              ) : kind === 'photo' ? (
                <img src={streamUrl} alt={file.name} className="max-h-[70vh] max-w-full object-contain" />
              ) : (
                <div className="p-10 text-center space-y-4">
                  <FileText className="w-14 h-14 text-blue-400 mx-auto" />
                  <p className="text-sm text-slate-300">Ready to download or preview in browser</p>
                  <div className="flex justify-center gap-3">
                    <a
                      href={streamUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white"
                    >
                      Open Raw File
                    </a>
                    <a
                      href={downloadUrl}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white"
                    >
                      Download ({formatBytes(file.size)})
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {playerFile && (
        <MediaPlayerModal
          file={playerFile}
          files={folderFiles}
          onSelectFile={setPlayerFile}
          getStreamUrl={(f) =>
            `/api/stream/${f.id}?folderToken=${encodeURIComponent(folderAccessToken)}`
          }
          getDownloadUrl={(f) =>
            `/api/download/${f.id}/${encodeURIComponent(f.name)}?folderToken=${encodeURIComponent(folderAccessToken)}`
          }
          onClose={() => setPlayerFile(null)}
        />
      )}
    </div>
  );
}
