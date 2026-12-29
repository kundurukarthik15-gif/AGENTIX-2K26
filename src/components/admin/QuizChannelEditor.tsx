import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Eye,
  Lock,
  Play,
  Save,
  Search,
  ShieldCheck,
  Sliders,
  Users,
  X,
} from 'lucide-react';
import { api } from '../../lib/api';
import {
  DIFFICULTY_TIER_META,
  RETRIEVAL_MODE_OPTIONS,
  computeClientMarkingBounds,
  computeEligibleSummaryFromPool,
  createDefaultClientQuizConfig,
  formatIstDateTime,
  formatMark,
  formatRetrievalModeLabel,
  getEffectiveQuestionCountFromConfig,
  istToUtcPreview,
} from '../../lib/ist';
import type {
  AdminQuiz,
  DifficultyTier,
  EligibilityMode,
  PoolSummary,
  QuizChannelConfig,
  QuizFeaturesConfig,
  RetrievalMode,
  StudentProfile,
} from '../../types';

type CompetitionRound = 'round_1' | 'round_2';
type CompetitionBatch = 'batch_1' | 'batch_2';

const COMPETITION_ROUND_LABELS: Record<CompetitionRound, string> = {
  round_1: 'Round 1',
  round_2: 'Round 2',
};
const COMPETITION_BATCH_LABELS: Record<CompetitionBatch, string> = {
  batch_1: 'Batch 1',
  batch_2: 'Batch 2',
};

/** Resolves the server-side question bank file for a round + batch combination, e.g. round_2 + batch_1 -> round_2_batch_1.json. */
function competitionBankFilename(round: CompetitionRound, batch: CompetitionBatch): string {
  return `round_${round === 'round_1' ? '1' : '2'}_batch_${batch === 'batch_1' ? '1' : '2'}.json`;
}

function inferCompetitionRoundBatch(filename: string | undefined): {
  round: CompetitionRound | null;
  batch: CompetitionBatch | null;
} {
  const m = filename?.match(/^round_(1|2)_batch_(1|2)\.json$/);
  if (!m) return { round: null, batch: null };
  return {
    round: `round_${m[1]}` as CompetitionRound,
    batch: `batch_${m[2]}` as CompetitionBatch,
  };
}

