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
    detail: 'Instant byte-range seeking with zero full-file buffering.',
  },
  {
    id: 'upload',
    label: '2GB Chunk Upload',
    icon: UploadCloud,
    fileName: 'Project_Raw_Assets_Archive.zip',
    meta: '1.85 GB • 4 Parallel MTProto Workers • 100% Free',
    badge: 'Zero Storage Caps',
    detail: 'Chunked streaming upload directly into encrypted cloud storage.',
  },
  {
    id: 'share',
    label: 'Smart Share Link',
    icon: Share2,
    fileName: 'Product_Launch_Keynote_2026.mp4',
    meta: 'Public Link Active • Viewer & Editor Role Controls',
    badge: 'Access Control Ready',
    detail: 'Share privately by email, approve requests, or switch to public link.',
  },
  {
    id: 'importer',
    label: 'Channel Importer',
    icon: Link2,
    fileName: 'Full_Course_Part_01_4K.mp4',
    meta: 'Imported from t.me/channel/42 • 0 Seconds Wait',
    badge: 'Instant Cloud Import',
    detail: 'Paste any Telegram channel post link to stream instantly without downloading.',
  },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const { user, setUser } = useAuth();
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState('stream');
  const [demoLoading, setDemoLoading] = useState(false);

  useEffect(() => {
    if (user && isNativeApp()) {
      navigate('/drive', { replace: true });
    }
  }, [user, navigate]);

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
      <header className="sticky top-0 z-40 border-b border-slate-800/70 bg-[#060b19]/80 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="hover:opacity-90 transition">
            <TeleDriveLogo size="sm" />
          </Link>

          <div className="flex items-center gap-3 sm:gap-5">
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

      {/* Hero Section */}
      <main className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 pt-10 pb-20 text-center">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-slate-900/90 border border-blue-500/25 text-[11px] sm:text-xs font-medium text-blue-300 mb-6 shadow-md">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>High-Speed Distributed Cloud • 2GB File Limits • 100% Free Forever</span>
        </div>

        <h1 className="text-3xl sm:text-5xl md:text-6xl font-extrabold tracking-tight leading-[1.12] mb-5">
          <span className="text-white block">Unlimited Cloud Storage,</span>
          <span className="bg-gradient-to-r from-blue-400 via-sky-300 to-indigo-400 bg-clip-text text-transparent block mt-1">
            Engineered for Freedom.
          </span>
        </h1>

        <p className="max-w-2xl mx-auto text-sm sm:text-base text-slate-400 leading-relaxed mb-8">
          Experience lightning-fast, unlimited encrypted cloud storage. Upload up to 2GB per file,
          stream 4K videos instantly without downloading, organize folders, and share securely with
          zero storage caps.
        </p>

        {/* CTA Buttons */}
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5 max-w-md mx-auto mb-12">
          <Link
            to="/auth?mode=register"
            className="w-full sm:w-auto flex-1 px-6 py-3.5 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 text-white font-semibold text-sm shadow-xl shadow-blue-600/30 transition inline-flex items-center justify-center gap-2"
          >
            Create Free Account
            <ArrowRight className="w-4 h-4" />
          </Link>
          <button
            onClick={handleInteractiveDemo}
            disabled={demoLoading}
            className="w-full sm:w-auto flex-1 px-6 py-3.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-slate-200 font-semibold text-sm transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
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

        {/* Interactive Workspace Preview Frame */}
        <div className="rounded-2xl bg-[#0b1224]/90 border border-slate-800 shadow-2xl overflow-hidden text-left">
          {/* Fake Browser Chrome */}
          <div className="px-4 py-3 bg-[#090f1f] border-b border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80" />
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400/80" />
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80" />
            </div>
            <div className="text-[11px] font-mono text-slate-400 bg-slate-900 px-3 py-1 rounded-md border border-slate-800">
              teledrive.cloud/workspace
            </div>
            <div className="w-10" />
          </div>

          <div className="p-4 sm:p-6">
            {/* Interactive Tabs */}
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

            {/* Active Feature Card */}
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

            {/* Trust Highlights */}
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
      </main>
    </div>
  );
}
