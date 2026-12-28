import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Edit3,
  Lock,
  Play,
  Plus,
  Trash2,
  Trophy,
} from 'lucide-react';
import { api } from '../../lib/api';
import { formatIstDateTime, formatMark, formatRetrievalModeLabel } from '../../lib/ist';
import type { AdminQuiz, PoolSummary, QuizStatus } from '../../types';
import { ConfirmModal } from '../ConfirmModal';
import { QuizChannelEditor } from './QuizChannelEditor';

interface AdminQuizzesTabProps {
  quizzes: AdminQuiz[];
  onRefresh: () => Promise<void>;
  onOpenLeaderboard: (quizId: string) => void;
}

export function AdminQuizzesTab({
  quizzes,
  onRefresh,
  onOpenLeaderboard,
}: AdminQuizzesTabProps) {
  const [editorMode, setEditorMode] = useState<{ open: boolean; quiz: AdminQuiz | null }>({
    open: false,
    quiz: null,
  });
  const [poolSummary, setPoolSummary] = useState<PoolSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminQuiz | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadPoolSummary = useCallback(async () => {
    try {
      const summary = await api.getQuestionBankSummary();
      setPoolSummary(summary);
    } catch {
      // Pool summary refresh failure is non-blocking until creating/starting
    }
  }, []);

  useEffect(() => {
    void loadPoolSummary();
  }, [loadPoolSummary]);

  const handleQuickStatus = async (quiz: AdminQuiz, status: QuizStatus) => {
    setError(null);
    try {
      if (status === 'active' && !quiz.configLocked) {
        await api.startQuizChannel(quiz.id);
      } else {
        await api.updateQuiz(quiz.id, { status });
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update channel status.');
    }
  };

  const handleDuplicate = async (quiz: AdminQuiz) => {
    setError(null);
    try {
      await api.duplicateQuiz(quiz.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not duplicate quiz channel.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteQuiz(deleteTarget.id);
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete quiz channel.');
    } finally {
      setDeleting(false);
    }
  };

  if (editorMode.open) {
    return (
      <QuizChannelEditor
        existingQuiz={editorMode.quiz}
        poolSummary={poolSummary}
        onClose={() => setEditorMode({ open: false, quiz: null })}
        onSaved={async () => {
          await Promise.all([onRefresh(), loadPoolSummary()]);
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-ink">Quiz Channels</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Configure IST schedules, server-side question pools, marking schemes, and security controls.
            {poolSummary && (
              <span className="ml-2 font-mono text-xs text-cyan">
                ({poolSummary.totalQuestions} questions in bank · {poolSummary.byFile.length} file
                {poolSummary.byFile.length === 1 ? '' : 's'})
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setError(null);
            void loadPoolSummary();
            setEditorMode({ open: true, quiz: null });
          }}
          className="btn-electric flex items-center gap-1.5 rounded-lg px-4 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Create Quiz Channel</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}

      {quizzes.length === 0 ? (
        <div className="rounded-2xl card-dark p-10 text-center">
          <p className="text-sm font-semibold text-ink">No quiz channels created yet.</p>
          <button
            type="button"
            onClick={() => setEditorMode({ open: true, quiz: null })}
            className="btn-electric mt-4 rounded-lg px-4 py-2 text-xs font-semibold"
          >
            Create First Quiz Channel
          </button>
        </div>
      ) : (
        <div className="rounded-2xl card-dark divide-y divide-border-hairline">
          {quizzes.map((q) => {
            const isLocked = Boolean(q.configLocked || q.config?.configLocked);
            const questionCount = q.allocateCount ?? q.config?.retrieval.questionCount ?? q.questions.length;
            const unsyncCount = q.stats?.unsynchronizedCount ?? 0;
            const nowMs = Date.now();
            const isBeforeStart = Boolean(q.startAtUtc && nowMs < new Date(q.startAtUtc).getTime());
            const isAfterDeadline = Boolean(
              q.globalDeadlineUtc && nowMs >= new Date(q.globalDeadlineUtc).getTime()
            );
            const effectiveStatus =
              q.status === 'draft'
                ? 'draft'
                : q.status === 'closed'
                  ? 'closed'
                  : isAfterDeadline
                    ? 'expired'
                    : isBeforeStart
                      ? 'upcoming'
                      : 'active';
            const eligibility = q.config?.eligibility;
            const eligibilityLabel =
              eligibility?.mode === 'selected'
                ? `${eligibility.allowedSpecialIds.length} assigned`
                : 'All participants';

            return (
              <div
                key={q.id}
                className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between hover:bg-surface-elevated/40 transition-colors"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="font-display text-base font-bold text-ink">{q.title}</h3>
                    <span
                      className={`text-xs font-semibold ${
                        effectiveStatus === 'active'
                          ? 'text-nominal'
                          : effectiveStatus === 'upcoming'
                            ? 'text-cyan'
                            : effectiveStatus === 'expired' || effectiveStatus === 'closed'
                              ? 'text-warning'
                              : 'text-ink-muted'
                      }`}
                    >
                      {effectiveStatus === 'active'
                        ? 'Active'
                        : effectiveStatus === 'upcoming'
                          ? 'Upcoming'
                          : effectiveStatus === 'expired'
                            ? 'Expired'
                            : effectiveStatus === 'closed'
                              ? 'Closed'
                              : 'Draft'}
                    </span>
                    {isLocked && (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                        <Lock className="h-3 w-3" />
                        <span>Locked</span>
                      </span>
                    )}
                    {unsyncCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-warning-soft px-2 py-0.5 text-[11px] font-semibold text-warning">
                        <AlertTriangle className="h-3 w-3" />
                        <span>{unsyncCount} unsync</span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-ink-muted tabular-nums">
                    <span className="font-mono text-[11px] text-ink-muted">ID: {q.id}</span>
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span className="text-ink-secondary">{q.subject}</span>
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span className="font-mono text-cyan">{q.durationMinutes} min</span>
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span>{questionCount} Qs/participant</span>
                    {q.markingBounds && (
                      <>
                        <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                        <span className="font-mono text-nominal">
                          Max {formatMark(q.markingBounds.maxMarks)} pts
                        </span>
                      </>
                    )}
                    {q.config && (
                      <>
                        <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                        <span>{formatRetrievalModeLabel(q.config.retrieval.mode)}</span>
                      </>
                    )}
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span className={eligibility?.mode === 'selected' ? 'text-cyan font-semibold' : ''}>
                      {eligibilityLabel}
                    </span>
                  </p>

                  <p className="text-xs text-ink-muted tabular-nums">
                    {q.startAtUtc && (
                      <>
                        <span>Starts: </span>
                        <span className="font-mono text-ink-secondary">{formatIstDateTime(q.startAtUtc)}</span>
                        <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                      </>
                    )}
                    {q.globalDeadlineUtc && (
                      <>
                        <span>Deadline: </span>
                        <span className="font-mono text-warning">{formatIstDateTime(q.globalDeadlineUtc)}</span>
                        <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                      </>
                    )}
                    {q.stats && (
                      <>
                        <span>{q.stats.submittedCount} submitted</span>
                        {q.stats.inProgressCount > 0 && (
                          <>
                            <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                            <span className="text-cyan font-semibold">{q.stats.inProgressCount} live</span>
                          </>
                        )}
                        {q.stats.flaggedCount > 0 && (
                          <>
                            <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                            <span className="text-critical font-semibold">{q.stats.flaggedCount} flagged</span>
                          </>
                        )}
                      </>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {q.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => void handleQuickStatus(q, 'active')}
                      className="btn-electric flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3 w-3" />
                      <span>Publish</span>
                    </button>
                  )}
                  {!isLocked && (
                    <select
                      value={q.status}
                      onChange={(e) => void handleQuickStatus(q, e.target.value as QuizStatus)}
                      aria-label={`Change status for ${q.title}`}
                      className="rounded-lg border border-border-strong bg-[#070C18] px-2.5 py-1.5 text-xs font-medium text-ink focus:border-cyan"
                    >
                      <option value="draft">Draft</option>
                      <option value="active">Active</option>
                      <option value="closed">Closed</option>
                    </select>
                  )}
                  {isLocked && q.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => void handleQuickStatus(q, 'closed')}
                      className="rounded-lg border border-amber-400/40 bg-warning-soft px-3 py-1.5 text-xs font-semibold text-warning hover:bg-amber-500/20 transition-colors whitespace-nowrap shrink-0"
                    >
                      Close Channel
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenLeaderboard(q.id)}
                    className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
                  >
                    <Trophy className="h-3.5 w-3.5" />
                    <span>Leaderboard</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      void loadPoolSummary();
                      setEditorMode({ open: true, quiz: q });
                    }}
                    className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>{isLocked ? 'Manage' : 'Configure'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDuplicate(q)}
                    title="Duplicate channel as draft"
                    className="rounded-lg border border-border-strong bg-surface-elevated p-1.5 text-ink-secondary hover:border-cyan/60 hover:text-cyan transition-colors"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(q)}
                    title="Delete channel"
                    className="rounded-lg border border-border-strong bg-surface-elevated p-1.5 text-ink-secondary hover:border-red-400/60 hover:bg-critical-soft hover:text-critical transition-colors"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete quiz channel?"
        description={`Deleting "${deleteTarget?.title || ''}" will remove the channel together with all of its participant submissions and violation logs. It can be restored from Trash until the retention period ends.`}
        confirmLabel="Delete Channel"
        destructive
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
