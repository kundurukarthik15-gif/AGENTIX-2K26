import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Lock,
  LogOut,
  Maximize2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import {
  api,
  formatAttemptStatus,
  formatDurationCompact,
  formatSubmissionReason,
} from '../lib/api';
import { enterFullscreen } from '../lib/fullscreen';
import { formatIstDateTime, formatMark, formatRetrievalModeLabel } from '../lib/ist';
import type { StudentAttemptPayload, StudentProfile, StudentQuizItem } from '../types';
import { SkillForgeLogo, VignanLogo } from './BrandLogo';
import { SiteFooter } from './SiteFooter';

interface StudentPortalProps {
  student: StudentProfile;
  onStartAttempt: (attempt: StudentAttemptPayload, fullscreenRestricted: boolean) => void;
  onLogout: () => void;
}

const SINGLE_ATTEMPT_FINAL_MESSAGE =
  'Your examination has already been submitted. No further attempts are permitted.';

const ACKNOWLEDGEMENT_STATEMENT =
  'I have read and understood all the examination instructions. I acknowledge that only one attempt is permitted and that no re-examination or retake will be provided once my examination has ended.';

export function StudentPortal({
  student,
  onStartAttempt,
  onLogout,
}: StudentPortalProps) {
  const [quizzes, setQuizzes] = useState<StudentQuizItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedQuiz, setSelectedQuiz] = useState<StudentQuizItem | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [starting, setStarting] = useState(false);
  const [expandedReviewQuizId, setExpandedReviewQuizId] = useState<string | null>(null);

  const loadQuizzes = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await api.getStudentQuizzes();
      setQuizzes(res.quizzes);
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load quiz channels from server.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadQuizzes(false);
  }, [loadQuizzes]);

  // Keep student view synchronized with admin publishes/updates without requiring a redeploy
  useEffect(() => {
    if (selectedQuiz || starting) return;
    const interval = window.setInterval(() => {
      void loadQuizzes(true);
    }, 15000);
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        void loadQuizzes(true);
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [loadQuizzes, selectedQuiz, starting]);

  const openInstructions = (quiz: StudentQuizItem) => {
    setError(null);
    setAcknowledged(false);
    setSelectedQuiz(quiz);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleConfirmStart = async () => {
    if (!selectedQuiz) return;
    const isResuming = selectedQuiz.latestAttempt?.status === 'in_progress';
    if (!isResuming && !acknowledged) {
      setError('Please read and acknowledge all examination instructions before starting.');
      return;
    }

    setStarting(true);
    setError(null);
    try {
      const requiresFs = selectedQuiz.features?.mandatoryFullscreen ?? true;
      let fsRestricted = false;
      if (requiresFs) {
        // Request native fullscreen directly inside the user click gesture BEFORE starting the timer
        const fs = await enterFullscreen();
        if (!fs.entered && !fs.restricted) {
          setError(
            'Fullscreen mode is required to start the quiz. Allow fullscreen and click Start Quiz again.'
          );
          return;
        }
        fsRestricted = fs.restricted;
      }

      const res = await api.startQuiz(selectedQuiz.id, true);
      setSelectedQuiz(null);
      setAcknowledged(false);
      onStartAttempt(res.attempt, fsRestricted);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not start examination.';
      setError(message);
      // Refresh status so submitted/expired attempts immediately lock in the UI
      if (message.toLowerCase().includes('already been submitted')) {
        void loadQuizzes();
      }
    } finally {
      setStarting(false);
    }
  };

  const renderHeader = () => (
    <header className="sticky top-0 z-30 border-b border-border-hairline bg-[#060A14]/92 backdrop-blur-md">
      <div className="accent-rule" />
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-6 py-3">
        <VignanLogo size="sm" />

        <div className="hidden xl:flex items-center gap-2 text-sm text-ink-secondary min-w-0">
          <span className="truncate font-semibold text-ink">{student.name}</span>
          <span className="text-border-strong" aria-hidden="true">·</span>
          <span className="font-mono text-xs text-cyan whitespace-nowrap shrink-0">
            {student.specialId}
          </span>
          {(student.branch || student.classroom || student.section) && (
            <>
              <span className="text-border-strong" aria-hidden="true">·</span>
              <span className="text-xs text-ink-muted whitespace-nowrap shrink-0">
                {[student.branch, student.year, student.classroom || student.section]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:block">
            <SkillForgeLogo size="xs" showClubTag={false} />
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="flex items-center gap-2 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-red-400/60 hover:text-critical transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </header>
  );

  // --- Dedicated Mandatory Examination Instructions Screen ---
  if (selectedQuiz) {
    const isResuming = selectedQuiz.latestAttempt?.status === 'in_progress';
    const isAuthorizedReattempt = Boolean(
      selectedQuiz.latestAttempt &&
        selectedQuiz.latestAttempt.status !== 'in_progress' &&
        selectedQuiz.retakeAuthorized
    );
    const isAlreadySubmitted = Boolean(
      selectedQuiz.latestAttempt &&
        selectedQuiz.latestAttempt.status !== 'in_progress' &&
        !selectedQuiz.retakeAuthorized
    );
    const isTerminated = selectedQuiz.latestAttempt?.status === 'flagged_submitted';
    const questionRuleCount = selectedQuiz.questionCount;
    const f = selectedQuiz.features;
    const m = selectedQuiz.markingSummary;
    const requiresFullscreen = f?.mandatoryFullscreen ?? true;
    const autoSubmitViolations = f?.autoSubmitOnViolations ?? true;
    const maxViol = f?.maxViolations ?? selectedQuiz.maxViolations;

    const rules = [
      `The examination consists of ${questionRuleCount} multiple-choice questions.`,
      'Each participant is permitted only one examination attempt.',
      `The examination must be completed within the allotted time (${selectedQuiz.durationMinutes} minutes).`,
      ...(selectedQuiz.globalDeadlineUtc
        ? [
            `Global examination deadline: ${formatIstDateTime(selectedQuiz.globalDeadlineUtc)}. Your attempt auto-submits when either your timer or this deadline is reached.`,
          ]
        : []),
      ...(m
        ? [
            m.mode === 'difficulty'
              ? `Difficulty-based marking applies (maximum ${formatMark(m.maxMarks)} marks${m.negativeMarkingEnabled ? ', negative marking enabled' : ''}).`
              : `Each correct answer awards +${formatMark(m.positive)} mark(s)${m.negativeMarkingEnabled && m.negative > 0 ? ` and each wrong answer deducts ${formatMark(m.negative)} mark(s)` : ''}${m.unansweredMarks !== 0 ? `; unanswered questions score ${formatMark(m.unansweredMarks)}` : ''}.`,
          ]
        : []),
      ...(requiresFullscreen
        ? ['The examination must be taken in fullscreen mode.']
        : []),
      'Switching tabs, minimizing the browser or leaving the examination window is prohibited.',
      ...(autoSubmitViolations
        ? [
            maxViol === 0
              ? 'The first detected violation will result in immediate automatic submission.'
              : `Violations are strictly recorded. Reaching ${maxViol} violation${maxViol === 1 ? '' : 's'} will result in automatic submission.`,
          ]
        : ['Security violations are recorded and reported to the examination administrator.']),
      ...(f?.manualSubmit === false
        ? ['Manual submission is disabled; your responses will submit automatically at cutoff.']
        : []),
      'The examination will be automatically submitted when the timer expires.',
      'The use of AI tools, mobile phones, external websites or assistance from others is strictly prohibited.',
      'Participants must not refresh or close the examination page.',
      'Participants must immediately inform the invigilator in case of technical difficulties.',
    ];

    return (
      <div className="min-h-screen flex flex-col bg-arena-canvas text-ink">
        {renderHeader()}

        <main className="flex-1 w-full mx-auto max-w-4xl px-5 sm:px-6 py-8 sm:py-10">
          <button
            type="button"
            onClick={() => {
              setSelectedQuiz(null);
              setAcknowledged(false);
              setError(null);
            }}
            disabled={starting}
            className="inline-flex items-center gap-2 text-xs font-semibold text-ink-secondary hover:text-cyan transition-colors mb-5"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Quiz Channels</span>
          </button>

          <div className="overflow-hidden rounded-2xl card-dark shadow-2xl shadow-black/50">
            <div className="accent-rule" />
            <div className="p-6 sm:p-9 space-y-6">
              {/* Heading */}
              <div className="border-b border-border-hairline pb-5">
                <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-cyan">
                  MANDATORY EXAMINATION INSTRUCTIONS
                </p>
                <h1 className="mt-1.5 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-ink">
                  {selectedQuiz.title}
                </h1>
                <p className="mt-2 text-xs sm:text-sm text-ink-secondary">
                  <span>{selectedQuiz.subject}</span>
                  <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                  <span className="font-mono text-cyan tabular-nums">
                    {selectedQuiz.durationMinutes} minutes
                  </span>
                  <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                  <span className="tabular-nums">{questionRuleCount} MCQs</span>
                  <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                  <span>Single attempt only</span>
                </p>
              </div>

              {/* Candidate confirmation line */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-hairline bg-[#070C18] px-4 py-3 text-xs sm:text-sm">
                <div>
                  <span className="text-ink-muted">Candidate: </span>
                  <span className="font-semibold text-ink">{student.name}</span>
                  <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                  <span className="font-mono text-cyan">{student.specialId}</span>
                </div>
                {isResuming && (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
                    <Clock className="h-3.5 w-3.5" />
                    <span>
                      Resuming active attempt ({selectedQuiz.latestAttempt?.answeredCount || 0} saved
                      {(selectedQuiz.latestAttempt?.violationCount ?? 0) > 0
                        ? ` · ${selectedQuiz.latestAttempt?.violationCount} violation${selectedQuiz.latestAttempt?.violationCount === 1 ? '' : 's'}`
                        : ''}
                      )
                    </span>
                  </span>
                )}
                {isAuthorizedReattempt && (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-cyan">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Administrator-authorized reattempt</span>
                  </span>
                )}
              </div>

              {/* Rules List */}
              <div>
                <h2 className="font-display text-base font-bold text-ink mb-3">
                  Read Every Rule Carefully Before Proceeding
                </h2>
                <ol className="space-y-2.5">
                  {rules.map((rule, idx) => (
                    <li
                      key={rule}
                      className="flex items-start gap-3 rounded-lg border border-border-hairline/70 bg-[#080F20]/80 px-4 py-2.5 text-sm leading-relaxed text-ink-secondary"
                    >
                      <span className="font-mono text-xs font-bold text-cyan tabular-nums mt-0.5 shrink-0 w-5">
                        {String(idx + 1).padStart(2, '0')}.
                      </span>
                      <span className="text-ink">{rule}</span>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Prominent NO RE-EXAMINATION OR RETAKE Warning */}
              <div
                role="note"
                className="rounded-xl border border-red-500/60 bg-gradient-to-br from-red-950/60 via-[#1E1018]/90 to-amber-950/40 p-5 shadow-lg shadow-red-950/30"
              >
                <div className="flex items-start gap-3.5">
                  <div className="rounded-lg bg-red-500/20 border border-red-400/40 p-2 shrink-0">
                    <AlertTriangle className="h-5 w-5 text-amber-300" />
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-display text-sm sm:text-base font-extrabold tracking-wide text-red-300">
                      IMPORTANT — NO RE-EXAMINATION OR RETAKE
                    </h3>
                    <p className="text-sm leading-relaxed text-ink">
                      Once the examination is submitted, terminated or automatically submitted due to a violation, the attempt will be considered final.
                    </p>
                    <p className="text-sm font-semibold leading-relaxed text-amber-200">
                      Under no circumstances will a re-examination, second attempt or retake option be provided to the participant.
                    </p>
                  </div>
                </div>
              </div>

              {isAlreadySubmitted ? (
                <div
                  role="alert"
                  className={`flex items-start gap-3 rounded-xl border px-4 py-3.5 text-sm font-semibold ${
                    isTerminated
                      ? 'border-red-500/50 bg-critical-soft text-critical'
                      : 'border-amber-400/50 bg-warning-soft text-warning'
                  }`}
                >
                  {isTerminated ? (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <span>
                    {isTerminated
                      ? 'Your examination has been terminated due to policy violations. Only an authorized administrator can permit a reattempt.'
                      : SINGLE_ATTEMPT_FINAL_MESSAGE}
                  </span>
                </div>
              ) : (
                <>
                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-lg border border-red-500/45 bg-critical-soft px-4 py-3 text-sm text-critical"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}

                  {/* Mandatory Acknowledgement Checkbox */}
                  {!isResuming && (
                    <label
                      htmlFor="acknowledge-instructions"
                      className={`flex items-start gap-3.5 rounded-xl border p-4 cursor-pointer transition-colors ${
                        acknowledged
                          ? 'border-cyan/60 bg-cyan-soft'
                          : 'border-border-strong bg-[#070C18] hover:border-cyan/40'
                      }`}
                    >
                      <input
                        id="acknowledge-instructions"
                        type="checkbox"
                        checked={acknowledged}
                        onChange={(e) => {
                          setAcknowledged(e.target.checked);
                          if (error) setError(null);
                        }}
                        className="mt-1 h-4 w-4 shrink-0 rounded border-border-strong accent-[#22D3EE] cursor-pointer"
                      />
                      <span className="text-sm leading-relaxed text-ink font-medium select-none">
                        {ACKNOWLEDGEMENT_STATEMENT}
                      </span>
                    </label>
                  )}

                  {/* Actions */}
                  <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-border-hairline">
                    <p className="text-xs text-ink-muted">
                      {isResuming
                        ? 'Your original timer and previously saved responses will be restored.'
                        : 'The countdown timer begins only after entering fullscreen mode.'}
                    </p>
                    <div className="flex items-center justify-end gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedQuiz(null);
                          setAcknowledged(false);
                          setError(null);
                        }}
                        disabled={starting}
                        className="rounded-lg border border-border-strong bg-surface-elevated px-4 py-2.5 text-sm font-medium text-ink hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConfirmStart()}
                        disabled={starting || (!isResuming && !acknowledged)}
                        className="btn-electric flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
                      >
                        <Maximize2 className="h-4 w-4" />
                        <span>
                          {starting
                            ? 'Entering Fullscreen...'
                            : isResuming
                              ? 'Resume Quiz'
                              : 'Start Quiz'}
                        </span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </main>

        <SiteFooter />
      </div>
    );
  }

  // --- Assigned Quiz Channels Overview ---
  return (
    <div className="min-h-screen flex flex-col bg-arena-canvas text-ink">
      {renderHeader()}

      <main className="flex-1 w-full mx-auto max-w-[1280px] px-5 sm:px-6 py-9">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[11px] font-semibold tracking-[0.18em] text-cyan">
              DEPARTMENT OF DATA SCIENCE · AGENTIX 2K26 · AI QUIZ CHAMPIONSHIP
            </p>
            <h1 className="mt-1.5 font-display text-3xl font-extrabold tracking-tight text-ink">
              Assigned Quiz Channels
            </h1>
            <p className="mt-1.5 text-sm text-ink-secondary">
              Signed in as <span className="font-semibold text-ink">{student.name}</span> (
              <span className="font-mono text-xs text-cyan">{student.specialId}</span>). Each quiz channel permits one final attempt only.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadQuizzes(false)}
            disabled={loading}
            className="self-start sm:self-center flex items-center gap-2 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {error && quizzes.length > 0 && (
          <div
            role="alert"
            className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadQuizzes(false)}
              className="rounded border border-red-400/50 px-3 py-1 text-xs font-semibold text-critical hover:bg-red-500/15 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        {loading && quizzes.length === 0 ? (
          <div className="mt-8 grid grid-cols-1 gap-5 md:grid-cols-2">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="h-52 animate-pulse rounded-2xl border border-border-hairline bg-surface"
              />
            ))}
          </div>
        ) : error && quizzes.length === 0 ? (
          <div role="alert" className="mt-8 rounded-2xl border border-red-500/40 bg-critical-soft/40 p-10 text-center space-y-3">
            <ShieldAlert className="mx-auto h-7 w-7 text-critical" />
            <h2 className="font-display text-lg font-bold text-ink">Unable to load quiz channels</h2>
            <p className="text-sm text-critical">{error}</p>
            <button
              type="button"
              onClick={() => void loadQuizzes(false)}
              className="btn-electric inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : quizzes.length === 0 ? (
          <div className="mt-8 rounded-2xl card-dark p-10 text-center">
            <h2 className="font-display text-lg font-bold text-ink">No quiz channels available</h2>
            <p className="mt-1.5 text-sm text-ink-secondary">
              No quiz channels are currently available. Please wait for the administrator to publish your quiz.
            </p>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2">
            {quizzes.map((q) => {
              const latest = q.latestAttempt;
              const isInProgress = latest?.status === 'in_progress';
              const isTerminated = latest?.status === 'flagged_submitted';
              const isAuthorizedReattempt = Boolean(
                latest && latest.status !== 'in_progress' && q.retakeAuthorized
              );
              const isSubmitted = Boolean(latest && latest.status !== 'in_progress' && !q.retakeAuthorized);
              const nowMs = q.serverNow ? new Date(q.serverNow).getTime() : Date.now();
              const isBeforeStart =
                q.effectiveStatus === 'upcoming' ||
                Boolean(q.startAtUtc && nowMs < new Date(q.startAtUtc).getTime());
              const isAfterDeadline =
                q.effectiveStatus === 'expired' ||
                Boolean(q.globalDeadlineUtc && nowMs >= new Date(q.globalDeadlineUtc).getTime());
              const isClosed = q.effectiveStatus === 'closed' || q.status === 'closed';
              const canStart =
                !isClosed &&
                !isBeforeStart &&
                !isAfterDeadline &&
                (q.effectiveStatus === 'active' || q.status === 'active') &&
                (!latest || isAuthorizedReattempt);
              const statusMeta = latest ? formatAttemptStatus(latest.status) : null;
              const showPublishedScore = Boolean(
                latest &&
                  latest.status !== 'in_progress' &&
                  latest.resultsPublished &&
                  typeof latest.score === 'number'
              );
              const answerReview = latest?.answerReview;
              const channelStatusLabel = isAuthorizedReattempt
                ? 'Reattempt Authorized'
                : isTerminated
                  ? 'Examination Terminated'
                  : isSubmitted
                    ? 'Examination Completed'
                    : isInProgress && statusMeta
                      ? statusMeta.label
                      : isClosed
                        ? 'Closed'
                        : isAfterDeadline
                          ? 'Expired'
                          : isBeforeStart
                            ? 'Upcoming'
                            : 'Active';
              const channelStatusTone = isAuthorizedReattempt
                ? 'text-cyan'
                : isTerminated
                  ? 'text-critical'
                  : isSubmitted
                    ? statusMeta?.tone === 'warning'
                      ? 'text-warning'
                      : 'text-nominal'
                    : isInProgress
                      ? 'text-warning'
                      : isClosed || isAfterDeadline
                        ? 'text-warning'
                        : isBeforeStart
                          ? 'text-cyan'
                          : 'text-nominal';
              const m = q.markingSummary;
              const maxViol = q.features?.maxViolations ?? q.maxViolations;

              return (
                <article
                  key={q.id}
                  className="flex flex-col justify-between overflow-hidden rounded-2xl card-dark shadow-xl shadow-black/35"
                >
                  <div
                    className={`h-[2px] ${
                      isTerminated && !isAuthorizedReattempt
                        ? 'bg-red-500/80'
                        : 'bg-gradient-to-r from-blue-500/70 via-cyan-400/60 to-purple-500/70'
                    }`}
                  />
                  <div className="p-6 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <h2 className="font-display text-xl font-bold tracking-tight text-ink">
                            {q.title}
                          </h2>
                          <p className="mt-0.5 text-xs text-ink-muted">{q.subject}</p>
                        </div>
                        <span className={`text-xs font-semibold whitespace-nowrap shrink-0 ${channelStatusTone}`}>
                          {channelStatusLabel}
                        </span>
                      </div>

                      {q.description && (
                        <p className="mt-3 text-sm leading-relaxed text-ink-secondary">{q.description}</p>
                      )}

                      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-border-hairline bg-[#070C18] p-3.5 text-xs">
                        <div>
                          <dt className="text-ink-muted">Questions</dt>
                          <dd className="mt-0.5 font-mono font-semibold text-ink tabular-nums">
                            {q.questionCount} MCQs
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Duration</dt>
                          <dd className="mt-0.5 font-mono font-semibold text-cyan tabular-nums">
                            {q.durationMinutes} min
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Max Marks</dt>
                          <dd className="mt-0.5 font-mono font-semibold text-nominal tabular-nums">
                            {m ? `${formatMark(m.maxMarks)} pts` : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Marking Rule</dt>
                          <dd className="mt-0.5 font-mono text-ink tabular-nums">
                            {!m
                              ? '—'
                              : m.mode === 'difficulty'
                                ? `Difficulty-based${m.negativeMarkingEnabled ? ' (neg. ON)' : ' (no neg.)'}`
                                : `+${formatMark(m.positive)} / ${
                                    m.negativeMarkingEnabled && m.negative > 0
                                      ? `−${formatMark(m.negative)}`
                                      : '0'
                                  }`}
                          </dd>
                        </div>
                        <div className="col-span-2 sm:col-span-1">
                          <dt className="text-ink-muted">Selection Method</dt>
                          <dd className="mt-0.5 text-ink">
                            {q.retrievalMode ? formatRetrievalModeLabel(q.retrievalMode) : 'Server random pool'}
                          </dd>
                        </div>
                        <div className="col-span-2 sm:col-span-1">
                          <dt className="text-ink-muted">Eligibility</dt>
                          <dd className="mt-0.5 text-ink">
                            {q.eligibility?.mode === 'selected'
                              ? 'Assigned specifically to you'
                              : 'All registered participants'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Starts (IST)</dt>
                          <dd className="mt-0.5 font-mono text-[11px] text-ink-secondary tabular-nums">
                            {q.startAtUtc ? formatIstDateTime(q.startAtUtc) : 'Open immediately'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-ink-muted">Deadline (IST)</dt>
                          <dd className="mt-0.5 font-mono text-[11px] text-warning tabular-nums">
                            {q.globalDeadlineUtc ? formatIstDateTime(q.globalDeadlineUtc) : 'No global cutoff'}
                          </dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-ink-muted">Security Limit</dt>
                          <dd className="mt-0.5 text-ink-secondary">
                            {q.features?.autoSubmitOnViolations === false
                              ? `Violations logged for review (max configured: ${maxViol})`
                              : maxViol === 0
                                ? 'Auto-submit on 1st violation'
                                : `Max ${maxViol} violation${maxViol === 1 ? '' : 's'} before auto-submit`}
                          </dd>
                        </div>
                      </dl>

                      {isBeforeStart && q.startAtUtc && !latest && (
                        <div className="mt-4 rounded-xl border border-cyan/35 bg-cyan-soft/40 px-4 py-3 text-xs text-ink-secondary">
                          <p className="font-semibold text-cyan">
                            Scheduled to start on {formatIstDateTime(q.startAtUtc)}
                          </p>
                          <p className="mt-0.5">
                            The Start Quiz button will activate automatically once the scheduled time arrives.
                          </p>
                        </div>
                      )}

                      {isInProgress && latest && (
                        <div className="mt-5 rounded-xl border border-amber-400/35 bg-warning-soft/50 p-4 text-xs text-ink-secondary space-y-1">
                          <p className="font-semibold text-warning">
                            Examination in progress — resume to continue
                          </p>
                          <p className="tabular-nums">
                            {latest.answeredCount} saved response{latest.answeredCount === 1 ? '' : 's'}
                            <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                            {latest.violationCount ?? 0} violation{(latest.violationCount ?? 0) === 1 ? '' : 's'} recorded
                          </p>
                        </div>
                      )}

                      {isAuthorizedReattempt && latest && (
                        <div className="mt-5 rounded-xl border border-cyan/40 bg-cyan-soft p-4 text-xs text-ink-secondary space-y-1">
                          <p className="font-semibold text-cyan">
                            Administrator has authorized a reattempt for this examination.
                          </p>
                          <p>Review the instructions carefully before beginning your new attempt.</p>
                        </div>
                      )}

                      {isSubmitted && latest && (
                        <div
                          className={`mt-5 space-y-2.5 rounded-xl border p-4 ${
                            isTerminated
                              ? 'border-red-500/40 bg-critical-soft/50'
                              : 'border-border-hairline bg-[#070C18]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3 text-xs">
                            <span
                              className={`flex items-center gap-2 font-semibold ${
                                isTerminated ? 'text-critical' : 'text-nominal'
                              }`}
                            >
                              {isTerminated ? (
                                <ShieldAlert className="h-4 w-4 shrink-0" />
                              ) : (
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                              )}
                              <span>
                                {isTerminated
                                  ? 'Examination Terminated'
                                  : 'Examination Completed'}
                              </span>
                            </span>
                            <span className="font-mono text-ink-secondary tabular-nums">
                              {formatDurationCompact(latest.elapsedSeconds)}
                            </span>
                          </div>
                          <p className="text-xs text-ink-secondary">
                            {formatSubmissionReason(latest.submissionReason)}
                            {(latest.violationCount ?? 0) > 0 && (
                              <>
                                <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                                <span className="tabular-nums">
                                  {latest.violationCount} violation{latest.violationCount === 1 ? '' : 's'}
                                </span>
                              </>
                            )}
                          </p>

                          {showPublishedScore ? (
                            <div className="space-y-2">
                              <div className="rounded-lg border border-cyan/35 bg-cyan-soft px-3 py-2 text-xs font-mono text-ink tabular-nums flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  Published Score:{' '}
                                  <span className="font-bold text-cyan">
                                    {formatMark(latest.score ?? 0)} / {formatMark(latest.totalPoints ?? 0)}
                                  </span>{' '}
                                  ({latest.accuracy}%)
                                </span>
                                {answerReview && answerReview.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedReviewQuizId((curr) => (curr === q.id ? null : q.id))
                                    }
                                    className="font-sans text-[11px] font-semibold text-cyan underline underline-offset-2"
                                  >
                                    {expandedReviewQuizId === q.id ? 'Hide Answers' : 'Review Answers'}
                                  </button>
                                )}
                              </div>
                              {answerReview && expandedReviewQuizId === q.id && (
                                <div className="max-h-64 overflow-y-auto space-y-2 rounded-lg border border-border-hairline bg-[#060A14] p-3">
                                  {answerReview.map((item, idx) => (
                                    <div key={item.id} className="border-b border-border-hairline/60 pb-2 last:border-b-0 last:pb-0 text-xs">
                                      <p className="font-semibold text-ink">
                                        Q{idx + 1}. {item.prompt}
                                      </p>
                                      <p className="mt-1 text-ink-secondary">
                                        Your answer:{' '}
                                        <span className={item.isCorrect ? 'text-nominal font-semibold' : 'text-critical'}>
                                          {item.selectedOptionIndex !== null
                                            ? item.options[item.selectedOptionIndex] ?? '—'
                                            : 'Unanswered'}
                                        </span>
                                      </p>
                                      <p className="text-ink-secondary">
                                        Correct:{' '}
                                        <span className="text-nominal font-semibold">
                                          {item.options[item.correctOptionIndex] ?? '—'}
                                        </span>{' '}
                                        <span className="font-mono text-cyan">
                                          ({item.marksAwarded >= 0 ? `+${formatMark(item.marksAwarded)}` : formatMark(item.marksAwarded)})
                                        </span>
                                      </p>
                                      {item.explanation && (
                                        <p className="mt-0.5 text-[11px] text-ink-muted">{item.explanation}</p>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-ink-muted">
                              Scores are not displayed until published by the administrator.
                            </p>
                          )}

                          <p
                            className={`flex items-start gap-2 text-xs font-medium leading-relaxed ${
                              isTerminated ? 'text-red-200/90' : 'text-amber-200/90'
                            }`}
                          >
                            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              {isTerminated
                                ? 'Your examination was terminated after reaching the violation limit. Only an authorized administrator can permit a reattempt.'
                                : SINGLE_ATTEMPT_FINAL_MESSAGE}
                            </span>
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border-hairline pt-4">
                      <span className="text-xs text-warning/90 font-medium">
                        {q.features?.autoSubmitOnViolations === false
                          ? 'Violations logged for review'
                          : q.maxViolations === 0
                            ? 'Auto-submit on 1st violation'
                            : `Auto-submit after ${q.maxViolations} violations`}
                      </span>

                      <div className="flex items-center gap-2.5">
                        {isInProgress && !isAfterDeadline && !isClosed ? (
                          <button
                            type="button"
                            onClick={() => openInstructions(q)}
                            className="flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition-colors whitespace-nowrap shrink-0"
                          >
                            <Maximize2 className="h-3.5 w-3.5" />
                            <span>Resume Quiz ({latest?.answeredCount || 0} saved)</span>
                          </button>
                        ) : canStart ? (
                          <button
                            type="button"
                            onClick={() => openInstructions(q)}
                            className="btn-electric flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
                          >
                            <span>{isAuthorizedReattempt ? 'Start Reattempt' : 'Start Quiz'}</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-muted">
                            <Lock className="h-3.5 w-3.5" />
                            <span>
                              {isTerminated
                                ? 'Terminated'
                                : isSubmitted
                                  ? 'Completed'
                                  : isBeforeStart
                                    ? 'Upcoming'
                                    : isAfterDeadline
                                      ? 'Deadline Passed'
                                      : 'Closed'}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <SiteFooter />
    </div>
  );
}
