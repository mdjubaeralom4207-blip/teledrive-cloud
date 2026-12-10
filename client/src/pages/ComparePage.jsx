import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Download, Minus, ShieldCheck, X } from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';

const ROWS = [
  {
    feature: 'Free Storage Capacity',
    teledrive: 'Unlimited (via your Telegram)',
    gdrive: '15 GB (shared with Gmail)',
    mega: '20 GB',
    terabox: '1 TB (ad-supported)',
  },
  {
    feature: 'Monthly Cost',
    teledrive: '$0 Forever',
    gdrive: 'Paid after 15 GB',
    mega: 'Paid after 20 GB',
    terabox: 'Paid for ad-free / HD',
  },
  {
    feature: 'Max Single-File Size (Free)',
    teledrive: '2.0 GB (Resumable)',
    gdrive: 'Up to 15 GB total cap',
    mega: 'Limited transfer quota',
    terabox: '4 GB (slow free speed)',
  },
  {
    feature: '4K Video Direct Streaming',
    teledrive: 'Yes (HTTP 206, no transcode)',
    gdrive: 'Compressed / limit',
    mega: 'Limited quota',
    terabox: 'Paywalled HD / ads',
  },
  {
    feature: 'Full Folder Upload (PC & Android)',
    teledrive: 'Yes (PC + Android APK)',
    gdrive: 'PC & Browser only',
    mega: 'Yes',
    terabox: 'Limited on free tier',
  },
  {
    feature: 'Password & Expiry Share Links',
    teledrive: 'Included Free',
    gdrive: 'No link password',
    mega: 'Paid plan only',
    terabox: 'Basic code only',
  },
  {
    feature: 'Zero Forced Ads / Popups',
    teledrive: '100% Clean UI',
    gdrive: 'Clean UI',
    mega: 'Clean UI',
    terabox: 'Heavy ads on free tier',
  },
  {
    feature: 'Direct Ownership of Stored Files',
    teledrive: 'Your own Telegram chat/channel',
    gdrive: 'Google servers',
    mega: 'MEGA servers',
    terabox: 'TeraBox servers',
  },
];

export default function ComparePage() {
  useEffect(() => {
    document.title =
      'TeleDrive Cloud vs Google Drive vs MEGA vs TeraBox — Free Unlimited Cloud Storage Comparison';
  }, []);

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#060b19]/85 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="hover:opacity-90 transition">
            <TeleDriveLogo size="sm" />
          </Link>
          <div className="flex items-center gap-4 text-xs font-semibold">
            <Link to="/android-apk" className="text-sky-300 hover:text-white transition">
              Android APK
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

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-12">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to TeleDrive Home
        </Link>

        <section className="text-center max-w-3xl mx-auto space-y-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-bold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Free Unlimited Google Drive Alternative
          </div>
          <h1 className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight">
            TeleDrive Cloud vs Google Drive, MEGA &amp; TeraBox
          </h1>
          <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
            Compare why creators, students, and everyday users switch to Telegram-powered unlimited
            cloud storage with zero monthly subscriptions.
          </p>
        </section>

        {/* Responsive Comparison Table */}
        <section className="rounded-2xl bg-[#0b1224] border border-slate-800 overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="bg-[#090f1f] border-b border-slate-800 text-xs uppercase tracking-wider">
                  <th className="py-4 px-5 text-slate-400 font-bold">Feature</th>
                  <th className="py-4 px-5 text-blue-300 font-extrabold bg-blue-600/10">
                    TeleDrive Cloud
                  </th>
                  <th className="py-4 px-5 text-slate-300 font-bold">Google Drive (Free)</th>
                  <th className="py-4 px-5 text-slate-300 font-bold">MEGA (Free)</th>
                  <th className="py-4 px-5 text-slate-300 font-bold">TeraBox (Free)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs sm:text-sm">
                {ROWS.map((row) => (
                  <tr key={row.feature} className="hover:bg-slate-900/40 transition">
                    <td className="py-3.5 px-5 font-semibold text-white">{row.feature}</td>
                    <td className="py-3.5 px-5 font-semibold text-emerald-300 bg-blue-600/5">
                      <span className="inline-flex items-center gap-1.5">
                        <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                        {row.teledrive}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Minus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        {row.gdrive}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Minus className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        {row.mega}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <X className="w-3.5 h-3.5 text-rose-400/80 shrink-0" />
                        {row.terabox}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="rounded-3xl bg-gradient-to-r from-blue-700/25 via-[#0d1832] to-indigo-700/25 border border-blue-500/30 p-7 sm:p-10 text-center space-y-4">
          <h2 className="text-2xl font-extrabold text-white">
            Switch to Unlimited Free Cloud Storage Today
          </h2>
          <p className="max-w-xl mx-auto text-xs sm:text-sm text-slate-300">
            No 15 GB wall, no forced upgrade nags — connect your own Telegram and enjoy clean Drive
            organization on Web and Android.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Link
              to="/auth?mode=register"
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition"
            >
              Create Free Account
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              to="/android-apk"
              className="w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition"
            >
              <Download className="w-4 h-4 text-emerald-400" />
              Download Android APK
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
