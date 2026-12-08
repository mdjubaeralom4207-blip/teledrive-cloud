import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Menu,
  Search,
  RefreshCw,
  LayoutGrid,
  List,
  Moon,
  Sun,
  ChevronRight,
  Folder,
  MoreVertical,
  Play,
  Download,
  Share2,
  Star,
  Pencil,
  FolderInput,
  Info,
  Trash2,
  RotateCcw,
  UploadCloud,
  Link2,
  FolderPlus,
  Video,
  Image as ImageIcon,
  FileText,
  Music,
  Film,
  Send,
  LogOut,
  Settings,
} from 'lucide-react';
import Sidebar from '../components/Sidebar';
import MobileBottomNav from '../components/MobileBottomNav';
import NewFolderModal from '../components/modals/NewFolderModal';
import UploadModal from '../components/modals/UploadModal';
import ImportLinkModal from '../components/modals/ImportLinkModal';
import MediaPlayerModal from '../components/modals/MediaPlayerModal';
import ShareModal from '../components/modals/ShareModal';
import RenameModal from '../components/modals/RenameModal';
import MoveModal from '../components/modals/MoveModal';
import FileInfoModal from '../components/modals/FileInfoModal';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useUpload } from '../context/UploadContext';
import {
  formatBytes,
  formatDateShort,
  formatDuration,
  getFileKind,
  getInitials,
} from '../utils/format';

const CATEGORY_PILLS = [
  { id: 'all', label: 'All', icon: null },
  { id: 'video', label: 'Videos', icon: Video },
  { id: 'photo', label: 'Photos', icon: ImageIcon },
  { id: 'pdf', label: 'PDFs', icon: FileText },
  { id: 'audio', label: 'Audio', icon: Music },
];

const SECTION_LABELS = {
  drive: 'My Drive',
  shared: 'Shared with me',
  imported: 'Imported Media',
  starred: 'Starred',
  trash: 'Trash',
};

