import React, { useEffect, useState } from 'react';
import { X, Pencil, Ban } from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useToast } from '../../context/ToastContext';
import { FOLDER_COLORS } from '../../utils/folderColors';

export default function RenameModal({ item, kind = 'file', onClose, onRenamed }) {
  const { showToast } = useToast();
  const [name, setName] = useState(item?.name || '');
  const [color, setColor] = useState(item?.color ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(item?.name || '');
    setColor(item?.color ?? '');
  }, [item]);

  if (!item) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const endpoint = kind === 'folder' ? `/folders/${item.id}` : `/files/${item.id}`;
      const body = kind === 'folder' ? { name: name.trim(), color } : { name: name.trim() };
      const res = await apiFetch(endpoint, {
        method: 'PATCH',
        body,
      });
      showToast(kind === 'folder' ? 'Folder updated' : 'Renamed successfully', 'success');
      onRenamed?.(res.file || res.folder);
      onClose();
    } catch (err) {
      showToast(err.message || 'Rename failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Pencil className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {kind === 'folder' ? 'Edit Folder' : 'Rename File'}
            </h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              {kind === 'folder' ? 'Folder Name' : 'New Name'}
            </label>
            <input
              type="text"
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border-2 border-blue-500 text-sm text-slate-900 dark:text-white focus:outline-none"
            />
          </div>

          {kind === 'folder' && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
                Folder Color
              </label>
              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setColor('')}
                  title="No color"
                  className={`w-7 h-7 rounded-full border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 transition flex items-center justify-center ${
                    color === '' ? 'ring-2 ring-offset-2 ring-blue-500 scale-110' : 'opacity-85 hover:opacity-100'
                  }`}
                >
                  <Ban className="w-3.5 h-3.5" />
                </button>
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    style={{ backgroundColor: c }}
                    className={`w-7 h-7 rounded-full transition flex items-center justify-center ${
                      color === c ? 'ring-2 ring-offset-2 ring-blue-500 scale-110' : 'opacity-85 hover:opacity-100'
                    }`}
                  >
                    {color === c && <span className="text-white text-xs font-bold">✓</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
