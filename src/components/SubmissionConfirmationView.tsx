import { ArrowLeft, CheckCircle2, Clock, Lock, LogOut, ShieldAlert } from 'lucide-react';
import {
  formatAttemptStatus,
  formatDateTime,
  formatDurationCompact,
  formatSubmissionReason,
} from '../lib/api';
import { formatMark } from '../lib/ist';
import type { StudentAttemptPayload, StudentProfile } from '../types';
import { SkillForgeLogo, VignanLogo } from './BrandLogo';
import { SiteFooter } from './SiteFooter';

interface SubmissionConfirmationViewProps {
  student: StudentProfile;
  attempt: StudentAttemptPayload;
  onBackToPortal: () => void;
  onLogout: () => void;
}

export function SubmissionConfirmationView({
  student,
  attempt,
  onBackToPortal,
  onLogout,
}: SubmissionConfirmationViewProps) {
  const statusMeta = formatAttemptStatus(attempt.status);
  const isFlagged = attempt.status === 'flagged_submitted';
  const isTimeout = attempt.status === 'auto_submitted';

  return (
    <div className="min-h-screen flex flex-col bg-arena-canvas text-ink">
      <header className="border-b border-border-hairline bg-[#060A14]/92 backdrop-blur-md">
        <div className="accent-rule" />
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-6 py-3">
          <VignanLogo size="sm" />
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

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-xl overflow-hidden rounded-2xl card-dark shadow-2xl shadow-black/60">
          <div className={isFlagged ? 'h-[3px] bg-critical' : 'accent-rule'} />
          <div className="p-8 sm:p-10">
            <div className="flex items-center gap-3">
              {isFlagged ? (
                <ShieldAlert className="h-8 w-8 shrink-0 text-critical" />
              ) : isTimeout ? (
                <Clock className="h-8 w-8 shrink-0 text-warning" />
              ) : (
                <CheckCircle2 className="h-8 w-8 shrink-0 text-nominal" />
              )}
              <div>
                <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-cyan">
                  {isFlagged ? 'EXAMINATION TERMINATED' : 'EXAMINATION COMPLETED'}
                </p>
                <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
                  {isFlagged
                    ? 'Examination Terminated'
                    : attempt.submissionReason === 'global_deadline'
                      ? 'Examination Completed (Deadline Reached)'
                      : attempt.submissionReason === 'disconnect'
                        ? 'Examination Completed (Disconnected)'
                        : isTimeout
                          ? 'Examination Completed (Time Expired)'
                          : 'Examination Completed'}
                </h1>
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-ink-secondary">
              {isFlagged
                ? 'Your examination session was terminated automatically after reaching the allowed violation limit. Your recorded responses have been securely saved.'
                : attempt.submissionReason === 'global_deadline'
                  ? 'The global examination deadline has been reached. All responses saved before the deadline were securely recorded and scored.'
                  : attempt.submissionReason === 'disconnect'
                    ? 'Your examination session disconnected while recovery was disabled. Previously saved responses were securely submitted.'
                    : 'Your examination has been submitted and your responses have been securely recorded on the server.'}
            </p>

            <div className="mt-6 grid grid-cols-2 gap-4 rounded-xl border border-border-hairline bg-[#070C18] p-5 text-sm">
              <div>
                <p className="text-xs text-ink-muted">Candidate</p>
                <p className="mt-1 font-semibold text-ink">{student.name}</p>
                <p className="font-mono text-xs text-cyan">{student.specialId}</p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Examination Round</p>
                <p className="mt-1 font-semibold text-ink">{attempt.quizTitle}</p>
                <p className="text-xs text-ink-muted">{attempt.quizSubject}</p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Responses Recorded</p>
                <p className="mt-1 font-mono text-base font-bold text-ink tabular-nums">
                  {attempt.answeredCount} / {attempt.questionCount}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Time Taken</p>
                <p className="mt-1 font-mono text-base font-bold text-ink tabular-nums">
                  {formatDurationCompact(attempt.elapsedSeconds)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Status</p>
                <p
                  className={`mt-1 text-xs font-semibold ${
                    statusMeta.tone === 'nominal'
                      ? 'text-nominal'
                      : statusMeta.tone === 'warning'
                        ? 'text-warning'
                        : 'text-critical'
                  }`}
                >
                  {statusMeta.label}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-muted">
                  {formatSubmissionReason(attempt.submissionReason)}
                </p>
              </div>
              <div>
                <p className="text-xs text-ink-muted">Submitted At</p>
                <p className="mt-1 font-mono text-xs text-ink-secondary tabular-nums">
                  {formatDateTime(attempt.submittedAt)}
                </p>
              </div>
            </div>

            {attempt.resultsPublished && typeof attempt.score === 'number' && (
              <div className="mt-5 space-y-3">
                <div className="rounded-xl border border-cyan/40 bg-cyan-soft px-4 py-3.5 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-cyan">Published Result</p>
                    <p className="text-xs text-ink-secondary">
                      Scores have been released by the administrator.
                    </p>
                  </div>
                  <p className="font-mono text-lg font-bold text-ink tabular-nums whitespace-nowrap">
                    {formatMark(attempt.score)} / {formatMark(attempt.totalPoints ?? 0)}{' '}
                    <span className="text-sm text-cyan">({attempt.accuracy}%)</span>
                  </p>
                </div>

                {attempt.answerReview && attempt.answerReview.length > 0 && (
                  <div className="max-h-72 overflow-y-auto rounded-xl border border-border-hairline bg-[#070C18] p-4 space-y-3">
                    <p className="text-xs font-semibold text-cyan">Published Answer Review</p>
                    {attempt.answerReview.map((item, idx) => (
                      <div key={item.id} className="border-b border-border-hairline/60 pb-2.5 last:border-b-0 last:pb-0 text-xs">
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
                          Correct answer:{' '}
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
            )}

            <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-amber-400/45 bg-warning-soft px-4 py-3 text-xs font-semibold text-amber-200 leading-relaxed">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span>
                {isFlagged
                  ? 'Your examination has been terminated. Only an authorized administrator can permit a reattempt.'
                  : 'Your examination has already been submitted. No further attempts are permitted.'}
              </span>
            </div>

            {!attempt.resultsPublished && (
              <p className="mt-4 text-xs leading-relaxed text-ink-muted">
                Scores and answer keys are hidden until the administrator authorizes result publication.
              </p>
            )}

            <div className="mt-7 flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                onClick={onBackToPortal}
                className="btn-electric flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back to Exam Portal</span>
              </button>
            </div>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
