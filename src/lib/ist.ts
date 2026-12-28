import type {
  DifficultyTier,
  MarkingBounds,
  PoolSummary,
  QuizChannelConfig,
  RetrievalMode,
} from '../types';

export const DIFFICULTY_TIER_META: Array<{
  key: DifficultyTier;
  label: string;
  shortLabel: string;
  colorClass: string;
}> = [
  { key: 'basic', label: 'Basic', shortLabel: 'Basic', colorClass: 'text-emerald-400' },
  {
    key: 'intermediate',
    label: 'Intermediate',
    shortLabel: 'Interm.',
    colorClass: 'text-cyan',
  },
  { key: 'hard', label: 'Hard', shortLabel: 'Hard', colorClass: 'text-amber-300' },
  { key: 'very_hard', label: 'Very Hard', shortLabel: 'V. Hard', colorClass: 'text-rose-400' },
];

export const RETRIEVAL_MODE_OPTIONS: Array<{
  value: RetrievalMode;
  label: string;
  description: string;
}> = [
  {
    value: 'entire_bank',
    label: 'Random from entire question bank',
    description: 'Randomly draws unique questions across all server-side JSON files.',
  },
  {
    value: 'difficulty_balanced',
    label: 'Difficulty-balanced random selection',
    description:
      'Draws exact counts of Basic, Intermediate, Hard, and Very Hard questions for every participant.',
  },
  {
    value: 'category_balanced',
    label: 'Category-balanced random selection',
    description: 'Distributes questions evenly across selected categories or topics.',
  },
  {
    value: 'selected_sets',
    label: 'Selected question sets',
    description: 'Randomly draws from specific named question paper sets.',
  },
  {
    value: 'selected_files',
    label: 'Selected JSON files',
    description: 'Randomly draws from chosen server-side JSON question files.',
  },
];

