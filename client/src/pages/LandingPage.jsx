import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Play,
  Video,
  UploadCloud,
  Share2,
  Link2,
  CheckCircle2,
  ShieldCheck,
  Zap,
  Sparkles,
  FolderUp,
  Smartphone,
  Download,
  Lock,
  Trash2,
  Layers,
  ChevronDown,
  KeyRound,
  HardDrive,
} from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { isNativeApp } from '../utils/nativeBridge';

const PREVIEW_TABS = [
  {
    id: 'stream',
    label: '4K Video Stream',
    icon: Video,
    fileName: 'Interstellar.IMAX.2160p.HDR.x265.mkv',
    meta: '1.94 GB • 4K HDR Multi-DC • HTTP 206 Range Stream',
    badge: 'Live Stream Ready',
    detail: 'Instant byte-range seeking with subtitles, speed controls, and zero full-file buffering.',
  },
  {
    id: 'upload',
    label: '2GB Chunk Upload',
    icon: UploadCloud,
    fileName: 'Project_Raw_Assets_Archive.zip',
    meta: '1.85 GB • Resumable 2MB Chunks • Auto-Retry & Retry Queue',
    badge: 'Zero Storage Caps',
    detail: 'Chunked streaming directly into your Telegram cloud with full folder support on PC & Android.',
  },
  {
    id: 'share',
    label: 'Smart Share Link',
    icon: Share2,
    fileName: 'Product_Launch_Keynote_2026.mp4',
    meta: 'Password & Expiry Protected • Subfolder Gallery Ready',
    badge: 'Access Control Ready',
    detail: 'Share files or entire nested folders publicly, privately by email, or with link passwords.',
  },
  {
    id: 'importer',
    label: 'Channel Importer',
    icon: Link2,
    fileName: 'Full_Course_Part_01_4K.mp4',
    meta: 'Imported from t.me/channel/42 • 0 Seconds Wait',
    badge: 'Instant Cloud Import',
    detail: 'Paste any Telegram channel post link or sync your storage channel in one tap.',
  },
];

const HOW_IT_WORKS = [
  {
    step: '01',
    title: 'Create Your Free Account',
    desc: 'Sign up in seconds with email verification and optional TOTP 2FA protection — completely $0 forever with no credit card.',
  },
  {
    step: '02',
    title: 'Connect Your Telegram',
    desc: 'Link your personal Telegram account via encrypted MTProto and pick Saved Messages or any private admin channel as your vault.',
  },
  {
    step: '03',
    title: 'Upload, Stream & Share',
    desc: 'Upload 2GB files or entire nested folders from PC or Android APK, stream 4K videos smoothly, and share secure links anywhere.',
  },
];

const FEATURES = [
  {
    icon: UploadCloud,
    accent: 'text-blue-400 bg-blue-500/15 border-blue-500/30',
    title: '2.0 GB Resumable Chunk Uploads',
    desc: 'Files stream in aligned 2 MB chunks with zero server disk bloat, automatic 502/network recovery, and one-tap Retry / Retry All Failed.',
  },
  {
    icon: FolderUp,
    accent: 'text-sky-400 bg-sky-500/15 border-sky-500/30',
    title: 'Full Folder Upload (PC & Mobile)',
    desc: 'Drag-and-drop folders on desktop or pick an entire folder on Android APK — nested subfolders are recreated automatically in your Drive.',
  },
  {
    icon: Video,
    accent: 'text-indigo-400 bg-indigo-500/15 border-indigo-500/30',
    title: '4K Player & Swipe Media Gallery',
    desc: 'HTTP 206 byte-range seeking, .SRT/.VTT subtitles, PiP, playback speeds, and smooth left/right touch swipe across photos, videos, and audio.',
  },
  {
    icon: Share2,
    accent: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30',
    title: 'Smart Password & Folder Sharing',
    desc: 'Share single files or whole folders (including nested subfolders) with custom passwords, link expiration timers, and email access requests.',
  },
  {
    icon: Link2,
    accent: 'text-amber-400 bg-amber-500/15 border-amber-500/30',
    title: 'Instant Channel Sync & t.me Import',
    desc: 'Paste any t.me post link for zero-wait streaming, or click Sync Channel to pull existing media from your Telegram vault into folders.',
  },
  {
    icon: Trash2,
    accent: 'text-rose-400 bg-rose-500/15 border-rose-500/30',
    title: 'Two-Way Trash & Permanent Delete',
    desc: 'Organize safely with Trash & Starred folders. Emptying Trash or deleting forever cleans up both your Drive and your Telegram messages.',
  },
];

