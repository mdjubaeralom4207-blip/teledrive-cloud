import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  FolderPlus,
  UploadCloud,
  Link2,
  HardDrive,
  Users,
  CloudDownload,
  Star,
  Trash2,
  Settings,
  X,
  Send,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import TeleDriveLogo from './TeleDriveLogo';
import { formatBytes } from '../utils/format';

export default function Sidebar({
  open,
  onClose,
  activeSection,
  onSelectSection,
  onNewFolder,
  onOpenUpload,
  onOpenImport,
  onSyncChannel,
  syncingChannel,
  user,
  storageBytes,
}) {
  const navigate = useNavigate();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => {
    const handler = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const navItems = [
    { id: 'drive', label: 'My Drive', icon: HardDrive },
    { id: 'shared', label: 'Shared with me', icon: Users },
    { id: 'imported', label: 'Imported Media', icon: CloudDownload },
    { id: 'starred', label: 'Starred', icon: Star },
    { id: 'trash', label: 'Trash', icon: Trash2 },
  ];

  const handleAction = (fn) => {
    setNewMenuOpen(false);
    onClose?.();
    fn();
  };

  return (
    <>
      {open && (
        <div
          onClick={onClose}
          className="fixed inset-0 z-40 bg-black/45 backdrop-blur-xs lg:hidden"
        />
      )}

      <aside
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 bg-white dark:bg-[#0d1424] border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 ${
          open ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Logo Row */}
        <div className="h-16 px-4 flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80">
          <TeleDriveLogo size="sm" showBadge={false} darkText />
          <button
            onClick={onClose}
            className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* + New Button & Popover */}
        <div className="p-3 relative">
          <button
            onClick={() => setNewMenuOpen(!newMenuOpen)}
            className="w-full py-2.5 px-4 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm flex items-center gap-2.5 text-sm font-semibold text-slate-800 dark:text-slate-100 transition"
          >
            <Plus className="w-4 h-4 text-blue-600" />
            <span>New</span>
          </button>

          {newMenuOpen && (
            <div className="mt-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden z-20">
              <button
                onClick={() => handleAction(onNewFolder)}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
              >
                <FolderPlus className="w-4 h-4 text-blue-600" />
                New Folder
              </button>
              <button
                onClick={() => handleAction(onOpenUpload)}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800"
              >
                <UploadCloud className="w-4 h-4 text-blue-600" />
                Upload Files / Folder
              </button>
              <button
                onClick={() => handleAction(onOpenImport)}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800"
              >
                <Link2 className="w-4 h-4 text-indigo-500" />
                Import via Stream / Channel Link
              </button>
              {user?.tgConnected && (
                <button
                  onClick={() => handleAction(onSyncChannel)}
                  disabled={syncingChannel}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800"
                >
                  <RefreshCw className={`w-4 h-4 text-emerald-500 ${syncingChannel ? 'animate-spin' : ''}`} />
                  Sync {user.tgStorageChatTitle || 'Channel'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  onSelectSection(item.id);
                  onClose?.();
                }}
                className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-3 text-xs sm:text-sm font-medium transition ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <button
            onClick={() => {
              onClose?.();
              navigate('/settings');
            }}
            className="w-full px-3 py-2.5 rounded-xl flex items-center gap-3 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>Account Settings</span>
          </button>

          {installPrompt && (
            <button
              onClick={handleInstallApp}
              className="w-full px-3 py-2.5 rounded-xl flex items-center gap-3 text-xs sm:text-sm font-semibold text-blue-600 dark:text-blue-400 bg-blue-50/80 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 transition mt-2"
            >
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>Install Mobile / Desktop App</span>
            </button>
          )}
        </nav>

        {/* Bottom Storage & Cloud Node Status */}
        <div className="p-3.5 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-600 dark:text-slate-300">Storage</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">Unlimited</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400"
                style={{ width: storageBytes > 0 ? '28%' : '6%' }}
              />
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {formatBytes(storageBytes)} stored in TeleDrive Cloud
            </div>
          </div>

          <button
            onClick={() => {
              onClose?.();
              navigate('/settings?tab=telegram');
            }}
            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400 transition flex items-center gap-2.5 text-left"
          >
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                user?.tgConnected
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-blue-600/10 text-blue-600 dark:text-blue-400'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    user?.tgConnected ? 'bg-emerald-500' : 'bg-amber-400'
                  }`}
                />
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                  {user?.tgConnected ? user.tgUsername || 'Connected' : 'Connect Cloud Node'}
                </span>
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                {user?.tgConnected
                  ? `Target: ${user.tgStorageChatTitle || 'Saved Messages'}`
                  : 'Click to link your Telegram account'}
              </div>
            </div>
          </button>
        </div>
      </aside>
    </>
  );
}
