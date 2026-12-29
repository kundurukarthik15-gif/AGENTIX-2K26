import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Eraser,
  Flag,
  Maximize2,
  ShieldAlert,
} from 'lucide-react';
import { api, formatTimer, formatViolationType } from '../lib/api';
import { enterFullscreen, exitFullscreen, isNativeFullscreen } from '../lib/fullscreen';
import { formatIstDateTime, formatMark } from '../lib/ist';
import type { StudentAttemptPayload, ViolationType } from '../types';
import { VignanLogo } from './BrandLogo';
import { ConfirmModal } from './ConfirmModal';

interface ProctoredQuizProps {
  initialAttempt: StudentAttemptPayload;
  initialFullscreenRestricted: boolean;
  studentName: string;
  studentSpecialId: string;
  onComplete: (completedAttempt: StudentAttemptPayload) => void;
}

export function ProctoredQuiz({
  initialAttempt,
  initialFullscreenRestricted,
  studentName,
  studentSpecialId,
  onComplete,
}: ProctoredQuizProps) {
  const [attempt, setAttempt] = useState<StudentAttemptPayload>(initialAttempt);
  const [answers, setAnswers] = useState<Record<string, number>>(initialAttempt.answers || {});
  const [violationCount, setViolationCount] = useState<number>(initialAttempt.violationCount || 0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [flaggedIds, setFlaggedIds] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Fullscreen & Proctoring overlay state
  const [fsRestricted, setFsRestricted] = useState(initialFullscreenRestricted);
  const [nativeFs, setNativeFs] = useState(() => isNativeFullscreen());
  const [activeWarning, setActiveWarning] = useState<{
    type: ViolationType;
    detail: string;
    count: number;
  } | null>(null);
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null);
  const [cancelledMessage, setCancelledMessage] = useState<string | null>(
    initialAttempt.status === 'cancelled'
      ? 'Quiz cancelled due to tab switching. Contact administrator to reconduct.'
      : null
  );

  const features = {
    mandatoryFullscreen: attempt.features?.mandatoryFullscreen ?? true,
    tabSwitchDetection: attempt.features?.tabSwitchDetection ?? true,
    cancelOnTabSwitch: attempt.features?.cancelOnTabSwitch ?? true,
    fullscreenExitDetection: attempt.features?.fullscreenExitDetection ?? true,
    focusLossDetection: attempt.features?.focusLossDetection ?? true,
    autoSubmitOnViolations: attempt.features?.autoSubmitOnViolations ?? true,
    maxViolations: attempt.features?.maxViolations ?? attempt.maxViolations,
    copyPasteRestrictions: attempt.features?.copyPasteRestrictions ?? true,
    rightClickRestrictions: attempt.features?.rightClickRestrictions ?? true,
    previousQuestionNav: attempt.features?.previousQuestionNav ?? true,
    directQuestionNav: attempt.features?.directQuestionNav ?? true,
    markForReview: attempt.features?.markForReview ?? true,
    clearResponse: attempt.features?.clearResponse ?? true,
    manualSubmit: attempt.features?.manualSubmit ?? true,
    recoveryAfterDisconnect: attempt.features?.recoveryAfterDisconnect ?? true,
  };

  // Server-offset calibrated countdown timer
  const serverOffsetRef = useRef<number>(
    new Date(initialAttempt.serverNow).getTime() - Date.now()
  );
  const expiresAtMsRef = useRef<number>(new Date(initialAttempt.expiresAt).getTime());
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    const nowServer = Date.now() + serverOffsetRef.current;
    return Math.max(0, Math.ceil((expiresAtMsRef.current - nowServer) / 1000));
  });

  const finishedRef = useRef(initialAttempt.status !== 'in_progress');
  const cancelledRef = useRef(initialAttempt.status === 'cancelled');
  const reportingRef = useRef(false);
  const lastReportAtRef = useRef(0);
  const answersRef = useRef(answers);
  answersRef.current = answers;

  const lockAsCancelled = useCallback((message?: string) => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    finishedRef.current = true;
    setActiveWarning(null);
    setConfirmOpen(false);
    setCancelledMessage(
      message || 'Quiz cancelled due to tab switching. Contact administrator to reconduct.'
    );
    void exitFullscreen();
  }, []);

  const cancelForTabSwitch = useCallback(
    (detail: string) => {
      if (cancelledRef.current || finishedRef.current) return;
      lockAsCancelled(
        'Quiz cancelled due to tab switching. Contact administrator to reconduct.'
      );
      // Use fetch with keepalive + CSRF header (never navigator.sendBeacon).
      void fetch(`/api/student/attempts/${attempt.id}/violation`, {
        method: 'POST',
        keepalive: true,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'AgentixQuiz',
        },
        body: JSON.stringify({ type: 'tab_switch', detail }),
      })
        .then(async (r) => {
          const data = (await r.json().catch(() => null)) as {
            cancelled?: boolean;
            message?: string;
            violationCount?: number;
          } | null;
          if (typeof data?.violationCount === 'number') {
            setViolationCount(data.violationCount);
          }
          if (data?.message) setCancelledMessage(data.message);
        })
        .catch(() => {
          // Overlay remains locked even if request is interrupted.
        });
    },
    [attempt.id, lockAsCancelled]
  );

  const finalizeExam = useCallback(
    async (completed: StudentAttemptPayload) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      await exitFullscreen();
      onComplete(completed);
    },
    [onComplete]
  );

  // Maintain active single-session lock while candidate is taking the exam
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (finishedRef.current) return;
      api
        .heartbeatAttempt(attempt.id)
        .then((res) => {
          if (res.serverNow) {
            serverOffsetRef.current = new Date(res.serverNow).getTime() - Date.now();
          }
        })
        .catch(() => {
          // Transient offline blip — saved answers remain safely persisted on server
        });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [attempt.id]);

  const handleSubmit = useCallback(
    async (reason: 'manual' | 'timeout' | 'violation' = 'manual') => {
      if (finishedRef.current || submitting) return;
      setSubmitting(true);
      setSaveError(null);
      try {
        const res = await api.submitAttempt(attempt.id, answersRef.current, reason);
        await finalizeExam(res.attempt);
      } catch (err) {
        setSubmitting(false);
        setSaveError(err instanceof Error ? err.message : 'Submission failed. Please retry.');
      }
    },
    [attempt.id, finalizeExam, submitting]
  );

  const triggerViolation = useCallback(
    async (type: ViolationType, detail: string) => {
      if (finishedRef.current || cancelledRef.current || reportingRef.current) return;
      const now = Date.now();
      if (now - lastReportAtRef.current < 1200) {
        return;
      }
      lastReportAtRef.current = now;
      reportingRef.current = true;
      try {
        const res = await api.reportViolation(attempt.id, type, detail);
        if (typeof res.violationCount === 'number') {
          setViolationCount(res.violationCount);
        }
        if (res.cancelled || res.status === 'cancelled') {
          lockAsCancelled(res.message);
          return;
        }
        if (res.autoSubmitted && res.attempt) {
          await finalizeExam(res.attempt);
          return;
        }
        setActiveWarning({
          type,
          detail,
          count: res.violationCount,
        });
      } catch {
        setActiveWarning((prev) => ({
          type,
          detail,
          count: prev ? prev.count : violationCount + 1,
        }));
      } finally {
        reportingRef.current = false;
      }
    },
    [attempt.id, finalizeExam, lockAsCancelled, violationCount]
  );

  // Timer tick from server-calibrated clock
  useEffect(() => {
    const tick = () => {
      if (finishedRef.current || cancelledRef.current) return;
      const nowServer = Date.now() + serverOffsetRef.current;
      const left = Math.max(0, Math.ceil((expiresAtMsRef.current - nowServer) / 1000));
      setRemainingSeconds(left);
      if (left <= 0 && !finishedRef.current) {
        void handleSubmit('timeout');
      }
    };
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [handleSubmit]);

  // Configurable Anti-Tab-Switch, Focus Loss, Fullscreen Exit & Shortcut Lockdown
  useEffect(() => {
    const onVisibilityChange = () => {
      const hidden = document.visibilityState === 'hidden' || document.hidden === true;
      if (features.tabSwitchDetection && hidden && !finishedRef.current && !cancelledRef.current) {
        if (features.cancelOnTabSwitch) {
          cancelForTabSwitch('Switched away from the exam tab or minimized browser.');
        } else {
          void triggerViolation('TAB_SWITCH', 'Switched away from the exam tab or minimized browser.');
        }
      }
    };

    const onWindowBlur = () => {
      if (features.focusLossDetection && !finishedRef.current && document.hasFocus() === false) {
        void triggerViolation('WINDOW_BLUR', 'Browser window lost focus during the active quiz.');
      }
    };

    const onFullscreenChange = () => {
      const inFs = isNativeFullscreen();
      setNativeFs(inFs);
      if (
        features.mandatoryFullscreen &&
        features.fullscreenExitDetection &&
        !inFs &&
        !finishedRef.current &&
        !fsRestricted
      ) {
        void triggerViolation('FULLSCREEN_EXIT', 'Exited fullscreen mode before submitting the quiz.');
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      if (!features.rightClickRestrictions) return;
      e.preventDefault();
      if (!finishedRef.current) {
        setShortcutNotice('Right-click is disabled during this exam.');
        window.setTimeout(() => setShortcutNotice(null), 2400);
        void triggerViolation('CONTEXT_MENU', 'Right-click attempted during the active exam.');
      }
    };

    const onCopyCutPaste = (e: ClipboardEvent) => {
      if (!features.copyPasteRestrictions) return;
      e.preventDefault();
      if (!finishedRef.current) {
        setShortcutNotice('Copy, cut, and paste are disabled during this exam.');
        window.setTimeout(() => setShortcutNotice(null), 2400);
        void triggerViolation('COPY_PASTE', 'Copy, cut, or paste attempted during the active exam.');
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!features.copyPasteRestrictions) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const blockedCombo =
        e.key === 'F12' ||
        (mod && ['c', 'v', 'x', 'u', 'p', 's', 'a'].includes(key)) ||
        (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key));

      if (blockedCombo) {
        e.preventDefault();
        e.stopPropagation();
        if (!finishedRef.current) {
          setShortcutNotice(`Keyboard shortcut (${e.key.toUpperCase()}) is blocked during the exam.`);
          window.setTimeout(() => setShortcutNotice(null), 2500);
          void api
            .reportViolation(attempt.id, 'SHORTCUT_BLOCKED', `Attempted restricted shortcut (${e.key.toUpperCase()}).`)
            .then((res) => {
              if (typeof res.violationCount === 'number') setViolationCount(res.violationCount);
              if (res.autoSubmitted && res.attempt) {
                void finalizeExam(res.attempt);
              }
            })
            .catch(() => {});
        }
      }
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!finishedRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('copy', onCopyCutPaste);
    document.addEventListener('cut', onCopyCutPaste);
    document.addEventListener('paste', onCopyCutPaste);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('copy', onCopyCutPaste);
      document.removeEventListener('cut', onCopyCutPaste);
      document.removeEventListener('paste', onCopyCutPaste);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [
    attempt.id,
    cancelForTabSwitch,
    features.cancelOnTabSwitch,
    features.copyPasteRestrictions,
    features.focusLossDetection,
    features.fullscreenExitDetection,
    features.mandatoryFullscreen,
    features.rightClickRestrictions,
    features.tabSwitchDetection,
    finalizeExam,
    fsRestricted,
    triggerViolation,
  ]);

  const handleSelectOption = async (questionId: string, optionIdx: number) => {
    if (finishedRef.current || cancelledRef.current) return;
    setAnswers((prev) => ({ ...prev, [questionId]: optionIdx }));
    setSaveError(null);
    try {
      const res = await api.saveAnswer(attempt.id, questionId, optionIdx);
      serverOffsetRef.current = new Date(res.serverNow).getTime() - Date.now();
    } catch (err) {
      try {
        const refreshed = await api.getAttempt(attempt.id);
        setAttempt(refreshed.attempt);
        if (refreshed.attempt.status === 'cancelled') {
          lockAsCancelled();
          return;
        }
        if (refreshed.attempt.status !== 'in_progress') {
          await finalizeExam(refreshed.attempt);
          return;
        }
      } catch {
        // Ignore secondary fetch error
      }
      setSaveError(err instanceof Error ? err.message : 'Answer save delayed; will sync on submit.');
    }
  };

  const handleClearResponse = async (questionId: string) => {
    if (!features.clearResponse || finishedRef.current || cancelledRef.current) return;
    setAnswers((prev) => {
      const next = { ...prev };
      delete next[questionId];
      return next;
    });
    setSaveError(null);
    try {
      const res = await api.clearAnswer(attempt.id, questionId);
      serverOffsetRef.current = new Date(res.serverNow).getTime() - Date.now();
    } catch (err) {
      try {
        const refreshed = await api.getAttempt(attempt.id);
        setAttempt(refreshed.attempt);
        if (refreshed.attempt.status !== 'in_progress') {
          await finalizeExam(refreshed.attempt);
          return;
        }
      } catch {
        // Ignore secondary fetch error
      }
      setSaveError(err instanceof Error ? err.message : 'Unable to clear response.');
    }
  };

  const handleResumeFullscreen = async () => {
    if (!features.mandatoryFullscreen) {
      setActiveWarning(null);
      return;
    }
    const res = await enterFullscreen();
    setNativeFs(res.entered);
    if (res.restricted) {
      setFsRestricted(true);
    }
    setActiveWarning(null);
  };

  const currentQuestion = attempt.questions[currentIndex];
  const answeredCount = attempt.questions.filter((q) => typeof answers[q.id] === 'number').length;
  const unansweredCount = attempt.questions.length - answeredCount;
  const flaggedCount = attempt.questions.filter((q) => Boolean(flaggedIds[q.id])).length;
  const progressPct = attempt.questions.length > 0 ? Math.round((answeredCount / attempt.questions.length) * 100) : 0;

  const isCriticalTime = remainingSeconds <= 30;
  const isLowTime = !isCriticalTime && remainingSeconds <= 120;
  const maxWarnings = attempt.maxViolations === 0 ? 1 : attempt.maxViolations;
  const remainingWarnings = Math.max(0, maxWarnings - violationCount);

  return (
    <div className="exam-protected fixed inset-0 z-50 flex flex-col bg-[#060A14] text-ink overflow-hidden">
      {/* Exam Header Bar — static, minimal motion, maximum clarity */}
      <header className="shrink-0 border-b border-border-hairline bg-[#0B1120]">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-5 py-3">
          {/* Left: Brand + Quiz + Student */}
          <div className="flex items-center gap-4 min-w-0">
            <div className="hidden lg:block pr-4 border-r border-border-hairline shrink-0">
              <VignanLogo size="xs" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-sm sm:text-[15px] font-bold text-ink truncate">
                {attempt.quizTitle}
              </h1>
              <p className="text-xs text-ink-muted truncate">
                <span className="text-ink-secondary">{studentName}</span>
                <span className="mx-1.5 text-border-strong" aria-hidden="true">·</span>
                <span className="font-mono text-cyan">{studentSpecialId}</span>
              </p>
            </div>
          </div>

          {/* Center: Prominent High-Contrast Countdown Timer */}
          <div
            className={`flex items-center gap-2.5 rounded-lg border px-4 py-1.5 font-mono text-lg sm:text-xl font-bold tracking-wider tabular-nums shrink-0 ${
              isCriticalTime
                ? 'border-red-500/70 bg-critical-soft text-critical'
                : isLowTime
                  ? 'border-amber-400/70 bg-warning-soft text-warning'
                  : 'border-cyan/45 bg-[#071022] text-cyan'
            }`}
            aria-live="polite"
            aria-label={`Time remaining: ${formatTimer(remainingSeconds)}`}
          >
            {isCriticalTime ? (
              <AlertCircle className="h-4 w-4 shrink-0" />
            ) : isLowTime ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <Clock className="h-4 w-4 shrink-0 text-cyan" />
            )}
            <span>{formatTimer(remainingSeconds)}</span>
            {isCriticalTime && (
              <span className="hidden sm:inline font-sans text-xs font-semibold tracking-normal">
                Final seconds
              </span>
            )}
            {isLowTime && (
              <span className="hidden sm:inline font-sans text-xs font-semibold tracking-normal">
                Low time
              </span>
            )}
          </div>

          {/* Right: Violations + Fullscreen + Submit */}
          <div className="flex items-center gap-3 shrink-0">
            <span
              className={`hidden md:flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                violationCount > 0
                  ? 'border-red-500/50 bg-critical-soft text-critical'
                  : 'border-border-hairline bg-surface-elevated text-ink-secondary'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>
                {features.autoSubmitOnViolations
                  ? `Violations ${violationCount}/${maxWarnings}`
                  : `Violations ${violationCount} (logged)`}
              </span>
            </span>

            {features.mandatoryFullscreen && !nativeFs && !fsRestricted && (
              <button
                type="button"
                onClick={handleResumeFullscreen}
                className="hidden sm:flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan whitespace-nowrap shrink-0"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Fullscreen</span>
              </button>
            )}

            {features.manualSubmit ? (
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                disabled={submitting}
                className="btn-electric rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Submit Exam
              </button>
            ) : (
              <span className="hidden sm:inline text-[11px] font-medium text-ink-muted whitespace-nowrap">
                Auto-submits at cutoff
              </span>
            )}
          </div>
        </div>

        {/* Crisp static progress bar */}
        <div className="h-[3px] w-full bg-[#15223E]">
          <div
            className="h-full origin-left bg-gradient-to-r from-blue-500 via-cyan-400 to-purple-500"
            style={{ transform: `scaleX(${progressPct / 100})` }}
          />
        </div>
      </header>

      {/* Inline Status Notice Bars */}
      {shortcutNotice && (
        <div className="shrink-0 border-b border-amber-500/40 bg-warning-soft px-5 py-2 text-center text-xs font-semibold text-warning">
          {shortcutNotice}
        </div>
      )}
      {attempt.globalDeadlineUtc && (
        <div className="shrink-0 border-b border-border-hairline bg-[#081022] px-5 py-1.5 text-center text-[11px] font-mono text-ink-secondary">
          Global cutoff: <span className="text-warning">{formatIstDateTime(attempt.globalDeadlineUtc)}</span>
          <span className="mx-2 text-border-strong">·</span>
          <span>Exam auto-submits when either timer or global cutoff is reached.</span>
        </div>
      )}
      {features.mandatoryFullscreen && fsRestricted && (
        <div className="shrink-0 border-b border-cyan/30 bg-[#0A1830] px-5 py-1.5 text-center text-xs text-cyan">
          Exam locked to window mode. Tab switching and focus loss remain strictly monitored and logged.
        </div>
      )}
      {saveError && (
        <div className="shrink-0 border-b border-red-500/40 bg-critical-soft px-5 py-2 text-center text-xs font-semibold text-critical">
          {saveError}
        </div>
      )}

      {/* Main Split Stage */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-6 px-5 py-6 lg:grid-cols-12">
          {/* Active Question Stage — Maximum legibility, minimal motion */}
          <section className="lg:col-span-9 rounded-2xl border border-border-hairline bg-[#0C1324] p-6 sm:p-9 shadow-xl shadow-black/40">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline pb-4">
              <p className="font-mono text-xs font-medium text-ink-muted tabular-nums">
                <span className="text-cyan font-semibold">
                  Question {currentIndex + 1} / {attempt.questions.length}
                </span>
                <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                <span className="text-nominal">+{formatMark(currentQuestion.points)}</span>
                {typeof currentQuestion.negativePoints === 'number' &&
                  currentQuestion.negativePoints > 0 && (
                    <span className="ml-1.5 text-critical">
                      /−{formatMark(currentQuestion.negativePoints)}
                    </span>
                  )}
                {currentQuestion.difficultyTier && (
                  <>
                    <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                    <span className="capitalize text-ink-secondary">
                      {currentQuestion.difficultyTier.replace('_', ' ')}
                    </span>
                  </>
                )}
              </p>

              <div className="flex items-center gap-2">
                {features.clearResponse && typeof answers[currentQuestion.id] === 'number' && (
                  <button
                    type="button"
                    onClick={() => void handleClearResponse(currentQuestion.id)}
                    className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:border-red-400/50 hover:text-critical whitespace-nowrap shrink-0"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    <span>Clear Response</span>
                  </button>
                )}
                {features.markForReview && (
                  <button
                    type="button"
                    onClick={() =>
                      setFlaggedIds((prev) => ({
                        ...prev,
                        [currentQuestion.id]: !prev[currentQuestion.id],
                      }))
                    }
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                      flaggedIds[currentQuestion.id]
                        ? 'border-amber-400/70 bg-warning-soft text-warning'
                        : 'border-border-strong bg-surface-elevated text-ink-secondary hover:text-ink'
                    }`}
                  >
                    <Flag className="h-3.5 w-3.5" />
                    <span>{flaggedIds[currentQuestion.id] ? 'Marked for Review' : 'Mark for Review'}</span>
                  </button>
                )}
              </div>
            </div>

            <h2 className="mt-6 font-display text-xl sm:text-[24px] font-bold leading-snug text-[#F8FAFF]">
              {currentQuestion.prompt}
            </h2>

            <div className="mt-7 space-y-3" role="radiogroup" aria-label="Answer options">
              {currentQuestion.options.map((optText, optIdx) => {
                const isSelected = answers[currentQuestion.id] === optIdx;
                const letter = String.fromCharCode(65 + optIdx);
                return (
                  <button
                    key={optIdx}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => handleSelectOption(currentQuestion.id, optIdx)}
                    className={`flex w-full items-center gap-4 rounded-xl border p-4 text-left ${
                      isSelected
                        ? 'border-cyan bg-[#0D213F] text-[#F8FAFF]'
                        : 'border-border-hairline bg-[#080F1E] text-ink hover:border-border-strong hover:bg-[#0E182D]'
                    }`}
                  >
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                        isSelected
                          ? 'bg-gradient-to-br from-blue-500 to-cyan-400 text-[#060A14]'
                          : 'border border-border-strong bg-[#0C1324] text-ink-secondary'
                      }`}
                    >
                      {isSelected ? <Check className="h-4 w-4 stroke-[3]" /> : letter}
                    </span>
                    <span className="text-[15.5px] leading-relaxed font-medium">{optText}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-9 flex items-center justify-between gap-4 border-t border-border-hairline pt-5">
              {features.previousQuestionNav ? (
                <button
                  type="button"
                  onClick={() => setCurrentIndex((idx) => Math.max(0, idx - 1))}
                  disabled={currentIndex === 0}
                  className="flex items-center gap-2 rounded-lg border border-border-strong bg-surface-elevated px-4 py-2.5 text-sm font-semibold text-ink hover:border-cyan/60 disabled:opacity-35 whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Previous</span>
                </button>
              ) : (
                <span className="text-xs text-ink-muted">Forward-only navigation</span>
              )}

              {currentIndex < attempt.questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setCurrentIndex((idx) => Math.min(attempt.questions.length - 1, idx + 1))
                  }
                  className="btn-electric flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
                >
                  <span>Next Question</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : features.manualSubmit ? (
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  disabled={submitting}
                  className="btn-electric flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0"
                >
                  <span>Review & Submit</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <span className="text-xs font-medium text-warning">
                  Last question — exam auto-submits when time ends
                </span>
              )}
            </div>
          </section>

          {/* Right: Color-Coded Question Navigation Palette */}
          <aside className="lg:col-span-3 space-y-5">
            <div className="rounded-2xl border border-border-hairline bg-[#0C1324] p-5 shadow-xl shadow-black/40">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-ink">Question Palette</h3>
                <span className="font-mono text-xs font-semibold text-cyan tabular-nums">
                  {answeredCount}/{attempt.questions.length}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-5 gap-2">
                {attempt.questions.map((q, idx) => {
                  const isAnswered = typeof answers[q.id] === 'number';
                  const isCurrent = idx === currentIndex;
                  const isFlagged = features.markForReview && Boolean(flaggedIds[q.id]);
                  const canJump = features.directQuestionNav && (features.previousQuestionNav || idx >= currentIndex);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      disabled={!canJump && !isCurrent}
                      onClick={() => canJump && setCurrentIndex(idx)}
                      className={`flex h-10 items-center justify-center rounded-lg border font-mono text-xs font-bold tabular-nums disabled:opacity-45 disabled:cursor-not-allowed ${
                        isCurrent
                          ? 'border-cyan bg-accent text-white'
                          : isFlagged
                            ? 'border-amber-400/75 bg-warning-soft text-warning'
                            : isAnswered
                              ? 'border-emerald-400/65 bg-nominal-soft text-nominal'
                              : 'border-border-hairline bg-[#080F1E] text-ink-secondary hover:border-border-strong'
                      }`}
                      aria-label={`Question ${idx + 1}${isAnswered ? ' answered' : ''}${isFlagged ? ' marked for review' : ''}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>

              {/* Color Legend & Live Counts */}
              <div className="mt-5 space-y-2 border-t border-border-hairline pt-4 text-xs">
                <div className="flex items-center justify-between tabular-nums">
                  <span className="flex items-center gap-2 text-ink-secondary">
                    <span className="h-2.5 w-2.5 rounded-sm bg-accent border border-cyan" aria-hidden="true" />
                    Current
                  </span>
                  <span className="font-mono text-ink-muted">Q{currentIndex + 1}</span>
                </div>
                <div className="flex items-center justify-between tabular-nums">
                  <span className="flex items-center gap-2 text-ink-secondary">
                    <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/40 border border-emerald-400" aria-hidden="true" />
                    Answered
                  </span>
                  <span className="font-mono font-semibold text-nominal">{answeredCount}</span>
                </div>
                <div className="flex items-center justify-between tabular-nums">
                  <span className="flex items-center gap-2 text-ink-secondary">
                    <span className="h-2.5 w-2.5 rounded-sm bg-amber-500/35 border border-amber-400" aria-hidden="true" />
                    Marked Review
                  </span>
                  <span className="font-mono font-semibold text-warning">{flaggedCount}</span>
                </div>
                <div className="flex items-center justify-between tabular-nums">
                  <span className="flex items-center gap-2 text-ink-secondary">
                    <span className="h-2.5 w-2.5 rounded-sm bg-[#080F1E] border border-border-strong" aria-hidden="true" />
                    Unanswered
                  </span>
                  <span className="font-mono font-semibold text-ink-secondary">{unansweredCount}</span>
                </div>
                <div className="flex items-center justify-between border-t border-border-hairline pt-2.5 tabular-nums">
                  <span className="text-ink-secondary font-medium">Violations</span>
                  <span className={`font-mono font-bold ${violationCount > 0 ? 'text-critical' : 'text-nominal'}`}>
                    {violationCount} / {maxWarnings}
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>

      {/* Blocking Cancelled Overlay (non-dismissible; only admin can reconduct) */}
      {cancelledMessage && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95 p-4 backdrop-blur-md"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="cancelled-alert-title"
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-red-500/70 bg-[#0C1324] shadow-2xl shadow-red-950/60">
            <div className="h-[3px] bg-gradient-to-r from-red-600 via-rose-500 to-red-600" />
            <div className="p-7 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-red-500/50 bg-critical-soft text-critical">
                <ShieldAlert className="h-6 w-6" />
              </div>
              <h2 id="cancelled-alert-title" className="mt-4 font-display text-xl font-bold text-critical">
                Quiz Cancelled
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
                {cancelledMessage}
              </p>
              <p className="mt-4 rounded-lg border border-border-hairline bg-[#080F1E] px-3 py-2 font-mono text-xs text-ink-muted">
                Attempt locked · Violations recorded: {violationCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Blocking Violation Warning Overlay */}
      {activeWarning && !cancelledMessage && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="violation-alert-title"
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-red-500/60 bg-[#0C1324] shadow-2xl shadow-red-950/50">
            <div className="h-[3px] bg-gradient-to-r from-red-500 via-rose-500 to-amber-500" />
            <div className="p-7">
              <div className="flex items-center gap-3 text-critical">
                <ShieldAlert className="h-6 w-6 shrink-0" />
                <h2 id="violation-alert-title" className="font-display text-xl font-bold">
                  {formatViolationType(activeWarning.type)} Detected
                </h2>
              </div>

              <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
                {activeWarning.detail} This violation has been recorded and reported to the examination console.
              </p>

              <div className="mt-5 grid grid-cols-2 gap-4 rounded-xl border border-red-500/40 bg-critical-soft p-4">
                <div>
                  <p className="text-xs text-red-300">Violations used</p>
                  <p className="mt-0.5 font-mono text-xl font-bold text-critical tabular-nums">
                    {activeWarning.count} / {maxWarnings}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-red-300">Remaining</p>
                  <p className="mt-0.5 font-mono text-xl font-bold text-critical tabular-nums">
                    {remainingWarnings}
                  </p>
                </div>
              </div>

              <p className="mt-4 text-xs text-ink-muted">
                {!features.autoSubmitOnViolations
                  ? 'This violation has been logged for administrator review.'
                  : remainingWarnings === 1
                    ? 'One more violation will immediately auto-submit your examination.'
                    : 'Stay focused on this tab until submission.'}
              </p>

              <button
                type="button"
                onClick={handleResumeFullscreen}
                className="btn-electric mt-6 flex w-full items-center justify-center gap-2 rounded-lg px-5 py-3 text-sm font-semibold"
              >
                <Maximize2 className="h-4 w-4" />
                <span>
                  {features.mandatoryFullscreen ? 'Return to Fullscreen & Resume' : 'Resume Examination'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submit Confirmation Modal */}
      <ConfirmModal
        open={confirmOpen}
        title="Submit examination now?"
        description={
          unansweredCount > 0
            ? `You have answered ${answeredCount} of ${attempt.questions.length} questions (${unansweredCount} unanswered). Once submitted, your answers and ranking are finalized.`
            : `All ${attempt.questions.length} questions are answered. Submit now to record your final responses.`
        }
        confirmLabel="Submit Exam"
        busy={submitting}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          void handleSubmit('manual');
        }}
      />
    </div>
  );
}
