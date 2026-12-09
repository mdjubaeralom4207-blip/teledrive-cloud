import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  X,
  Lock,
  Globe,
  Users,
  Bell,
  Copy,
  Check,
  Link2,
  ChevronDown,
  Trash2,
  Loader2,
  QrCode,
  Clock,
  KeyRound,
} from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useToast } from '../../context/ToastContext';
import { getInitials } from '../../utils/format';

export default function ShareModal({ file, item, kind = 'file', onClose, onUpdated }) {
  const target = item || file;
  const isFolder = kind === 'folder';

  const { showToast } = useToast();
  const [tab, setTab] = useState('people'); // people | requests
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('viewer');
  const [adding, setAdding] = useState(false);

  const [accessMenuOpen, setAccessMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Advanced options: Password, Expiry & QR Code
  const [passwordInput, setPasswordInput] = useState('');
  const [savingOptions, setSavingOptions] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');

  const loadShareData = async () => {
    if (!target) return;
    setLoading(true);
    try {
      const endpoint = isFolder ? `/share/folder/${target.id}` : `/share/${target.id}`;
      const res = await apiFetch(endpoint);
      setData(res);
    } catch (err) {
      showToast(err.message || 'Failed to load sharing settings', 'error');
      onClose();
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setQrOpen(false);
    setQrDataUrl('');
    setPasswordInput('');
    loadShareData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.id, kind]);

  const entity = isFolder ? data?.folder : data?.file;
  const shareUrl = entity?.share_token
    ? `${window.location.origin}/${isFolder ? 'sf' : 's'}/${entity.share_token}`
    : '';
  const isPublic = entity?.share_access === 'public';

  useEffect(() => {
    if (qrOpen && shareUrl) {
      QRCode.toDataURL(shareUrl, { width: 200, margin: 2 })
        .then(setQrDataUrl)
        .catch(() => {});
    }
  }, [qrOpen, shareUrl]);

  if (!target) return null;

  const updateAccessSettings = async (patch) => {
    setSavingOptions(true);
    try {
      const endpoint = isFolder ? `/share/folder/${target.id}/access` : `/share/${target.id}/access`;
      const res = await apiFetch(endpoint, { method: 'PATCH', body: patch });
      setData((prev) => {
        const key = isFolder ? 'folder' : 'file';
        return {
          ...prev,
          [key]: {
            ...prev[key],
            share_access: res.share_access,
            has_password: res.has_password,
            share_expires_at: res.share_expires_at,
          },
        };
      });
      onUpdated?.();
      return res;
    } finally {
      setSavingOptions(false);
    }
  };

  const handleAddPerson = async (e) => {
    e.preventDefault();
    if (!inviteEmail.trim() || isFolder) return;
    setAdding(true);
    try {
      const res = await apiFetch(`/share/${target.id}/people`, {
        method: 'POST',
        body: { email: inviteEmail.trim(), role: inviteRole },
      });
      setData((prev) => ({ ...prev, people: res.people }));
      setInviteEmail('');
      showToast('Access granted', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to add person', 'error');
    } finally {
      setAdding(false);
    }
  };

  const handleRemovePerson = async (shareId) => {
    try {
      await apiFetch(`/share/${target.id}/people/${shareId}`, { method: 'DELETE' });
      setData((prev) => ({
        ...prev,
        people: prev.people.filter((p) => p.id !== shareId),
      }));
      showToast('Access removed', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleSetAccess = async (newAccess) => {
    setAccessMenuOpen(false);
    try {
      await updateAccessSettings({ shareAccess: newAccess });
      showToast(
        newAccess === 'public'
          ? 'Public link enabled! Anyone with the link can view.'
          : 'Restricted to authorized users only',
        'success'
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleRequestAction = async (reqId, action) => {
    try {
      await apiFetch(`/share/${target.id}/requests/${reqId}`, {
        method: 'PATCH',
        body: { action },
      });
      await loadShareData();
      showToast(action === 'approve' ? 'Access approved' : 'Request denied', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    showToast('Share link copied to clipboard!', 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[#111827] text-slate-100 border border-slate-800 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-white truncate">
              Share &ldquo;{target.name}&rdquo;
            </h3>
            <p className="text-[11px] text-slate-400">
              {isFolder ? 'Cloud Folder Gallery' : 'Cloud File'}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        {!isFolder && (
          <div className="px-5 border-b border-slate-800 flex gap-5 shrink-0">
            <button
              onClick={() => setTab('people')}
              className={`pb-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 transition ${
                tab === 'people'
                  ? 'border-blue-500 text-blue-400'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Sharing &amp; People
            </button>
            <button
              onClick={() => setTab('requests')}
              className={`pb-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 transition ${
                tab === 'requests'
                  ? 'border-blue-500 text-blue-400'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              Access Requests
              {data?.requests?.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold">
                  {data.requests.length}
                </span>
              )}
            </button>
          </div>
        )}

        <div className="overflow-y-auto flex-1">
          {loading ? (
            <div className="py-12 flex flex-col items-center gap-2 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
              <span className="text-xs">Loading sharing permissions...</span>
            </div>
          ) : tab === 'requests' && !isFolder ? (
            <div className="p-5 space-y-3 min-h-[240px]">
              {data?.requests?.length === 0 ? (
                <div className="text-center py-10 text-xs text-slate-500">
                  No pending access requests for this file.
                </div>
              ) : (
                data.requests.map((r) => (
                  <div
                    key={r.id}
                    className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        {r.requester_name || r.requester_email}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">{r.requester_email}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleRequestAction(r.id, 'approve')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                      >
                        Approve
                      </button>
                      <button
                        onClick={() => handleRequestAction(r.id, 'deny')}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="p-5 space-y-4">
              {/* Add People & Groups (Files only) */}
              {!isFolder && (
                <div>
                  <label className="block text-[10px] font-bold tracking-wider uppercase text-slate-400 mb-2">
                    Add People &amp; Groups
                  </label>
                  <form onSubmit={handleAddPerson} className="flex items-center gap-2">
                    <input
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="Add Gmail or email address"
                      className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <select
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value)}
                      className="px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-slate-200 focus:outline-none"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                    </select>
                    <button
                      type="submit"
                      disabled={adding || !inviteEmail.trim()}
                      className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      Add
                    </button>
                  </form>
                </div>
              )}

              {/* People with Access */}
              <div>
                <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400 mb-2">
                  Owner &amp; Access
                </div>
                <div className="space-y-2 max-h-28 overflow-y-auto">
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-full bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                        {getInitials(data?.owner?.fullName)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {data?.owner?.fullName}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{data?.owner?.email}</div>
                      </div>
                    </div>
                    <span className="text-[11px] font-semibold text-slate-400 shrink-0">Owner</span>
                  </div>

                  {(data?.people || []).map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-full bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 text-[11px] font-bold flex items-center justify-center shrink-0">
                          {getInitials(p.shared_with_email)}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-200 truncate">
                            {p.shared_with_email}
                          </div>
                          <div className="text-[10px] text-slate-400 capitalize">{p.role}</div>
                        </div>
                      </div>
                      <button
                        onClick={() => handleRemovePerson(p.id)}
                        className="text-slate-500 hover:text-rose-400 p-1"
                        title="Remove access"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* General Link Access */}
              <div className="relative">
                <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400 mb-2">
                  General Link Access
                </div>

                <button
                  type="button"
                  onClick={() => setAccessMenuOpen(!accessMenuOpen)}
                  className={`w-full p-3 rounded-xl border text-left transition flex items-start justify-between gap-2 ${
                    isPublic
                      ? 'bg-emerald-950/30 border-emerald-500/40'
                      : 'bg-amber-950/25 border-amber-500/35'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {isPublic ? (
                      <Globe className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white">
                        {isPublic
                          ? 'Anyone with the link — Public'
                          : 'Restricted — Only authorized users'}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                        {isPublic
                          ? isFolder
                            ? 'Anyone with this link can view & download every file in this folder.'
                            : 'Anyone on the internet with the link can view, stream & download.'
                          : isFolder
                          ? 'Only you can view this folder.'
                          : 'Unauthorized users will see a "Request Access" screen.'}
                      </p>
                    </div>
                  </div>
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                </button>

                {accessMenuOpen && (
                  <div className="mt-1.5 rounded-xl bg-slate-950 border border-slate-700 shadow-2xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => handleSetAccess('restricted')}
                      className={`w-full p-3 text-left hover:bg-slate-800/80 flex items-start gap-2.5 ${
                        !isPublic ? 'bg-slate-900' : ''
                      }`}
                    >
                      <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="text-xs font-semibold text-white">
                        Restricted — Only authorized users
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetAccess('public')}
                      className={`w-full p-3 text-left hover:bg-slate-800/80 flex items-start gap-2.5 border-t border-slate-800 ${
                        isPublic ? 'bg-slate-900' : ''
                      }`}
                    >
                      <Globe className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      <div className="text-xs font-semibold text-white">
                        Anyone with the link — Public
                      </div>
                    </button>
                  </div>
                )}

                {/* Link Security: Password & Expiry Timer */}
                {isPublic && (
                  <div className="mt-3 p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 text-slate-300 font-semibold">
                        <Clock className="w-3.5 h-3.5 text-blue-400" />
                        Link Expiry
                      </span>
                      <select
                        disabled={savingOptions}
                        onChange={async (e) => {
                          const hrs = Number(e.target.value);
                          await updateAccessSettings({ expiresInHours: hrs });
                          showToast(hrs ? `Link expires in ${hrs}h` : 'Link expiry removed', 'info');
                        }}
                        defaultValue=""
                        className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 focus:outline-none"
                      >
                        <option value="" disabled>
                          {entity?.share_expires_at
                            ? `Expires ${new Date(entity.share_expires_at).toLocaleDateString()}`
                            : 'Never Expires'}
                        </option>
                        <option value="0">Never Expires</option>
                        <option value="24">24 Hours</option>
                        <option value="168">7 Days</option>
                        <option value="720">30 Days</option>
                      </select>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-slate-800">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 text-slate-300 font-semibold">
                          <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                          Link Password
                        </span>
                        {entity?.has_password && (
                          <button
                            type="button"
                            disabled={savingOptions}
                            onClick={async () => {
                              await updateAccessSettings({ clearPassword: true });
                              showToast('Link password removed', 'info');
                            }}
                            className="text-[11px] text-rose-400 hover:underline"
                          >
                            Remove Password
                          </button>
                        )}
                      </div>
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!passwordInput.trim()) return;
                          await updateAccessSettings({ password: passwordInput.trim() });
                          setPasswordInput('');
                          showToast('Link password protected!', 'success');
                        }}
                        className="flex gap-2"
                      >
                        <input
                          type="password"
                          value={passwordInput}
                          onChange={(e) => setPasswordInput(e.target.value)}
                          placeholder={
                            entity?.has_password ? '•••••• (set new password)' : 'Optional password...'
                          }
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={savingOptions || !passwordInput.trim()}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          Set
                        </button>
                      </form>
                    </div>
                  </div>
                )}

                {/* Share URL Copy Box */}
                <div className="mt-3 flex items-center gap-2 p-2 rounded-xl bg-slate-900 border border-slate-800">
                  <input
                    type="text"
                    readOnly
                    value={shareUrl}
                    className="flex-1 min-w-0 bg-transparent text-[11px] text-slate-300 focus:outline-none truncate"
                  />
                  <button
                    type="button"
                    onClick={handleCopyLink}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>

                {/* QR Code Preview */}
                {qrOpen && qrDataUrl && (
                  <div className="mt-3 p-4 rounded-xl bg-white flex flex-col items-center gap-2">
                    <img src={qrDataUrl} alt="Share QR Code" className="w-40 h-40" />
                    <span className="text-[11px] font-semibold text-slate-700">
                      Scan with mobile camera to open
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-800 bg-[#0d1422] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleCopyLink}
              className="text-xs font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5"
            >
              <Link2 className="w-3.5 h-3.5" />
              Copy Link
            </button>
            <button
              type="button"
              onClick={() => setQrOpen(!qrOpen)}
              className="text-xs font-semibold text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
            >
              <QrCode className="w-3.5 h-3.5" />
              {qrOpen ? 'Hide QR' : 'QR Code'}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
