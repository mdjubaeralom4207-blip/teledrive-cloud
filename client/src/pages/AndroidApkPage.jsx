import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FolderUp,
  Layers,
  Bell,
  Share2,
  ShieldCheck,
  Smartphone,
  Zap,
} from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';

const MOBILE_FEATURES = [
  {
    icon: FolderUp,
    title: 'Native Android Folder Picker',
    desc: 'Pick any folder on your phone using Android Storage Access Framework (USE THIS FOLDER) and upload every nested subfolder automatically.',
  },
  {
    icon: Bell,
    title: 'True Background Uploads & Downloads',
    desc: 'Android Foreground Service keeps 2GB uploads and downloads running even if you lock your screen or close the app, with Pause/Resume/Cancel right in the notification shade.',
  },
  {
    icon: Share2,
    title: 'Direct System Share Sheet Target',
    desc: 'Share photos, videos, or PDFs directly from Gallery, WhatsApp, or File Manager into TeleDrive Cloud in one tap.',
  },
  {
    icon: Layers,
    title: 'Smooth Touch Swipe Media Gallery',
    desc: 'Swipe left or right between photos, videos, and audio inside any folder without closing the media viewer.',
  },
  {
    icon: Zap,
    title: 'Zero-Flash Direct Launch',
    desc: 'Once signed in, tapping the TeleDrive icon opens directly into My Drive without flashing the landing page.',
  },
  {
    icon: ShieldCheck,
    title: 'Built Directly via GitHub Actions',
    desc: 'Open, reproducible APK builds published straight to GitHub Releases with encrypted MTProto sessions and 2FA support.',
  },
];

export default function AndroidApkPage() {
  const [apkInfo, setApkInfo] = useState({
    version: '2.2',
    downloadUrl: '/api/apk/download',
    releasesUrl: 'https://github.com/mdjubaeralom4207-blip/teledrive-cloud/releases/latest',
  });

  useEffect(() => {
    document.title = 'Download TeleDrive Cloud Android APK (v2.2) — Unlimited Telegram Cloud Drive';
    fetch('/api/apk/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.downloadUrl) {
          setApkInfo({
            version: data.version || '2.2',
            downloadUrl: '/api/apk/download',
            releasesUrl:
              data.releasesUrl ||
              'https://github.com/mdjubaeralom4207-blip/teledrive-cloud/releases/latest',
          });
        }
      })
      .catch(() => {});
  }, []);

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#060b19]/85 backdrop-blur-xl">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="hover:opacity-90 transition">
            <TeleDriveLogo size="sm" />
          </Link>
          <div className="flex items-center gap-4 text-xs font-semibold">
            <Link to="/compare" className="text-slate-300 hover:text-white transition hidden sm:inline">
              Compare Plans
            </Link>
            <Link
              to="/auth?mode=register"
              className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 text-white transition"
            >
              Get Started Free
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-14">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to TeleDrive Home
        </Link>

        {/* Hero */}
        <section className="rounded-3xl bg-gradient-to-br from-[#0e1a36] via-[#0b1224] to-[#081326] border border-blue-500/30 p-6 sm:p-10 space-y-6 shadow-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
            <Smartphone className="w-3.5 h-3.5" />
            Official Android App • Version {apkInfo.version} • Free Unlimited Cloud
          </div>

          <h1 className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight leading-tight">
            Download TeleDrive Cloud Android APK
          </h1>

          <p className="max-w-2xl text-sm sm:text-base text-slate-300 leading-relaxed">
            Turn your Android phone into an unlimited cloud storage powerhouse backed by your own
            Telegram account. Upload 2.0 GB files and full folders in the background, swipe through
            4K videos and photos, and share password-protected links effortlessly.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a
              href={apkInfo.downloadUrl}
              className="px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg shadow-emerald-600/30 inline-flex items-center gap-2 transition"
            >
              <Download className="w-4 h-4" />
              Download TeleDrive-Cloud.apk (v{apkInfo.version})
            </a>
            <a
              href={apkInfo.releasesUrl}
              target="_blank"
              rel="noreferrer"
              className="px-5 py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold text-sm transition"
            >
              GitHub Releases Mirror
            </a>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 text-xs">
            <div className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800">
              <div className="text-slate-400">Latest Version</div>
              <div className="text-white font-bold mt-0.5">v{apkInfo.version}</div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800">
              <div className="text-slate-400">Requirement</div>
              <div className="text-white font-bold mt-0.5">Android 6.0+</div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800">
              <div className="text-slate-400">Storage Limit</div>
              <div className="text-emerald-400 font-bold mt-0.5">Unlimited (2GB/file)</div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-900/75 border border-slate-800">
              <div className="text-slate-400">Price</div>
              <div className="text-white font-bold mt-0.5">$0 Free Forever</div>
            </div>
          </div>
        </section>

        {/* Mobile Features Grid */}
        <section className="space-y-6">
          <h2 className="text-2xl font-extrabold text-white">
            Why Use the Native TeleDrive Android App?
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {MOBILE_FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div
                  key={f.title}
                  className="p-5 rounded-2xl bg-[#0b1224] border border-slate-800 space-y-2.5"
                >
                  <div className="w-10 h-10 rounded-xl bg-blue-600/15 border border-blue-500/30 text-blue-400 flex items-center justify-center">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm sm:text-base font-bold text-white">{f.title}</h3>
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{f.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Step by Step Install Guide + Bangla Overview */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-6 rounded-2xl bg-[#0b1224] border border-slate-800 space-y-4">
            <h2 className="text-lg font-extrabold text-white">How to Install TeleDrive APK</h2>
            <ol className="space-y-3 text-xs sm:text-sm text-slate-300">
              <li className="flex gap-3">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Tap <strong>Download TeleDrive-Cloud.apk</strong> above to save the installer to
                  your phone.
                </span>
              </li>
              <li className="flex gap-3">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Open the APK file from your Downloads notification and allow{' '}
                  <strong>Install unknown apps</strong> for your browser if prompted.
                </span>
              </li>
              <li className="flex gap-3">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Launch TeleDrive Cloud, sign in (or create a free account), connect Telegram in
                  Settings, and start uploading folders or streaming 4K media!
                </span>
              </li>
            </ol>
          </div>

          <div className="p-6 rounded-2xl bg-[#0b1224] border border-blue-500/25 space-y-3">
            <h2 className="text-lg font-extrabold text-white">
              অ্যান্ড্রয়েডে ফ্রি আনলিমিটেড ক্লাউড স্টোরেজ (TeleDrive APK)
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              টেলিগ্রাম অ্যাকাউন্ট ব্যবহার করে সম্পূর্ণ ফ্রিতে আনলিমিটেড ফটো, ভিডিও, ডকুমেন্ট ও পুরো
              ফোল্ডার ব্যাকআপ রাখতে TeleDrive Cloud Android APK ইনস্টল করুন। ফোনের স্ক্রিন অফ বা
              অ্যাপ ক্লোজ থাকলেও ব্যাকগ্রাউন্ডে ২ জিবি পর্যন্ত ফাইল আপলোড ও ডাউনলোড চলবে, আর ফোল্ডারের
              ভেতর হাতে স্লাইড করেই সব ছবি ও ভিডিও দেখতে পারবেন।
            </p>
            <div className="pt-2 flex flex-wrap gap-3">
              <Link
                to="/compare"
                className="text-xs font-semibold text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
              >
                Google Drive-এর সাথে তুলনা দেখুন <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
