import React, { useEffect, useState } from 'react';
import { X, FolderInput, Folder } from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useToast } from '../../context/ToastContext';

export default function MoveModal({ file, bulkFileIds, onClose, onMoved }) {
  const isBulk = Array.isArray(bulkFileIds) && bulkFileIds.length > 0;
  const open = Boolean(file || isBulk);

  const { showToast } = useToast();
  const [folders, setFolders] = useState([]);
  const [selected, setSelected] = useState(file?.folder_id || '');
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(file?.folder_id || '');
    apiFetch('/folders?section=drive')
      .then((res) => setFolders(res.folders || []))
      .catch(() => {});
  }, [open, file?.folder_id]);

  if (!open) return null;

  const handleMove = async () => {
    setMoving(true);
    try {
      if (isBulk) {
        await apiFetch('/files/bulk', {
          method: 'POST',
          body: { fileIds: bulkFileIds, action: 'move', folderId: selected || null },
        });
        showToast(`${bulkFileIds.length} file(s) moved`, 'success');
      } else {
        await apiFetch(`/files/${file.id}`, {
          method: 'PATCH',
          body: { folder_id: selected || null },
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

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <FolderInput className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {isBulk ? `Move ${bulkFileIds.length} Files` : 'Move to Folder'}
            </h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1.5 max-h-56 overflow-y-auto mb-4">
          <button
            type="button"
            onClick={() => setSelected('')}
            className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-xs font-semibold border transition ${
              selected === ''
                ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
            }`}
          >
            <Folder className="w-4 h-4 text-slate-400" />
            My Drive (Root)
          </button>

          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSelected(f.id)}
              className={`w-full px-3 py-2.5 rounded-xl flex items-center gap-2.5 text-xs font-semibold border transition ${
                selected === f.id
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              <Folder className="w-4 h-4" style={{ color: f.color || '#2563eb' }} />
              <span className="truncate">{f.name}</span>
            </button>
          ))}
        </div>

        <div className="flex justify-end gap-2">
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
            disabled={moving}
            className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50"
          >
            {moving ? 'Moving...' : 'Move Here'}
          </button>
        </div>
      </div>
    </div>
  );
}