interface QuizChannelEditorProps {
  existingQuiz: AdminQuiz | null;
  poolSummary: PoolSummary | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

const SECURITY_TOGGLES: Array<{
  key: keyof QuizFeaturesConfig;
  label: string;
  description: string;
}> = [
  {
    key: 'mandatoryFullscreen',
    label: 'Mandatory full-screen mode',
    description: 'Requires participants to enter fullscreen before starting the exam.',
  },
  {
    key: 'tabSwitchDetection',
    label: 'Tab switching detection',
    description: 'Logs a violation when a participant switches browser tabs or minimizes.',
  },
  {
    key: 'fullscreenExitDetection',
    label: 'Full-screen exit detection',
    description: 'Logs a violation if a participant leaves fullscreen during the exam.',
  },
  {
    key: 'focusLossDetection',
    label: 'Browser focus loss detection',
    description: 'Logs a violation when the browser window loses keyboard/mouse focus.',
  },
  {
    key: 'autoSubmitOnViolations',
    label: 'Auto-submit after violations',
    description: 'Automatically terminates and submits once the violation limit is reached.',
  },
  {
    key: 'copyPasteRestrictions',
    label: 'Copy and paste restrictions',
    description: 'Blocks copy, cut, paste, and related keyboard shortcuts during the exam.',
  },
  {
    key: 'rightClickRestrictions',
    label: 'Right-click restrictions',
    description: 'Disables the browser context menu during active examination sessions.',
  },
];

const NAV_TOGGLES: Array<{
  key: keyof QuizFeaturesConfig;
  label: string;
  description: string;
}> = [
  {
    key: 'shuffleQuestions',
    label: 'Randomize question order',
    description: 'Independently shuffles question order for every participant attempt.',
  },
  {
    key: 'shuffleOptions',
    label: 'Randomize answer options',
    description: 'Independently shuffles answer choices while preserving grading accuracy.',
  },
  {
    key: 'previousQuestionNav',
    label: 'Previous question navigation',
    description: 'Allows participants to return to earlier questions.',
  },
  {
    key: 'directQuestionNav',
    label: 'Direct question navigation',
    description: 'Allows jumping directly to any question from the question palette.',
  },
  {
    key: 'markForReview',
    label: 'Mark for Review',
    description: 'Lets participants flag questions to revisit before submitting.',
  },
  {
    key: 'clearResponse',
    label: 'Clear Response',
    description: 'Allows participants to clear a previously saved option selection.',
  },
];

const DELIVERY_TOGGLES: Array<{
  key: keyof QuizFeaturesConfig;
  label: string;
  description: string;
}> = [
  {
    key: 'manualSubmit',
    label: 'Allow manual submission',
    description: 'When off, exams submit automatically when time or violation limits hit.',
  },
  {
    key: 'recoveryAfterDisconnect',
    label: 'Exam recovery after disconnection',
    description: 'Lets disconnected participants resume with saved answers and timer.',
  },
  {
    key: 'displayMarksAfterSubmit',
    label: 'Display marks after submission',
    description: 'Shows final scores to participants once their attempt is finalized.',
  },
  {
    key: 'displayCorrectAnswersAfterPublish',
    label: 'Display correct answers after result publication',
    description: 'Reveals question review and answer keys only when marks are also published.',
  },
];

function hydrateInitialConfig(
  quiz: AdminQuiz | null,
  poolSummary: PoolSummary | null
): QuizChannelConfig {
  const defaults = createDefaultClientQuizConfig(poolSummary);
  if (!quiz?.config) {
    if (quiz) {
      defaults.features.maxViolations = quiz.maxViolations;
      defaults.features.shuffleQuestions = quiz.shuffleQuestions;
      defaults.features.shuffleOptions = quiz.shuffleOptions;
      defaults.features.displayMarksAfterSubmit = quiz.showResultsAfterSubmit;
      defaults.retrieval.questionCount = quiz.allocateCount || quiz.questions.length || 30;
    }
    return defaults;
  }
  return {
    schedule: { ...defaults.schedule, ...quiz.config.schedule },
    retrieval: {
      ...defaults.retrieval,
      ...quiz.config.retrieval,
      difficultyCounts: {
        ...defaults.retrieval.difficultyCounts,
        ...(quiz.config.retrieval.difficultyCounts || {}),
      },
      selectedCategories: [...(quiz.config.retrieval.selectedCategories || [])],
      selectedSets: [...(quiz.config.retrieval.selectedSets || [])],
      selectedFiles: [...(quiz.config.retrieval.selectedFiles || [])],
    },
    marking: {
      ...defaults.marking,
      ...quiz.config.marking,
      uniform: { ...defaults.marking.uniform, ...(quiz.config.marking.uniform || {}) },
      byDifficulty: {
        basic: { ...defaults.marking.byDifficulty.basic, ...(quiz.config.marking.byDifficulty?.basic || {}) },
        intermediate: {
          ...defaults.marking.byDifficulty.intermediate,
          ...(quiz.config.marking.byDifficulty?.intermediate || {}),
        },
        hard: { ...defaults.marking.byDifficulty.hard, ...(quiz.config.marking.byDifficulty?.hard || {}) },
        very_hard: {
          ...defaults.marking.byDifficulty.very_hard,
          ...(quiz.config.marking.byDifficulty?.very_hard || {}),
        },
      },
    },
    features: { ...defaults.features, ...quiz.config.features },
    eligibility: {
      mode: quiz.config.eligibility?.mode === 'selected' ? 'selected' : 'all',
      allowedSpecialIds: Array.from(
        new Set(
          (quiz.config.eligibility?.allowedSpecialIds || [])
            .map((id) => String(id || '').trim().toUpperCase())
            .filter(Boolean)
        )
      ),
    },
    bankVersion: quiz.bankVersion ?? quiz.config.bankVersion ?? null,
    configLocked: Boolean(quiz.configLocked || quiz.config.configLocked),
    startedAtUtc: quiz.config.startedAtUtc ?? null,
  };
}

function ToggleRow({
  checked,
  disabled,
  label,
  description,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  description: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={`flex items-start justify-between gap-4 rounded-xl border px-4 py-3 transition-colors ${
        disabled
          ? 'border-border-hairline bg-[#070C18]/60 opacity-75 cursor-not-allowed'
          : checked
            ? 'border-cyan/40 bg-[#0B1B33] cursor-pointer'
            : 'border-border-hairline bg-[#070C18] hover:border-border-strong cursor-pointer'
      }`}
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink">{label}</p>
        <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">{description}</p>
      </div>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 shrink-0 rounded border-border-strong accent-[#22D3EE]"
      />
    </label>
  );
}

export function QuizChannelEditor({
  existingQuiz,
  poolSummary,
  onClose,
  onSaved,
}: QuizChannelEditorProps) {
  const isLocked = Boolean(existingQuiz?.configLocked || existingQuiz?.config?.configLocked);

  const [title, setTitle] = useState(existingQuiz?.title ?? '');
  const [subject, setSubject] = useState(existingQuiz?.subject ?? 'Artificial Intelligence');
  const [description, setDescription] = useState(existingQuiz?.description ?? '');
  const [durationMinutes, setDurationMinutes] = useState(existingQuiz?.durationMinutes ?? 30);
  const initialConfig = hydrateInitialConfig(existingQuiz, poolSummary);
  const [config, setConfig] = useState<QuizChannelConfig>(() => initialConfig);
  const initialRoundBatch = inferCompetitionRoundBatch(initialConfig.retrieval.selectedFiles[0]);
  const [competitionRound, setCompetitionRound] = useState<CompetitionRound | null>(
    initialRoundBatch.round
  );
  const [competitionBatch, setCompetitionBatch] = useState<CompetitionBatch | null>(
    initialRoundBatch.batch
  );

  // Emergency deadline extension form (when locked)
  const [extDate, setExtDate] = useState(config.schedule.deadlineDateIst || '');
  const [extTime, setExtTime] = useState(config.schedule.deadlineTimeIst || '');
  const [extReason, setExtReason] = useState('');
  const [extending, setExtending] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Real registered participants for eligibility assignment
  const [participants, setParticipants] = useState<StudentProfile[]>([]);
  const [participantsLoading, setParticipantsLoading] = useState(false);
  const [participantSearch, setParticipantSearch] = useState('');
  const [manualIdsInput, setManualIdsInput] = useState('');

  useEffect(() => {
    let active = true;
    setParticipantsLoading(true);
    api
      .getAdminStudents()
      .then((res) => {
        if (!active) return;
        setParticipants(res.students);
      })
      .catch(() => {
        // Non-blocking: admin can still enter Special IDs manually
      })
      .finally(() => {
        if (active) setParticipantsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const eligibleSummary = useMemo(
    () => computeEligibleSummaryFromPool(config, poolSummary),
    [config, poolSummary]
  );
  const effectiveQuestionCount = useMemo(
    () => getEffectiveQuestionCountFromConfig(config),
    [config]
  );
  const markingBounds = useMemo(() => computeClientMarkingBounds(config), [config]);

  const startPreviewUtc = istToUtcPreview(config.schedule.examDate, config.schedule.startTimeIst);
  const deadlinePreviewUtc = istToUtcPreview(
    config.schedule.deadlineDateIst,
    config.schedule.deadlineTimeIst
  );

  // Client-side validation mirroring server checks for instant feedback before launching
  const validationIssues = useMemo(() => {
    const issues: string[] = [];
    if (!title.trim()) issues.push('Enter a quiz channel name.');
    if (durationMinutes < 1) issues.push('Duration must be at least 1 minute.');
    if (startPreviewUtc && deadlinePreviewUtc) {
      if (new Date(deadlinePreviewUtc).getTime() <= new Date(startPreviewUtc).getTime()) {
        issues.push('Global deadline (IST) must be after the start time (IST).');
      }
    }
    if (deadlinePreviewUtc && new Date(deadlinePreviewUtc).getTime() <= Date.now()) {
      issues.push('Global examination deadline (IST) has already passed.');
    }
    if (config.retrieval.mode === 'selected_files' && config.retrieval.selectedFiles.length === 0) {
      issues.push('Select at least one server-side JSON question file.');
    }
    if (config.retrieval.mode === 'selected_sets' && config.retrieval.selectedSets.length === 0) {
      issues.push('Select at least one question set.');
    }
    if (config.marking.mode === 'difficulty' && config.retrieval.mode !== 'difficulty_balanced') {
      issues.push('Difficulty-based marking requires Difficulty-Balanced random selection.');
    }
    if (config.retrieval.mode === 'difficulty_balanced') {
      if (effectiveQuestionCount < 1) {
        issues.push('Request at least 1 question across Basic, Intermediate, Hard, or Very Hard.');
      }
      for (const meta of DIFFICULTY_TIER_META) {
        const req = config.retrieval.difficultyCounts[meta.key] || 0;
        const avail = eligibleSummary.byDifficulty[meta.key] || 0;
        if (req > avail) {
          issues.push(`Insufficient ${meta.label} questions (requested ${req}, available ${avail}).`);
        }
        if (config.marking.mode === 'difficulty' && req > 0 && config.marking.byDifficulty[meta.key].positive <= 0) {
          issues.push(`Positive marks for ${meta.label} questions must be greater than 0.`);
        }
      }
    } else {
      if (effectiveQuestionCount < 1) {
        issues.push('Number of questions per participant must be at least 1.');
      }
      if (poolSummary && effectiveQuestionCount > eligibleSummary.total) {
        issues.push(
          `Insufficient questions in selected pool (requested ${effectiveQuestionCount}, available ${eligibleSummary.total}).`
        );
      }
      if (config.marking.mode === 'uniform' && config.marking.uniform.positive <= 0) {
        issues.push('Positive marks for correct answers must be greater than 0.');
      }
    }
    if (
      config.eligibility.mode === 'selected' &&
      config.eligibility.allowedSpecialIds.length === 0
    ) {
      issues.push('Assign at least one participant Special ID or switch eligibility to all participants.');
    }
    return issues;
  }, [
    config,
    deadlinePreviewUtc,
    durationMinutes,
    effectiveQuestionCount,
    eligibleSummary,
    poolSummary,
    startPreviewUtc,
    title,
  ]);

  const updateSchedule = (patch: Partial<QuizChannelConfig['schedule']>) => {
    setConfig((prev) => {
      const nextSchedule = { ...prev.schedule, ...patch };
      nextSchedule.startAtUtc = istToUtcPreview(nextSchedule.examDate, nextSchedule.startTimeIst);
      nextSchedule.globalDeadlineUtc = istToUtcPreview(
        nextSchedule.deadlineDateIst,
        nextSchedule.deadlineTimeIst
      );
      return { ...prev, schedule: nextSchedule };
    });
  };

  const updateRetrievalMode = (mode: RetrievalMode) => {
    setConfig((prev) => {
      const nextMarking =
        prev.marking.mode === 'difficulty' && mode !== 'difficulty_balanced'
          ? { ...prev.marking, mode: 'uniform' as const }
          : prev.marking;
      return {
        ...prev,
        retrieval: { ...prev.retrieval, mode },
        marking: nextMarking,
      };
    });
    if (mode !== 'selected_files') {
      setCompetitionRound(null);
      setCompetitionBatch(null);
    }
  };

  /** Applies a round + batch selection: switches retrieval to the matching server-side bank file. */
  const applyCompetitionSelection = (round: CompetitionRound, batch: CompetitionBatch) => {
    const filename = competitionBankFilename(round, batch);
    setConfig((prev) => ({
      ...prev,
      retrieval: {
        ...prev.retrieval,
        mode: 'selected_files',
        selectedFiles: [filename],
        selectedSets: [],
        selectedCategories: [],
      },
    }));
    setCompetitionRound(round);
    setCompetitionBatch(batch);
  };

  /**
   * One-click AGENTIX championship paper: 30 questions per participant drawn at random as
   * 10 basic + 10 intermediate + 5 hard + 5 very hard, marked 1/2/3/4 per tier. Every participant gets the
   * same difficulty mix and the same maximum marks (65), so scores are directly comparable.
   */
  const applyChampionshipFormat = () => {
    const preferredFile =
      poolSummary?.byFile.find((f) => f.filename === 'agentix_ai_bank.json')?.filename ??
      poolSummary?.byFile.find((f) => f.count >= 1000)?.filename;
    setConfig((prev) => ({
      ...prev,
      retrieval: {
        ...prev.retrieval,
        mode: 'difficulty_balanced',
        questionCount: 30,
        difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 5 },
        selectedFiles: preferredFile ? [preferredFile] : prev.retrieval.selectedFiles,
        selectedSets: [],
        selectedCategories: [],
      },
      marking: {
        ...prev.marking,
        mode: 'difficulty',
        byDifficulty: {
          basic: { positive: 1, negative: prev.marking.byDifficulty.basic.negative },
          intermediate: { positive: 2, negative: prev.marking.byDifficulty.intermediate.negative },
          hard: { positive: 3, negative: prev.marking.byDifficulty.hard.negative },
          very_hard: { positive: 4, negative: prev.marking.byDifficulty.very_hard.negative },
        },
      },
    }));
  };

  const updateMarkingMode = (mode: 'uniform' | 'difficulty') => {
    setConfig((prev) => ({
      ...prev,
      marking: { ...prev.marking, mode },
      retrieval:
        mode === 'difficulty' && prev.retrieval.mode !== 'difficulty_balanced'
          ? { ...prev.retrieval, mode: 'difficulty_balanced' }
          : prev.retrieval,
    }));
  };

  const toggleFeature = (key: keyof QuizFeaturesConfig, value: boolean) => {
    setConfig((prev) => {
      const nextFeatures = { ...prev.features, [key]: value };
      if (key === 'displayMarksAfterSubmit' && !value) {
        nextFeatures.displayCorrectAnswersAfterPublish = false;
      }
      return { ...prev, features: nextFeatures };
    });
  };

  const toggleListItem = (
    field: 'selectedFiles' | 'selectedSets' | 'selectedCategories',
    value: string
  ) => {
    setConfig((prev) => {
      const current = prev.retrieval[field];
      const next = current.includes(value)
        ? current.filter((item) => item !== value)
        : [...current, value];
      return { ...prev, retrieval: { ...prev.retrieval, [field]: next } };
    });
  };

  const setEligibilityMode = (mode: EligibilityMode) => {
    setConfig((prev) => ({
      ...prev,
      eligibility: {
        ...prev.eligibility,
        mode,
      },
    }));
  };

  const toggleEligibleSpecialId = (rawId: string) => {
    const id = rawId.trim().toUpperCase();
    if (!id) return;
    setConfig((prev) => {
      const exists = prev.eligibility.allowedSpecialIds.includes(id);
      const nextIds = exists
        ? prev.eligibility.allowedSpecialIds.filter((x) => x !== id)
        : [...prev.eligibility.allowedSpecialIds, id];
      return {
        ...prev,
        eligibility: { ...prev.eligibility, allowedSpecialIds: nextIds },
      };
    });
  };

  const addManualSpecialIds = () => {
    const tokens = manualIdsInput
      .split(/[\s,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (tokens.length === 0) return;
    setConfig((prev) => ({
      ...prev,
      eligibility: {
        ...prev.eligibility,
        allowedSpecialIds: Array.from(
          new Set([...prev.eligibility.allowedSpecialIds, ...tokens])
        ),
      },
    }));
    setManualIdsInput('');
  };

  const assignBatchParticipants = (batchId: 'batch_1' | 'batch_2') => {
    const batchParticipants = participants.filter(
      (p) => p.active && p.batchId === batchId
    );
    const batchSpecialIds = batchParticipants.map((p) => p.specialId.toUpperCase());
    setConfig((prev) => ({
      ...prev,
      eligibility: {
        ...prev.eligibility,
        mode: 'selected',
        allowedSpecialIds: Array.from(
          new Set([...prev.eligibility.allowedSpecialIds, ...batchSpecialIds])
        ),
      },
    }));
  };

  const handleSaveDraft = async () => {
    setError(null);
    setNotice(null);
    if (!title.trim()) {
      setError('Enter a quiz channel name.');
      return;
    }
    if (
      config.eligibility.mode === 'selected' &&
      config.eligibility.allowedSpecialIds.length === 0
    ) {
      setError('Assign at least one participant Special ID or switch eligibility to all participants.');
      return;
    }
    setSaving(true);
    try {
      if (existingQuiz?.id && isLocked) {
        await api.updateQuiz(existingQuiz.id, {
          title: title.trim(),
          subject: subject.trim() || 'Artificial Intelligence',
          description: description.trim(),
          roundId: competitionRound ?? existingQuiz.roundId ?? null,
          showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
          config: {
            ...config,
            features: {
              ...config.features,
            },
            eligibility: {
              mode: config.eligibility.mode,
              allowedSpecialIds: [...config.eligibility.allowedSpecialIds],
            },
          },
        });
        setNotice('Channel settings and participant eligibility updated and recorded in the audit log.');
        await onSaved();
      } else {
        const normalizedConfig: QuizChannelConfig = {
          ...config,
          retrieval: {
            ...config.retrieval,
            questionCount: Math.max(1, effectiveQuestionCount),
          },
        };
        const payload = {
          title: title.trim(),
          subject: subject.trim() || 'Artificial Intelligence',
          description: description.trim(),
          status: existingQuiz?.status === 'closed' ? ('closed' as const) : ('draft' as const),
          durationMinutes: Math.max(1, Math.min(360, Number(durationMinutes) || 30)),
          maxViolations: config.features.maxViolations,
          shuffleQuestions: config.features.shuffleQuestions,
          shuffleOptions: config.features.shuffleOptions,
          showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
          showLeaderboard: existingQuiz?.showLeaderboard ?? true,
          roundId: competitionRound ?? existingQuiz?.roundId ?? null,
          config: normalizedConfig,
        };
        if (existingQuiz?.id) {
          await api.updateQuiz(existingQuiz.id, payload);
        } else {
          await api.createQuiz(payload);
        }
        await onSaved();
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save quiz channel.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmStart = async () => {
    setError(null);
    if (validationIssues.length > 0) {
      setError(validationIssues[0]);
      return;
    }
    setStarting(true);
    try {
      const normalizedConfig: QuizChannelConfig = {
        ...config,
        retrieval: {
          ...config.retrieval,
          questionCount: Math.max(1, effectiveQuestionCount),
        },
      };
      if (existingQuiz?.id) {
        await api.updateQuiz(existingQuiz.id, {
          title: title.trim(),
          subject: subject.trim() || 'Artificial Intelligence',
          description: description.trim(),
          durationMinutes: Math.max(1, Math.min(360, Number(durationMinutes) || 30)),
          maxViolations: config.features.maxViolations,
          shuffleQuestions: config.features.shuffleQuestions,
          shuffleOptions: config.features.shuffleOptions,
          showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
          roundId: competitionRound ?? existingQuiz.roundId ?? null,
          config: normalizedConfig,
        });
        await api.startQuizChannel(existingQuiz.id);
      } else {
        await api.createQuiz({
          title: title.trim(),
          subject: subject.trim() || 'Artificial Intelligence',
          description: description.trim(),
          status: 'active',
          durationMinutes: Math.max(1, Math.min(360, Number(durationMinutes) || 30)),
          maxViolations: config.features.maxViolations,
          shuffleQuestions: config.features.shuffleQuestions,
          shuffleOptions: config.features.shuffleOptions,
          showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
          showLeaderboard: true,
          roundId: competitionRound ?? null,
          config: normalizedConfig,
        });
      }
      setPreviewOpen(false);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start quiz channel.');
    } finally {
      setStarting(false);
    }
  };

  const handleExtendDeadline = async () => {
    if (!existingQuiz?.id) return;
    setError(null);
    setNotice(null);
    if (!extDate || !extTime) {
      setError('Choose a new IST deadline date and time.');
      return;
    }
    if (extReason.trim().length < 5) {
      setError('Provide a clear reason (at least 5 characters) for the emergency extension.');
      return;
    }
    setExtending(true);
    try {
      const res = await api.extendQuizDeadline(existingQuiz.id, {
        deadlineDateIst: extDate,
        deadlineTimeIst: extTime,
        reason: extReason.trim(),
      });
      updateSchedule({
        deadlineDateIst: extDate,
        deadlineTimeIst: extTime,
        globalDeadlineUtc: res.quiz.globalDeadlineUtc ?? istToUtcPreview(extDate, extTime),
      });
      setExtReason('');
      setNotice('Emergency deadline extension applied and recorded in the audit log.');
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not extend deadline.');
    } finally {
      setExtending(false);
    }
  };

  const enabledFeatureLabels = [
    ...SECURITY_TOGGLES,
    ...NAV_TOGGLES,
    ...DELIVERY_TOGGLES,
  ]
    .filter((f) => Boolean(config.features[f.key]))
    .map((f) => f.label);

  const categoryEntries = poolSummary
    ? Object.entries(poolSummary.byCategory).sort((a, b) => a[0].localeCompare(b[0]))
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary hover:text-cyan transition-colors mb-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Quiz Channels</span>
          </button>
          <h2 className="font-display text-2xl font-bold text-ink">
            {existingQuiz
              ? isLocked
                ? 'Quiz Channel Controls (Locked)'
                : 'Edit Quiz Channel Draft'
              : 'Create Quiz Channel'}
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Configure schedule (IST), server-side question retrieval, marking scheme, and proctoring rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSaveDraft()}
            disabled={saving}
            className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>
              {saving
                ? 'Saving...'
                : isLocked
                  ? 'Save Settings'
                  : 'Save Draft'}
            </span>
          </button>
          {!isLocked && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setPreviewOpen(true);
              }}
              className="btn-electric flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>Preview & Start Channel</span>
            </button>
          )}
        </div>
      </div>

      {isLocked && (
        <div className="rounded-xl border border-amber-400/45 bg-warning-soft/70 p-4 flex flex-wrap items-start gap-3">
          <Lock className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs sm:text-sm">
            <p className="font-semibold text-amber-200">
              Core configuration is locked because this quiz channel has started.
            </p>
            <p className="text-ink-secondary">
              Retrieval rules, marking scheme, question count, duration, and bank version{' '}
              <span className="font-mono text-cyan">{config.bankVersion || 'locked'}</span> cannot
              be edited. You can still update participant eligibility, manage result publication, or
              apply an audited emergency deadline extension below.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/45 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-500/45 bg-nominal-soft px-4 py-3 text-sm text-nominal">
          {notice}
        </div>
      )}

      {/* 1. Channel Details & IST Schedule */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex items-center gap-2.5 border-b border-border-hairline pb-3">
          <CalendarClock className="h-4 w-4 text-cyan" />
          <h3 className="font-display text-base font-bold text-ink">
            Channel Details & IST Schedule
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-ink-secondary">
              Quiz Channel Name
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. AGENTIX 2K26 — AI Quiz Championship Finals"
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted/60 focus:border-cyan"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink-secondary">Subject / Track</label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Artificial Intelligence"
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted/60 focus:border-cyan"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-ink-secondary">Description</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief overview displayed to registered participants."
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted/60 focus:border-cyan"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Examination Date (IST)
            </label>
            <input
              type="date"
              disabled={isLocked}
              value={config.schedule.examDate}
              onChange={(e) => {
                const d = e.target.value;
                updateSchedule({
                  examDate: d,
                  deadlineDateIst: config.schedule.deadlineDateIst || d,
                });
              }}
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 text-sm text-ink focus:border-cyan disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Start Time (IST, 24h)
            </label>
            <input
              type="time"
              disabled={isLocked}
              value={config.schedule.startTimeIst}
              onChange={(e) => updateSchedule({ startTimeIst: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 font-mono text-sm text-cyan focus:border-cyan disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Individual Duration (minutes)
            </label>
            <input
              type="number"
              min={1}
              max={360}
              disabled={isLocked}
              value={durationMinutes}
              onChange={(e) =>
                setDurationMinutes(Math.max(1, Math.min(360, Number(e.target.value) || 1)))
              }
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 font-mono text-sm text-cyan tabular-nums focus:border-cyan disabled:opacity-50"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Global Deadline Date (IST)
            </label>
            <input
              type="date"
              disabled={isLocked}
              value={config.schedule.deadlineDateIst}
              onChange={(e) => updateSchedule({ deadlineDateIst: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 text-sm text-ink focus:border-cyan disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Global Deadline Time (IST, 24h)
            </label>
            <input
              type="time"
              disabled={isLocked}
              value={config.schedule.deadlineTimeIst}
              onChange={(e) => updateSchedule({ deadlineTimeIst: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 font-mono text-sm text-warning focus:border-cyan disabled:opacity-50"
            />
          </div>
          <div className="flex flex-col justify-end rounded-lg border border-border-hairline bg-[#070C18] px-3.5 py-2 text-xs">
            <p className="text-ink-muted">Effective Window (IST)</p>
            <p className="mt-0.5 font-mono text-[11px] text-ink">
              {startPreviewUtc ? formatIstDateTime(startPreviewUtc) : 'Open immediately'}
            </p>
            <p className="font-mono text-[11px] text-warning">
              Closes: {deadlinePreviewUtc ? formatIstDateTime(deadlinePreviewUtc) : 'No global cutoff'}
            </p>
          </div>
        </div>

        <p className="text-xs text-ink-muted">
          Participants face whichever limit occurs first: their individual duration timer or the global examination deadline (stored internally in UTC, displayed in IST).
        </p>
      </section>

      {/* Emergency Deadline Extension (Locked channels only) */}
      {isLocked && existingQuiz && (
        <section className="rounded-2xl border border-amber-400/40 bg-[#141220] p-6 space-y-4">
          <div className="flex items-center gap-2.5 border-b border-amber-400/20 pb-3">
            <AlertTriangle className="h-4 w-4 text-amber-300" />
            <h3 className="font-display text-base font-bold text-amber-200">
              Emergency Global Deadline Extension
            </h3>
          </div>
          <p className="text-xs text-ink-secondary">
            Extends the global deadline for active attempts that were capped by the previous cutoff. Every extension requires a written reason and is permanently recorded in the Audit Log.
          </p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <input
              type="date"
              value={extDate}
              onChange={(e) => setExtDate(e.target.value)}
              aria-label="New deadline date IST"
              className="rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 text-sm text-ink focus:border-cyan"
            />
            <input
              type="time"
              value={extTime}
              onChange={(e) => setExtTime(e.target.value)}
              aria-label="New deadline time IST"
              className="rounded-lg border border-border-strong bg-[#070C18] px-3 py-2 font-mono text-sm text-warning focus:border-cyan"
            />
            <input
              type="text"
              value={extReason}
              onChange={(e) => setExtReason(e.target.value)}
              placeholder="Mandatory reason (e.g. hall power outage)"
              className="md:col-span-2 rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted/60 focus:border-cyan"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleExtendDeadline()}
              disabled={extending}
              className="rounded-lg border border-amber-400/60 bg-amber-600/90 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition-colors disabled:opacity-50"
            >
              {extending ? 'Applying Extension...' : 'Extend Global Deadline'}
            </button>
          </div>
        </section>
      )}

      {/* 2. Server-Side Question Retrieval */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline pb-3">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-4 w-4 text-cyan" />
            <h3 className="font-display text-base font-bold text-ink">
              Server-Side Question Retrieval
            </h3>
          </div>
          {poolSummary && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
              <span className="text-ink-secondary">
                Bank Total: <strong className="text-ink">{poolSummary.totalQuestions}</strong>
              </span>
              {DIFFICULTY_TIER_META.map((t) => (
                <span key={t.key} className={t.colorClass}>
                  {t.shortLabel}: {poolSummary.byDifficulty[t.key] || 0}
                </span>
              ))}
              <span className="text-ink-muted">Ref: {poolSummary.bankVersion}</span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-ink-secondary">
              Retrieval Method
            </label>
            <select
              disabled={isLocked}
              value={config.retrieval.mode}
              onChange={(e) => updateRetrievalMode(e.target.value as RetrievalMode)}
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink focus:border-cyan disabled:opacity-50"
            >
              {RETRIEVAL_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-ink-muted">
              {RETRIEVAL_MODE_OPTIONS.find((o) => o.value === config.retrieval.mode)?.description}
            </p>
          </div>

          {config.retrieval.mode !== 'difficulty_balanced' ? (
            <div>
              <label className="block text-xs font-semibold text-ink-secondary">
                Questions per Participant
              </label>
              <input
                type="number"
                min={1}
                max={5000}
                disabled={isLocked}
                value={config.retrieval.questionCount}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    retrieval: {
                      ...prev.retrieval,
                      questionCount: Math.max(1, Number(e.target.value) || 1),
                    },
                  }))
                }
                className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 font-mono text-sm text-cyan tabular-nums focus:border-cyan disabled:opacity-50"
              />
              <p className="mt-1.5 text-xs font-mono tabular-nums text-ink-muted">
                Eligible pool:{' '}
                <span
                  className={
                    eligibleSummary.total >= config.retrieval.questionCount
                      ? 'text-nominal'
                      : 'text-critical'
                  }
                >
                  {eligibleSummary.total} available
                </span>
              </p>
            </div>
          ) : (
            <div className="flex flex-col justify-center rounded-xl border border-cyan/35 bg-[#071225] px-4 py-2.5 text-xs">
              <p className="text-ink-muted">Total Questions per Participant</p>
              <p className="mt-0.5 font-mono text-xl font-bold text-cyan tabular-nums">
                {effectiveQuestionCount}
              </p>
            </div>
          )}
        </div>

        {/* Competition Round & Batch — selects the server-side question bank file */}
        {!isLocked && (
          <section className="rounded-xl border border-cyan/30 bg-cyan/5 px-4 py-3 space-y-3">
            <div className="flex items-center gap-2">
              <Sliders className="h-3 w-3 text-cyan" />
              <span className="text-xs font-semibold text-cyan uppercase tracking-wider">
                Competition Round &amp; Batch
              </span>
            </div>
            <p className="text-xs text-ink-secondary">
              Choose which competition round and batch to draw questions from. This selects the matching
              server-side question bank file ({'round_<round>_batch_<batch>.json'}) and switches retrieval
              to &ldquo;Selected JSON files&rdquo;.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-ink-secondary">Competition Round</label>
                <select
                  value={competitionRound ?? ''}
                  onChange={(e) => {
                    const next = e.target.value as CompetitionRound;
                    setCompetitionRound(next);
                    if (competitionBatch) applyCompetitionSelection(next, competitionBatch);
                  }}
                  disabled={isLocked}
                  className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink focus:border-cyan disabled:opacity-50"
                >
                  <option value="">— Select round —</option>
                  {Object.entries(COMPETITION_ROUND_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-ink-secondary">Competition Batch</label>
                <select
                  value={competitionBatch ?? ''}
                  onChange={(e) => {
                    const next = e.target.value as CompetitionBatch;
                    setCompetitionBatch(next);
                    if (competitionRound) applyCompetitionSelection(competitionRound, next);
                  }}
                  disabled={isLocked}
                  className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 text-sm text-ink focus:border-cyan disabled:opacity-50"
                >
                  <option value="">— Select batch —</option>
                  {Object.entries(COMPETITION_BATCH_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col justify-end">
                {competitionRound && competitionBatch ? (
                  <>
                    <p className="text-[11px] font-mono text-ink-secondary">Bank file</p>
                    <p className="font-mono text-xs text-ink truncate">
                      {competitionBankFilename(competitionRound, competitionBatch)}
                    </p>
                    {poolSummary && (
                      <p className="mt-0.5 text-[11px] text-ink-muted tabular-nums">
                        {(
                          poolSummary.byFile.find(
                            (f) => f.filename === competitionBankFilename(competitionRound, competitionBatch)
                          )?.count ?? 0
                        )} questions available
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-ink-muted">
                    Select a round and batch to choose the bank file.
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {!isLocked && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan/30 bg-cyan/5 px-4 py-3">
            <p className="text-xs text-ink-secondary">
              <span className="font-semibold text-cyan">Championship paper:</span> 30 random questions per participant
              (10 basic, 10 intermediate, 5 hard, 5 very hard), marked 1 / 2 / 3 / 4 per tier.
            </p>
            <button
              type="button"
              onClick={applyChampionshipFormat}
              data-testid="apply-championship-format"
              className="rounded-lg border border-cyan/50 bg-cyan/15 px-3.5 py-2 text-xs font-semibold text-cyan hover:bg-cyan/25 transition-colors whitespace-nowrap"
            >
              Apply 30-question format
            </button>
          </div>
        )}

        {/* Difficulty counts input for difficulty_balanced */}
        {config.retrieval.mode === 'difficulty_balanced' && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {DIFFICULTY_TIER_META.map((tier) => {
              const req = config.retrieval.difficultyCounts[tier.key] || 0;
              const avail = eligibleSummary.byDifficulty[tier.key] || 0;
              const short = req > avail;
              return (
                <div
                  key={tier.key}
                  className={`rounded-xl border p-3 ${
                    short
                      ? 'border-red-500/50 bg-critical-soft/40'
                      : 'border-border-hairline bg-[#070C18]'
                  }`}
                >
                  <label className={`block text-xs font-semibold ${tier.colorClass}`}>
                    {tier.label}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    disabled={isLocked}
                    value={req}
                    onChange={(e) => {
                      const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                      setConfig((prev) => ({
                        ...prev,
                        retrieval: {
                          ...prev.retrieval,
                          difficultyCounts: {
                            ...prev.retrieval.difficultyCounts,
                            [tier.key as DifficultyTier]: val,
                          },
                        },
                      }));
                    }}
                    className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#0B1120] px-3 py-1.5 font-mono text-sm text-ink tabular-nums focus:border-cyan disabled:opacity-50"
                  />
                  <p className={`mt-1 text-[11px] font-mono tabular-nums ${short ? 'text-critical' : 'text-ink-muted'}`}>
                    {avail} available
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {/* File selector */}
        {(config.retrieval.mode === 'selected_files' || config.retrieval.mode === 'difficulty_balanced') &&
          poolSummary && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-ink-secondary">
                {config.retrieval.mode === 'difficulty_balanced'
                  ? 'Filter JSON Files (optional — leave all unchecked to use entire bank)'
                  : 'Select Server-Side JSON Question Files'}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {poolSummary.byFile.map((file) => {
                  const selected = config.retrieval.selectedFiles.includes(file.filename);
                  return (
                    <label
                      key={file.filename}
                      className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs ${
                        isLocked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                      } ${
                        selected
                          ? 'border-cyan/50 bg-[#0B1B33]'
                          : 'border-border-hairline bg-[#070C18]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={isLocked}
                        checked={selected}
                        onChange={() => toggleListItem('selectedFiles', file.filename)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[#22D3EE]"
                      />
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-ink truncate">{file.filename}</p>
                        <p className="text-ink-muted tabular-nums">
                          {file.count} Qs · {file.subject}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

        {/* Set selector */}
        {config.retrieval.mode === 'selected_sets' && poolSummary && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink-secondary">Select Question Paper Sets</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {poolSummary.bySet.map((setItem) => {
                const selected = config.retrieval.selectedSets.includes(setItem.setId);
                return (
                  <label
                    key={setItem.setId}
                    className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-xs ${
                      isLocked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      selected
                        ? 'border-cyan/50 bg-[#0B1B33]'
                        : 'border-border-hairline bg-[#070C18]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={isLocked}
                      checked={selected}
                      onChange={() => toggleListItem('selectedSets', setItem.setId)}
                      className="mt-0.5 h-3.5 w-3.5 accent-[#22D3EE]"
                    />
                    <div className="min-w-0">
                      <p className="font-semibold text-ink truncate">{setItem.title}</p>
                      <p className="font-mono text-ink-muted tabular-nums">
                        {setItem.setId} · {setItem.count} Qs
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Category selector */}
        {config.retrieval.mode === 'category_balanced' && categoryEntries.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-ink-secondary">
              Categories (leave all unchecked to balance across every category)
            </p>
            <div className="flex flex-wrap gap-2">
              {categoryEntries.map(([cat, count]) => {
                const selected = config.retrieval.selectedCategories.includes(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    disabled={isLocked}
                    onClick={() => toggleListItem('selectedCategories', cat)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                      selected
                        ? 'border-cyan bg-cyan-soft text-cyan'
                        : 'border-border-strong bg-[#070C18] text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {cat} ({count})
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 3. Marking Scheme */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline pb-3">
          <h3 className="font-display text-base font-bold text-ink">Marking Scheme</h3>
          <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
            <span className="text-ink-secondary">
              Min Possible: <strong className="text-warning">{formatMark(markingBounds.minMarks)}</strong>
            </span>
            <span className="text-ink-secondary">
              Max Possible: <strong className="text-nominal">{formatMark(markingBounds.maxMarks)}</strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-ink-secondary">Marking Mode</label>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'uniform', label: 'Uniform Marking' },
                  { id: 'difficulty', label: 'Difficulty-Based' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isLocked}
                  onClick={() => updateMarkingMode(opt.id)}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    config.marking.mode === opt.id
                      ? 'border-cyan bg-cyan-soft text-cyan'
                      : 'border-border-strong bg-[#070C18] text-ink-secondary hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-ink-secondary">
              Unanswered Marks
            </label>
            <input
              type="number"
              step="0.25"
              disabled={isLocked}
              value={config.marking.unansweredMarks}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  marking: {
                    ...prev.marking,
                    unansweredMarks: Number(e.target.value) || 0,
                  },
                }))
              }
              className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 font-mono text-sm text-ink tabular-nums focus:border-cyan disabled:opacity-50"
            />
          </div>

          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                disabled={isLocked}
                checked={config.marking.negativeMarkingEnabled}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    marking: {
                      ...prev.marking,
                      negativeMarkingEnabled: e.target.checked,
                    },
                  }))
                }
                className="h-4 w-4 accent-[#22D3EE]"
              />
              <span>Enable negative marking</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                disabled={isLocked}
                checked={config.marking.allowNegativeFinalScore}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    marking: {
                      ...prev.marking,
                      allowNegativeFinalScore: e.target.checked,
                    },
                  }))
                }
                className="h-4 w-4 accent-[#22D3EE]"
              />
              <span>Allow negative final score</span>
            </label>
          </div>
        </div>

        {config.marking.mode === 'uniform' ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 max-w-md">
            <div>
              <label className="block text-xs font-semibold text-nominal">
                Positive Marks (Correct)
              </label>
              <input
                type="number"
                min="0"
                step="0.25"
                disabled={isLocked}
                value={config.marking.uniform.positive}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    marking: {
                      ...prev.marking,
                      uniform: {
                        ...prev.marking.uniform,
                        positive: Math.max(0, Number(e.target.value) || 0),
                      },
                    },
                  }))
                }
                className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 font-mono text-sm text-nominal tabular-nums focus:border-cyan disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-critical">
                Negative Marks Deduction (Wrong)
              </label>
              <input
                type="number"
                min="0"
                step="0.25"
                disabled={isLocked || !config.marking.negativeMarkingEnabled}
                value={config.marking.uniform.negative}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    marking: {
                      ...prev.marking,
                      uniform: {
                        ...prev.marking.uniform,
                        negative: Math.max(0, Number(e.target.value) || 0),
                      },
                    },
                  }))
                }
                className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2 font-mono text-sm text-critical tabular-nums focus:border-cyan disabled:opacity-40"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-cyan">
              Difficulty-based marking automatically enforces Difficulty-Balanced selection so every participant receives identical tier counts and equal maximum marks.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {DIFFICULTY_TIER_META.map((tier) => (
                <div
                  key={tier.key}
                  className="rounded-xl border border-border-hairline bg-[#070C18] p-3.5 space-y-2.5"
                >
                  <p className={`text-xs font-bold ${tier.colorClass}`}>{tier.label}</p>
                  <div>
                    <label className="block text-[11px] text-ink-muted">+ Correct</label>
                    <input
                      type="number"
                      min="0"
                      step="0.25"
                      disabled={isLocked}
                      value={config.marking.byDifficulty[tier.key].positive}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          marking: {
                            ...prev.marking,
                            byDifficulty: {
                              ...prev.marking.byDifficulty,
                              [tier.key]: {
                                ...prev.marking.byDifficulty[tier.key],
                                positive: Math.max(0, Number(e.target.value) || 0),
                              },
                            },
                          },
                        }))
                      }
                      className="mt-1 w-full rounded border border-border-strong bg-[#0B1120] px-2.5 py-1.5 font-mono text-xs text-nominal tabular-nums disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-ink-muted">− Wrong</label>
                    <input
                      type="number"
                      min="0"
                      step="0.25"
                      disabled={isLocked || !config.marking.negativeMarkingEnabled}
                      value={config.marking.byDifficulty[tier.key].negative}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          marking: {
                            ...prev.marking,
                            byDifficulty: {
                              ...prev.marking.byDifficulty,
                              [tier.key]: {
                                ...prev.marking.byDifficulty[tier.key],
                                negative: Math.max(0, Number(e.target.value) || 0),
                              },
                            },
                          },
                        }))
                      }
                      className="mt-1 w-full rounded border border-border-strong bg-[#0B1120] px-2.5 py-1.5 font-mono text-xs text-critical tabular-nums disabled:opacity-40"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 4. Participant Eligibility & Assignment */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline pb-3">
          <div className="flex items-center gap-2.5">
            <Users className="h-4 w-4 text-cyan" />
            <h3 className="font-display text-base font-bold text-ink">
              Participant Eligibility & Assignment
            </h3>
          </div>
          <span className="font-mono text-xs text-cyan">
            {config.eligibility.mode === 'all'
              ? 'All registered participants'
              : `${config.eligibility.allowedSpecialIds.length} assigned Special ID${
                  config.eligibility.allowedSpecialIds.length === 1 ? '' : 's'
                }`}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setEligibilityMode('all')}
            className={`rounded-xl border p-4 text-left transition-colors ${
              config.eligibility.mode === 'all'
                ? 'border-cyan/60 bg-[#0B1B33]'
                : 'border-border-hairline bg-[#070C18] hover:border-border-strong'
            }`}
          >
            <p className="text-sm font-semibold text-ink">All registered participants</p>
            <p className="mt-1 text-xs text-ink-muted">
              Every active participant in the database can view and take this published quiz channel.
            </p>
          </button>
          <button
            type="button"
            onClick={() => setEligibilityMode('selected')}
            className={`rounded-xl border p-4 text-left transition-colors ${
              config.eligibility.mode === 'selected'
                ? 'border-cyan/60 bg-[#0B1B33]'
                : 'border-border-hairline bg-[#070C18] hover:border-border-strong'
            }`}
          >
            <p className="text-sm font-semibold text-ink">Selected participants (Special IDs)</p>
            <p className="mt-1 text-xs text-ink-muted">
              Restrict visibility and start access exclusively to the assigned Special IDs below.
            </p>
          </button>
        </div>

        {config.eligibility.mode === 'selected' && (
          <div className="space-y-4 rounded-xl border border-border-hairline bg-[#070C18] p-4">
            <div className="space-y-2">
              <div className="rounded-lg border border-border-hairline bg-[#0B1120] p-3 mb-3">
                <p className="text-xs font-semibold text-ink-secondary mb-2">Batch-based Assignment</p>
                <p className="text-xs text-ink-muted mb-3">Quickly assign all registered participants from a competition batch to this quiz channel.</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => assignBatchParticipants('batch_1')}
                    disabled={participantsLoading}
                    className="flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors border-border-strong bg-[#070C18] text-ink-secondary hover:border-cyan/60"
                  >
                    Assign Batch 1
                  </button>
                  <button
                    type="button"
                    onClick={() => assignBatchParticipants('batch_2')}
                    disabled={participantsLoading}
                    className="flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors border-border-strong bg-[#070C18] text-ink-secondary hover:border-cyan/60"
                  >
                    Assign Batch 2
                  </button>
                </div>
                <p className="mt-2 text-[10px] text-ink-muted">
                  Selecting a batch assigns all active participants from that batch as eligible for this quiz channel.
                </p>
              </div>
              <label
                htmlFor="manual-special-ids"
                className="block text-xs font-semibold text-ink-secondary"
              >
                Add Special IDs manually (comma, space, or newline separated)
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="manual-special-ids"
                  type="text"
                  value={manualIdsInput}
                  onChange={(e) => setManualIdsInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addManualSpecialIds();
                    }
                  }}
                  placeholder="e.g. AGX-001, AGX-002"
                  className="flex-1 rounded-lg border border-border-strong bg-[#0B1120] px-3.5 py-2 font-mono text-xs text-ink placeholder:text-ink-muted/60 focus:border-cyan"
                />
                <button
                  type="button"
                  onClick={addManualSpecialIds}
                  className="rounded-lg border border-cyan/50 bg-cyan-soft px-4 py-2 text-xs font-semibold text-cyan hover:bg-cyan/20 transition-colors whitespace-nowrap shrink-0"
                >
                  Add IDs
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink-secondary">
                  Assigned Special IDs ({config.eligibility.allowedSpecialIds.length})
                </p>
                {config.eligibility.allowedSpecialIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        eligibility: { ...prev.eligibility, allowedSpecialIds: [] },
                      }))
                    }
                    className="text-[11px] font-semibold text-critical hover:underline"
                  >
                    Clear all
                  </button>
                )}
              </div>

              {config.eligibility.allowedSpecialIds.length === 0 ? (
                <p className="text-xs text-warning">
                  No Special IDs assigned yet. Add IDs above or pick from registered participants below.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {config.eligibility.allowedSpecialIds.map((id) => {
                    const match = participants.find((p) => p.specialId.toUpperCase() === id);
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan/40 bg-[#0B1B33] px-2.5 py-1 text-xs text-ink"
                      >
                        <span className="font-mono font-semibold text-cyan">{id}</span>
                        {match && <span className="text-ink-muted">{match.name}</span>}
                        <button
                          type="button"
                          onClick={() => toggleEligibleSpecialId(id)}
                          aria-label={`Remove ${id}`}
                          className="text-ink-muted hover:text-critical transition-colors"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-border-hairline pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink-secondary">
                  Select from Registered Participants ({participants.length})
                </p>
                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-muted" />
                  <input
                    type="text"
                    value={participantSearch}
                    onChange={(e) => setParticipantSearch(e.target.value)}
                    placeholder="Search ID, name, or branch..."
                    className="w-full rounded-lg border border-border-strong bg-[#0B1120] py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-ink-muted/60 focus:border-cyan"
                  />
                </div>
              </div>

              {participantsLoading ? (
                <p className="text-xs text-ink-muted">Loading registered participants...</p>
              ) : participants.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  No participants registered yet. Add participants in the Participants tab or enter Special IDs manually above.
                </p>
              ) : (
                <div className="max-h-56 overflow-y-auto grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 pr-1">
                  {participants
                    .filter((p) => {
                      const q = participantSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        p.specialId.toLowerCase().includes(q) ||
                        p.name.toLowerCase().includes(q) ||
                        (p.branch || '').toLowerCase().includes(q)
                      );
                    })
                    .map((p) => {
                      const upper = p.specialId.toUpperCase();
                      const checked = config.eligibility.allowedSpecialIds.includes(upper);
                      return (
                        <label
                          key={p.id}
                          className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'border-cyan/50 bg-[#0B1B33]'
                              : 'border-border-hairline bg-[#0B1120] hover:border-border-strong'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleEligibleSpecialId(upper)}
                            className="mt-0.5 h-3.5 w-3.5 accent-[#22D3EE]"
                          />
                          <div className="min-w-0">
                            <p className="font-mono font-semibold text-cyan truncate">
                              {p.specialId}
                              {!p.active && (
                                <span className="ml-1.5 font-sans text-[10px] text-critical">
                                  (disabled)
                                </span>
                              )}
                            </p>
                            <p className="text-ink truncate">{p.name}</p>
                            {(p.branch || p.year) && (
                              <p className="text-[11px] text-ink-muted truncate">
                                {[p.branch, p.year].filter(Boolean).join(' · ')}
                              </p>
                            )}
                          </div>
                        </label>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 5. Configurable Examination Features (18 controls) */}
      <section className="rounded-2xl card-dark p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-hairline pb-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 text-cyan" />
            <h3 className="font-display text-base font-bold text-ink">
              Examination Features & Security Controls
            </h3>
          </div>
          <span className="text-xs text-ink-muted">
            Always enforced: Authentication, Answer autosave, Global deadline, Duplicate attempt prevention
          </span>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-xs font-bold tracking-wider text-cyan uppercase">
              Security & Proctoring
            </h4>
            <div className="flex items-center gap-2">
              <label
                htmlFor="max-violations-input"
                className="text-xs font-semibold text-ink-secondary"
              >
                Max permitted violations (0 = instant)
              </label>
              <input
                id="max-violations-input"
                type="number"
                min={0}
                max={10}
                disabled={isLocked}
                value={config.features.maxViolations}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    features: {
                      ...prev.features,
                      maxViolations: Math.min(10, Math.max(0, Math.floor(Number(e.target.value) || 0))),
                    },
                  }))
                }
                className="w-16 rounded-lg border border-border-strong bg-[#070C18] px-2.5 py-1 font-mono text-xs text-warning text-center tabular-nums disabled:opacity-50"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {SECURITY_TOGGLES.map((item) => (
              <ToggleRow
                key={item.key}
                checked={Boolean(config.features[item.key])}
                disabled={isLocked}
                label={item.label}
                description={item.description}
                onChange={(val) => toggleFeature(item.key, val)}
              />
            ))}
          </div>
        </div>

        <div className="space-y-3 border-t border-border-hairline pt-5">
          <h4 className="text-xs font-bold tracking-wider text-cyan uppercase">
            Randomization & Question Navigation
          </h4>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {NAV_TOGGLES.map((item) => (
              <ToggleRow
                key={item.key}
                checked={Boolean(config.features[item.key])}
                disabled={isLocked}
                label={item.label}
                description={item.description}
                onChange={(val) => toggleFeature(item.key, val)}
              />
            ))}
          </div>
        </div>

        <div className="space-y-3 border-t border-border-hairline pt-5">
          <h4 className="text-xs font-bold tracking-wider text-cyan uppercase">
            Submission, Recovery & Result Visibility
          </h4>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {DELIVERY_TOGGLES.map((item) => {
              const isPublicationToggle =
                item.key === 'displayMarksAfterSubmit' ||
                item.key === 'displayCorrectAnswersAfterPublish';
              const disabled =
                (isLocked && !isPublicationToggle) ||
                (item.key === 'displayCorrectAnswersAfterPublish' &&
                  !config.features.displayMarksAfterSubmit);
              return (
                <ToggleRow
                  key={item.key}
                  checked={Boolean(config.features[item.key])}
                  disabled={disabled}
                  label={item.label}
                  description={item.description}
                  onChange={(val) => toggleFeature(item.key, val)}
                />
              );
            })}
          </div>
        </div>
      </section>

      {/* Preview & Start Confirmation Modal */}
      {previewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="channel-preview-title"
        >
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-border-strong bg-surface shadow-2xl shadow-black/80 max-h-[90vh] flex flex-col">
            <div className="accent-rule" />
            <div className="p-6 overflow-y-auto space-y-5">
              <div>
                <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-cyan">
                  PRE-LAUNCH CONFIGURATION SUMMARY
                </p>
                <h3 id="channel-preview-title" className="mt-1 font-display text-2xl font-bold text-ink">
                  {title || 'Untitled Quiz Channel'}
                </h3>
                <p className="mt-1 text-xs text-ink-secondary">
                  Review every rule carefully. Starting this quiz channel locks the core configuration, retrieval rules, marking scheme, and question bank version.
                </p>
              </div>

              {validationIssues.length > 0 ? (
                <div className="rounded-xl border border-red-500/50 bg-critical-soft p-4 space-y-1.5">
                  <p className="text-xs font-bold text-critical">
                    Resolve these issues before starting:
                  </p>
                  <ul className="list-disc pl-5 text-xs text-red-200 space-y-1">
                    {validationIssues.map((msg) => (
                      <li key={msg}>{msg}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-nominal-soft px-4 py-2.5 text-xs font-semibold text-nominal">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Configuration validated and ready to launch.</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-xl border border-border-hairline bg-[#070C18] p-4 text-xs">
                <div>
                  <p className="text-ink-muted">Start Time (IST)</p>
                  <p className="mt-0.5 font-mono text-ink">{formatIstDateTime(startPreviewUtc)}</p>
                </div>
                <div>
                  <p className="text-ink-muted">Global Deadline (IST)</p>
                  <p className="mt-0.5 font-mono text-warning">{formatIstDateTime(deadlinePreviewUtc)}</p>
                </div>
                <div>
                  <p className="text-ink-muted">Duration per Participant</p>
                  <p className="mt-0.5 font-mono text-cyan">{durationMinutes} minutes</p>
                </div>
                <div>
                  <p className="text-ink-muted">Questions per Participant</p>
                  <p className="mt-0.5 font-mono text-ink">
                    {effectiveQuestionCount} (from {eligibleSummary.total} eligible)
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Retrieval Method</p>
                  <p className="mt-0.5 font-semibold text-ink">
                    {formatRetrievalModeLabel(config.retrieval.mode)}
                  </p>
                </div>
                <div>
                  <p className="text-ink-muted">Violation Threshold</p>
                  <p className="mt-0.5 font-mono text-warning">
                    {config.features.maxViolations === 0
                      ? 'Instant submit on 1st violation'
                      : `${config.features.maxViolations} violations`}
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <p className="text-ink-muted">Participant Eligibility</p>
                  <p className="mt-0.5 font-semibold text-cyan">
                    {config.eligibility.mode === 'all'
                      ? 'All registered participants'
                      : `${config.eligibility.allowedSpecialIds.length} assigned Special ID${
                          config.eligibility.allowedSpecialIds.length === 1 ? '' : 's'
                        }: ${config.eligibility.allowedSpecialIds.slice(0, 8).join(', ')}${
                          config.eligibility.allowedSpecialIds.length > 8
                            ? ` +${config.eligibility.allowedSpecialIds.length - 8} more`
                            : ''
                        }`}
                  </p>
                </div>
                {config.retrieval.mode === 'difficulty_balanced' && (
                  <div className="sm:col-span-2">
                    <p className="text-ink-muted">Difficulty Distribution</p>
                    <p className="mt-0.5 font-mono text-ink">
                      Basic: {config.retrieval.difficultyCounts.basic} · Intermediate:{' '}
                      {config.retrieval.difficultyCounts.intermediate} · Hard:{' '}
                      {config.retrieval.difficultyCounts.hard} · Very Hard:{' '}
                      {config.retrieval.difficultyCounts.very_hard}
                    </p>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <p className="text-ink-muted">Marking Scheme & Score Bounds</p>
                  <p className="mt-0.5 font-mono text-ink">
                    {config.marking.mode === 'difficulty' ? 'Difficulty-Based' : 'Uniform'} ·{' '}
                    {config.marking.negativeMarkingEnabled ? 'Negative marking ON' : 'No negative marking'} ·{' '}
                    Unanswered: {formatMark(config.marking.unansweredMarks)} ·{' '}
                    Max: <span className="text-nominal">{formatMark(markingBounds.maxMarks)}</span> ·{' '}
                    Min: <span className="text-warning">{formatMark(markingBounds.minMarks)}</span>
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <p className="text-ink-muted">Enabled Features ({enabledFeatureLabels.length})</p>
                  <p className="mt-1 text-ink-secondary leading-relaxed">
                    {enabledFeatureLabels.length > 0 ? enabledFeatureLabels.join(' · ') : 'None'}
                  </p>
                </div>
              </div>

              {error && (
                <div className="rounded-lg border border-red-500/45 bg-critical-soft px-3.5 py-2.5 text-xs text-critical">
                  {error}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2.5 border-t border-border-hairline pt-4">
                <button
                  type="button"
                  onClick={() => setPreviewOpen(false)}
                  disabled={starting}
                  className="rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-muted transition-colors"
                >
                  Back to Editor
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmStart()}
                  disabled={starting || validationIssues.length > 0}
                  className="btn-electric flex items-center gap-1.5 rounded-lg px-5 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{starting ? 'Starting & Locking...' : 'Confirm & Start Quiz Channel'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
