import crypto from 'node:crypto';
import {
  DIFFICULTY_TIERS,
  computeQuestionsFingerprint,
  normalizeDifficultyTier,
  type BankQuestion,
  type DifficultyTier,
  type LoadedQuestionBank,
} from './questionBank.ts';

export type RetrievalMode =
  | 'entire_bank'
  | 'difficulty_balanced'
  | 'category_balanced'
  | 'selected_sets'
  | 'selected_files';

export type MarkingMode = 'uniform' | 'difficulty';

export interface DifficultyDistribution {
  basic: number;
  intermediate: number;
  hard: number;
  very_hard: number;
}

export interface TierMarkingRule {
  positive: number;
  negative: number;
}

export interface MarkingSchemeConfig {
  mode: MarkingMode;
  uniform: TierMarkingRule;
  unansweredMarks: number;
  negativeMarkingEnabled: boolean;
  allowNegativeFinalScore: boolean;
  byDifficulty: Record<DifficultyTier, TierMarkingRule>;
}

export interface QuizFeaturesConfig {
  mandatoryFullscreen: boolean;
  tabSwitchDetection: boolean;
  cancelOnTabSwitch: boolean;
  fullscreenExitDetection: boolean;
  focusLossDetection: boolean;
  autoSubmitOnViolations: boolean;
  maxViolations: number;
  copyPasteRestrictions: boolean;
  rightClickRestrictions: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  previousQuestionNav: boolean;
  directQuestionNav: boolean;
  markForReview: boolean;
  clearResponse: boolean;
  manualSubmit: boolean;
  recoveryAfterDisconnect: boolean;
  displayMarksAfterSubmit: boolean;
  displayCorrectAnswersAfterPublish: boolean;
}

export interface QuizRetrievalConfig {
  mode: RetrievalMode;
  questionCount: number;
  difficultyCounts: DifficultyDistribution;
  selectedCategories: string[];
  selectedSets: string[];
  selectedFiles: string[];
}

export interface QuizScheduleConfig {
  examDate: string; // YYYY-MM-DD (IST)
  startTimeIst: string; // HH:mm (IST)
  deadlineDateIst: string; // YYYY-MM-DD (IST)
  deadlineTimeIst: string; // HH:mm (IST)
  startAtUtc: string | null;
  globalDeadlineUtc: string | null;
}

export type EligibilityMode = 'all' | 'selected';

export interface QuizEligibilityConfig {
  mode: EligibilityMode;
  allowedSpecialIds: string[];
}

export interface QuizChannelConfig {
  schedule: QuizScheduleConfig;
  retrieval: QuizRetrievalConfig;
  marking: MarkingSchemeConfig;
  features: QuizFeaturesConfig;
  eligibility: QuizEligibilityConfig;
  bankVersion: string | null;
  configLocked: boolean;
  startedAtUtc: string | null;
}

export interface MarkingBounds {
  maxMarks: number;
  minMarks: number;
}

const IST_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Converts an IST (Asia/Kolkata, fixed UTC+05:30) date + HH:mm time to an ISO UTC string.
 * Returns null if inputs are empty or invalid.
 */