const IST_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function roundMark(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function formatMark(value: number): string {
  const rounded = roundMark(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Formats a UTC ISO timestamp explicitly in Indian Standard Time (Asia/Kolkata, UTC+05:30).
 */
export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not scheduled';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Not scheduled';
  return `${date.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} IST`;
}

/**
 * Converts IST date + HH:mm to an ISO UTC string (preview only; server validates authoritatively).
 */
export function istToUtcPreview(dateStr: string, timeStr: string): string | null {
  const d = (dateStr || '').trim();
  const t = (timeStr || '').trim();
  if (!IST_DATE_RE.test(d) || !IST_TIME_RE.test(t)) return null;
  const parsed = new Date(`${d}T${t}:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function getTodayIstDate(): string {
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${nowIst.getUTCFullYear()}-${pad(nowIst.getUTCMonth() + 1)}-${pad(nowIst.getUTCDate())}`;
}

export function getFutureIstParts(offsetMinutes: number): { date: string; time: string } {
  const targetIst = new Date(Date.now() + offsetMinutes * 60_000 + 5.5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${targetIst.getUTCFullYear()}-${pad(targetIst.getUTCMonth() + 1)}-${pad(targetIst.getUTCDate())}`,
    time: `${pad(targetIst.getUTCHours())}:${pad(targetIst.getUTCMinutes())}`,
  };
}

export function createDefaultClientQuizConfig(poolSummary?: PoolSummary | null): QuizChannelConfig {
  const startParts = getFutureIstParts(0);
  const deadlineParts = getFutureIstParts(120);
  const totalAvailable = poolSummary?.totalQuestions ?? 0;
  const defaultCount = totalAvailable > 0 ? Math.min(30, totalAvailable) : 30;
  return {
    schedule: {
      examDate: startParts.date,
      startTimeIst: startParts.time,
      deadlineDateIst: deadlineParts.date,
      deadlineTimeIst: deadlineParts.time,
      startAtUtc: istToUtcPreview(startParts.date, startParts.time),
      globalDeadlineUtc: istToUtcPreview(deadlineParts.date, deadlineParts.time),
    },
    retrieval: {
      mode: 'entire_bank',
      questionCount: defaultCount,
      difficultyCounts: {
        basic: 0,
        intermediate: 0,
        hard: 0,
        very_hard: 0,
      },
      selectedCategories: [],
      selectedSets: [],
      selectedFiles: [],
    },
    marking: {
      mode: 'uniform',
      uniform: { positive: 1, negative: 0 },
      unansweredMarks: 0,
      negativeMarkingEnabled: false,
      allowNegativeFinalScore: false,
      byDifficulty: {
        basic: { positive: 1, negative: 0 },
        intermediate: { positive: 2, negative: 0.5 },
        hard: { positive: 3, negative: 1 },
        very_hard: { positive: 4, negative: 1 },
      },
    },
    features: {
      mandatoryFullscreen: true,
      tabSwitchDetection: true,
      fullscreenExitDetection: true,
      focusLossDetection: true,
      autoSubmitOnViolations: true,
      maxViolations: 2,
      copyPasteRestrictions: true,
      rightClickRestrictions: true,
      shuffleQuestions: true,
      shuffleOptions: true,
      previousQuestionNav: true,
      directQuestionNav: true,
      markForReview: true,
      clearResponse: true,
      manualSubmit: true,
      recoveryAfterDisconnect: true,
      displayMarksAfterSubmit: false,
      displayCorrectAnswersAfterPublish: false,
    },
    eligibility: {
      mode: 'all',
      allowedSpecialIds: [],
    },
    bankVersion: poolSummary?.bankVersion ?? null,
    configLocked: false,
    startedAtUtc: null,
  };
}

export function computeClientMarkingBounds(config: QuizChannelConfig): MarkingBounds {
  const { marking, retrieval } = config;
  const wrongFactor = marking.negativeMarkingEnabled ? -1 : 0;
  const unanswered = marking.unansweredMarks;

  if (marking.mode === 'difficulty') {
    let maxMarks = 0;
    let rawMin = 0;
    for (const { key } of DIFFICULTY_TIER_META) {
      const count = retrieval.difficultyCounts[key] || 0;
      const rule = marking.byDifficulty[key];
      maxMarks += count * rule.positive;
      const worstPerQ = Math.min(wrongFactor * rule.negative, unanswered);
      rawMin += count * worstPerQ;
    }
    return {
      maxMarks: roundMark(maxMarks),
      minMarks: roundMark(marking.allowNegativeFinalScore ? rawMin : Math.max(0, rawMin)),
    };
  }

  const count = Math.max(0, retrieval.questionCount);
  const maxMarks = count * marking.uniform.positive;
  const worstPerQ = Math.min(wrongFactor * marking.uniform.negative, unanswered);
  const rawMin = count * worstPerQ;
  return {
    maxMarks: roundMark(maxMarks),
    minMarks: roundMark(marking.allowNegativeFinalScore ? rawMin : Math.max(0, rawMin)),
  };
}

/**
 * Estimates eligible question counts for the current retrieval filter using poolSummary.
 */
export function computeEligibleSummaryFromPool(
  config: QuizChannelConfig,
  poolSummary: PoolSummary | null
): { total: number; byDifficulty: Record<DifficultyTier, number> } {
  const empty = {
    total: 0,
    byDifficulty: { basic: 0, intermediate: 0, hard: 0, very_hard: 0 },
  };
  if (!poolSummary) return empty;
  const { retrieval } = config;

  if (retrieval.mode === 'entire_bank') {
    return {
      total: poolSummary.totalQuestions,
      byDifficulty: { ...poolSummary.byDifficulty },
    };
  }

  if (retrieval.mode === 'selected_files') {
    const allowed = new Set(retrieval.selectedFiles);
    const byDifficulty: Record<DifficultyTier, number> = {
      basic: 0,
      intermediate: 0,
      hard: 0,
      very_hard: 0,
    };
    let total = 0;
    for (const f of poolSummary.byFile) {
      if (allowed.has(f.filename)) {
        total += f.count;
        for (const { key } of DIFFICULTY_TIER_META) {
          byDifficulty[key] += f.byDifficulty[key] || 0;
        }
      }
    }
    return { total, byDifficulty };
  }

  if (retrieval.mode === 'selected_sets') {
    const allowed = new Set(retrieval.selectedSets);
    const filesMatched = new Set<string>();
    for (const s of poolSummary.bySet) {
      if (allowed.has(s.setId)) {
        for (const fname of s.files) filesMatched.add(fname);
      }
    }
    let total = 0;
    const byDifficulty: Record<DifficultyTier, number> = {
      basic: 0,
      intermediate: 0,
      hard: 0,
      very_hard: 0,
    };
    for (const f of poolSummary.byFile) {
      if (allowed.has(f.setId) || filesMatched.has(f.filename)) {
        total += f.count;
        for (const { key } of DIFFICULTY_TIER_META) {
          byDifficulty[key] += f.byDifficulty[key] || 0;
        }
      }
    }
    return { total, byDifficulty };
  }

  if (retrieval.mode === 'category_balanced') {
    const allowed = retrieval.selectedCategories;
    if (allowed.length === 0) {
      return {
        total: poolSummary.totalQuestions,
        byDifficulty: { ...poolSummary.byDifficulty },
      };
    }
    const lowerSet = new Set(allowed.map((c) => c.toLowerCase()));
    let total = 0;
    for (const [cat, count] of Object.entries(poolSummary.byCategory)) {
      if (lowerSet.has(cat.toLowerCase())) total += count;
    }
    return { total, byDifficulty: { ...empty.byDifficulty } };
  }

  // difficulty_balanced (optionally filtered by files / sets)
  const allowedFiles = new Set(retrieval.selectedFiles);
  const allowedSets = new Set(retrieval.selectedSets);
  const byDifficulty: Record<DifficultyTier, number> = {
    basic: 0,
    intermediate: 0,
    hard: 0,
    very_hard: 0,
  };
  let total = 0;
  for (const f of poolSummary.byFile) {
    if (allowedFiles.size > 0 && !allowedFiles.has(f.filename)) continue;
    if (allowedSets.size > 0 && !allowedSets.has(f.setId)) continue;
    total += f.count;
    for (const { key } of DIFFICULTY_TIER_META) {
      byDifficulty[key] += f.byDifficulty[key] || 0;
    }
  }
  return { total, byDifficulty };
}

export function formatRetrievalModeLabel(mode: RetrievalMode): string {
  return RETRIEVAL_MODE_OPTIONS.find((opt) => opt.value === mode)?.label ?? mode;
}

export function getEffectiveQuestionCountFromConfig(config: QuizChannelConfig): number {
  if (config.retrieval.mode === 'difficulty_balanced') {
    return (
      (config.retrieval.difficultyCounts.basic || 0) +
      (config.retrieval.difficultyCounts.intermediate || 0) +
      (config.retrieval.difficultyCounts.hard || 0) +
      (config.retrieval.difficultyCounts.very_hard || 0)
    );
  }
  return Math.max(0, config.retrieval.questionCount || 0);
}
