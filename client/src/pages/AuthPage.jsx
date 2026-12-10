import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  CheckCircle2,
  Clock,
  RefreshCw,
  Shield,
  ExternalLink,
} from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

function evaluatePassword(pw) {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[a-z]/.test(pw)) score += 1;
  if (/[0-9]/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;

  if (!pw) return { score: 0, label: '', color: 'bg-slate-700', textColor: 'text-slate-400' };
  if (score <= 2) return { score, label: 'Weak', color: 'bg-rose-500', textColor: 'text-rose-400' };
  if (score <= 4) return { score, label: 'Medium', color: 'bg-amber-400', textColor: 'text-amber-400' };
  return { score, label: 'Strong', color: 'bg-emerald-500', textColor: 'text-emerald-400' };
}

export default function AuthPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user, loading, setUser } = useAuth();
  const { showToast } = useToast();

  const rawMode = searchParams.get('mode');
  const initialMode = ['login', 'register', 'forgot', 'reset'].includes(rawMode) ? rawMode : 'login';
  const [mode, setMode] = useState(initialMode);
  const resetToken = searchParams.get('token') || '';

  // Form fields
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [requires2FA, setRequires2FA] = useState(false);

  // Pending Verification & Forgot Password state
  const [pendingEmail, setPendingEmail] = useState('');
  const [fallbackUrl, setFallbackUrl] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [changingEmail, setChangingEmail] = useState(false);
  const [newPendingEmail, setNewPendingEmail] = useState('');
  const [pendingPassword, setPendingPassword] = useState('');
  const [forgotSent, setForgotSent] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const strength = useMemo(() => evaluatePassword(password), [password]);

  useEffect(() => {
    if (user && !loading) {
      navigate('/drive', { replace: true });
    }
  }, [user, loading, navigate]);

  useEffect(() => {
    const m = searchParams.get('mode');
    if (['login', 'register', 'forgot', 'reset'].includes(m)) {
      setMode(m);
      setPendingEmail('');
      setForgotSent(false);
      setError('');
    }
  }, [searchParams]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (mode === 'forgot') {
      setSubmitting(true);
      try {
        await apiFetch('/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        setForgotSent(true);
        showToast('If an account exists, a password reset link has been sent!', 'success');
      } catch (err) {
        setError(err.message || 'Failed to send reset link');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'reset') {
      if (!resetToken) {
        setError('Reset link token is missing. Please request a new password reset.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match');
        return;
      }
      if (strength.score < 5) {
        setError('Password must be 8+ chars with uppercase, lowercase, number, and symbol');
        return;
      }
      setSubmitting(true);
      try {
        await apiFetch('/auth/reset-password', {
          method: 'POST',
          body: { token: resetToken, newPassword: password },
        });
        showToast('Password updated! Please sign in with your new password.', 'success');
        setPassword('');
        setConfirmPassword('');
        setMode('login');
        navigate('/auth?mode=login', { replace: true });
      } catch (err) {
        setError(err.message || 'Failed to reset password');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'register') {
      if (password !== confirmPassword) {
        setError('Passwords do not match');
        return;
      }
      if (strength.score < 5) {
        setError('Password must be 8+ chars with uppercase, lowercase, number, and symbol');
        return;
      }

      setSubmitting(true);
      try {
        const res = await apiFetch('/auth/register', {
          method: 'POST',
          body: { fullName, email, password },
        });
        setPendingEmail(res.email);
        setFallbackUrl(res.fallbackVerifyUrl || '');
        setCooldown(60);
        if (res.emailSent) {
          showToast('Verification link sent to your email!', 'success');
        } else {
          showToast('Account created! Check verification link below.', 'info');
        }
      } catch (err) {
        setError(err.message || 'Registration failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Sign In
    setSubmitting(true);
    try {
      const res = await apiFetch('/auth/login', {
        method: 'POST',
        body: { email, password, totpCode: requires2FA ? totpCode : undefined },
      });

      if (res.requires2FA) {
        setRequires2FA(true);
        showToast('Enter your 6-digit 2FA authenticator code', 'info');
        return;
      }

      setUser(res.user);
      showToast('Signed in successfully!', 'success');
      navigate('/drive');
    } catch (err) {
      if (err.data?.needsVerification) {
        setPendingEmail(err.data.email || email);
        setCooldown(0);
      }
      setError(err.message || 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || !pendingEmail) return;
    setError('');
    try {
      const res = await apiFetch('/auth/resend-verification', {
        method: 'POST',
        body: { email: pendingEmail },
      });
      setCooldown(60);
      if (res.fallbackVerifyUrl) setFallbackUrl(res.fallbackVerifyUrl);
      showToast('Verification link resent!', 'success');
    } catch (err) {
      setError(err.message);
      if (err.data?.retryAfter) setCooldown(err.data.retryAfter);
    }
  };

  const handleChangePendingEmail = async (e) => {
    e.preventDefault();
    if (!newPendingEmail.trim()) return;
    const pw = pendingPassword || password;
    if (!pw) {
      setError('Please enter your account password to confirm email change');
      return;
    }
    setError('');
    try {
      const res = await apiFetch('/auth/change-pending-email', {
        method: 'POST',
        body: { oldEmail: pendingEmail, newEmail: newPendingEmail.trim(), password: pw },
      });
      setPendingEmail(res.email);
      setFallbackUrl(res.fallbackVerifyUrl || '');
      setChangingEmail(false);
      setNewPendingEmail('');
      setPendingPassword('');
      setCooldown(60);
      showToast('Email updated and new verification link sent!', 'success');
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100 flex flex-col items-center justify-center px-4 py-8 relative overflow-hidden">
      <div className="pointer-events-none fixed inset-0">
        <div className="absolute -top-32 left-1/2 -translate-x-1/2 w-[560px] h-[340px] rounded-full bg-blue-600/15 blur-[120px]" />
      </div>

      <div className="relative z-10 w-full max-w-md">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white mb-5 transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Home
        </Link>

        <div className="rounded-2xl bg-[#0d152a]/90 border border-slate-800/90 shadow-2xl p-6 sm:p-7 backdrop-blur-xl">
          {/* Header */}
          <div className="text-center mb-6">
            <div className="flex justify-center mb-2">
              <TeleDriveLogo size="md" />
            </div>
            <p className="text-xs text-slate-400">
              Unlimited High-Speed Cloud Storage &amp; Streaming
            </p>
          </div>

          {pendingEmail ? (
            /* Pending Email Verification View (Matches Video 03:07-03:20) */
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-blue-950/40 border border-blue-500/30 flex items-start gap-2.5 text-xs text-blue-200">
                <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <span>
                  A verification link has been sent to your email address. Please check your inbox
                  (and spam/promotions folder) to activate your account.
                </span>
              </div>

              <div className="text-center py-3">
                <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center mx-auto mb-3 text-blue-400">
                  <Mail className="w-6 h-6" />
                </div>
                <p className="text-xs text-slate-400 mb-2">We&apos;ve sent an account verification link to:</p>
                <div className="inline-block px-3.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-semibold text-blue-300">
                  {pendingEmail}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs text-slate-300 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-blue-400">
                  <Clock className="w-3.5 h-3.5" />
                  <span>Link valid for 24 hours</span>
                </div>
                <p className="text-slate-400 leading-relaxed">
                  Click the verification button in your email to activate your unlimited cloud
                  storage. If you don&apos;t see it, check your spam or promotions folder.
                </p>
              </div>

              {fallbackUrl && (
                <div className="p-3 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 space-y-1.5">
                  <div className="font-semibold">Direct Verification Link (Email fallback):</div>
                  <a
                    href={fallbackUrl}
                    className="inline-flex items-center gap-1 text-sky-400 underline break-all"
                  >
                    Click here to verify now <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/30 text-xs text-rose-300">
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={handleResend}
                disabled={cooldown > 0}
                className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 transition inline-flex items-center justify-center gap-2 disabled:opacity-55"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {cooldown > 0 ? `Resend link in ${cooldown}s` : 'Resend verification link'}
              </button>

              {!changingEmail ? (
                <button
                  type="button"
                  onClick={() => setChangingEmail(true)}
                  className="w-full text-center text-xs text-slate-400 hover:text-white transition py-1"
                >
                  Change email address
                </button>
              ) : (
                <form onSubmit={handleChangePendingEmail} className="space-y-2 pt-1">
                  <div className="flex gap-2">
                    <input
                      type="email"
                      required
                      value={newPendingEmail}
                      onChange={(e) => setNewPendingEmail(e.target.value)}
                      placeholder="Enter new email..."
                      className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      className="px-3 py-2 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-500"
                    >
                      Update
                    </button>
                  </div>
                  {!password && (
                    <input
                      type="password"
                      required
                      value={pendingPassword}
                      onChange={(e) => setPendingPassword(e.target.value)}
                      placeholder="Confirm your account password..."
                      className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white focus:outline-none focus:border-blue-500"
                    />
                  )}
                </form>
              )}
            </div>
          ) : mode === 'forgot' ? (
            /* Forgot Password View */
            <div className="space-y-4">
              {forgotSent ? (
                <div className="space-y-4 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center mx-auto text-blue-400">
                    <Mail className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-bold text-white">Check your email</h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    If a verified TeleDrive account exists for{' '}
                    <span className="text-blue-300 font-semibold">{email}</span>, we&apos;ve sent a
                    30-minute password reset link. Please check your inbox and spam folder.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotSent(false);
                      setMode('login');
                      setError('');
                    }}
                    className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
                  >
                    Back to Sign In
                  </button>
                </div>
              ) : (
                <>
                  <div className="text-center">
                    <h2 className="text-base font-bold text-white">Forgot your password?</h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Enter your account email and we&apos;ll send you a reset link.
                    </p>
                  </div>
                  {error && (
                    <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs text-rose-300">
                      {error}
                    </div>
                  )}
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Email Address
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@gmail.com"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white font-semibold text-xs sm:text-sm shadow-lg shadow-blue-600/30 transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      {submitting ? 'Sending Reset Link...' : 'Send Password Reset Link'}
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setError('');
                      }}
                      className="w-full text-center text-xs text-slate-400 hover:text-white transition py-1"
                    >
                      Back to Sign In
                    </button>
                  </form>
                </>
              )}
            </div>
          ) : mode === 'reset' ? (
            /* Reset Password View */
            <div className="space-y-4">
              <div className="text-center">
                <h2 className="text-base font-bold text-white">Create a New Password</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Choose a strong password for your TeleDrive Cloud account.
                </p>
              </div>
              {error && (
                <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs text-rose-300">
                  {error}
                </div>
              )}
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    New Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPw ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Min. 8 characters (A-Z, a-z, 0-9, !@#)"
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw(!showPw)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {password && (
                    <div className="mt-2">
                      <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${strength.color}`}
                          style={{ width: `${(strength.score / 5) * 100}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] mt-1">
                        <span className="text-slate-500">Strength</span>
                        <span className={`font-semibold ${strength.textColor}`}>{strength.label}</span>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showConfirmPw ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repeat your new password"
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw(!showConfirmPw)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white font-semibold text-xs sm:text-sm shadow-lg shadow-blue-600/30 transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {submitting ? 'Updating Password...' : 'Update Password'}
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                    navigate('/auth?mode=login', { replace: true });
                  }}
                  className="w-full text-center text-xs text-slate-400 hover:text-white transition py-1"
                >
                  Back to Sign In
                </button>
              </form>
            </div>
          ) : (
            /* Sign In / Create Account Form */
            <>
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-900 border border-slate-800 mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                    setRequires2FA(false);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold transition ${
                    mode === 'login' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError('');
                    setRequires2FA(false);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold transition ${
                    mode === 'register' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Create Account
                </button>
              </div>

              {error && (
                <div className="mb-4 p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs text-rose-300">
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Full Name
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Enter Your Full Name"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    {mode === 'register' ? 'Email / Email Address' : 'Email Address'}
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  {mode === 'register' && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      A verification link will be sent to this email address to activate your account.
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-slate-300">
                      Password
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('forgot');
                          setForgotSent(false);
                          setError('');
                        }}
                        className="text-[11px] font-semibold text-blue-400 hover:text-blue-300 transition"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPw ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={mode === 'register' ? 'Min. 8 characters (A-Z, a-z, 0-9, !@#)' : 'Enter your password'}
                      className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw(!showPw)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  {mode === 'register' && password && (
                    <div className="mt-2">
                      <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${strength.color}`}
                          style={{ width: `${(strength.score / 5) * 100}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] mt-1">
                        <span className="text-slate-500">Strength</span>
                        <span className={`font-semibold ${strength.textColor}`}>{strength.label}</span>
                      </div>
                    </div>
                  )}
                </div>

                {mode === 'register' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Confirm Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type={showConfirmPw ? 'text' : 'password'}
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Repeat your password"
                        className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-slate-900/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPw(!showConfirmPw)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                      >
                        {showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {mode === 'login' && requires2FA && (
                  <div>
                    <label className="block text-xs font-semibold text-blue-300 mb-1.5">
                      2FA Authenticator Code
                    </label>
                    <div className="relative">
                      <Shield className="w-4 h-4 text-blue-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        placeholder="6-digit code"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-900/90 border border-blue-500/60 text-sm text-white placeholder-slate-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white font-semibold text-xs sm:text-sm shadow-lg shadow-blue-600/30 transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {submitting
                    ? mode === 'register'
                      ? 'Sending Verification Link...'
                      : 'Signing In...'
                    : mode === 'register'
                    ? 'Create Account & Send Verification Link'
                    : 'Sign In to Cloud Drive'}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
