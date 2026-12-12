import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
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
  CheckSquare,
  Square,
  X,
  AlertTriangle,
  Scissors,
  ClipboardPaste,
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
  isNativeApp,
  nativeStartDownload,
  nativeGetAppVersion,
  hasNativeDirectDownload,
} from '../utils/nativeBridge';
import {
  syncStorageChannelDirect,
  deleteTelegramMessagesDirect,
} from '../telegram/browserClient';
import {
  registerFilesForStreaming,
  downloadTelegramFileFallback,
  downloadTelegramFileToNative,
} from '../telegram/browserStream';
import {
  getDirectStreamUrl,
  getDirectDownloadUrl,
  isDirectStreamSwReady,
} from '../telegram/swStreamBridge';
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
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, logout } = useAuth();
  const { showToast } = useToast();
  const { activeCount, failedCount, conflictCount, setIsModalOpen, isModalOpen, subscribeComplete } = useUpload();

  const searchInputRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const workspaceCacheRef = useRef(new Map());
  const loadSeqRef = useRef(0);
  const abortControllerRef = useRef(null);
  const backHandlerRef = useRef(() => 'ROOT');

  const section = searchParams.get('section') || 'drive';
  const currentFolderId = searchParams.get('folder') || null;

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [breadcrumbs, setBreadcrumbs] = useState([]);
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState('date-desc');
  const [viewMode, setViewMode] = useState('grid');
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const [outdatedApkBanner, setOutdatedApkBanner] = useState(false);

  const [folders, setFolders] = useState([]);
  const [files, setFiles] = useState([]);
  const [storageBytes, setStorageBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [syncingChannel, setSyncingChannel] = useState(false);

  // Multi-select & bulk actions
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());

  // Modals
  const [openMenuKey, setOpenMenuKey] = useState(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [playerFile, setPlayerFile] = useState(null);
  const [shareTarget, setShareTarget] = useState(null); // { item, kind }
  const [renameTarget, setRenameTarget] = useState(null);
  const [moveTarget, setMoveTarget] = useState(null); // { file, folder, bulkFileIds }
  const [infoFile, setInfoFile] = useState(null);
  const [clipboard, setClipboard] = useState(null); // { type: 'file' | 'folder' | 'bulk', file?, folder?, fileIds?, label }
  const [pasting, setPasting] = useState(false);

  const goToLocation = useCallback(
    (nextSection, nextFolderId = null) => {
      const nextParams = new URLSearchParams();
      if (nextSection && nextSection !== 'drive') nextParams.set('section', nextSection);
      if (nextSection === 'drive' && nextFolderId) nextParams.set('folder', nextFolderId);
      setSearchParams(nextParams);
    },
    [setSearchParams]
  );

  useEffect(() => {
    if (!isNativeApp()) return;
    nativeGetAppVersion().then(({ versionCode }) => {
      if (versionCode < 3) {
        setOutdatedApkBanner(true);
      }
    });
  }, []);

  useEffect(() => {
    if (!search.trim()) {
      setDebouncedSearch('');
      return undefined;
    }
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  backHandlerRef.current = () => {
    if (playerFile) {
      setPlayerFile(null);
      return 'HANDLED';
    }
    if (shareTarget) {
      setShareTarget(null);
      return 'HANDLED';
    }
    if (renameTarget) {
      setRenameTarget(null);
      return 'HANDLED';
    }
    if (moveTarget) {
      setMoveTarget(null);
      return 'HANDLED';
    }
    if (infoFile) {
      setInfoFile(null);
      return 'HANDLED';
    }
    if (newFolderOpen) {
      setNewFolderOpen(false);
      return 'HANDLED';
    }
    if (importOpen) {
      setImportOpen(false);
      return 'HANDLED';
    }
    if (isModalOpen) {
      setIsModalOpen(false);
      return 'HANDLED';
    }
    if (sidebarOpen) {
      setSidebarOpen(false);
      return 'HANDLED';
    }
    if (avatarMenuOpen) {
      setAvatarMenuOpen(false);
      return 'HANDLED';
    }
    if (openMenuKey) {
      setOpenMenuKey(null);
      return 'HANDLED';
    }
    if (selectMode) {
      setSelectMode(false);
      setSelectedIds(new Set());
      return 'HANDLED';
    }
    if (search.trim()) {
      setSearch('');
      return 'HANDLED';
    }
    if (section === 'drive' && currentFolderId) {
      const parentId = breadcrumbs.length >= 2 ? breadcrumbs[breadcrumbs.length - 2].id : null;
      goToLocation('drive', parentId);
      return 'HANDLED';
    }
    if (section !== 'drive') {
      goToLocation('drive', null);
      return 'HANDLED';
    }
    return 'ROOT';
  };

  useEffect(() => {
    window.__teledriveBackPress = () => backHandlerRef.current();
    return () => {
      delete window.__teledriveBackPress;
    };
  }, []);

  const loadWorkspace = useCallback(
    async ({ force = false } = {}) => {
      const reqSeq = ++loadSeqRef.current;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const cacheKey = `${section}|${currentFolderId || ''}|${category}|${debouncedSearch}|${sort}`;
      const cached = workspaceCacheRef.current.get(cacheKey);
      if (cached && !force) {
        setFolders(cached.folders || []);
        setFiles(cached.files || []);
        setBreadcrumbs(cached.breadcrumbs || []);
        setStorageBytes(cached.totalBytes || 0);
        setLoading(false);
      } else if (!cached) {
        setLoading(true);
      }

      try {
        const params = new URLSearchParams({ section, category, sort });
        if (currentFolderId && section === 'drive') params.set('folderId', currentFolderId);
        if (debouncedSearch) params.set('search', debouncedSearch);

        const res = await apiFetch(`/files/workspace?${params.toString()}`, {
          signal: controller.signal,
        });
        if (reqSeq !== loadSeqRef.current) return;

        workspaceCacheRef.current.set(cacheKey, res);
        registerFilesForStreaming(res.files || []);
        setFolders(res.folders || []);
        setFiles(res.files || []);
        setBreadcrumbs(res.breadcrumbs || []);
        setStorageBytes(res.totalBytes || 0);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        if (reqSeq === loadSeqRef.current && !cached) {
          showToast(err.message || 'Failed to load workspace', 'error');
        }
      } finally {
        if (reqSeq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [section, currentFolderId, category, debouncedSearch, sort, showToast]
  );

  const reloadFresh = useCallback(() => {
    workspaceCacheRef.current.clear();
    return loadWorkspace({ force: true });
  }, [loadWorkspace]);

  useEffect(() => {
    loadWorkspace();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadWorkspace]);

  useEffect(() => {
    return subscribeComplete(() => {
      reloadFresh();
    });
  }, [subscribeComplete, reloadFresh]);

  useEffect(() => {
    const handler = () => {
      setOpenMenuKey(null);
      setAvatarMenuOpen(false);
    };
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, []);

  // Ctrl+K search shortcut
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSelectSection = (sec) => {
    goToLocation(sec, null);
    setBreadcrumbs([]);
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelectFile = (fileId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const currentDestLabel =
    breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1].name : 'My Drive (Root)';

  const startCut = useCallback(
    (payload) => {
      setClipboard(payload);
      setSelectMode(false);
      setSelectedIds(new Set());
      showToast(`Cut "${payload.label}" — open any folder and tap Paste Here`, 'info');
    },
    [showToast]
  );

  const handlePasteHere = useCallback(async () => {
    if (!clipboard || pasting) return;
    if (section !== 'drive') {
      goToLocation('drive', null);
      showToast('Switched to My Drive — tap Paste Here or open a folder', 'info');
      return;
    }

    setPasting(true);
    try {
      const destId = currentFolderId || null;
      if (clipboard.type === 'file' && clipboard.file) {
        await apiFetch(`/files/${clipboard.file.id}`, {
          method: 'PATCH',
          body: { folder_id: destId },
        });
      } else if (clipboard.type === 'folder' && clipboard.folder) {
        await apiFetch(`/folders/${clipboard.folder.id}`, {
          method: 'PATCH',
          body: { parent_id: destId },
        });
      } else if (clipboard.type === 'bulk' && clipboard.fileIds?.length) {
        await apiFetch('/files/bulk', {
          method: 'POST',
          body: { fileIds: clipboard.fileIds, action: 'move', folderId: destId },
        });
      }
      showToast(`Moved "${clipboard.label}" to ${currentDestLabel}`, 'success');
      setClipboard(null);
      reloadFresh();
    } catch (err) {
      showToast(err.message || 'Paste / move failed', 'error');
    } finally {
      setPasting(false);
    }
  }, [clipboard, pasting, section, currentFolderId, currentDestLabel, goToLocation, reloadFresh, showToast]);

  // Ctrl+X / Ctrl+V Cut & Paste shortcuts
  useEffect(() => {
    const onCutPasteKey = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') {
        if (selectMode && selectedIds.size > 0) {
          e.preventDefault();
          startCut({
            type: 'bulk',
            fileIds: Array.from(selectedIds),
            label: `${selectedIds.size} file(s)`,
          });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (clipboard) {
          e.preventDefault();
          handlePasteHere();
        }
      }
    };
    window.addEventListener('keydown', onCutPasteKey);
    return () => window.removeEventListener('keydown', onCutPasteKey);
  }, [selectMode, selectedIds, clipboard, startCut, handlePasteHere]);

  const handleBulkAction = async (action) => {
    const fileIds = Array.from(selectedIds);
    if (fileIds.length === 0) return;

    if (action === 'move') {
      setMoveTarget({ bulkFileIds: fileIds });
      return;
    }

    try {
      const res = await apiFetch('/files/bulk', {
        method: 'POST',
        body: { fileIds, action, skipTelegram: action === 'delete' },
      });
      let tgDelRes = { deletedCount: res?.telegramDeleted || 0, warning: res?.telegramWarning || null };
      if (action === 'delete' && res?.telegramRefs?.length > 0) {
        tgDelRes = await deleteTelegramMessagesDirect(res.telegramRefs);
      }
      if (action === 'delete' && tgDelRes.warning) {
        showToast(tgDelRes.warning, 'error', 6000);
      } else {
        showToast(
          action === 'delete'
            ? tgDelRes.deletedCount > 0
              ? `Permanently deleted ${fileIds.length} file(s) from app & Telegram`
              : `Deleted ${fileIds.length} file(s)`
            : action === 'restore'
            ? `Restored ${fileIds.length} file(s)`
            : action === 'trash'
            ? `Moved ${fileIds.length} file(s) to Trash`
            : `Updated ${fileIds.length} file(s)`,
          'success'
        );
      }
      setSelectedIds(new Set());
      setSelectMode(false);
      reloadFresh();
    } catch (err) {
      showToast(err.message || 'Bulk action failed', 'error');
    }
  };

  const handleEmptyTrash = async () => {
    if (!window.confirm('Permanently delete all items in Trash? This cannot be undone.')) return;
    try {
      const res = await apiFetch('/files/trash/empty?skipTelegram=1', { method: 'DELETE' });
      let tgDelRes = { deletedCount: res?.telegramDeleted || 0, warning: res?.telegramWarning || null };
      if (res?.telegramRefs?.length > 0) {
        tgDelRes = await deleteTelegramMessagesDirect(res.telegramRefs);
      }
      if (tgDelRes.warning) {
        showToast(tgDelRes.warning, 'error', 6000);
      } else {
        showToast(
          tgDelRes.deletedCount > 0
            ? `Trash emptied (${res.deletedFiles} files removed from app & Telegram)`
            : `Trash emptied (${res.deletedFiles} files removed)`,
          'info'
        );
      }
      setSelectedIds(new Set());
      setSelectMode(false);
      reloadFresh();
    } catch (err) {
      showToast(err.message || 'Failed to empty trash', 'error');
    }
  };

  const handleSyncChannel = async () => {
    setSyncingChannel(true);
    try {
      const res = await syncStorageChannelDirect({
        folderId: section === 'drive' ? currentFolderId : null,
        limit: 50,
      });
      if (res?.files?.length) {
        registerFilesForStreaming(res.files);
      }
      showToast(
        res.syncedCount > 0
          ? `Synced ${res.syncedCount} new file(s) from ${res.channelTitle}!`
          : `All recent files in ${res.channelTitle} are already synced.`,
        res.syncedCount > 0 ? 'success' : 'info'
      );
      reloadFresh();
    } catch (err) {
      showToast(err.message || 'Failed to sync channel', 'error');
    } finally {
      setSyncingChannel(false);
    }
  };

  const handleToggleStar = async (item, kind = 'file') => {
    const nextVal = !item.is_starred;
    if (kind === 'folder') {
      setFolders((prev) => prev.map((f) => (f.id === item.id ? { ...f, is_starred: nextVal ? 1 : 0 } : f)));
    } else {
      setFiles((prev) => prev.map((f) => (f.id === item.id ? { ...f, is_starred: nextVal ? 1 : 0 } : f)));
    }
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      await apiFetch(endpoint, { method: 'PATCH', body: { is_starred: nextVal } });
      showToast(nextVal ? 'Added to Starred' : 'Removed from Starred', 'info');
      reloadFresh();
    } catch (err) {
      showToast(err.message, 'error');
      reloadFresh();
    }
  };

  const handleTrash = async (item, kind = 'file') => {
    if (kind === 'folder') {
      setFolders((prev) => prev.filter((f) => f.id !== item.id));
    } else {
      setFiles((prev) => prev.filter((f) => f.id !== item.id));
    }
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      await apiFetch(endpoint, { method: 'PATCH', body: { is_trashed: true } });
      showToast('Moved to Trash', 'info');
      reloadFresh();
    } catch (err) {
      showToast(err.message, 'error');
      reloadFresh();
    }
  };

  const handleRestore = async (item, kind = 'file') => {
    if (kind === 'folder') {
      setFolders((prev) => prev.filter((f) => f.id !== item.id));
    } else {
      setFiles((prev) => prev.filter((f) => f.id !== item.id));
    }
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}/restore` : `/files/${item.id}/restore`;
      await apiFetch(endpoint, { method: 'POST' });
      showToast('Restored from Trash', 'success');
      reloadFresh();
    } catch (err) {
      showToast(err.message, 'error');
      reloadFresh();
    }
  };

  const handleDeleteForever = async (item, kind = 'file') => {
    if (kind === 'folder') {
      setFolders((prev) => prev.filter((f) => f.id !== item.id));
    } else {
      setFiles((prev) => prev.filter((f) => f.id !== item.id));
    }
    try {
      const endpoint =
        kind === 'folder'
          ? `/folders/${item.id}?skipTelegram=1`
          : `/files/${item.id}?skipTelegram=1`;
      const res = await apiFetch(endpoint, { method: 'DELETE' });
      let tgDelRes = { deletedCount: res?.telegramDeleted || 0, warning: res?.telegramWarning || null };
      if (res?.telegramRefs?.length > 0) {
        tgDelRes = await deleteTelegramMessagesDirect(res.telegramRefs);
      }
      if (tgDelRes.warning) {
        showToast(tgDelRes.warning, 'error', 6000);
      } else {
        showToast(
          tgDelRes.deletedCount > 0
            ? 'Permanently deleted from app & Telegram'
            : 'Permanently deleted',
          'info'
        );
      }
      reloadFresh();
    } catch (err) {
      showToast(err.message, 'error');
      reloadFresh();
    }
  };

  const renderFileThumb = (file) => {
    const kind = getFileKind(file.mime_type);
    const dur = formatDuration(file.duration);

    if (file.thumbnail) {
      return (
        <div className="relative aspect-[16/10] bg-slate-900 overflow-hidden flex items-center justify-center">
          <img src={file.thumbnail} alt={file.name} className="w-full h-full object-cover" />
          {kind === 'video' && (
            <div className="absolute inset-0 bg-black/25 flex items-center justify-center">
              <div className="w-10 h-10 rounded-full bg-black/60 border border-white/40 flex items-center justify-center text-white">
                <Play className="w-4 h-4 fill-white ml-0.5" />
              </div>
            </div>
          )}
          {Boolean(file.is_imported) && (
            <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-indigo-600/90 text-white text-[9px] font-bold tracking-wider uppercase flex items-center gap-1">
              <Film className="w-2.5 h-2.5" />
              FAST STREAM
            </span>
          )}
          {dur && (
            <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-mono">
              {dur}
            </span>
          )}
        </div>
      );
    }

    if (kind === 'photo') {
      return (
        <div className="relative aspect-[16/10] bg-slate-900 overflow-hidden flex items-center justify-center">
          <img
            src={getDirectStreamUrl(file)}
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
        onSyncChannel={handleSyncChannel}
        syncingChannel={syncingChannel}
        user={user}
        storageBytes={storageBytes}
      />

      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-0">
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

          <div className="flex-1 max-w-xl relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files... (Ctrl+K)"
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-transparent focus:border-blue-500 text-xs sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              onClick={() => reloadFresh()}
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

        {/* Subheader: Breadcrumbs + Controls + Category Pills */}
        <div className="px-4 sm:px-6 pt-3 pb-2 bg-white dark:bg-[#0d1424] border-b border-slate-200 dark:border-slate-800/80 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold overflow-x-auto no-scrollbar">
              <button
                onClick={() => goToLocation(section, null)}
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
                    onClick={() => goToLocation('drive', bc.id)}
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

            <div className="flex items-center gap-2">
              {user?.tgConnected && section !== 'trash' && (
                <button
                  onClick={handleSyncChannel}
                  disabled={syncingChannel}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                  title={`Sync files sent in ${user.tgStorageChatTitle || 'Telegram'}`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingChannel ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">
                    Sync {user.tgStorageChatTitle || 'Channel'}
                  </span>
                  <span className="sm:hidden">Sync</span>
                </button>
              )}

              {section === 'trash' && (files.length > 0 || folders.length > 0) && (
                <button
                  onClick={handleEmptyTrash}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-rose-100"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Empty Trash
                </button>
              )}

              {files.length > 0 && (
                <button
                  onClick={() => {
                    if (selectMode) {
                      setSelectMode(false);
                      setSelectedIds(new Set());
                    } else {
                      setSelectMode(true);
                    }
                  }}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition ${
                    selectMode
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 border-transparent text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  {selectMode ? 'Done' : 'Select'}
                </button>
              )}

              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none"
              >
                <option value="date-desc">Newest</option>
                <option value="date-asc">Oldest</option>
                <option value="name-asc">Name A–Z</option>
                <option value="name-desc">Name Z–A</option>
                <option value="size-desc">Largest</option>
                <option value="size-asc">Smallest</option>
              </select>
            </div>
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
          {outdatedApkBanner && (
            <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-start justify-between gap-3 text-xs text-amber-200">
              <div>
                <span className="font-bold text-amber-300">APK Update Available (v2.1):</span> Your phone is running an older TeleDrive APK. Please install the latest APK v2.1 from GitHub Actions to enable native Mobile Folder Upload and the new TeleDrive app icon.
              </div>
              <button
                onClick={() => setOutdatedApkBanner(false)}
                className="p-1 text-amber-300 hover:text-white shrink-0"
                title="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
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
                          goToLocation('drive', folder.id);
                        }
                      }}
                      className="relative group p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-blue-400/70 shadow-xs hover:shadow-md transition cursor-pointer"
                    >
                      <div className="flex items-start justify-between mb-3">
                        <Folder
                          className={`w-7 h-7 fill-current ${
                            folder.color ? '' : 'text-slate-400 dark:text-slate-500'
                          }`}
                          style={folder.color ? { color: folder.color } : undefined}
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
                        {folder.color ? (
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: folder.color }}
                          />
                        ) : null}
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
                                  setShareTarget({ item: folder, kind: 'folder' });
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <Share2 className="w-3.5 h-3.5 text-blue-500" />
                                Share / Get link
                              </button>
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
                                Rename / Color
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  setMoveTarget({ folder });
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <FolderInput className="w-3.5 h-3.5 text-slate-400" />
                                Move to...
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuKey(null);
                                  startCut({ type: 'folder', folder, label: folder.name });
                                }}
                                className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2"
                              >
                                <Scissors className="w-3.5 h-3.5 text-amber-500" />
                                Cut (Paste anywhere)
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
                    const isSelected = selectedIds.has(file.id);
                    return (
                      <div
                        key={file.id}
                        onTouchStart={() => {
                          longPressTimerRef.current = setTimeout(() => {
                            setSelectMode(true);
                            setSelectedIds((prev) => new Set(prev).add(file.id));
                          }, 550);
                        }}
                        onTouchEnd={() => clearTimeout(longPressTimerRef.current)}
                        onTouchMove={() => clearTimeout(longPressTimerRef.current)}
                        onClick={() => {
                          if (selectMode) {
                            toggleSelectFile(file.id);
                          } else if (section !== 'trash') {
                            setPlayerFile(file);
                          }
                        }}
                        className={`relative group rounded-2xl bg-white dark:bg-slate-900 border transition cursor-pointer flex flex-col ${
                          isSelected
                            ? 'border-blue-600 ring-2 ring-blue-500/40 shadow-lg'
                            : 'border-slate-200 dark:border-slate-800 hover:border-blue-500/70 shadow-xs hover:shadow-lg'
                        }`}
                      >
                        {selectMode && (
                          <div className="absolute top-2 left-2 z-20 p-1 rounded-lg bg-slate-900/80 text-white">
                            {isSelected ? (
                              <CheckSquare className="w-4 h-4 text-blue-400" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-300" />
                            )}
                          </div>
                        )}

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
                          {!selectMode && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenuKey(openMenuKey === menuKey ? null : menuKey);
                              }}
                              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {openMenuKey === menuKey && !selectMode && (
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
                                  href={getDirectDownloadUrl(file)}
                                  download={file.name}
                                  onClick={(e) => {
                                    setOpenMenuKey(null);
                                    if (isNativeApp()) {
                                      e.preventDefault();
                                      if (file.storage_type !== 'local') {
                                        showToast(`Downloading ${file.name}...`, 'info');
                                        const dlFn = hasNativeDirectDownload()
                                          ? downloadTelegramFileToNative
                                          : downloadTelegramFileFallback;
                                        dlFn(file).catch((err) =>
                                          showToast(err.message || 'Download failed', 'error')
                                        );
                                      } else {
                                        nativeStartDownload({
                                          url: `/api/download/${file.id}/${encodeURIComponent(file.name)}`,
                                          fileName: file.name,
                                          mimeType: file.mime_type || 'application/octet-stream',
                                        });
                                        showToast(`Downloading ${file.name}...`, 'info');
                                      }
                                    } else if (file.storage_type !== 'local' && !isDirectStreamSwReady()) {
                                      e.preventDefault();
                                      showToast(`Preparing download for ${file.name}...`, 'info');
                                      downloadTelegramFileFallback(file).catch((err) =>
                                        showToast(err.message || 'Download failed', 'error')
                                      );
                                    }
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Download className="w-3.5 h-3.5 text-slate-500" />
                                  Download
                                </a>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    setShareTarget({ item: file, kind: 'file' });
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
                                    setMoveTarget({ file });
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <FolderInput className="w-3.5 h-3.5 text-slate-500" />
                                  Move to...
                                </button>
                                <button
                                  onClick={() => {
                                    setOpenMenuKey(null);
                                    startCut({ type: 'file', file, label: file.name });
                                  }}
                                  className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                                >
                                  <Scissors className="w-3.5 h-3.5 text-amber-500" />
                                  Cut (Paste anywhere)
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
                  {files.map((file) => {
                    const isSelected = selectedIds.has(file.id);
                    return (
                      <div
                        key={file.id}
                        onClick={() => {
                          if (selectMode) toggleSelectFile(file.id);
                          else if (section !== 'trash') setPlayerFile(file);
                        }}
                        className={`px-4 py-3 flex items-center justify-between gap-3 cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {selectMode ? (
                            isSelected ? (
                              <CheckSquare className="w-4 h-4 text-blue-600 shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400 shrink-0" />
                            )
                          ) : (
                            <Play className="w-4 h-4 text-blue-600 shrink-0" />
                          )}
                          <span className="text-xs sm:text-sm font-semibold truncate">{file.name}</span>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-slate-400 shrink-0">
                          <span>{formatBytes(file.size)}</span>
                          <span className="hidden sm:inline">{formatDateShort(file.created_at)}</span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setShareTarget({ item: file, kind: 'file' });
                            }}
                            className="p-1.5 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500"
                            title="Share"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Empty State */}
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
                  : 'Upload files or full folders to your TeleDrive Cloud storage, or sync media from your Telegram channel.'}
              </p>

              {section !== 'trash' && (
                <div className="flex flex-col items-center gap-3">
                  <button
                    onClick={() => setIsModalOpen(true)}
                    className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-blue-600/25 inline-flex items-center gap-2 transition"
                  >
                    <UploadCloud className="w-4 h-4" />
                    Upload Files / Folder
                  </button>

                  <div className="flex flex-wrap justify-center items-center gap-2.5">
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

      {/* Multi-Select Floating Bulk Action Bar */}
      {selectMode && selectedIds.size > 0 && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-2xl bg-slate-900 text-white border border-slate-700 shadow-2xl flex items-center gap-2 sm:gap-3 text-xs font-semibold max-w-[95vw] overflow-x-auto">
          <span className="text-blue-400 shrink-0">{selectedIds.size} selected</span>
          <button
            onClick={() => setSelectedIds(new Set(files.map((f) => f.id)))}
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 shrink-0"
          >
            Select All
          </button>
          {section === 'trash' ? (
            <>
              <button
                onClick={() => handleBulkAction('restore')}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 shrink-0"
              >
                Restore
              </button>
              <button
                onClick={() => handleBulkAction('delete')}
                className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 shrink-0"
              >
                Delete Forever
              </button>
            </>
          ) : (
            <>
              <button
                onClick={async () => {
                  const selectedFiles = files.filter((f) => selectedIds.has(f.id));
                  if (selectedFiles.length === 0) return;
                  if (isNativeApp()) {
                    for (const f of selectedFiles) {
                      if (f.storage_type !== 'local') {
                        const dlFn = hasNativeDirectDownload()
                          ? downloadTelegramFileToNative
                          : downloadTelegramFileFallback;
                        dlFn(f).catch((err) =>
                          showToast(err.message || `Download failed (${f.name})`, 'error')
                        );
                      } else {
                        await nativeStartDownload({
                          url: `/api/download/${f.id}/${encodeURIComponent(f.name)}`,
                          fileName: f.name,
                          mimeType: f.mime_type || 'application/octet-stream',
                        });
                      }
                    }
                    showToast(`Downloading ${selectedFiles.length} file(s)...`, 'info');
                  } else {
                    selectedFiles.forEach((f, idx) => {
                      setTimeout(() => {
                        if (f.storage_type !== 'local' && !isDirectStreamSwReady()) {
                          downloadTelegramFileFallback(f).catch((err) =>
                            showToast(err.message || `Download failed (${f.name})`, 'error')
                          );
                          return;
                        }
                        const a = document.createElement('a');
                        a.href = getDirectDownloadUrl(f);
                        a.download = f.name;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                      }, idx * 250);
                    });
                  }
                  setSelectMode(false);
                  setSelectedIds(new Set());
                }}
                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 shrink-0 inline-flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                Download
              </button>
              <button
                onClick={() => handleBulkAction('star')}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 shrink-0"
              >
                Star
              </button>
              <button
                onClick={() => handleBulkAction('move')}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 shrink-0"
              >
                Move
              </button>
              <button
                onClick={() =>
                  startCut({
                    type: 'bulk',
                    fileIds: Array.from(selectedIds),
                    label: `${selectedIds.size} file(s)`,
                  })
                }
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 shrink-0 inline-flex items-center gap-1"
              >
                <Scissors className="w-3 h-3" />
                Cut
              </button>
              <button
                onClick={() => handleBulkAction('trash')}
                className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 shrink-0"
              >
                Trash
              </button>
            </>
          )}
          <button
            onClick={() => {
              setSelectMode(false);
              setSelectedIds(new Set());
            }}
            className="p-1 text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Floating Cut & Paste Bar (Phone / PC Explorer style) */}
      {clipboard && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-40 px-3.5 py-2.5 rounded-2xl bg-slate-900/95 text-white border border-amber-500/50 shadow-2xl flex items-center gap-2.5 text-xs max-w-[95vw] backdrop-blur-md">
          <Scissors className="w-4 h-4 text-amber-400 shrink-0" />
          <div className="min-w-0 max-w-[180px] sm:max-w-[260px]">
            <div className="font-semibold truncate">Cut: {clipboard.label}</div>
            <div className="text-[10px] text-slate-300 truncate">
              {section === 'drive'
                ? `Target: ${currentDestLabel}`
                : 'Go to My Drive or any folder to paste'}
            </div>
          </div>
          <button
            type="button"
            disabled={pasting}
            onClick={handlePasteHere}
            className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50 transition"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            {pasting ? 'Moving...' : 'Paste Here'}
          </button>
          <button
            type="button"
            onClick={() => setClipboard(null)}
            title="Cancel cut"
            className="p-1 text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Background Upload Floating Pill */}
      {conflictCount > 0 && !isModalOpen && (
        <button
          onClick={() => setIsModalOpen(true)}
          className="fixed bottom-20 lg:bottom-6 right-4 z-40 px-4 py-2.5 rounded-full bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-2xl flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4" />
          {conflictCount} {conflictCount === 1 ? 'duplicate' : 'duplicates'} paused • Rename / Replace / Cancel
        </button>
      )}
      {activeCount > 0 && !isModalOpen && (
        <button
          onClick={() => setIsModalOpen(true)}
          className={`fixed right-4 z-40 px-4 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-2xl flex items-center gap-2 animate-pulse ${
            conflictCount > 0 ? 'bottom-32 lg:bottom-20' : 'bottom-20 lg:bottom-6'
          }`}
        >
          <UploadCloud className="w-4 h-4" />
          Uploading {activeCount} {activeCount === 1 ? 'file' : 'files'}...
        </button>
      )}
      {activeCount === 0 && conflictCount === 0 && failedCount > 0 && !isModalOpen && (
        <button
          onClick={() => setIsModalOpen(true)}
          className="fixed bottom-20 lg:bottom-6 right-4 z-40 px-4 py-2.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-2xl flex items-center gap-2"
        >
          <RotateCcw className="w-4 h-4" />
          {failedCount} {failedCount === 1 ? 'upload' : 'uploads'} failed • Tap to Retry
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
        onCreated={reloadFresh}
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
        onImported={reloadFresh}
      />

      <MediaPlayerModal
        file={playerFile ? files.find((f) => f.id === playerFile.id) || playerFile : null}
        files={files}
        onSelectFile={setPlayerFile}
        onClose={() => setPlayerFile(null)}
        onShare={(f) => {
          setPlayerFile(null);
          setShareTarget({ item: f, kind: 'file' });
        }}
        onToggleStar={(f) => handleToggleStar(f, 'file')}
      />

      <ShareModal
        item={shareTarget?.item}
        kind={shareTarget?.kind}
        onClose={() => setShareTarget(null)}
        onUpdated={reloadFresh}
      />

      <RenameModal
        item={renameTarget?.item}
        kind={renameTarget?.kind}
        onClose={() => setRenameTarget(null)}
        onRenamed={reloadFresh}
      />

      <MoveModal
        file={moveTarget?.file}
        folder={moveTarget?.folder}
        bulkFileIds={moveTarget?.bulkFileIds}
        initialFolderId={currentFolderId}
        onClose={() => setMoveTarget(null)}
        onStartCut={(payload) => {
          setMoveTarget(null);
          startCut(payload);
        }}
        onMoved={() => {
          setSelectedIds(new Set());
          setSelectMode(false);
          reloadFresh();
        }}
      />

      <FileInfoModal file={infoFile} onClose={() => setInfoFile(null)} />
    </div>
  );
}
