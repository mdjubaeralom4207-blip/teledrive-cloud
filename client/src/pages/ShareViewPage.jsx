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
} from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';
import { apiFetch } from '../api/client';
import { formatBytes, formatDateShort, getFileKind } from '../utils/format';
import { useToast } from '../context/ToastContext';

export default function ShareViewPage() {
  const { shareToken } = useParams();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [file, setFile] = useState(null);
  const [restrictedMeta, setRestrictedMeta] = useState(null);

  const [reqName, setReqName] = useState('');
  const [reqEmail, setReqEmail] = useState('');
  const [reqSent, setReqSent] = useState(false);
  const [buffering, setBuffering] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch(`/share/public/${shareToken}`)
      .then((res) => {
        if (!active) return;
        if (res.restricted) {
          setRestricted(true);
          setRestrictedMeta(res);
        } else {
          setRestricted(false);
          setFile(res.file);
        }
      })
      .catch((err) => {
        if (active) setError(err.message || 'Shared link is invalid or expired');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shareToken]);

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

  const streamUrl = file ? `/api/stream/${file.id}?shareToken=${encodeURIComponent(shareToken)}` : '';
  const downloadUrl = file ? `/api/download/${file.id}?shareToken=${encodeURIComponent(shareToken)}` : '';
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
            <span className="text-sm">Loading shared media...</span>
          </div>
        ) : error ? (
          <div className="max-w-md w-full p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-3">
            <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
            <h2 className="text-lg font-bold text-white">Link Unavailable</h2>
            <p className="text-sm text-slate-400">{error}</p>
            <Link
              to="/"
              className="inline-block px-5 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold"
            >
              Go to TeleDrive Cloud
            </Link>
          </div>
        ) : restricted ? (
          <div className="max-w-md w-full p-6 rounded-2xl bg-[#0d152a] border border-slate-800 shadow-2xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <div className="text-center">
              <h2 className="text-lg font-bold text-white">You need access</h2>
              <p className="text-xs text-slate-400 mt-1">
                <strong>{restrictedMeta?.fileName}</strong> is restricted by {restrictedMeta?.ownerName}.
                Request access below or sign in with an authorized account.
              </p>
            </div>

            {reqSent ? (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-center text-xs text-emerald-300 space-y-1">
                <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-400" />
                <div className="font-semibold">Access request sent!</div>
                <div>The owner will be notified in their TeleDrive Share settings.</div>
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
            )}

            <div className="text-center pt-2">
              <Link to="/auth?mode=login" className="text-xs text-blue-400 hover:underline">
                Sign in with an invited account
              </Link>
            </div>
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
    </div>
  );
}