const ANDROID_HIGHLIGHTS = [
  'Native Folder Picker — upload entire folders with subfolders from phone storage',
  'True Foreground Service — uploads & downloads continue even if you close the app',
  'System Share Sheet — share photos, videos, or docs directly from any app to TeleDrive',
  'Notification Bar Controls — live speed, progress bar, Pause, Resume, and Cancel',
  'Zero-Flash Launch — logged-in users open straight into My Drive on startup',
];

const SECURITY_PILLARS = [
  {
    icon: HardDrive,
    title: 'You Own Your Telegram Data',
    desc: 'Files live directly in your own Telegram Saved Messages or private channel — never locked in a proprietary third-party storage silo.',
  },
  {
    icon: KeyRound,
    title: 'AES-256-GCM Session Encryption',
    desc: 'Your MTProto session string is encrypted at rest using AES-256-GCM, and account passwords are hashed with bcrypt.',
  },
  {
    icon: Lock,
    title: '2FA, Rate Limiting & XSS Sandbox',
    desc: 'TOTP Authenticator 2FA, strict CORS, sliding-window rate limits, and sandboxed CSP headers keep previews and accounts safe.',
  },
];

const FAQS = [
  {
    q: 'Is TeleDrive Cloud really free with unlimited storage?',
    a: 'Yes! TeleDrive Cloud charges $0/month and imposes no storage caps because your files are stored inside your own connected Telegram account (up to 2.0 GB per single file, Telegram’s standard MTProto limit).',
  },
  {
    q: 'Can other users or the admin see my uploaded files?',
    a: 'No. When you connect your personal Telegram account, uploads go straight to your own Saved Messages or private Telegram channel unless you explicitly create a share link.',
  },
  {
    q: 'Why install the Android APK instead of using the mobile browser?',
    a: 'Android browsers pause uploads when the screen locks and struggle with full folder selection. The TeleDrive Android APK adds a native folder picker, foreground background upload/download notifications, and direct Share Sheet uploads.',
  },
  {
    q: 'Is the Android APK safe to install?',
    a: 'Yes. The APK is built directly from the open repository via GitHub Actions and published to GitHub Releases. Because it is distributed outside Google Play, Android simply asks you to allow "Install unknown apps" for your browser once.',
  },
  {
    q: 'What happens when I permanently delete a file or folder?',
    a: 'Moving items to Trash keeps them recoverable. When you choose Delete Forever or Empty Trash on uploaded/synced files, TeleDrive removes them from both the app database and your Telegram chat.',
  },
  {
    q: 'What happens if my Wi-Fi drops during a large folder upload?',
    a: 'TeleDrive automatically retries transient errors, recovers from server restarts, and provides per-file Retry and Retry All Failed buttons so you never lose progress on the rest of your folder.',
  },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const { user, setUser } = useAuth();
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState('stream');
  const [demoLoading, setDemoLoading] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);
  const [apkInfo, setApkInfo] = useState({
    version: '2.4',
    downloadUrl: '/api/apk/download',
    releasesUrl: 'https://github.com/mdjubaeralom4207-blip/teledrive-cloud/releases/latest',
  });

  const native = isNativeApp();

  useEffect(() => {
    document.title = 'TeleDrive Cloud — Free Unlimited Cloud Storage, 2GB Uploads & 4K Streaming';
    fetch('/api/apk/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.downloadUrl) {
          setApkInfo({
            version: data.version || '2.4',
            downloadUrl: '/api/apk/download',
            releasesUrl:
              data.releasesUrl ||
              'https://github.com/mdjubaeralom4207-blip/teledrive-cloud/releases/latest',
          });
        }
      })
      .catch(() => {});
  }, []);

  const currentTab = PREVIEW_TABS.find((t) => t.id === activeTab) || PREVIEW_TABS[0];

  const handleInteractiveDemo = async () => {
    setDemoLoading(true);
    try {
      const res = await apiFetch('/auth/demo', { method: 'POST' });
      setUser(res.user);
      showToast('Welcome to the Interactive TeleDrive Demo!', 'success');
      navigate('/drive');
    } catch (err) {
      showToast(err.message || 'Failed to launch demo', 'error');
    } finally {
      setDemoLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100 relative overflow-x-hidden">
      {/* Background Glow */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[780px] h-[420px] rounded-full bg-blue-600/15 blur-[130px]" />
        <div className="absolute bottom-0 right-0 w-[420px] h-[420px] rounded-full bg-indigo-600/10 blur-[120px]" />
      </div>

      {/* Navbar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/70 bg-[#060b19]/85 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="hover:opacity-90 transition shrink-0">
            <TeleDriveLogo size="sm" />
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-xs font-semibold text-slate-300">
            <a href="#features" className="hover:text-white transition">
              Features
            </a>
            <a href="#how-it-works" className="hover:text-white transition">
              How It Works
            </a>
            <Link to="/compare" className="hover:text-white transition">
              Compare
            </Link>
            {!native && (
              <Link to="/android-apk" className="hover:text-white transition text-sky-300">
                Android APK
              </Link>
            )}
            <a href="#security" className="hover:text-white transition">
              Security
            </a>
            <a href="#faq" className="hover:text-white transition">
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            {user ? (
              <Link
                to="/drive"
                className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-blue-600/30 transition inline-flex items-center gap-1.5"
              >
                Open My Drive
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : (
              <>
                <Link
                  to="/auth?mode=login"
                  className="text-xs sm:text-sm font-semibold text-slate-300 hover:text-white transition"
                >
                  Sign In
                </Link>
                <Link
                  to="/auth?mode=register"
                  className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-blue-600/30 transition"
                >
                  Get Started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-20 space-y-20 sm:space-y-24">
        {/* 1. Hero Section */}
        <section className="text-center max-w-5xl mx-auto">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-slate-900/90 border border-blue-500/25 text-[11px] sm:text-xs font-medium text-blue-300 mb-6 shadow-md">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>High-Speed Distributed Cloud • 2GB File Limits • Web &amp; Android APK</span>
          </div>

          <h1 className="text-3xl sm:text-5xl md:text-6xl font-extrabold tracking-tight leading-[1.12] mb-5">
            <span className="text-white block">Unlimited Cloud Storage,</span>
            <span className="bg-gradient-to-r from-blue-400 via-sky-300 to-indigo-400 bg-clip-text text-transparent block mt-1">
              Engineered for Freedom.
            </span>
          </h1>

          <p className="max-w-2xl mx-auto text-sm sm:text-base text-slate-400 leading-relaxed mb-8">
            Turn your Telegram account into a full-featured Google Drive alternative. Upload up to
            2.0 GB per file or entire folders from PC and Android, stream 4K videos instantly, and
            share securely with zero storage caps.
          </p>

          {/* Hero CTA Buttons */}
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 max-w-2xl mx-auto mb-12">
            <Link
              to="/auth?mode=register"
              className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white font-semibold text-sm shadow-xl shadow-blue-600/30 transition inline-flex items-center justify-center gap-2"
            >
              Create Free Account
              <ArrowRight className="w-4 h-4" />
            </Link>

            {!native && (
              <a
                href={apkInfo.downloadUrl}
                className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm shadow-xl shadow-emerald-600/25 transition inline-flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                Download Android APK (v{apkInfo.version})
              </a>
            )}

            <button
              onClick={handleInteractiveDemo}
              disabled={demoLoading}
              className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-slate-200 font-semibold text-sm transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Play className="w-4 h-4 text-blue-400 fill-blue-400/20" />
              {demoLoading ? 'Launching Demo...' : 'Interactive Demo'}
            </button>
          </div>

          {/* 4 Stat Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 mb-10 text-left">
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/65 border border-slate-800/90 backdrop-blur-md">
              <div className="text-xl sm:text-2xl font-extrabold text-white">Unlimited</div>
              <div className="text-xs text-slate-400 mt-1">Free Storage Cap</div>
            </div>
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/65 border border-slate-800/90 backdrop-blur-md">
              <div className="text-xl sm:text-2xl font-extrabold text-white">2.0 GB</div>
              <div className="text-xs text-slate-400 mt-1">Max Single-File Size</div>
            </div>
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/65 border border-slate-800/90 backdrop-blur-md">
              <div className="text-xl sm:text-2xl font-extrabold text-white">Zero Buffering</div>
              <div className="text-xs text-slate-400 mt-1">Multi-DC 4K Streaming</div>
            </div>
            <div className="p-4 sm:p-5 rounded-2xl bg-slate-900/65 border border-slate-800/90 backdrop-blur-md">
              <div className="text-xl sm:text-2xl font-extrabold text-white">$0 / Month</div>
              <div className="text-xs text-slate-400 mt-1">100% Free Forever</div>
            </div>
          </div>

          {/* 2. Interactive Workspace Preview Frame */}
          <div className="rounded-2xl bg-[#0b1224]/90 border border-slate-800 shadow-2xl overflow-hidden text-left">
            <div className="px-4 py-3 bg-[#090f1f] border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80" />
              </div>
              <div className="text-[11px] font-mono text-slate-400 bg-slate-900 px-3 py-1 rounded-md border border-slate-800">
                teledrive-cloud-ci5y.vercel.app/drive
              </div>
              <div className="w-10" />
            </div>

            <div className="p-4 sm:p-6">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
                {PREVIEW_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = tab.id === activeTab;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={`flex items-center justify-center sm:justify-start gap-2 px-3 py-2.5 rounded-xl text-xs font-semibold transition border ${
                        active
                          ? 'bg-blue-600 text-white border-blue-500 shadow-lg shadow-blue-600/25'
                          : 'bg-slate-900/70 text-slate-300 border-slate-800 hover:bg-slate-800/70'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="p-4 sm:p-5 rounded-xl bg-slate-900/80 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
                    <currentTab.icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm sm:text-base font-bold text-white truncate">
                      {currentTab.fileName}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">{currentTab.meta}</div>
                    <div className="text-xs text-slate-500 mt-1">{currentTab.detail}</div>
                  </div>
                </div>

                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold shrink-0 self-start sm:self-center">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  {currentTab.badge}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-5 pt-5 border-t border-slate-800/70 text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" />
                  <span>Encrypted MTProto Session Node</span>
                </div>
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>HTTP 206 Byte-Range 4K Playback</span>
                </div>
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Instant t.me Channel Link Import</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3. How It Works */}
        <section id="how-it-works" className="scroll-mt-20 space-y-8">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/25 text-[11px] font-bold uppercase tracking-wider text-blue-400">
              <Layers className="w-3.5 h-3.5" />
              How It Works
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
              Up and Running in 3 Simple Steps
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              No bot setup or complicated server configuration required — connect your Telegram in
              under a minute.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
            {HOW_IT_WORKS.map((item) => (
              <div
                key={item.step}
                className="p-6 rounded-2xl bg-[#0b1224]/90 border border-slate-800 space-y-3 relative overflow-hidden"
              >
                <div className="text-xs font-extrabold tracking-widest text-blue-400 bg-blue-500/10 border border-blue-500/25 inline-block px-2.5 py-1 rounded-lg">
                  STEP {item.step}
                </div>
                <h3 className="text-base sm:text-lg font-bold text-white">{item.title}</h3>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* 4. Complete Feature Breakdown */}
        <section id="features" className="scroll-mt-20 space-y-8">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-sky-500/10 border border-sky-500/25 text-[11px] font-bold uppercase tracking-wider text-sky-400">
              <Sparkles className="w-3.5 h-3.5" />
              Complete Feature Suite
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
              Everything You Expect from a Modern Cloud Drive
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Built part by part for fast folder management, reliable mobile uploads, and instant
              streaming.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
            {FEATURES.map((feat) => {
              const Icon = feat.icon;
              return (
                <div
                  key={feat.title}
                  className="p-6 rounded-2xl bg-[#0b1224]/85 border border-slate-800 hover:border-slate-700 transition space-y-3"
                >
                  <div
                    className={`w-11 h-11 rounded-xl border flex items-center justify-center ${feat.accent}`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-bold text-white">{feat.title}</h3>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{feat.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* 5. Dedicated Android App (APK) Section */}
        {!native && (
          <section
            id="android-app"
            className="scroll-mt-20 rounded-3xl bg-gradient-to-br from-[#0d1832] via-[#0b1224] to-[#081326] border border-blue-500/30 p-6 sm:p-10 shadow-2xl"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-7 space-y-5">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-bold uppercase tracking-wider">
                  <Smartphone className="w-3.5 h-3.5" />
                  TeleDrive Cloud Android App • v{apkInfo.version}
                </div>

                <h2 className="text-2xl sm:text-3xl font-extrabold text-white leading-tight">
                  Get the Native Android APK for Background Folder Uploads
                </h2>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  Mobile browsers pause transfers when you switch apps. Install the official
                  TeleDrive Cloud APK to unlock native folder picking, background foreground
                  notifications, and direct Share Sheet uploads from any app on your phone.
                </p>

                <ul className="space-y-2.5 text-xs sm:text-sm text-slate-300">
                  {ANDROID_HIGHLIGHTS.map((point) => (
                    <li key={point} className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <a
                    href={apkInfo.downloadUrl}
                    className="px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-lg shadow-emerald-600/30 inline-flex items-center gap-2 transition"
                  >
                    <Download className="w-4 h-4" />
                    Download TeleDrive APK (v{apkInfo.version})
                  </a>
                  <a
                    href={apkInfo.releasesUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-3.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs sm:text-sm font-semibold text-slate-200 transition"
                  >
                    View GitHub Releases
                  </a>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-2xl bg-[#070d1d] border border-slate-800 p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div>
                    <div className="text-sm font-bold text-white">Quick Android Install Guide</div>
                    <div className="text-[11px] text-slate-400">Takes under 30 seconds</div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-blue-600/20 text-blue-300 text-[11px] font-bold">
                    Android 6.0+
                  </span>
                </div>

                <div className="space-y-3 text-xs text-slate-300">
                  <div className="flex gap-3">
                    <span className="w-6 h-6 rounded-full bg-blue-600/25 border border-blue-500/40 text-blue-300 font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <div>
                      <div className="font-semibold text-white">Download TeleDrive-Cloud.apk</div>
                      <div className="text-slate-400 mt-0.5">
                        Tap the green Download button to get the latest signed debug APK directly
                        from GitHub Releases.
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-3">
                    <span className="w-6 h-6 rounded-full bg-blue-600/25 border border-blue-500/40 text-blue-300 font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <div>
                      <div className="font-semibold text-white">Allow Browser App Install</div>
                      <div className="text-slate-400 mt-0.5">
                        Open the downloaded APK and tap Allow from this source if Android prompts
                        for permission.
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-3">
                    <span className="w-6 h-6 rounded-full bg-blue-600/25 border border-blue-500/40 text-blue-300 font-bold flex items-center justify-center shrink-0">
                      3
                    </span>
                    <div>
                      <div className="font-semibold text-white">Sign In &amp; Upload Folders</div>
                      <div className="text-slate-400 mt-0.5">
                        Log in once — the app opens straight to your Drive and syncs uploads in the
                        notification bar.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* 6. Security & Privacy Architecture */}
        <section id="security" className="scroll-mt-20 space-y-8">
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              Security &amp; Privacy
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
              Hardened Architecture You Can Trust
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Your credentials, sessions, and shared files are protected at every layer.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
            {SECURITY_PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <div
                  key={pillar.title}
                  className="p-6 rounded-2xl bg-[#0b1224]/90 border border-slate-800 space-y-3"
                >
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-base font-bold text-white">{pillar.title}</h3>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{pillar.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* 6.5 Compare Highlight & Bengali Overview */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="p-6 sm:p-7 rounded-2xl bg-[#0b1224]/90 border border-slate-800 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-[11px] font-bold uppercase tracking-wider text-indigo-300">
                Free Google Drive Alternative
              </div>
              <h2 className="text-xl sm:text-2xl font-extrabold text-white leading-snug">
                TeleDrive vs Google Drive, MEGA &amp; TeraBox
              </h2>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Why pay monthly subscriptions for 15 GB or 20 GB caps, or deal with intrusive ads
                and throttled downloads? See how TeleDrive Cloud compares feature-by-feature on
                storage cap, 2 GB single-file uploads, folder uploads, 4K streaming, and privacy.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                to="/compare"
                className="px-4 py-2.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition"
              >
                View Full Comparison
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              {!native && (
                <Link
                  to="/android-apk"
                  className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs sm:text-sm font-semibold transition"
                >
                  Android APK Guide
                </Link>
              )}
            </div>
          </div>

          <div
            lang="bn"
            className="p-6 sm:p-7 rounded-2xl bg-[#0b1224]/90 border border-slate-800 flex flex-col justify-between space-y-4"
          >
            <div className="space-y-3">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-bold text-emerald-300">
                বাংলায় সংক্ষিপ্ত পরিচিতি
              </div>
              <h2 className="text-xl sm:text-2xl font-extrabold text-white leading-snug">
                ফ্রি আনলিমিটেড ক্লাউড স্টোরেজ ও টেলিগ্রাম ক্লাউড ড্রাইভ
              </h2>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                TeleDrive Cloud আপনার নিজের টেলিগ্রাম অ্যাকাউন্টকে গুগল ড্রাইভের মতো আধুনিক ও ফ্রি
                আনলিমিটেড ক্লাউড স্টোরেজে রূপান্তর করে। পিসি কিংবা অফিসিয়াল Android APK ব্যবহার করে
                সর্বোচ্চ ২ জিবি পর্যন্ত বড় ফাইল ও সম্পূর্ণ ফোল্ডার ব্যাকগ্রাউন্ডে আপলোড করুন,
                ডাউনলোড ছাড়াই ৪কে ভিডিও স্ট্রিম করুন এবং পাসওয়ার্ড ও এক্সপায়ারি লিংক দিয়ে নিরাপদে
                শেয়ার করুন — কোনো মাসিক সাবস্ক্রিপশন ছাড়াই।
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-[11px] text-slate-300 pt-1">
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
                আনলিমিটেড ফ্রি স্টোরেজ
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
                মোবাইল ফোল্ডার আপলোড APK
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800">
                ৪কে ভিডিও স্ট্রিমিং
              </span>
            </div>
          </div>
        </section>

        {/* 7. FAQ Section */}
        <section id="faq" className="scroll-mt-20 max-w-3xl mx-auto space-y-6">
          <div className="text-center space-y-2">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
              Frequently Asked Questions
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Quick answers about storage limits, privacy, Android APK, and uploads.
            </p>
          </div>

          <div className="space-y-3">
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div
                  key={item.q}
                  className="rounded-2xl bg-[#0b1224]/90 border border-slate-800 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 text-sm font-bold text-white hover:bg-slate-900/60 transition"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180 text-blue-400' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-xs sm:text-sm text-slate-400 leading-relaxed border-t border-slate-800/70 pt-3">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 8. Bottom Conversion CTA */}
        <section className="rounded-3xl bg-gradient-to-r from-blue-700/30 via-[#0d1832] to-indigo-700/30 border border-blue-500/30 p-7 sm:p-10 text-center space-y-4">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white">
            Ready to Stop Paying for Cloud Storage?
          </h2>
          <p className="max-w-xl mx-auto text-xs sm:text-sm text-slate-300">
            Create your free TeleDrive Cloud account or download the Android APK and start uploading
            files and folders in seconds.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Link
              to="/auth?mode=register"
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold shadow-lg shadow-blue-600/30 inline-flex items-center justify-center gap-2 transition"
            >
              Get Started Free
              <ArrowRight className="w-4 h-4" />
            </Link>
            {!native && (
              <a
                href={apkInfo.downloadUrl}
                className="w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition"
              >
                <Download className="w-4 h-4 text-emerald-400" />
                Download APK (v{apkInfo.version})
              </a>
            )}
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="relative z-10 border-t border-slate-800/80 bg-[#050914] py-8 px-4 sm:px-6">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
          <TeleDriveLogo size="sm" />
          <div className="flex flex-wrap items-center justify-center gap-5">
            <a href="#features" className="hover:text-white transition">
              Features
            </a>
            <Link to="/compare" className="hover:text-white transition">
              Compare
            </Link>
            {!native && (
              <Link to="/android-apk" className="hover:text-emerald-400 transition">
                Android APK
              </Link>
            )}
            <Link to="/privacy" className="hover:text-white transition">
              Privacy
            </Link>
            <Link to="/terms" className="hover:text-white transition">
              Terms
            </Link>
            <Link to="/auth?mode=login" className="hover:text-white transition">
              Sign In
            </Link>
          </div>
          <div>© {new Date().getFullYear()} TeleDrive Cloud • Telegram MTProto Storage</div>
        </div>
      </footer>
    </div>
  );
}
