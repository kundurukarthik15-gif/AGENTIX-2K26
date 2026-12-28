import { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, BookOpen, ClipboardCheck, RefreshCw, Trash2, Users } from 'lucide-react';
import { api, formatDateTime } from '../../lib/api';
import type { TrashItem } from '../../types';
import { ConfirmModal } from '../ConfirmModal';

const KIND_META: Record<TrashItem['kind'], { label: string; icon: typeof Users }> = {
  quiz: { label: 'Quiz channel', icon: BookOpen },
  participant: { label: 'Participant', icon: Users },
  attempt: { label: 'Attempt', icon: ClipboardCheck },
};

interface AdminTrashTabProps {
  /** Refresh the rest of the dashboard after something is restored. */
  onRestored: () => Promise<void>;
}

export function AdminTrashTab({ onRestored }: AdminTrashTabProps) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<TrashItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAdminTrash();
      setItems(res.items);
      setRetentionDays(res.retentionDays);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the trash.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const restore = async (item: TrashItem) => {
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      await api.restoreTrashItem(item.id);
      setNotice(`Restored ${KIND_META[item.kind].label.toLowerCase()} “${item.label}”.`);
      await Promise.all([load(), onRestored()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore this item.');
    } finally {
      setBusyId(null);
    }
  };

  const purge = async () => {
    if (!purgeTarget) return;
    setBusyId(purgeTarget.id);
    setError(null);
    setNotice(null);
    try {
      await api.purgeTrashItem(purgeTarget.id);
      setPurgeTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete this item.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-ink">Trash</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Deleted quiz channels, participants and reset attempts stay here for {retentionDays} days, so a mistaken
            delete can be undone. Restoring brings back the item together with everything that was removed with it.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-nominal-soft px-4 py-3 text-sm text-nominal">
          {notice}
        </div>
      )}

      <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                <th className="py-3.5 pl-5 pr-3">Item</th>
                <th className="py-3.5 px-3">Deleted</th>
                <th className="py-3.5 px-3">Auto-removes</th>
                <th className="py-3.5 pl-3 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline text-sm">
              {items.map((item) => {
                const Icon = KIND_META[item.kind].icon;
                return (
                  <tr key={item.id} className="hover:bg-surface-elevated/40">
                    <td className="py-3.5 pl-5 pr-3">
                      <div className="flex items-start gap-3">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-cyan" />
                        <div>
                          <div className="font-medium text-ink">{item.label}</div>
                          <div className="text-xs text-ink-muted">
                            {KIND_META[item.kind].label} · {item.detail}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-mono text-xs text-ink-secondary whitespace-nowrap">
                      {formatDateTime(item.deletedAt)}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-xs text-ink-muted whitespace-nowrap">
                      {formatDateTime(item.expiresAt)}
                    </td>
                    <td className="py-3.5 pl-3 pr-5">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void restore(item)}
                          disabled={busyId === item.id}
                          className="flex items-center gap-1.5 rounded-lg border border-cyan/40 bg-cyan/10 px-3 py-1.5 text-xs font-semibold text-cyan hover:bg-cyan/20 transition-colors disabled:opacity-50 whitespace-nowrap"
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                          <span>Restore</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPurgeTarget(item)}
                          disabled={busyId === item.id}
                          aria-label={`Delete ${item.label} forever`}
                          className="flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-critical-soft px-3 py-1.5 text-xs font-semibold text-critical hover:bg-red-500/20 transition-colors disabled:opacity-50 whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete forever</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-sm text-ink-muted">
                    {loading ? 'Loading…' : 'The trash is empty.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(purgeTarget)}
        title="Delete forever?"
        description={`“${purgeTarget?.label || ''}” and everything stored with it will be permanently erased. This cannot be undone.`}
        confirmLabel="Delete Forever"
        busy={busyId === purgeTarget?.id}
        onCancel={() => setPurgeTarget(null)}
        onConfirm={() => void purge()}
      />
    </div>
  );
}
