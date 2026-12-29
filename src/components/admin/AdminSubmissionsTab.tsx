import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Eye,
  LockOpen,
  RotateCcw,
  Search,
  Send,
  ChevronLeft,
  ChevronRight,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  api,
  downloadCsv,
  formatAttemptStatus,
  formatDateTime,
  formatDurationCompact,
  formatViolationType,
} from '../../lib/api';
import { formatMark } from '../../lib/ist';
import type { AdminAttemptRow, AdminQuiz } from '../../types';
import { ConfirmModal } from '../ConfirmModal';

interface AdminSubmissionsTabProps {
  /** Changes whenever the dashboard refreshes, which makes this tab re-query the server. */
  refreshToken: number;
  quizzes: AdminQuiz[];
  onRefresh: () => Promise<void>;
}

const PAGE_SIZE = 100;
const EXPORT_LIMIT = 50_000;

export function AdminSubmissionsTab({
  refreshToken,
  quizzes,
  onRefresh,
}: AdminSubmissionsTabProps) {
  const [quizFilter, setQuizFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<AdminAttemptRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingRows, setLoadingRows] = useState(false);
  const requestSeq = useRef(0);
  const [selectedAttempt, setSelectedAttempt] = useState<AdminAttemptRow | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminAttemptRow | null>(null);
  const [reconductTarget, setReconductTarget] = useState<AdminAttemptRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Wait for the admin to stop typing before querying the server.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(0);
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);

  // Filtering, search and paging are done by the server, so this scales to very large event data.
  const loadRows = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoadingRows(true);
    try {
      const res = await api.getAdminAttempts({
        quizId: quizFilter,
        status: statusFilter,
        search: debouncedSearch,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      if (seq !== requestSeq.current) return; // a newer query superseded this one
      setRows(res.attempts);
      setTotal(res.total);
      setError(null);
      const lastPage = Math.max(0, Math.ceil(res.total / PAGE_SIZE) - 1);
      if (page > lastPage) setPage(lastPage);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(err instanceof Error ? err.message : 'Unable to load submissions.');
    } finally {
      if (seq === requestSeq.current) setLoadingRows(false);
    }
  }, [quizFilter, statusFilter, debouncedSearch, page]);

  useEffect(() => {
    void loadRows();
  }, [loadRows, refreshToken]);

  const firstShown = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const lastShown = Math.min(total, page * PAGE_SIZE + rows.length);
  const lastPageIndex = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  const handleForceSubmit = async (attempt: AdminAttemptRow) => {
    setError(null);
    setBusy(true);
    try {
      await api.forceSubmitAttempt(attempt.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to force submit attempt.');
    } finally {
      setBusy(false);
    }
  };

  const handleReleaseSession = async (attempt: AdminAttemptRow) => {
    setError(null);
    setBusy(true);
    try {
      await api.releaseAttemptSession(attempt.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to release session lock.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReset = async () => {
    if (!resetTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteAttempt(resetTarget.id);
      setResetTarget(null);
      if (selectedAttempt?.id === resetTarget.id) setSelectedAttempt(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset attempt.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReconduct = async () => {
    if (!reconductTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.reconductAttempt(reconductTarget.id);
      setReconductTarget(null);
      if (selectedAttempt?.id === reconductTarget.id) setSelectedAttempt(null);
      await onRefresh();
      await loadRows();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reconduct attempt.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    setError(null);
    try {
      const res = await api.getAdminAttempts({
        quizId: quizFilter,
        status: statusFilter,
        search: debouncedSearch,
        limit: EXPORT_LIMIT,
        offset: 0,
      });
      downloadCsv(
        'agentix-2k26-submissions.csv',
        [
          'Quiz',
          'Special ID',
          'Candidate Name',
          'Section',
          'Status',
          'Score',
          'Total Points',
          'Accuracy %',
          'Time (s)',
          'Violations',
          'Submitted At',
        ],
        res.attempts.map((r) => [
          r.quizTitle,
          r.specialId,
          r.studentName,
          r.section,
          formatAttemptStatus(r.status).label,
          r.score,
          r.totalPoints,
          r.accuracy,
          r.elapsedSeconds,
          r.violationCount,
          r.submittedAt || '',
        ])
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export submissions.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-ink">Submissions & Violation Logs</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Inspect scores, completion times, exit/tab-switch timelines, and reset attempts if needed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleExportCsv()}
          className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Export CSV</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative min-w-[220px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search candidate, ID, or quiz..."
              className="w-full rounded-lg border border-border-strong bg-[#070C18] pl-9 pr-4 py-2 text-sm text-ink placeholder:text-ink-muted/60 focus:border-cyan"
            />
          </div>

          <select
            value={quizFilter}
            onChange={(e) => {
              setQuizFilter(e.target.value);
              setPage(0);
            }}
            aria-label="Filter by quiz"
            className="rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 text-xs font-medium text-ink focus:border-cyan"
          >
            <option value="all">All Rounds</option>
            {quizzes.map((q) => (
              <option key={q.id} value={q.id}>
                {q.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-border-hairline bg-[#070C18] p-1">
          {[
            { id: 'all', label: 'All' },
            { id: 'in_progress', label: 'Live' },
            { id: 'submitted', label: 'Submitted' },
            { id: 'cancelled', label: 'Cancelled' },
            { id: 'flagged', label: 'With Violations' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setStatusFilter(opt.id);
                setPage(0);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === opt.id
                  ? 'bg-gradient-to-r from-blue-600/30 to-purple-600/30 text-ink border border-cyan/40'
                  : 'text-ink-muted hover:text-ink border border-transparent'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                <th className="py-3.5 pl-5 pr-3">Candidate</th>
                <th className="py-3.5 px-3">Round</th>
                <th className="py-3.5 px-3">Status</th>
                <th className="py-3.5 px-3 text-right">Score</th>
                <th className="py-3.5 px-3 text-right">Time</th>
                <th className="py-3.5 px-3 text-right">Violations</th>
                <th className="py-3.5 px-3">Timestamp</th>
                <th className="py-3.5 pl-3 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-hairline text-sm">
              {rows.map((row) => {
                const statusMeta = formatAttemptStatus(row.status);
                return (
                  <tr key={row.id} className="hover:bg-surface-elevated/55 transition-colors">
                    <td className="py-3 pl-5 pr-3">
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-ink">{row.studentName}</p>
                        {row.hasUnsynchronized && (
                          <span className="font-mono text-[10px] font-semibold text-amber-200 border border-amber-400/50 bg-warning-soft px-1.5 py-0.5 rounded">
                            UNSYNC
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-xs text-cyan/90">{row.specialId}</p>
                    </td>
                    <td className="py-3 px-3 text-xs text-ink-secondary">{row.quizTitle}</td>
                    <td className="py-3 px-3 text-xs font-semibold">
                      {row.status === 'cancelled' ? (
                        <div className="space-y-0.5">
                          <span className="inline-flex items-center gap-1 rounded-full border border-red-500/50 bg-critical-soft px-2.5 py-0.5 text-[11px] font-semibold text-critical">
                            <ShieldAlert className="h-3 w-3" />
                            Cancelled — Tab Switch
                          </span>
                          {row.submissionReason && (
                            <p className="font-mono text-[10px] font-normal text-ink-muted">
                              {row.submissionReason}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span
                          className={
                            statusMeta.tone === 'nominal'
                              ? 'text-nominal'
                              : statusMeta.tone === 'warning'
                                ? 'text-warning'
                                : statusMeta.tone === 'critical'
                                  ? 'text-critical'
                                  : 'text-cyan'
                          }
                        >
                          {statusMeta.label}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs font-bold text-ink tabular-nums">
                      {row.status === 'in_progress'
                        ? `${row.answeredCount}/${row.questionCount} ans`
                        : row.status === 'cancelled'
                          ? '—'
                          : `${formatMark(row.score)}/${formatMark(row.totalPoints)} (${row.accuracy}%)`}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-xs text-ink-secondary tabular-nums">
                      {row.status === 'in_progress' ? 'Active' : formatDurationCompact(row.elapsedSeconds)}
                    </td>
                    <td
                      className={`py-3 px-3 text-right font-mono text-xs font-bold tabular-nums ${
                        row.violationCount > 0 ? 'text-critical' : 'text-ink-muted'
                      }`}
                    >
                      {row.violationCount}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-ink-muted tabular-nums">
                      {formatDateTime(row.submittedAt || row.startedAt)}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedAttempt(row)}
                          className="flex items-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Log</span>
                        </button>
                        {row.status === 'in_progress' && row.sessionLocked && (
                          <button
                            type="button"
                            onClick={() => void handleReleaseSession(row)}
                            disabled={busy}
                            title="Release active session lock"
                            className="rounded-lg border border-amber-400/40 bg-warning-soft p-1.5 text-warning hover:bg-amber-500/25 transition-colors"
                          >
                            <LockOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {row.status === 'in_progress' && (
                          <button
                            type="button"
                            onClick={() => void handleForceSubmit(row)}
                            disabled={busy}
                            title="Force submit"
                            className="rounded-lg border border-border-strong bg-surface-elevated p-1.5 text-warning hover:bg-warning-soft transition-colors"
                          >
                            <Send className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {row.status === 'cancelled' && (
                          <button
                            type="button"
                            onClick={() => setReconductTarget(row)}
                            disabled={busy}
                            title="Reconduct quiz with a fresh shuffled paper"
                            className="flex items-center gap-1 rounded-lg border border-amber-400/50 bg-warning-soft px-2.5 py-1 text-xs font-semibold text-warning hover:bg-amber-500/25 transition-colors whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reconduct Quiz</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setResetTarget(row)}
                          title="Reset attempt so candidate can retake"
                          className="rounded-lg border border-border-strong bg-surface-elevated p-1.5 text-ink-muted hover:border-red-400/60 hover:bg-critical-soft hover:text-critical transition-colors"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-sm text-ink-muted">
                    {loadingRows ? 'Loading submissions…' : 'No submissions match your current filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border-hairline px-4 py-3 text-xs text-ink-secondary">
          <span>
            {total === 0 ? 'No results' : `Showing ${firstShown}–${lastShown} of ${total.toLocaleString()}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0 || loadingRows}
              aria-label="Previous page"
              className="flex items-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1.5 font-semibold text-ink disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Prev</span>
            </button>
            <span className="font-mono">
              {page + 1} / {lastPageIndex + 1}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(lastPageIndex, p + 1))}
              disabled={page >= lastPageIndex || loadingRows}
              aria-label="Next page"
              className="flex items-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1.5 font-semibold text-ink disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Attempt Violation Log Modal */}
      {selectedAttempt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-border-strong bg-surface shadow-2xl shadow-black/70 max-h-[85vh] flex flex-col">
            <div className="accent-rule" />
            <div className="p-6 flex flex-col flex-1 min-h-0">
              <div className="flex items-start justify-between gap-4 border-b border-border-hairline pb-4">
                <div>
                  <h3 className="font-display text-lg font-bold text-ink">
                    {selectedAttempt.studentName}
                  </h3>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    <span className="font-mono text-cyan">{selectedAttempt.specialId}</span>
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span>{selectedAttempt.quizTitle}</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAttempt(null)}
                  className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-4 text-xs">
                <div>
                  <p className="text-ink-muted">Score</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                    {formatMark(selectedAttempt.score)}/{formatMark(selectedAttempt.totalPoints)}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Duration</p>
                  <p className="mt-0.5 font-mono text-base font-bold text-ink tabular-nums">
                    {formatDurationCompact(selectedAttempt.elapsedSeconds)}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Violations</p>
                  <p
                    className={`mt-0.5 font-mono text-base font-bold tabular-nums ${
                      selectedAttempt.violationCount > 0 ? 'text-critical' : 'text-nominal'
                    }`}
                  >
                    {selectedAttempt.violationCount}
                  </p>
                </div>
              </div>

              <div className="mt-5 flex-1 overflow-y-auto border-t border-border-hairline pt-4 space-y-5">
                {selectedAttempt.hasUnsynchronized &&
                  selectedAttempt.unsynchronizedResponses &&
                  selectedAttempt.unsynchronizedResponses.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold text-warning">
                        Late Unsynchronized Responses (Flagged — Not Scored)
                      </h4>
                      <ul className="space-y-2">
                        {selectedAttempt.unsynchronizedResponses.map((item, idx) => (
                          <li
                            key={`${item.questionId}_${idx}`}
                            className="rounded-xl border border-amber-400/40 bg-warning-soft/50 p-3 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-amber-200">
                                {item.questionId}
                              </span>
                              <span className="font-mono text-[11px] text-ink-muted">
                                {formatDateTime(item.receivedAt)}
                              </span>
                            </div>
                            <p className="mt-1 text-ink-secondary">{item.reason}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                <div>
                  <h4 className="text-xs font-semibold text-ink-secondary mb-3">Proctoring Timeline</h4>
                  {selectedAttempt.violations.length === 0 ? (
                    <p className="text-sm text-nominal">Clean session — zero violations recorded.</p>
                  ) : (
                    <ul className="space-y-3">
                      {selectedAttempt.violations.map((v) => (
                        <li
                          key={v.id}
                          className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-critical-soft p-3"
                        >
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-critical" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-critical">
                                {formatViolationType(v.type)}
                              </span>
                              <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                                {formatDateTime(v.timestamp)}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-ink-secondary">{v.detail}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2.5 border-t border-border-hairline pt-4">
                <button
                  type="button"
                  onClick={() => setResetTarget(selectedAttempt)}
                  className="rounded-lg border border-red-500/45 bg-critical-soft px-3.5 py-2 text-xs font-semibold text-critical hover:bg-red-500/25 transition-colors"
                >
                  Reset Attempt
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedAttempt(null)}
                  className="btn-electric rounded-lg px-4 py-2 text-xs font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(resetTarget)}
        title="Reset candidate attempt?"
        description={`This deletes ${resetTarget?.studentName || ''}'s attempt for "${resetTarget?.quizTitle || ''}" so they can retake the round fresh. The old attempt is kept in Trash and can be restored until the retention period ends.`}
        confirmLabel="Reset Attempt"
        destructive
        busy={busy}
        onCancel={() => setResetTarget(null)}
        onConfirm={() => void handleConfirmReset()}
      />

      <ConfirmModal
        open={Boolean(reconductTarget)}
        title="Reconduct quiz?"
        description={`Reconduct quiz for ${reconductTarget?.studentName || reconductTarget?.specialId || ''}? Old attempt will be voided and a fresh paper will be issued.`}
        confirmLabel="Reconduct Quiz"
        busy={busy}
        onCancel={() => setReconductTarget(null)}
        onConfirm={() => void handleConfirmReconduct()}
      />
    </div>
  );
}
