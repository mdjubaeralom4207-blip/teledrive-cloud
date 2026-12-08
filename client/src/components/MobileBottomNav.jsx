import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  HardDrive,
  Users,
  Plus,
  CloudDownload,
  Settings,
  FolderPlus,
  UploadCloud,
  Link2,
  X,
} from 'lucide-react';

export default function MobileBottomNav({
  activeSection,
  onSelectSection,
  onNewFolder,
  onOpenUpload,
  onOpenImport,
}) {
  const navigate = useNavigate();
  const [fabOpen, setFabOpen] = useState(false);

  const runAction = (fn) => {
    setFabOpen(false);
    fn();
  };

  return (
    <>
      {fabOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs lg:hidden flex items-end justify-center p-4 pb-20">
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-4 space-y-2"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Create or Upload
              </span>
              <button onClick={() => setFabOpen(false)} className="text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <button
              onClick={() => runAction(onOpenUpload)}
              className="w-full p-3 rounded-xl bg-blue-600 text-white text-xs font-semibold flex items-center gap-3"
            >
              <UploadCloud className="w-4 h-4" />
              Upload Files to Cloud (Up to 2GB)
            </button>
            <button
              onClick={() => runAction(onOpenImport)}
              className="w-full p-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold flex items-center gap-3"
            >
              <Link2 className="w-4 h-4 text-blue-500" />
              Import via Stream / Channel Link
            </button>
            <button
              onClick={() => runAction(onNewFolder)}
              className="w-full p-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold flex items-center gap-3"
            >
              <FolderPlus className="w-4 h-4 text-blue-500" />
              New Folder
            </button>
          </div>
        </div>
      )}

      <nav className="fixed bottom-0 inset-x-0 z-30 h-16 bg-white/95 dark:bg-[#0d1424]/95 border-t border-slate-200 dark:border-slate-800 backdrop-blur-md lg:hidden flex items-center justify-around px-2">
        <button
          onClick={() => onSelectSection('drive')}
          className={`flex flex-col items-center gap-0.5 text-[11px] font-medium ${
            activeSection === 'drive' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500'
          }`}
        >
          <HardDrive className="w-4 h-4" />
          <span>Drive</span>
        </button>

        <button
          onClick={() => onSelectSection('shared')}
          className={`flex flex-col items-center gap-0.5 text-[11px] font-medium ${
            activeSection === 'shared' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>Shared</span>
        </button>

        <button
          onClick={() => setFabOpen(!fabOpen)}
          className="-mt-5 w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-600/40 flex items-center justify-center transition active:scale-95"
        >
          <Plus className="w-6 h-6" />
        </button>

        <button
          onClick={() => onSelectSection('imported')}
          className={`flex flex-col items-center gap-0.5 text-[11px] font-medium ${
            activeSection === 'imported' ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500'
          }`}
        >
          <CloudDownload className="w-4 h-4" />
          <span>Imports</span>
        </button>

        <button
          onClick={() => navigate('/settings')}
          className="flex flex-col items-center gap-0.5 text-[11px] font-medium text-slate-500"
        >
          <Settings className="w-4 h-4" />
          <span>Settings</span>
        </button>
      </nav>
    </>
  );
}
