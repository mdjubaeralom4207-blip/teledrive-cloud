import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck, FileText } from 'lucide-react';
import TeleDriveLogo from '../components/TeleDriveLogo';

export default function LegalPage({ type = 'privacy' }) {
  const isPrivacy = type === 'privacy';

  useEffect(() => {
    document.title = isPrivacy
      ? 'Privacy Policy — TeleDrive Cloud'
      : 'Terms of Service — TeleDrive Cloud';
  }, [isPrivacy]);

  return (
    <div className="min-h-screen bg-[#060b19] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#060b19]/85 backdrop-blur-xl">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="hover:opacity-90 transition">
            <TeleDriveLogo size="sm" />
          </Link>
          <div className="flex items-center gap-4 text-xs font-semibold">
            <Link
              to={isPrivacy ? '/terms' : '/privacy'}
              className="text-slate-300 hover:text-white transition"
            >
              {isPrivacy ? 'Terms of Service' : 'Privacy Policy'}
            </Link>
            <Link
              to="/auth?mode=login"
              className="px-4 py-2 rounded-full bg-blue-600 hover:bg-blue-500 text-white transition"
            >
              Sign In
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to TeleDrive Home
        </Link>

        <article className="rounded-3xl bg-[#0b1224] border border-slate-800 p-6 sm:p-10 space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-600/15 border border-blue-500/30 text-blue-400 flex items-center justify-center shrink-0">
              {isPrivacy ? <ShieldCheck className="w-5 h-5" /> : <FileText className="w-5 h-5" />}
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-white">
                {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">Effective Date: December 2026 • TeleDrive Cloud</p>
            </div>
          </div>

          {isPrivacy ? (
            <div className="space-y-5 text-xs sm:text-sm text-slate-300 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">1. Data We Store</h2>
                <p>
                  TeleDrive Cloud stores only the metadata needed to organize your cloud drive:
                  account email, full name, bcrypt-hashed password, optional TOTP 2FA secret, folder
                  structure, file names, MIME types, sizes, thumbnails, and Telegram message
                  references.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">2. Your Telegram Files &amp; Encryption</h2>
                <p>
                  Uploaded files stream directly into your own Telegram Saved Messages or chosen
                  private storage channel without being permanently kept on TeleDrive servers. Your
                  Telegram MTProto session string is encrypted at rest using AES-256-GCM.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">3. Permanent Deletion</h2>
                <p>
                  When you permanently delete an uploaded or synced file or folder from Trash,
                  TeleDrive removes its metadata from the database and requests Telegram to revoke
                  and delete the corresponding messages from your chat. You can also disconnect your
                  Telegram session anytime in Account Settings.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">4. No Selling of Personal Data</h2>
                <p>
                  We never sell, rent, or trade your personal information, email address, or file
                  metadata to third parties. Authentication uses HttpOnly cookies with rate limiting
                  and sandboxed media previews.
                </p>
              </section>
            </div>
          ) : (
            <div className="space-y-5 text-xs sm:text-sm text-slate-300 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">1. Acceptance &amp; Account Responsibility</h2>
                <p>
                  By creating an account or using TeleDrive Cloud (Web or Android APK), you agree to
                  keep your login credentials and connected Telegram account secure and to use the
                  service in compliance with applicable laws and Telegram’s Terms of Service.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">2. Acceptable Use &amp; Copyright</h2>
                <p>
                  You retain full ownership of your uploaded files. You may not use TeleDrive Cloud
                  or its public sharing links to distribute malware, illegal material, or
                  copyright-infringing content. Shared links reported for abuse may be restricted.
                </p>
              </section>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-white">3. Service Availability</h2>
                <p>
                  TeleDrive Cloud is provided &ldquo;as is&rdquo; free of charge. While we take
                  strong measures for reliability and resumable uploads, you are encouraged to keep
                  backups of irreplaceable data.
                </p>
              </section>
            </div>
          )}
        </article>
      </main>
    </div>
  );
}
