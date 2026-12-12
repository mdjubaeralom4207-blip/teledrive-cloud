import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  FolderInput,
  Folder,
  ArrowLeft,
  ChevronRight,
  Scissors,
  Loader2,
} from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useToast } from '../../context/ToastContext';

export default function MoveModal({
  file,
  folder,
  bulkFileIds,
  initialFolderId = null,
  onClose,
  onMoved,
  onStartCut,
}) {
  const isBulk = Array.isArray(bulkFileIds) && bulkFileIds.length > 0;
  const isFolderMove = Boolean(folder && !file && !isBulk);
  const open = Boolean(file || folder || isBulk);

  const { showToast } = useToast();
  const [allFolders, setAllFolders] = useState([]);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [browseFolderId, setBrowseFolderId] = useState(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const startId = file?.folder_id ?? folder?.parent_id ?? initialFolderId ?? null;
    setBrowseFolderId(startId || null);
    setLoadingFolders(true);
    apiFetch('/folders/all')
      .then((res) => setAllFolders(res.folders || []))
      .catch(() => setAllFolders([]))
      .finally(() => setLoadingFolders(false));
  }, [open, file?.id, file?.folder_id, folder?.id, folder?.parent_id, initialFolderId]);

  const { folderMap, childrenMap, blockedIds } = useMemo(() => {
    const fMap = new Map();
    const cMap = new Map();
    for (const f of allFolders) {
      fMap.set(f.id, f);
      const pKey = f.parent_id || '__root__';
      if (!cMap.has(pKey)) cMap.set(pKey, []);
      cMap.get(pKey).push(f);
    }

    const blocked = new Set();
    if (isFolderMove && folder?.id) {
      const queue = [folder.id];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (blocked.has(cur)) continue;
        blocked.add(cur);
        for (const child of cMap.get(cur) || []) {
          queue.push(child.id);
        }
      }
    }
    return { folderMap: fMap, childrenMap: cMap, blockedIds: blocked };
  }, [allFolders, isFolderMove, folder?.id]);

  const breadcrumbs = useMemo(() => {
    const chain = [];
    let cursor = browseFolderId;
    let guard = 0;
    while (cursor && guard < 30) {
      guard += 1;
      const node = folderMap.get(cursor);
      if (!node) break;
      chain.unshift(node);
      cursor = node.parent_id || null;
    }
    return chain;
  }, [browseFolderId, folderMap]);

  if (!open) return null;

  const currentChildren = (childrenMap.get(browseFolderId || '__root__') || []).filter(
    (f) => !blockedIds.has(f.id)
  );
  const currentBrowseFolder = browseFolderId ? folderMap.get(browseFolderId) : null;
  const currentParentId = file
    ? file.folder_id || null
    : isFolderMove
    ? folder.parent_id || null
    : null;
  const isSameLocation = !isBulk && (browseFolderId || null) === (currentParentId || null);

  const handleGoBack = () => {
    if (!browseFolderId) return;
    setBrowseFolderId(currentBrowseFolder?.parent_id || null);
  };

  const handleMove = async () => {
    setMoving(true);
    try {
      if (isBulk) {
        await apiFetch('/files/bulk', {
          method: 'POST',
          body: { fileIds: bulkFileIds, action: 'move', folderId: browseFolderId || null },
        });
        showToast(`${bulkFileIds.length} file(s) moved`, 'success');
      } else if (isFolderMove) {
        await apiFetch(`/folders/${folder.id}`, {
          method: 'PATCH',
          body: { parent_id: browseFolderId || null },
        });
        showToast('Folder moved successfully', 'success');
      } else {
        await apiFetch(`/files/${file.id}`, {
          method: 'PATCH',
          body: { folder_id: browseFolderId || null },
        });
        showToast('File moved successfully', 'success');
      }
      onMoved?.();
      onClose();
    } catch (err) {
      showToast(err.message || 'Move failed', 'error');
    } finally {
      setMoving(false);
    }
  };

  const handleCutBrowse = () => {
    if (!onStartCut) return;
    if (isBulk) {
      onStartCut({
        type: 'bulk',
        fileIds: bulkFileIds,
        label: `${bulkFileIds.length} files`,
      });
    } else if (isFolderMove) {
      onStartCut({
        type: 'folder',
        folder,
        label: folder.name,
      });
    } else if (file) {
      onStartCut({
        type: 'file',
        file,
        label: file.name,
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <FolderInput className="w-4 h-4 text-blue-600 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {isBulk
                ? `Move ${bulkFileIds.length} Files`
                : isFolderMove
                ? `Move "${folder.name}"`
                : `Move "${file.name}"`}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Bar: Back + Breadcrumbs */}
        <div className="flex items-center gap-1.5 px-2.5 py-2 mb-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={handleGoBack}
            disabled={!browseFolderId}
            title="Go back"
            className="p-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 disabled:opacity-30 shrink-0 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setBrowseFolderId(null)}
            className={`text-xs font-semibold px-1.5 py-0.5 rounded-md shrink-0 transition ${
              !browseFolderId
                ? 'bg-blue-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
            }`}
          >
            My Drive
          </button>
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.id}>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <button
                  type="button"
                  onClick={() => setBrowseFolderId(crumb.id)}
                  className={`text-xs font-semibold px-1.5 py-0.5 rounded-md truncate max-w-[140px] shrink-0 transition ${
                    isLast
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                  }`}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            );
          })}
        </div>

        {/* Folder List */}
        <div className="space-y-1 flex-1 min-h-[160px] max-h-64 overflow-y-auto mb-4 pr-0.5">
          {loadingFolders ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
              Loading folders...
            </div>
          ) : currentChildren.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-400 dark:text-slate-500">
              No subfolders inside{' '}
              <span className="font-semibold text-slate-600 dark:text-slate-300">
                {currentBrowseFolder ? currentBrowseFolder.name : 'My Drive'}
              </span>
              . Tap <span className="font-semibold text-blue-500">Move Here</span> to place here.
            </div>
          ) : (
            currentChildren.map((f) => {
              const subCount = (childrenMap.get(f.id) || []).filter(
                (ch) => !blockedIds.has(ch.id)
              ).length;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setBrowseFolderId(f.id)}
                  className="w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-2.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition group"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Folder
                      className={`w-4 h-4 fill-current shrink-0 ${
                        f.color ? '' : 'text-slate-400 dark:text-slate-500'
                      }`}
                      style={f.color ? { color: f.color } : undefined}
                    />
                    <span className="truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 text-slate-400 group-hover:text-blue-500">
                    {subCount > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-300">
                        {subCount}
                      </span>
                    )}
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          {onStartCut ? (
            <button
              type="button"
              onClick={handleCutBrowse}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 inline-flex items-center gap-1.5 transition"
              title="Cut and browse folders freely to paste"
            >
              <Scissors className="w-3.5 h-3.5" />
              Cut &amp; Browse
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleMove}
              disabled={moving || isSameLocation}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50"
            >
              {moving ? 'Moving...' : 'Move Here'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