export default function WorkspacePage({ darkMode, setDarkMode }) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { showToast } = useToast();
  const { activeCount, setIsModalOpen, isModalOpen, subscribeComplete } = useUpload();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [section, setSection] = useState('drive');
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [breadcrumbs, setBreadcrumbs] = useState([]);
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState('grid'); // grid | list
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);

  const [folders, setFolders] = useState([]);
  const [files, setFiles] = useState([]);
  const [storageBytes, setStorageBytes] = useState(0);
  const [loading, setLoading] = useState(true);

  // Active item menus & modals
  const [openMenuKey, setOpenMenuKey] = useState(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [playerFile, setPlayerFile] = useState(null);
  const [shareFile, setShareFile] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null); // { item, kind }
  const [moveFile, setMoveFile] = useState(null);
  const [infoFile, setInfoFile] = useState(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const fParams = new URLSearchParams({ section });
      if (currentFolderId && section === 'drive') fParams.set('parentId', currentFolderId);
      if (search.trim()) fParams.set('search', search.trim());

      const fileParams = new URLSearchParams({ section, category });
      if (currentFolderId && section === 'drive') fileParams.set('folderId', currentFolderId);
      if (search.trim()) fileParams.set('search', search.trim());

      const [folderRes, fileRes, analyticsRes] = await Promise.all([
        apiFetch(`/folders?${fParams.toString()}`),
        apiFetch(`/files?${fileParams.toString()}`),
        apiFetch('/account/analytics').catch(() => ({ totalBytes: 0 })),
      ]);

      setFolders(folderRes.folders || []);
      setFiles(fileRes.files || []);
      setStorageBytes(analyticsRes.totalBytes || 0);

      if (section === 'drive' && currentFolderId) {
        const bcRes = await apiFetch(`/folders/${currentFolderId}/breadcrumbs`);
        setBreadcrumbs(bcRes.breadcrumbs || []);
      } else {
        setBreadcrumbs([]);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load workspace', 'error');
    } finally {
      setLoading(false);
    }
  }, [section, currentFolderId, category, search, showToast]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    return subscribeComplete(() => {
      loadWorkspace();
    });
  }, [subscribeComplete, loadWorkspace]);

  // Close menus on outside click
  useEffect(() => {
    const handler = () => {
      setOpenMenuKey(null);
      setAvatarMenuOpen(false);
    };
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, []);

  const handleSelectSection = (sec) => {
    setSection(sec);
    setCurrentFolderId(null);
    setBreadcrumbs([]);
  };

  const handleToggleStar = async (item, kind = 'file') => {
    const nextVal = !item.is_starred;
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      await apiFetch(endpoint, { method: 'PATCH', body: { is_starred: nextVal } });
      showToast(nextVal ? 'Added to Starred' : 'Removed from Starred', 'info');
      loadWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleTrash = async (item, kind = 'file') => {
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      await apiFetch(endpoint, { method: 'PATCH', body: { is_trashed: true } });
      showToast('Moved to Trash', 'info');
      loadWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleRestore = async (item, kind = 'file') => {
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}/restore` : `/files/${item.id}/restore`;
      await apiFetch(endpoint, { method: 'POST' });
      showToast('Restored from Trash', 'success');
      loadWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteForever = async (item, kind = 'file') => {
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      await apiFetch(endpoint, { method: 'DELETE' });
      showToast('Permanently deleted', 'info');
      loadWorkspace();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const renderFileThumb = (file) => {
    const kind = getFileKind(file.mime_type);
    const dur = formatDuration(file.duration);

    if (kind === 'photo') {
      return (
        <div className="relative aspect-[16/10] bg-slate-900 overflow-hidden flex items-center justify-center">
          <img
            src={`/api/stream/${file.id}`}
            alt={file.name}
            loading="lazy"
            className="w-full h-full object-cover"
          />
        </div>
      );
    }

    return (
      <div className="relative aspect-[16/10] bg-[#0a0f1d] flex items-center justify-center overflow-hidden">
        <div className="w-11 h-11 rounded-full bg-white/15 backdrop-blur-sm border border-white/25 flex items-center justify-center text-white shadow-lg group-hover:scale-110 transition">
          {kind === 'video' ? (
            <Play className="w-5 h-5 fill-white ml-0.5" />
          ) : kind === 'audio' ? (
            <Music className="w-5 h-5 text-amber-400" />
          ) : (
            <FileText className="w-5 h-5 text-blue-400" />
          )}
        </div>

        {Boolean(file.is_imported) && (
          <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-indigo-600/90 text-white text-[9px] font-bold tracking-wider uppercase flex items-center gap-1">
            <Film className="w-2.5 h-2.5" />
            FAST STREAM
          </span>
        )}

        {dur && (
          <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono">
            {dur}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#070c18] text-slate-900 dark:text-slate-100 flex">
      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        activeSection={section}
        onSelectSection={handleSelectSection}
        onNewFolder={() => setNewFolderOpen(true)}
        onOpenUpload={() => setIsModalOpen(true)}
        onOpenImport={() => setImportOpen(true)}
        user={user}
        storageBytes={storageBytes}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-16 lg:pb-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 h-14 px-3 sm:px-6 bg-white/95 dark:bg-[#0d1424]/95 border-b border-slate-200 dark:border-slate-800 backdrop-blur-md flex items-center gap-2 sm:gap-4">
          <button
            onClick={() => setSidebarOpen(true)}
            className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="lg:hidden w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Send className="w-4 h-4 -translate-x-0.5 translate-y-0.5" />
          </div>

          {/* Search */}
          <div className="flex-1 max-w-xl relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-transparent focus:border-blue-500 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none"
            />
          </div>

          {/* Right Action Icons */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              onClick={loadWorkspace}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              onClick={() => setViewMode(viewMode === 'grid' ? 'list' : 'grid')}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Toggle grid/list"
            >
              {viewMode === 'grid' ? <List className="w-4 h-4" /> : <LayoutGrid className="w-4 h-4" />}
            </button>

            <button
              onClick={() => setDarkMode(!darkMode)}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Toggle theme"
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>

            <div className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setAvatarMenuOpen(!avatarMenuOpen);
                }}
                className="w-8 h-8 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shadow"
              >
                {getInitials(user?.fullName)}
              </button>

              {avatarMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 mt-2 w-56 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden z-40"
                >
                  <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {user?.fullName}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{user?.email}</div>
                  </div>
                  <button
                    onClick={() => navigate('/settings')}
                    className="w-full px-4 py-2.5 text-left text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                  >
                    <Settings className="w-3.5 h-3.5 text-slate-400" />
                    Account Settings
                  </button>
                  <button
                    onClick={async () => {
                      await logout();
                      navigate('/');
                    }}
                    className="w-full px-4 py-2.5 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Subheader: Breadcrumbs + Category Pills */}
        <div className="px-4 sm:px-6 pt-3 pb-2 bg-white dark:bg-[#0d1424] border-b border-slate-200 dark:border-slate-800/80 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold overflow-x-auto no-scrollbar">
            <button
              onClick={() => setCurrentFolderId(null)}
              className={`hover:text-blue-600 transition shrink-0 ${
                breadcrumbs.length === 0
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {SECTION_LABELS[section] || 'My Drive'}
            </button>

            {breadcrumbs.map((bc, idx) => (
              <React.Fragment key={bc.id}>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  onClick={() => setCurrentFolderId(bc.id)}
                  className={`truncate max-w-[160px] hover:text-blue-600 transition ${
                    idx === breadcrumbs.length - 1
                      ? 'text-slate-900 dark:text-white font-bold'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {bc.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
            {CATEGORY_PILLS.map((pill) => {
              const Icon = pill.icon;
              const active = category === pill.id;
              return (
                <button
                  key={pill.id}
                  onClick={() => setCategory(pill.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition ${
                    active
                      ? 'bg-slate-900 dark:bg-blue-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {Icon && <Icon className="w-3.5 h-3.5" />}
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Workspace Content */}
        <main className="flex-1 p-4 sm:p-6 space-y-6">
          {/* Folders Section */}
          {folders.length > 0 && (
            <section>
              <h2 className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400 mb-3">
                Folders ({folders.length})
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                {folders.map((folder) => {
                  const menuKey = `folder-${folder.id}`;
                  return (
                    <div
                      key={folder.id}
                      onClick={() => {
                        if (section !== 'trash') {
                          setSection('drive');
                          setCurrentFolderId(folder.id);
                        }
                      }}
                      className="relative group p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400/70 shadow-xs hover:shadow-md transition cursor-pointer"
                    >
                      <div className="flex items-start justify-between mb-3">
                        <Folder
                          className="w-7 h-7 fill-current"
                          style={{ color: folder.color || '#2563eb' }}
                        />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenuKey(openMenuKey === menuKey ? null : menuKey);
                          }}
                          className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                        {folder.name}
                      </div>
                      <div className="flex items-center justify-between mt-1">
                        <span className="text-[11px] text-slate-400">Folder</span>
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: folder.color || '#2563eb' }}
                        />
                      </div>

                      {openMenuKey === menuKey && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-2 top-11 z-30 w-44 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden text-xs"
                        >
                          {section === 'trash' ? (
                            <>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  handleRestore(folder, 'folder');
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <RotateCcw className="w-3.5 h-3.5 text-emerald-500" />
                                Restore
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  handleDeleteForever(folder, 'folder');
                                }}
                                className="w-full px-3.5 py-2.5 text-left text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Delete forever
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  handleToggleStar(folder, 'folder');
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <Star className="w-3.5 h-3.5 text-amber-500" />
                                {folder.is_starred ? 'Remove Starred' : 'Add to Starred'}
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  setRenameTarget({ item: folder, kind: 'folder' });
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <Pencil className="w-3.5 h-3.5 text-slate-400" />
                                Rename
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  handleTrash(folder, 'folder');
                                }}
                                className="w-full px-3.5 py-2.5 text-left text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2 border-t border-slate-100 dark:border-slate-800"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Move to trash
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Files Section */}
          {files.length > 0 && (
            <section>
              <h2 className="text-[11px] font-bold tracking-wider uppercase text-slate-500 dark:text-slate-400 mb-3">
                Files ({files.length})
              </h2>

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
                  {files.map((file) => {
                    const menuKey = `file-${file.id}`;
                    return (
                      <div
                        key={file.id}
                        onClick={() => section !== 'trash' && setPlayerFile(file)}
                        className="relative group rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-500/70 shadow-xs hover:shadow-lg transition cursor-pointer flex flex-col"
                      >
                        <div className="rounded-t-2xl overflow-hidden">{renderFileThumb(file)}</div>

                        <div className="p-3 flex items-start justify-between gap-1.5">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
                              {file.name}
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1">
                              <span>{formatBytes(file.size)}</span>
                              <span>{formatDateShort(file.created_at)}</span>
                            </div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuKey(openMenuKey === menuKey ? null : menuKey);
                            }}
                            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                        </div>

                        {openMenuKey === menuKey && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-2 bottom-10 z-30 w-48 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden text-xs"
                          >
                            {section === 'trash' ? (
                              <>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    handleRestore(file, 'file');
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <RotateCcw className="w-3.5 h-3.5 text-emerald-500" />
                                  Restore
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    handleDeleteForever(file, 'file');
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2.5"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Delete forever
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setPlayerFile(file);
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Play className="w-3.5 h-3.5 text-blue-600" />
                                  Preview / Play
                                </button>
                                <a
                                  href={`/api/download/${file.id}`}
                                  onClick={() => setOpenMenuKey(null)}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Download className="w-3.5 h-3.5 text-slate-500" />
                                  Download
                                </a>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setShareFile(file);
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Share2 className="w-3.5 h-3.5 text-slate-500" />
                                  Share / Get link
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    handleToggleStar(file, 'file');
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Star className="w-3.5 h-3.5 text-amber-500" />
                                  {file.is_starred ? 'Remove Starred' : 'Add to Starred'}
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setRenameTarget({ item: file, kind: 'file' });
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-slate-500" />
                                  Rename
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setMoveFile(file);
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <FolderInput className="w-3.5 h-3.5 text-slate-500" />
                                  Move to...
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setInfoFile(file);
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Info className="w-3.5 h-3.5 text-slate-500" />
                                  File info &amp; details
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    handleTrash(file, 'file');
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Move to trash
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  {files.map((file) => (
                    <div
                      key={file.id}
                      onClick={() => section !== 'trash' && setPlayerFile(file)}
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Play className="w-4 h-4 text-blue-600 shrink-0" />
                        <span className="text-xs sm:text-sm font-semibold truncate">{file.name}</span>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-slate-400 shrink-0">
                        <span>{formatBytes(file.size)}</span>
                        <span className="hidden sm:inline">{formatDateShort(file.created_at)}</span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setShareFile(file);
                          }}
                          className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500"
                          title="Share"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Empty State (Matches Video 03:56 & 05:08) */}
          {!loading && folders.length === 0 && files.length === 0 && (
            <div className="py-16 px-4 text-center max-w-md mx-auto">
              <div className="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800/80 flex items-center justify-center mx-auto mb-4 text-slate-400">
                <Folder className="w-8 h-8" />
              </div>
              <h3 className="text-base sm:text-lg font-bold text-slate-800 dark:text-white">
                {search
                  ? 'No matching files found'
                  : section === 'trash'
                  ? 'Trash is empty'
                  : 'This folder is empty'}
              </h3>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1.5 mb-6 leading-relaxed">
                {section === 'trash'
                  ? 'Files and folders moved to trash will appear here.'
                  : 'Upload files to your TeleDrive Cloud storage or import media links directly from your subscribed Telegram channels.'}
              </p>

              {section !== 'trash' && (
                <div className="flex flex-col items-center gap-3">
                  <button
                    onClick={() => setIsModalOpen(true)}
                    className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-blue-600/25 inline-flex items-center gap-2 transition"
                  >
                    <UploadCloud className="w-4 h-4" />
                    Upload File to Telegram
                  </button>

                  <div className="flex items-center gap-2.5">
                    <button
                      onClick={() => setImportOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:border-blue-400"
                    >
                      <Link2 className="w-3.5 h-3.5 text-blue-600" />
                      Import Telegram Link
                    </button>
                    <button
                      onClick={() => setNewFolderOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 hover:border-blue-400"
                    >
                      <FolderPlus className="w-3.5 h-3.5 text-blue-600" />
                      New Folder
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Background Upload Floating Pill */}
      {activeCount > 0 && !isModalOpen && (
        <button
          onClick={() => setIsModalOpen(true)}
          className="fixed bottom-20 lg:bottom-6 right-4 z-40 px-4 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-2xl flex items-center gap-2 animate-pulse"
        >
          <UploadCloud className="w-4 h-4" />
          Uploading {activeCount} {activeCount === 1 ? 'file' : 'files'}...
        </button>
      )}

      <MobileBottomNav
        activeSection={section}
        onSelectSection={handleSelectSection}
        onNewFolder={() => setNewFolderOpen(true)}
        onOpenUpload={() => setIsModalOpen(true)}
        onOpenImport={() => setImportOpen(true)}
      />

      {/* Modals */}
      <NewFolderModal
        open={newFolderOpen}
        onClose={() => setNewFolderOpen(false)}
        parentId={currentFolderId}
        onCreated={loadWorkspace}
      />

      <UploadModal
        open={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        folderId={currentFolderId}
      />

      <ImportLinkModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        folderId={currentFolderId}
        onImported={loadWorkspace}
      />

      <MediaPlayerModal
        file={playerFile}
        onClose={() => setPlayerFile(null)}
        onShare={(f) => {
          setPlayerFile(null);
          setShareFile(f);
        }}
        onToggleStar={(f) => handleToggleStar(f, 'file')}
      />

      <ShareModal
        file={shareFile}
        onClose={() => setShareFile(null)}
        onUpdated={loadWorkspace}
      />

      <RenameModal
        item={renameTarget?.item}
        kind={renameTarget?.kind}
        onClose={() => setRenameTarget(null)}
        onRenamed={loadWorkspace}
      />

      <MoveModal
        file={moveFile}
        onClose={() => setMoveFile(null)}
        onMoved={loadWorkspace}
      />

      <FileInfoModal file={infoFile} onClose={() => setInfoFile(null)} />
    </div>
  );
}