export function istToUtcIso(dateStr: string, timeStr: string): string | null {
  const d = (dateStr || '').trim();
  const t = (timeStr || '').trim();
  if (!d || !t) return null;
  if (!IST_DATE_RE.test(d) || !IST_TIME_RE.test(t)) return null;
  const parsed = new Date(`${d}T${t}:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/**
 * Converts a UTC ISO timestamp to YYYY-MM-DD and HH:mm in IST (Asia/Kolkata).
 */
export function utcToIstParts(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return { date: '', time: '' };
  const istMs = parsed.getTime() + 5.5 * 60 * 60 * 1000;
  const shifted = new Date(istMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  };
}

export function roundMark(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function cleanNonNegativeNumber(raw: unknown, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return roundMark(Math.min(max, n));
}

function cleanSignedNumber(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return roundMark(Math.min(max, Math.max(min, n)));
}

function cleanNonNegativeInt(raw: unknown, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(n)));
}

export function createDefaultQuizConfig(overrides?: {
  questionBankFile?: string;
  allocateCount?: number | null;
  maxViolations?: number;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  showResultsAfterSubmit?: boolean;
  defaultPoints?: number;
  bankQuestionCount?: number;
}): QuizChannelConfig {
  const defaultPos = overrides?.defaultPoints ?? 1;
  const fallbackCount = overrides?.allocateCount ?? overrides?.bankQuestionCount ?? 30;
  return {
    schedule: {
      examDate: '',
      startTimeIst: '',
      deadlineDateIst: '',
      deadlineTimeIst: '',
      startAtUtc: null,
      globalDeadlineUtc: null,
    },
    retrieval: {
      mode: overrides?.questionBankFile ? 'selected_files' : 'entire_bank',
      questionCount: Math.max(1, fallbackCount),
      difficultyCounts: {
        basic: 0,
        intermediate: 0,
        hard: 0,
        very_hard: 0,
      },
      selectedCategories: [],
      selectedSets: [],
      selectedFiles: overrides?.questionBankFile ? [overrides.questionBankFile] : [],
    },
    marking: {
      mode: 'uniform',
      uniform: { positive: defaultPos, negative: 0 },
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
      cancelOnTabSwitch: true,
      fullscreenExitDetection: true,
      focusLossDetection: true,
      autoSubmitOnViolations: true,
      maxViolations: overrides?.maxViolations ?? 2,
      copyPasteRestrictions: true,
      rightClickRestrictions: true,
      shuffleQuestions: overrides?.shuffleQuestions ?? true,
      shuffleOptions: overrides?.shuffleOptions ?? true,
      previousQuestionNav: true,
      directQuestionNav: true,
      markForReview: true,
      clearResponse: true,
      manualSubmit: true,
      recoveryAfterDisconnect: true,
      displayMarksAfterSubmit: Boolean(overrides?.showResultsAfterSubmit),
      displayCorrectAnswersAfterPublish: false,
    },
    eligibility: {
      mode: 'all',
      allowedSpecialIds: [],
    },
    bankVersion: null,
    configLocked: false,
    startedAtUtc: null,
  };
}

export function normalizeQuizConfig(
  raw: unknown,
  fallback: QuizChannelConfig
): QuizChannelConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawSchedule = (input.schedule && typeof input.schedule === 'object'
    ? input.schedule
    : {}) as Record<string, unknown>;
  const rawRetrieval = (input.retrieval && typeof input.retrieval === 'object'
    ? input.retrieval
    : {}) as Record<string, unknown>;
  const rawMarking = (input.marking && typeof input.marking === 'object'
    ? input.marking
    : {}) as Record<string, unknown>;
  const rawFeatures = (input.features && typeof input.features === 'object'
    ? input.features
    : {}) as Record<string, unknown>;
  const rawEligibility = (input.eligibility && typeof input.eligibility === 'object'
    ? input.eligibility
    : {}) as Record<string, unknown>;

  // Schedule (IST -> UTC authoritative conversion)
  const examDate = typeof rawSchedule.examDate === 'string' ? rawSchedule.examDate.trim() : fallback.schedule.examDate;
  const startTimeIst =
    typeof rawSchedule.startTimeIst === 'string'
      ? rawSchedule.startTimeIst.trim()
      : fallback.schedule.startTimeIst;
  const deadlineDateIst =
    typeof rawSchedule.deadlineDateIst === 'string'
      ? rawSchedule.deadlineDateIst.trim()
      : fallback.schedule.deadlineDateIst || examDate;
  const deadlineTimeIst =
    typeof rawSchedule.deadlineTimeIst === 'string'
      ? rawSchedule.deadlineTimeIst.trim()
      : fallback.schedule.deadlineTimeIst;

  let startAtUtc = istToUtcIso(examDate, startTimeIst);
  if (!startAtUtc && typeof rawSchedule.startAtUtc === 'string' && rawSchedule.startAtUtc) {
    const d = new Date(rawSchedule.startAtUtc);
    startAtUtc = Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  let globalDeadlineUtc = istToUtcIso(deadlineDateIst, deadlineTimeIst);
  if (
    !globalDeadlineUtc &&
    typeof rawSchedule.globalDeadlineUtc === 'string' &&
    rawSchedule.globalDeadlineUtc
  ) {
    const d = new Date(rawSchedule.globalDeadlineUtc);
    globalDeadlineUtc = Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // Retrieval
  const validModes = new Set<RetrievalMode>([
    'entire_bank',
    'difficulty_balanced',
    'category_balanced',
    'selected_sets',
    'selected_files',
  ]);
  const mode: RetrievalMode = validModes.has(rawRetrieval.mode as RetrievalMode)
    ? (rawRetrieval.mode as RetrievalMode)
    : fallback.retrieval.mode;

  const rawDiff = (rawRetrieval.difficultyCounts && typeof rawRetrieval.difficultyCounts === 'object'
    ? rawRetrieval.difficultyCounts
    : {}) as Record<string, unknown>;
  const difficultyCounts: DifficultyDistribution = {
    basic: cleanNonNegativeInt(rawDiff.basic, 5000, fallback.retrieval.difficultyCounts.basic),
    intermediate: cleanNonNegativeInt(
      rawDiff.intermediate,
      5000,
      fallback.retrieval.difficultyCounts.intermediate
    ),
    hard: cleanNonNegativeInt(rawDiff.hard, 5000, fallback.retrieval.difficultyCounts.hard),
    very_hard: cleanNonNegativeInt(
      rawDiff.very_hard,
      5000,
      fallback.retrieval.difficultyCounts.very_hard
    ),
  };

  let questionCount = cleanNonNegativeInt(
    rawRetrieval.questionCount,
    5000,
    fallback.retrieval.questionCount
  );
  if (mode === 'difficulty_balanced') {
    const sum =
      difficultyCounts.basic +
      difficultyCounts.intermediate +
      difficultyCounts.hard +
      difficultyCounts.very_hard;
    if (sum > 0) questionCount = sum;
  }

  const cleanList = (val: unknown, fb: string[]) =>
    Array.isArray(val)
      ? Array.from(new Set(val.map((s) => String(s || '').trim()).filter(Boolean)))
      : fb;

  // Marking
  const markingMode: MarkingMode =
    rawMarking.mode === 'difficulty' ? 'difficulty' : rawMarking.mode === 'uniform' ? 'uniform' : fallback.marking.mode;
  const rawUniform = (rawMarking.uniform && typeof rawMarking.uniform === 'object'
    ? rawMarking.uniform
    : {}) as Record<string, unknown>;
  const rawByDiff = (rawMarking.byDifficulty && typeof rawMarking.byDifficulty === 'object'
    ? rawMarking.byDifficulty
    : {}) as Record<string, unknown>;

  const byDifficulty = {} as Record<DifficultyTier, TierMarkingRule>;
  for (const tier of DIFFICULTY_TIERS) {
    const entry = (rawByDiff[tier] && typeof rawByDiff[tier] === 'object'
      ? rawByDiff[tier]
      : {}) as Record<string, unknown>;
    byDifficulty[tier] = {
      positive: cleanNonNegativeNumber(entry.positive, 1000, fallback.marking.byDifficulty[tier].positive),
      negative: cleanNonNegativeNumber(entry.negative, 1000, fallback.marking.byDifficulty[tier].negative),
    };
  }

  const bool = (val: unknown, fb: boolean) => (typeof val === 'boolean' ? val : fb);

  return {
    schedule: {
      examDate,
      startTimeIst,
      deadlineDateIst,
      deadlineTimeIst,
      startAtUtc,
      globalDeadlineUtc,
    },
    retrieval: {
      mode,
      questionCount: Math.max(1, questionCount),
      difficultyCounts,
      selectedCategories: cleanList(
        rawRetrieval.selectedCategories,
        fallback.retrieval.selectedCategories
      ),
      selectedSets: cleanList(rawRetrieval.selectedSets, fallback.retrieval.selectedSets),
      selectedFiles: cleanList(rawRetrieval.selectedFiles, fallback.retrieval.selectedFiles),
    },
    marking: {
      mode: markingMode,
      uniform: {
        positive: cleanNonNegativeNumber(rawUniform.positive, 1000, fallback.marking.uniform.positive),
        negative: cleanNonNegativeNumber(rawUniform.negative, 1000, fallback.marking.uniform.negative),
      },
      unansweredMarks: cleanSignedNumber(
        rawMarking.unansweredMarks,
        -1000,
        1000,
        fallback.marking.unansweredMarks
      ),
      negativeMarkingEnabled: bool(
        rawMarking.negativeMarkingEnabled,
        fallback.marking.negativeMarkingEnabled
      ),
      allowNegativeFinalScore: bool(
        rawMarking.allowNegativeFinalScore,
        fallback.marking.allowNegativeFinalScore
      ),
      byDifficulty,
    },
    features: {
      mandatoryFullscreen: bool(
        rawFeatures.mandatoryFullscreen,
        fallback.features.mandatoryFullscreen
      ),
      tabSwitchDetection: bool(
        rawFeatures.tabSwitchDetection,
        fallback.features.tabSwitchDetection
      ),
      cancelOnTabSwitch: bool(
        rawFeatures.cancelOnTabSwitch,
        fallback.features.cancelOnTabSwitch ?? true
      ),
      fullscreenExitDetection: bool(
        rawFeatures.fullscreenExitDetection,
        fallback.features.fullscreenExitDetection
      ),
      focusLossDetection: bool(
        rawFeatures.focusLossDetection,
        fallback.features.focusLossDetection
      ),
      autoSubmitOnViolations: bool(
        rawFeatures.autoSubmitOnViolations,
        fallback.features.autoSubmitOnViolations
      ),
      maxViolations: cleanNonNegativeInt(
        rawFeatures.maxViolations,
        10,
        fallback.features.maxViolations
      ),
      copyPasteRestrictions: bool(
        rawFeatures.copyPasteRestrictions,
        fallback.features.copyPasteRestrictions
      ),
      rightClickRestrictions: bool(
        rawFeatures.rightClickRestrictions,
        fallback.features.rightClickRestrictions
      ),
      shuffleQuestions: bool(rawFeatures.shuffleQuestions, fallback.features.shuffleQuestions),
      shuffleOptions: bool(rawFeatures.shuffleOptions, fallback.features.shuffleOptions),
      previousQuestionNav: bool(
        rawFeatures.previousQuestionNav,
        fallback.features.previousQuestionNav
      ),
      directQuestionNav: bool(rawFeatures.directQuestionNav, fallback.features.directQuestionNav),
      markForReview: bool(rawFeatures.markForReview, fallback.features.markForReview),
      clearResponse: bool(rawFeatures.clearResponse, fallback.features.clearResponse),
      manualSubmit: bool(rawFeatures.manualSubmit, fallback.features.manualSubmit),
      recoveryAfterDisconnect: bool(
        rawFeatures.recoveryAfterDisconnect,
        fallback.features.recoveryAfterDisconnect
      ),
      displayMarksAfterSubmit: bool(
        rawFeatures.displayMarksAfterSubmit,
        fallback.features.displayMarksAfterSubmit
      ),
      displayCorrectAnswersAfterPublish: bool(
        rawFeatures.displayCorrectAnswersAfterPublish,
        fallback.features.displayCorrectAnswersAfterPublish
      ),
    },
    eligibility: {
      mode:
        rawEligibility.mode === 'selected'
          ? 'selected'
          : rawEligibility.mode === 'all'
            ? 'all'
            : fallback.eligibility.mode,
      allowedSpecialIds: Array.isArray(rawEligibility.allowedSpecialIds)
        ? Array.from(
            new Set(
              rawEligibility.allowedSpecialIds
                .map((id) => String(id || '').trim().toUpperCase())
                .filter(Boolean)
            )
          )
        : fallback.eligibility.allowedSpecialIds,
    },
    bankVersion: typeof input.bankVersion === 'string' ? input.bankVersion : fallback.bankVersion,
    configLocked: bool(input.configLocked, fallback.configLocked),
    startedAtUtc:
      typeof input.startedAtUtc === 'string' ? input.startedAtUtc : fallback.startedAtUtc,
  };
}

export function isParticipantEligible(
  config: QuizChannelConfig,
  specialId: string | null | undefined
): boolean {
  const elig = config.eligibility;
  if (!elig || elig.mode !== 'selected') return true;
  if (!specialId) return false;
  const normalized = specialId.trim().toUpperCase();
  return elig.allowedSpecialIds.some((id) => id.trim().toUpperCase() === normalized);
}

/**
 * Computes maximum and minimum possible final marks for a quiz channel configuration.
 */
export function computeMarkingBounds(config: QuizChannelConfig): MarkingBounds {
  const { marking, retrieval } = config;
  const wrongFactor = marking.negativeMarkingEnabled ? -1 : 0;
  const unanswered = marking.unansweredMarks;

  if (marking.mode === 'difficulty') {
    let maxMarks = 0;
    let rawMin = 0;
    for (const tier of DIFFICULTY_TIERS) {
      const count = retrieval.difficultyCounts[tier] || 0;
      const rule = marking.byDifficulty[tier];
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

export function getQuestionMarks(
  question: BankQuestion,
  marking: MarkingSchemeConfig
): { positive: number; negative: number; unanswered: number } {
  const tier = normalizeDifficultyTier(question.difficultyTier ?? question.difficulty);
  const rule =
    marking.mode === 'difficulty'
      ? (marking.byDifficulty[tier] ?? marking.uniform)
      : marking.uniform;
  const safePositive = Number.isFinite(rule?.positive) && rule.positive > 0
    ? rule.positive
    : Number.isFinite(question.points) && question.points > 0
      ? question.points
      : 1;
  const safeNegative = Number.isFinite(rule?.negative) && rule.negative >= 0 ? rule.negative : 0;
  const safeUnanswered = Number.isFinite(marking.unansweredMarks) ? marking.unansweredMarks : 0;
  return {
    positive: roundMark(safePositive),
    negative: marking.negativeMarkingEnabled ? roundMark(safeNegative) : 0,
    unanswered: roundMark(safeUnanswered),
  };
}

/**
 * Returns the eligible question pool from disk based on retrieval settings.
 */
export function getEligiblePool(
  config: QuizChannelConfig,
  allBanks: LoadedQuestionBank[]
): BankQuestion[] {
  const { retrieval } = config;
  let pool: BankQuestion[] = [];

  if (retrieval.mode === 'selected_files') {
    const allowed = new Set(retrieval.selectedFiles);
    for (const bank of allBanks) {
      if (allowed.size === 0 || allowed.has(bank.filename)) {
        pool.push(...bank.questions);
      }
    }
  } else if (retrieval.mode === 'selected_sets') {
    const allowed = new Set(retrieval.selectedSets);
    for (const bank of allBanks) {
      for (const q of bank.questions) {
        if (allowed.has(q.setId) || allowed.has(bank.setId)) {
          pool.push(q);
        }
      }
    }
  } else if (retrieval.mode === 'category_balanced') {
    const allowed = new Set(retrieval.selectedCategories.map((c) => c.toLowerCase()));
    for (const bank of allBanks) {
      for (const q of bank.questions) {
        if (allowed.size === 0 || allowed.has(q.category.toLowerCase())) {
          pool.push(q);
        }
      }
    }
  } else if (retrieval.mode === 'difficulty_balanced') {
    const allowedFiles = new Set(retrieval.selectedFiles);
    const allowedSets = new Set(retrieval.selectedSets);
    for (const bank of allBanks) {
      if (allowedFiles.size > 0 && !allowedFiles.has(bank.filename)) continue;
      for (const q of bank.questions) {
        if (allowedSets.size > 0 && !allowedSets.has(q.setId) && !allowedSets.has(bank.setId)) {
          continue;
        }
        pool.push(q);
      }
    }
  } else {
    // entire_bank
    for (const bank of allBanks) {
      pool.push(...bank.questions);
    }
  }

  // Deduplicate by question ID while preserving deterministic pool order before shuffling
  const deduped: BankQuestion[] = [];
  const seenIds = new Set<string>();
  for (const q of pool) {
    if (seenIds.has(q.id)) continue;
    seenIds.add(q.id);
    deduped.push(q);
  }
  return deduped;
}

export function validateChannelConfig(
  config: QuizChannelConfig,
  allBanks: LoadedQuestionBank[],
  options?: { requireFutureDeadline?: boolean }
): { ok: true; eligibleCount: number; bankVersion: string; bounds: MarkingBounds } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const { schedule, retrieval, marking } = config;

  // Validate IST schedule if provided
  if (schedule.examDate && !IST_DATE_RE.test(schedule.examDate)) {
    errors.push('Examination date must be in YYYY-MM-DD format.');
  }
  if (schedule.startTimeIst && !IST_TIME_RE.test(schedule.startTimeIst)) {
    errors.push('Start time must be in valid 24-hour HH:mm IST format.');
  }
  if (schedule.deadlineDateIst && !IST_DATE_RE.test(schedule.deadlineDateIst)) {
    errors.push('Global deadline date must be in YYYY-MM-DD format.');
  }
  if (schedule.deadlineTimeIst && !IST_TIME_RE.test(schedule.deadlineTimeIst)) {
    errors.push('Global deadline time must be in valid 24-hour HH:mm IST format.');
  }

  if (schedule.startAtUtc && schedule.globalDeadlineUtc) {
    const startMs = new Date(schedule.startAtUtc).getTime();
    const deadMs = new Date(schedule.globalDeadlineUtc).getTime();
    if (deadMs <= startMs) {
      errors.push('Global examination deadline (IST) must be after the examination start time (IST).');
    }
  }
  if (options?.requireFutureDeadline && schedule.globalDeadlineUtc) {
    if (new Date(schedule.globalDeadlineUtc).getTime() <= Date.now()) {
      errors.push('Global examination deadline (IST) has already passed.');
    }
  }

  // Validate retrieval & pool sufficiency
  const eligible = getEligiblePool(config, allBanks);
  if (retrieval.mode === 'selected_files' && retrieval.selectedFiles.length === 0) {
    errors.push('Select at least one server-side question file.');
  }
  if (retrieval.mode === 'selected_sets' && retrieval.selectedSets.length === 0) {
    errors.push('Select at least one question set.');
  }

  // Enforce equal difficulty distributions & equal max marks when difficulty-based marking is enabled
  if (marking.mode === 'difficulty' && retrieval.mode !== 'difficulty_balanced') {
    errors.push(
      'Difficulty-based marking requires Difficulty-Balanced random selection so every participant receives equal difficulty distribution and equal maximum marks.'
    );
  }

  if (retrieval.mode === 'difficulty_balanced') {
    const countsByTier: Record<DifficultyTier, number> = {
      basic: 0,
      intermediate: 0,
      hard: 0,
      very_hard: 0,
    };
    for (const q of eligible) {
      countsByTier[q.difficultyTier] += 1;
    }
    const requestedTotal =
      retrieval.difficultyCounts.basic +
      retrieval.difficultyCounts.intermediate +
      retrieval.difficultyCounts.hard +
      retrieval.difficultyCounts.very_hard;
    if (requestedTotal <= 0) {
      errors.push('Configure at least 1 question across Basic, Intermediate, Hard, or Very Hard tiers.');
    }
    for (const tier of DIFFICULTY_TIERS) {
      const req = retrieval.difficultyCounts[tier] || 0;
      if (req > countsByTier[tier]) {
        const label =
          tier === 'very_hard'
            ? 'Very Hard'
            : tier.charAt(0).toUpperCase() + tier.slice(1);
        errors.push(
          `Insufficient ${label} questions in the selected pool (requested ${req}, available ${countsByTier[tier]}).`
        );
      }
    }
  } else {
    if (retrieval.questionCount < 1) {
      errors.push('Number of questions per participant must be at least 1.');
    }
    if (eligible.length < retrieval.questionCount) {
      errors.push(
        `Insufficient questions available in the selected pool (requested ${retrieval.questionCount}, available ${eligible.length}).`
      );
    }
  }

  // Validate marking scheme
  if (marking.mode === 'uniform') {
    if (marking.uniform.positive <= 0) {
      errors.push('Positive marks for correct answers must be greater than 0.');
    }
  } else {
    for (const tier of DIFFICULTY_TIERS) {
      if ((retrieval.difficultyCounts[tier] || 0) > 0 && marking.byDifficulty[tier].positive <= 0) {
        errors.push(`Positive marks for ${tier.replace('_', ' ')} questions must be greater than 0.`);
      }
    }
  }

  if (
    config.eligibility.mode === 'selected' &&
    config.eligibility.allowedSpecialIds.length === 0
  ) {
    errors.push(
      'Select at least one eligible Participant ID or switch eligibility to All registered participants.'
    );
  }

  const bounds = computeMarkingBounds(config);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    eligibleCount: eligible.length,
    bankVersion: computeQuestionsFingerprint(eligible),
    bounds,
  };
}

function cryptoShuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * How many questions every participant must receive for this configuration. Used as a hard safety net
 * at attempt creation so nobody is ever handed a short exam (for example if a bank file was edited
 * on disk after the channel was started).
 */
export function expectedQuestionCount(config: QuizChannelConfig, eligibleCount: number): number {
  const { retrieval } = config;
  if (retrieval.mode === 'difficulty_balanced') {
    return DIFFICULTY_TIERS.reduce((sum, tier) => sum + (retrieval.difficultyCounts[tier] || 0), 0);
  }
  return Math.min(retrieval.questionCount, eligibleCount);
}

/** The standard AGENTIX championship paper: 30 questions drawn as 10 basic, 10 intermediate, 5 hard, 5 very hard. */
export const STANDARD_CHAMPIONSHIP_FORMAT = {
  difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 5 },
  questionCount: 30,
  positive: { basic: 1, intermediate: 2, hard: 3, very_hard: 4 },
} as const;

/**
 * Independently randomizes question selection for one participant attempt from the
 * eligible server-side question pool, preventing duplicate questions and preserving
 * exact difficulty/category balances.
 */
export function selectQuestionsForAttempt(
  config: QuizChannelConfig,
  allBanks: LoadedQuestionBank[]
): BankQuestion[] {
  const eligible = getEligiblePool(config, allBanks);
  const { retrieval, features } = config;
  let selected: BankQuestion[] = [];

  if (retrieval.mode === 'difficulty_balanced') {
    const byTier: Record<DifficultyTier, BankQuestion[]> = {
      basic: [],
      intermediate: [],
      hard: [],
      very_hard: [],
    };
    for (const q of eligible) {
      byTier[q.difficultyTier].push(q);
    }
    for (const tier of DIFFICULTY_TIERS) {
      const needed = retrieval.difficultyCounts[tier] || 0;
      if (needed <= 0) continue;
      const picked = cryptoShuffle(byTier[tier]).slice(0, needed);
      selected.push(...picked);
    }
    if (features.shuffleQuestions) {
      selected = cryptoShuffle(selected);
    }
    return selected;
  }

  if (retrieval.mode === 'category_balanced') {
    const buckets = new Map<string, BankQuestion[]>();
    for (const q of eligible) {
      const list = buckets.get(q.category) || [];
      list.push(q);
      buckets.set(q.category, list);
    }
    const catEntries = Array.from(buckets.values()).map((qs) => cryptoShuffle(qs));
    const target = Math.min(retrieval.questionCount, eligible.length);
    let round = 0;
    while (selected.length < target) {
      let addedAny = false;
      for (const bucket of cryptoShuffle(catEntries)) {
        if (selected.length >= target) break;
        if (round < bucket.length) {
          selected.push(bucket[round]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      round += 1;
    }
    if (features.shuffleQuestions) {
      selected = cryptoShuffle(selected);
    }
    return selected;
  }

  // entire_bank, selected_sets, selected_files
  const target = Math.min(retrieval.questionCount, eligible.length);
  const pool =
    features.shuffleQuestions || target < eligible.length ? cryptoShuffle(eligible) : eligible;
  return pool.slice(0, target);
}
