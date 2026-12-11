import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  LogOut,
  User,
  Shield,
  Send,
  HardDrive,
  CheckCircle2,
  Loader2,
  Lock,
  KeyRound,
  AlertCircle,
  RefreshCw,
  MessageSquare,
  ArrowUpDown,
  UploadCloud,
  Download,
  Minus,
  Plus,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatBytes, getInitials } from '../utils/format';
import {
  getTransferSettings,
  saveTransferSettings,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
} from '../utils/transferSettings';

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, setUser, refreshUser, logout } = useAuth();
  const { showToast } = useToast();

  const initialTab = searchParams.get('tab') || 'profile';
  const [tab, setTab] = useState(initialTab);

  // Profile state
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [email, setEmail] = useState(user?.email || '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password & 2FA state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [totpUri, setTotpUri] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [disable2faMode, setDisable2faMode] = useState(false);
  const [disable2faPassword, setDisable2faPassword] = useState('');

  const isDemo = user?.email?.toLowerCase() === 'demo@teledrive.cloud';

  // Telegram MTProto Auth State (Matches Video 09:35-10:45)
  const [tgStep, setTgStep] = useState('phone'); // phone | code | 2fa
  const [phoneNumber, setPhoneNumber] = useState('');
  const [tgCode, setTgCode] = useState('');
  const [tg2faPassword, setTg2faPassword] = useState('');
  const [tgLoading, setTgLoading] = useState(false);
  const [tgError, setTgError] = useState('');

  // Upload storage destination (Saved Messages vs Channel)
  const [channels, setChannels] = useState([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [manualChatId, setManualChatId] = useState('');
  const [savingTarget, setSavingTarget] = useState(false);

  // Analytics state
  const [analytics, setAnalytics] = useState(null);

  // Transfer concurrency state (1–10 parallel uploads & downloads)
  const [transferSettings, setTransferSettings] = useState(() => getTransferSettings());

  const updateTransferLimit = async (field, rawValue) => {
    const next = await saveTransferSettings({
      ...transferSettings,
      [field]: rawValue,
    });
    setTransferSettings(next);
    const label = field === 'maxUploads' ? 'Simultaneous uploads' : 'Simultaneous downloads';
    showToast(`${label} set to ${next[field]}`, 'success', 2000);
  };

  useEffect(() => {
    const t = searchParams.get('tab');
    if (t) setTab(t);
  }, [searchParams]);

  useEffect(() => {
    window.__teledriveBackPress = () => {
      navigate('/drive');
      return 'HANDLED';
    };
    return () => {
      delete window.__teledriveBackPress;
    };
  }, [navigate]);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName || '');
      setEmail(user.email || '');
    }
  }, [user]);

  useEffect(() => {
    if (tab === 'storage') {
      apiFetch('/account/analytics')
        .then(setAnalytics)
        .catch(() => {});
    }
    if (tab === 'telegram' && user?.tgConnected) {
      loadChannels();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, user?.tgConnected]);

  const switchTab = (next) => {
    setTab(next);
    setSearchParams({ tab: next });
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await apiFetch('/account/profile', {
        method: 'PATCH',
        body: { fullName, email },
      });
      setUser(res.user);
      showToast('Profile saved successfully', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to save profile', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/account/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      showToast('Password updated successfully', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to change password', 'error');
    }
  };

  const handleSetup2FA = async () => {
    try {
      const res = await apiFetch('/account/2fa/setup', { method: 'POST' });
      setTotpSecret(res.secret);
      setTotpUri(res.otpAuthUri);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleEnable2FA = async (e) => {
    e.preventDefault();
    try {
      await apiFetch('/account/2fa/enable', { method: 'POST', body: { code: totpCode } });
      await refreshUser();
      setTotpSecret('');
      setTotpUri('');
      setTotpCode('');
      showToast('2FA enabled on your account', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleDisable2FA = async (e) => {
    e?.preventDefault?.();
    if (!disable2faPassword) return;
    try {
      await apiFetch('/account/2fa/disable', {
        method: 'POST',
        body: { currentPassword: disable2faPassword },
      });
      await refreshUser();
      setDisable2faMode(false);
      setDisable2faPassword('');
      showToast('2FA disabled', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // Telegram MTProto handlers
  const handleSendTgCode = async (e) => {
    e.preventDefault();
    setTgError('');
    setTgLoading(true);
    try {
      await apiFetch('/account/telegram/send-code', {
        method: 'POST',
        body: { phoneNumber },
      });
      setTgStep('code');
      showToast('Verification code sent to your Telegram app!', 'success');
    } catch (err) {
      setTgError(err.message || 'Failed to send verification code');
    } finally {
      setTgLoading(false);
    }
  };

  const handleVerifyTgCode = async (e) => {
    e.preventDefault();
    setTgError('');
    setTgLoading(true);
    try {
      const res = await apiFetch('/account/telegram/verify-code', {
        method: 'POST',
        body: { code: tgCode },
      });
      if (res.requires2FA) {
        setTgStep('2fa');
        showToast('2-Step Verification password is required', 'info');
      } else if (res.connected) {
        await refreshUser();
        setTgStep('phone');
        setTgCode('');
        showToast('Telegram account connected successfully!', 'success');
      }
    } catch (err) {
      setTgError(err.message || 'Invalid verification code');
    } finally {
      setTgLoading(false);
    }
  };

  const handleVerifyTg2FA = async (e) => {
    e.preventDefault();
    setTgError('');
    setTgLoading(true);
    try {
      await apiFetch('/account/telegram/verify-2fa', {
        method: 'POST',
        body: { password: tg2faPassword },
      });
      await refreshUser();
      setTgStep('phone');
      setTgCode('');
      setTg2faPassword('');
      showToast('Telegram account connected successfully!', 'success');
    } catch (err) {
      setTgError(err.message || 'Invalid 2FA password');
    } finally {
      setTgLoading(false);
    }
  };

  const handleDisconnectTg = async () => {
    setTgLoading(true);
    try {
      await apiFetch('/account/telegram/disconnect', { method: 'POST' });
      await refreshUser();
      setChannels([]);
      showToast('Telegram account disconnected', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setTgLoading(false);
    }
  };

  const loadChannels = async () => {
    setChannelsLoading(true);
    try {
      const res = await apiFetch('/account/telegram/channels');
      setChannels(res.channels || []);
    } catch {
      // ignore if disconnected
    } finally {
      setChannelsLoading(false);
    }
  };

  const handleSelectTarget = async (chatId, chatTitle) => {
    setSavingTarget(true);
    try {
      const res = await apiFetch('/account/telegram/storage-target', {
        method: 'POST',
        body: { chatId, chatTitle },
      });
      await refreshUser();
      setManualChatId('');
      showToast(`Upload destination set to "${res.storageChatTitle}"`, 'success');
    } catch (err) {
      showToast(err.message || 'Failed to update storage destination', 'error');
    } finally {
      setSavingTarget(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100">
      {/* Header */}
      <header className="h-14 px-4 sm:px-8 border-b border-slate-800/90 bg-[#090f1f]/90 backdrop-blur-md flex items-center justify-between sticky top-0 z-20">
        <button
          onClick={() => navigate('/drive')}
          className="inline-flex items-center gap-2 text-sm font-bold text-white hover:text-blue-400 transition"
        >
          <ArrowLeft className="w-4 h-4" />
          Account Settings
        </button>

        <button
          onClick={async () => {
            await logout();
            navigate('/');
          }}
          className="px-3.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 transition"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* User Profile Banner */}
        <div className="p-4 sm:p-5 rounded-2xl bg-[#0d152a] border border-slate-800 flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white font-bold text-lg flex items-center justify-center shrink-0">
            {getInitials(user?.fullName)}
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-white truncate">{user?.fullName}</h1>
            <p className="text-xs text-slate-400 truncate">{user?.email}</p>
          </div>
        </div>

        {isDemo && (
          <div className="p-3.5 rounded-xl bg-amber-950/35 border border-amber-500/35 text-xs text-amber-200 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              You are viewing the shared <strong>Interactive Demo</strong> account. Profile, password,
              2FA, and Telegram connection changes are disabled for security. Create a free account for
              full control!
            </span>
          </div>
        )}

        {/* Horizontal Tabs */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar border-b border-slate-800 pb-3">
          {[
            { id: 'profile', label: 'Profile & Account', icon: User },
            { id: 'security', label: 'Security & 2FA', icon: Shield },
            { id: 'telegram', label: 'Telegram Integration', icon: Send },
            { id: 'transfers', label: 'Transfers', icon: ArrowUpDown },
            { id: 'storage', label: 'Storage & Analytics', icon: HardDrive },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => switchTab(t.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 shrink-0 transition ${
                  active
                    ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/25'
                    : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Profile & Account */}
        {tab === 'profile' && (
          <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-5">
            <div>
              <h2 className="text-base font-bold text-white">Profile Information</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Update your account full name, email address, and personal preferences.
              </p>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Email Address
                </label>
                <input
                  type="email"
                  readOnly
                  value={email}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900/50 border border-slate-800 text-sm text-slate-400 cursor-not-allowed focus:outline-none"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Verified account email (locked for account &amp; share security)
                </p>
              </div>

              <button
                type="submit"
                disabled={savingProfile || isDemo}
                className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition disabled:opacity-60"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </form>
          </div>
        )}

        {/* Tab 2: Security & 2FA */}
        {tab === 'security' && (
          <div className="space-y-5">
            <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-4">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-blue-400" />
                <h2 className="text-base font-bold text-white">Change Account Password</h2>
              </div>

              <form onSubmit={handleChangePassword} className="space-y-3">
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current Password"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                />
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New Password (min 8 chars)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                />
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold"
                >
                  Update Password
                </button>
              </form>
            </div>

            <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-blue-400" />
                  <h2 className="text-base font-bold text-white">Two-Factor Authentication (TOTP)</h2>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                    user?.totpEnabled
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {user?.totpEnabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>

              {user?.totpEnabled ? (
                disable2faMode ? (
                  <form onSubmit={handleDisable2FA} className="space-y-3">
                    <p className="text-xs text-slate-400">
                      Enter your account password to confirm disabling 2FA:
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="password"
                        required
                        value={disable2faPassword}
                        onChange={(e) => setDisable2faPassword(e.target.value)}
                        placeholder="Current Account Password"
                        className="flex-1 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none focus:border-rose-500"
                      />
                      <div className="flex gap-2">
                        <button
                          type="submit"
                          disabled={isDemo}
                          className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-60"
                        >
                          Confirm Disable
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDisable2faMode(false);
                            setDisable2faPassword('');
                          }}
                          className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    disabled={isDemo}
                    onClick={() => setDisable2faMode(true)}
                    className="px-4 py-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 text-xs font-semibold hover:bg-rose-500/25 disabled:opacity-50"
                  >
                    Disable 2FA
                  </button>
                )
              ) : totpSecret ? (
                <form onSubmit={handleEnable2FA} className="space-y-3">
                  <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-xs space-y-1">
                    <div className="text-slate-400">Add this Base32 key to Google Authenticator / Authy:</div>
                    <div className="font-mono font-bold text-sky-400 select-all break-all">
                      {totpSecret}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value)}
                      placeholder="Enter 6-digit code"
                      className="flex-1 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold"
                    >
                      Verify &amp; Enable
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  onClick={handleSetup2FA}
                  className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-white"
                >
                  Set Up Authenticator App
                </button>
              )}
            </div>
          </div>
        )}

        {/* Tab 3: Telegram Integration (Matches Video 09:35-10:45) */}
        {tab === 'telegram' && (
          <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-5">
            <div>
              <h2 className="text-base font-bold text-white">Telegram MTProto Connection</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Connect your personal Telegram account to stream unlimited cloud storage and sync
                channel media.
              </p>
            </div>

            {user?.tgConnected ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-emerald-950/25 border border-emerald-500/35 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                        <Send className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-white">Telegram Connected</span>
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-[10px] font-bold">
                            Active MTProto
                          </span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          Logged in as {user.tgUsername || user.tgPhone}
                        </div>
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={handleDisconnectTg}
                    disabled={tgLoading}
                    className="px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-400 text-xs font-semibold transition"
                  >
                    {tgLoading ? 'Disconnecting...' : 'Disconnect'}
                  </button>
                </div>

                {/* Upload Storage Destination Selector */}
                <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-white">Upload Storage Destination</div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        Active target:{' '}
                        <span className="text-blue-400 font-semibold">
                          {user.tgStorageChatTitle || 'Saved Messages'}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={loadChannels}
                      disabled={channelsLoading}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${channelsLoading ? 'animate-spin' : ''}`} />
                      Refresh Channels
                    </button>
                  </div>

                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {/* Default: Saved Messages */}
                    <button
                      type="button"
                      disabled={savingTarget}
                      onClick={() => handleSelectTarget('me', 'Saved Messages')}
                      className={`w-full p-3 rounded-xl border text-left flex items-center justify-between gap-3 transition ${
                        (user.tgStorageChatId || 'me') === 'me'
                          ? 'bg-blue-600/15 border-blue-500 text-white'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <MessageSquare className="w-4 h-4 text-blue-400 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold">Saved Messages (Default)</div>
                          <div className="text-[11px] text-slate-400 truncate">
                            Private personal Telegram cloud chat
                          </div>
                        </div>
                      </div>
                      {(user.tgStorageChatId || 'me') === 'me' && (
                        <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />
                      )}
                    </button>

                    {/* User's Telegram Channels / Groups */}
                    {channels.map((ch) => {
                      const active = user.tgStorageChatId === ch.id;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          disabled={savingTarget}
                          onClick={() => handleSelectTarget(ch.id, ch.title)}
                          className={`w-full p-3 rounded-xl border text-left flex items-center justify-between gap-3 transition ${
                            active
                              ? 'bg-blue-600/15 border-blue-500 text-white'
                              : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Send className="w-4 h-4 text-cyan-400 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-bold truncate">{ch.title}</div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {ch.username ? `${ch.username} • ` : ''}
                                {ch.isBroadcast ? 'Channel' : 'Group'} ({ch.id})
                              </div>
                            </div>
                          </div>
                          {active && <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>

                  {/* Manual Channel ID / @username input */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (manualChatId.trim()) handleSelectTarget(manualChatId.trim(), manualChatId.trim());
                    }}
                    className="flex gap-2 pt-2 border-t border-slate-800"
                  >
                    <input
                      type="text"
                      value={manualChatId}
                      onChange={(e) => setManualChatId(e.target.value)}
                      placeholder="Or enter Channel ID (-100...) or @username"
                      className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={savingTarget || !manualChatId.trim()}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50 shrink-0"
                    >
                      {savingTarget ? 'Saving...' : 'Save'}
                    </button>
                  </form>

                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    No Bot Token needed — your connected MTProto account uploads up to 2.0 GB
                    directly to Saved Messages or any channel where you are an admin.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-800 text-slate-400 flex items-center justify-center shrink-0">
                    <Send className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-white">Not Connected</div>
                    <div className="text-xs text-slate-400">
                      Connect your Telegram account to enable direct cloud uploads.
                    </div>
                  </div>
                </div>

                {tgError && (
                  <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/35 text-xs text-rose-300 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{tgError}</span>
                  </div>
                )}

                <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-4">
                  <div className="text-xs font-bold text-white">Connect Telegram Account</div>

                  {tgStep === 'phone' && (
                    <form onSubmit={handleSendTgCode} className="space-y-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                          Phone Number with Country Code
                        </label>
                        <input
                          type="tel"
                          required
                          value={phoneNumber}
                          onChange={(e) => setPhoneNumber(e.target.value)}
                          placeholder="+8801XXXXXXXXX"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={tgLoading}
                        className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                      >
                        {tgLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        {tgLoading ? 'Sending Code...' : 'Send Verification Code'}
                      </button>
                    </form>
                  )}

                  {tgStep === 'code' && (
                    <form onSubmit={handleVerifyTgCode} className="space-y-3">
                      <div className="p-2.5 rounded-lg bg-emerald-950/30 border border-emerald-500/30 text-[11px] text-emerald-300 flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        Verification code sent to your Telegram app!
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                          Telegram Verification Code
                        </label>
                        <input
                          type="text"
                          required
                          value={tgCode}
                          onChange={(e) => setTgCode(e.target.value)}
                          placeholder="Enter 5-digit code from Telegram"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setTgStep('phone')}
                          className="px-4 py-2.5 rounded-xl bg-slate-800 text-xs font-semibold text-slate-300"
                        >
                          Back
                        </button>
                        <button
                          type="submit"
                          disabled={tgLoading}
                          className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                        >
                          {tgLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Complete Authentication
                        </button>
                      </div>
                    </form>
                  )}

                  {tgStep === '2fa' && (
                    <form onSubmit={handleVerifyTg2FA} className="space-y-3">
                      <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/35 text-[11px] text-amber-300">
                        2-Step Verification password is required for this account.
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1.5">
                          Telegram 2-Step Verification Password
                        </label>
                        <input
                          type="password"
                          required
                          value={tg2faPassword}
                          onChange={(e) => setTg2faPassword(e.target.value)}
                          placeholder="Enter your Telegram Cloud Password"
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setTgStep('phone')}
                          className="px-4 py-2.5 rounded-xl bg-slate-800 text-xs font-semibold text-slate-300"
                        >
                          Back
                        </button>
                        <button
                          type="submit"
                          disabled={tgLoading}
                          className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                        >
                          {tgLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Complete Authentication
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Tab 4: Transfers (Parallel Uploads & Downloads) */}
        {tab === 'transfers' && (
          <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-5">
            <div>
              <h2 className="text-base font-bold text-white">Parallel Uploads &amp; Downloads</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Choose how many files can upload or download at the same time (1 to 10). Pausing any
                active file automatically starts the next one in queue.
              </p>
            </div>

            {/* Simultaneous Uploads */}
            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center">
                    <UploadCloud className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-white">Simultaneous Uploads</div>
                    <div className="text-[11px] text-slate-400">Max files uploading together</div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-blue-600/20 border border-blue-500/30 text-blue-300 text-xs font-bold">
                  {transferSettings.maxUploads} {transferSettings.maxUploads === 1 ? 'file' : 'files'}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    updateTransferLimit('maxUploads', Math.max(MIN_CONCURRENCY, transferSettings.maxUploads - 1))
                  }
                  disabled={transferSettings.maxUploads <= MIN_CONCURRENCY}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 transition"
                  aria-label="Decrease simultaneous uploads"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={MIN_CONCURRENCY}
                  max={MAX_CONCURRENCY}
                  value={transferSettings.maxUploads}
                  onChange={(e) => updateTransferLimit('maxUploads', Number(e.target.value))}
                  className="flex-1 accent-blue-500 cursor-pointer"
                />
                <button
                  type="button"
                  onClick={() =>
                    updateTransferLimit('maxUploads', Math.min(MAX_CONCURRENCY, transferSettings.maxUploads + 1))
                  }
                  disabled={transferSettings.maxUploads >= MAX_CONCURRENCY}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 transition"
                  aria-label="Increase simultaneous uploads"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                {[1, 3, 5, 10].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateTransferLimit('maxUploads', preset)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
                      transferSettings.maxUploads === preset
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Simultaneous Downloads */}
            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                    <Download className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-white">Simultaneous Downloads</div>
                    <div className="text-[11px] text-slate-400">Max files downloading together</div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
                  {transferSettings.maxDownloads} {transferSettings.maxDownloads === 1 ? 'file' : 'files'}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    updateTransferLimit('maxDownloads', Math.max(MIN_CONCURRENCY, transferSettings.maxDownloads - 1))
                  }
                  disabled={transferSettings.maxDownloads <= MIN_CONCURRENCY}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 transition"
                  aria-label="Decrease simultaneous downloads"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={MIN_CONCURRENCY}
                  max={MAX_CONCURRENCY}
                  value={transferSettings.maxDownloads}
                  onChange={(e) => updateTransferLimit('maxDownloads', Number(e.target.value))}
                  className="flex-1 accent-emerald-500 cursor-pointer"
                />
                <button
                  type="button"
                  onClick={() =>
                    updateTransferLimit('maxDownloads', Math.min(MAX_CONCURRENCY, transferSettings.maxDownloads + 1))
                  }
                  disabled={transferSettings.maxDownloads >= MAX_CONCURRENCY}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-40 transition"
                  aria-label="Increase simultaneous downloads"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                {[1, 3, 5, 10].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateTransferLimit('maxDownloads', preset)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
                      transferSettings.maxDownloads === preset
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-amber-950/30 border border-amber-500/30 text-[11px] text-amber-200 leading-relaxed">
              <strong>Tip:</strong> 3–5 parallel transfers give the smoothest speed. Setting uploads to
              8–10 on huge batches may hit Telegram rate limits sooner. Pausing any item frees its slot
              immediately for the next queued file.
            </div>
          </div>
        )}

        {/* Tab 5: Storage & Analytics */}
        {tab === 'storage' && (
          <div className="p-5 sm:p-6 rounded-2xl bg-[#0d152a] border border-slate-800 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-white">Cloud Storage &amp; Analytics</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Real-time storage usage across your folders and imported channels.
                </p>
              </div>
              <span className="px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-400 text-xs font-bold">
                Unlimited Cap
              </span>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-lg font-extrabold text-white">
                  {formatBytes(analytics?.totalBytes || 0)}
                </div>
                <div className="text-[11px] text-slate-400">Total Used</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-lg font-extrabold text-white">{analytics?.totalFiles || 0}</div>
                <div className="text-[11px] text-slate-400">Active Files</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-lg font-extrabold text-white">{analytics?.importedCount || 0}</div>
                <div className="text-[11px] text-slate-400">Imported Links</div>
              </div>
            </div>

            <div className="space-y-3">
              {analytics &&
                Object.entries(analytics.breakdown).map(([label, stat]) => {
                  const pct =
                    analytics.totalBytes > 0
                      ? Math.round((stat.bytes / analytics.totalBytes) * 100)
                      : 0;
                  return (
                    <div key={label} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="capitalize font-semibold text-slate-300">
                          {label} ({stat.count})
                        </span>
                        <span className="text-slate-400">{formatBytes(stat.bytes)}</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-900 overflow-hidden">
                        <div className="h-full bg-blue-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
