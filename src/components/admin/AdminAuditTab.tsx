import { useCallback, useEffect, useState } from 'react';
import { History, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, formatDateTime } from '../../lib/api';
import type { AuditLogEntry } from '../../types';

function formatActionLabel(action: string): {
  label: string;
  toneClass: string;
} {
  switch (action) {
    case 'AUTHORIZE_REATTEMPT':
      return {
        label: 'Reattempt Authorized',
        toneClass: 'border-cyan/40 bg-cyan/10 text-cyan',
      };
    case 'REATTEMPT_STARTED':
      return {
        label: 'Reattempt Started',
        toneClass: 'border-purple/40 bg-purple/15 text-purple',
      };
    case 'QUIZ_CHANNEL_STARTED':
      return {
        label: 'Channel Started & Locked',
        toneClass: 'border-cyan/45 bg-cyan/10 text-cyan',
      };
    case 'EMERGENCY_DEADLINE_EXTENDED':
      return {
        label: 'Deadline Extended',
        toneClass: 'border-amber-400/50 bg-warning-soft text-warning',
      };
    case 'CORRECT_ANSWERS_PUBLICATION_CHANGED':
      return {
        label: 'Answer Key Publication',
        toneClass: 'border-purple/45 bg-purple/15 text-purple',
      };
    case 'CHANNEL_ELIGIBILITY_UPDATED':
      return {
        label: 'Eligibility Updated',
        toneClass: 'border-blue-400/45 bg-blue-500/15 text-blue-200',
      };
    case 'RESULTS_PUBLICATION_CHANGED':
      return {
        label: 'Result Publication',
        toneClass: 'border-emerald-500/40 bg-nominal-soft text-nominal',
      };
    case 'RELEASE_SESSION':
      return {
        label: 'Session Lock Released',
        toneClass: 'border-amber-400/40 bg-warning-soft text-warning',
      };
    case 'FORCE_SUBMIT':
      return {
        label: 'Force Submitted',
        toneClass: 'border-red-500/40 bg-critical-soft text-critical',
      };
    case 'TRASH_RESTORED':
      return {
        label: 'Restored From Trash',
        toneClass: 'border-emerald-500/40 bg-nominal-soft text-nominal',
      };
    case 'TRASH_PURGED':
    case 'QUIZ_DELETED':
    case 'PARTICIPANT_DELETED':
    case 'ATTEMPT_DELETED':
      return {
        label: action.replaceAll('_', ' '),
        toneClass: 'border-red-500/40 bg-critical-soft text-critical',
      };
    default:
      return {
        label: action.replaceAll('_', ' '),
        toneClass: 'border-border-strong bg-surface-elevated text-ink-secondary',
      };
  }
}

export function AdminAuditTab() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAdminAuditLogs(200);
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit log.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-ink">Audit Log</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Permanent record of authorized reattempts, result publication changes, and administrative session actions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadLogs()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Log</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical"
        >
          {error}
        </div>
      )}

      <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                <th className="py-3.5 pl-5 pr-3">Timestamp</th>
                <th className="py-3.5 px-3">Action</th>
                <th className="py-3.5 px-3">Actor</th>
                <th className="py-3.5 px-3">Participant ID</th>
                <th className="py-3.5 px-3">Details / Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline text-sm">
              {logs.map((entry) => {
                const badge = formatActionLabel(entry.action);
                const meta = entry.metadata || {};
                const quizTitle = typeof meta.quizTitle === 'string' ? meta.quizTitle : '';
                const published =
                  typeof meta.published === 'boolean'
                    ? entry.action === 'CORRECT_ANSWERS_PUBLICATION_CHANGED'
                      ? meta.published
                        ? 'Answer review published'
                        : 'Answer review hidden'
                      : meta.published
                        ? 'Scores published'
                        : 'Scores hidden'
                    : typeof meta.showResultsAfterSubmit === 'boolean'
                      ? meta.showResultsAfterSubmit
                        ? 'Scores published'
                        : 'Scores hidden'
                      : '';
                const newDeadlineIst =
                  typeof meta.newDeadlineIst === 'string' ? meta.newDeadlineIst : '';
                const bankVersion =
                  typeof meta.bankVersion === 'string' ? `Bank ${meta.bankVersion}` : '';
                const attemptNumber =
                  typeof meta.attemptNumber === 'number'
                    ? `Attempt #${meta.attemptNumber}`
                    : '';
                const detailParts = [
                  quizTitle,
                  published,
                  newDeadlineIst,
                  bankVersion,
                  attemptNumber,
                ].filter(Boolean);

                return (
                  <tr
                    key={entry.id}
                    className="hover:bg-surface-elevated/55 transition-colors align-top"
                  >
                    <td className="py-3.5 pl-5 pr-3 font-mono text-xs text-ink-secondary whitespace-nowrap tabular-nums">
                      {formatDateTime(entry.createdAt)}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${badge.toneClass}`}
                      >
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 text-xs text-ink-secondary whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5 text-cyan/80" />
                        <span>{entry.actor || 'admin'}</span>
                      </span>
                    </td>
                    <td className="py-3.5 px-3 font-mono text-xs font-bold text-cyan whitespace-nowrap">
                      {entry.targetSpecialId || '—'}
                    </td>
                    <td className="py-3.5 px-3 text-xs text-ink max-w-md">
                      {entry.reason && (
                        <p className="text-ink leading-relaxed">{entry.reason}</p>
                      )}
                      {detailParts.length > 0 && (
                        <p className={`${entry.reason ? 'mt-0.5' : ''} text-ink-muted`}>
                          {detailParts.join(' · ')}
                        </p>
                      )}
                      {!entry.reason && detailParts.length === 0 && (
                        <span className="text-ink-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {!loading && logs.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-sm text-ink-muted">
                    <div className="flex flex-col items-center gap-2">
                      <History className="h-5 w-5 text-ink-muted/70" />
                      <p>No audit log entries recorded yet.</p>
                    </div>
                  </td>
                </tr>
              )}

              {loading && logs.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-xs font-mono tracking-widest text-cyan">
                    LOADING AUDIT LOG...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
