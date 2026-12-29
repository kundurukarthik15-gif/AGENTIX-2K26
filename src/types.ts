export type Role = 'student' | 'admin';

export type QuizStatus = 'draft' | 'active' | 'closed';

export type AttemptStatus =
  | 'in_progress'
  | 'submitted'
  | 'auto_submitted'
  | 'flagged_submitted'
  | 'cancelled';

export type ViolationType =
  | 'TAB_SWITCH'
  | 'WINDOW_BLUR'
  | 'FULLSCREEN_EXIT'
  | 'SHORTCUT_BLOCKED'
  | 'CONTEXT_MENU'
  | 'COPY_PASTE';

export interface ViolationEvent {
  id: string;
  type: ViolationType;
  detail: string;
  timestamp: string;
}

export type DifficultyTier = 'basic' | 'intermediate' | 'hard' | 'very_hard';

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
  cancelOnTabSwitch?: boolean;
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

export interface StudentExamFeatures {
  mandatoryFullscreen: boolean;
  tabSwitchDetection: boolean;
  cancelOnTabSwitch?: boolean;
  fullscreenExitDetection: boolean;
  focusLossDetection: boolean;
  autoSubmitOnViolations: boolean;
  maxViolations: number;
  copyPasteRestrictions: boolean;
  rightClickRestrictions: boolean;
  previousQuestionNav: boolean;
  directQuestionNav: boolean;
  markForReview: boolean;
  clearResponse: boolean;
  manualSubmit: boolean;
  recoveryAfterDisconnect: boolean;
  displayMarksAfterSubmit: boolean;
  displayCorrectAnswersAfterPublish: boolean;
}

export interface MarkingSummary {
  mode: MarkingMode;
  positive: number;
  negative: number;
  unansweredMarks: number;
  negativeMarkingEnabled: boolean;
  allowNegativeFinalScore?: boolean;
  maxMarks: number;
  minMarks?: number;
}

export type EligibilityMode = 'all' | 'selected';

export interface QuizEligibilityConfig {
  mode: EligibilityMode;
  allowedSpecialIds: string[];
}

export type EffectiveChannelStatus =
  | 'draft'
  | 'upcoming'
  | 'active'
  | 'expired'
  | 'closed';

export interface QuizRetrievalConfig {
  mode: RetrievalMode;
  questionCount: number;
  difficultyCounts: DifficultyDistribution;
  selectedCategories: string[];
  selectedSets: string[];
  selectedFiles: string[];
}

export interface QuizScheduleConfig {
  examDate: string;
  startTimeIst: string;
  deadlineDateIst: string;
  deadlineTimeIst: string;
  startAtUtc: string | null;
  globalDeadlineUtc: string | null;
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

export interface PoolSummary {
  totalQuestions: number;
  bankVersion: string;
  byDifficulty: Record<DifficultyTier, number>;
  byCategory: Record<string, number>;
  bySet: Array<{ setId: string; title: string; count: number; files: string[] }>;
  byFile: Array<{
    filename: string;
    setId: string;
    title: string;
    subject: string;
    count: number;
    byDifficulty: Record<DifficultyTier, number>;
    categories: string[];
  }>;
}

export interface AnswerReviewItem {
  id: string;
  prompt: string;
  options: string[];
  selectedOptionIndex: number | null;
  correctOptionIndex: number;
  isCorrect: boolean;
  marksAwarded: number;
  explanation?: string;
}

export interface AdminQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctOptionIndex: number;
  points: number;
  explanation?: string;
}

export interface StudentQuestion {
  id: string;
  prompt: string;
  options: string[];
  points: number;
  negativePoints?: number;
  difficultyTier?: DifficultyTier;
}

export interface PublicQuizSummary {
  id: string;
  title: string;
  subject: string;
  description: string;
  durationMinutes: number;
  questionCount: number;
  maxViolations: number;
  status: QuizStatus;
}

export interface AdminQuiz {
  id: string;
  title: string;
  subject: string;
  description: string;
  status: QuizStatus;
  durationMinutes: number;
  maxViolations: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  showResultsAfterSubmit: boolean;
  showLeaderboard: boolean;
  allowRetake: boolean;
  questionBankFile?: string;
  allocateCount?: number | null;
  totalBankQuestions?: number;
  config?: QuizChannelConfig;
  startAtUtc?: string | null;
  globalDeadlineUtc?: string | null;
  configLocked?: boolean;
  bankVersion?: string | null;
  roundId?: string | null;
  markingBounds?: MarkingBounds;
  questions: AdminQuestion[];
  createdAt: string;
  updatedAt: string;
  stats?: {
    totalAttempts: number;
    submittedCount: number;
    inProgressCount: number;
    flaggedCount: number;
    unsynchronizedCount?: number;
    averageAccuracy: number;
  };
}

export interface StudentQuizItem {
  id: string;
  title: string;
  subject: string;
  description: string;
  status: QuizStatus;
  effectiveStatus?: EffectiveChannelStatus;
  durationMinutes: number;
  questionCount: number;
  retrievalMode?: RetrievalMode;
  maxViolations: number;
  allowRetake: boolean;
  retakeAuthorized?: boolean;
  resultsPublished?: boolean;
  startAtUtc?: string | null;
  globalDeadlineUtc?: string | null;
  serverNow?: string;
  eligibility?: {
    mode: EligibilityMode;
  };
  features?: StudentExamFeatures;
  markingSummary?: MarkingSummary;
  latestAttempt: {
    id: string;
    status: AttemptStatus;
    attemptNumber?: number;
    submissionReason?: string | null;
    answeredCount: number;
    elapsedSeconds: number;
    expiresAt?: string;
    submittedAt: string | null;
    violationCount?: number;
    resultsPublished?: boolean;
    score?: number;
    totalPoints?: number;
    accuracy?: number;
    answerReview?: AnswerReviewItem[];
  } | null;
}

export interface StudentProfile {
  id: string;
  specialId: string;
  name: string;
  registrationNumber: string;
  receiptNumber?: string;
  hasReceiptNumber?: boolean;
  branch: string;
  year: string;
  classroom: string;
  section: string;
  batchId?: string;
  active: boolean;
  hasPin: boolean;
  createdAt: string;
  updatedAt?: string;
  // legacy fields kept for backward compat
  stats?: {
    attemptsCount: number;
    submittedCount: number;
    hasActiveAttempt?: boolean;
    activeAttemptLocked?: boolean;
    totalViolations: number;
    averageAccuracy: number | null;
    authorizedRetakeQuizIds?: string[];
  };
}

export interface ParticipantCounts {
  total: number;
  active: number;
  disabled: number;
  pinProtected: number;
}

export interface ImportPreviewRow {
  rowNumber: number;
  specialId: string;
  receiptNumber?: string;
  batchId?: string;
}

export interface ImportInvalidRow {
  rowNumber: number;
  specialId: string;
  errors: string[];
}

export interface ImportPreviewResponse {
  filename: string;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateInFileCount: number;
  duplicateInDbCount: number;
  validPreview: ImportPreviewRow[];
  invalidRows: ImportInvalidRow[];
  duplicateInDb: Array<{ rowNumber: number; specialId: string; name: string }>;
}

export interface ImportCommitResponse {
  importedCount: number;
  skippedDuplicates: number;
  skippedInvalid: number;
  counts: ParticipantCounts;
}

// Sanitized participant attempt payload: NEVER includes correct answers,
// explanations, other participants' details, or raw security logs.
// Scores/accuracy are included ONLY when the admin explicitly publishes results.
export interface StudentAttemptPayload {
  id: string;
  quizId: string;
  quizTitle: string;
  quizSubject: string;
  durationMinutes: number;
  maxViolations: number;
  features?: StudentExamFeatures;
  markingSummary?: MarkingSummary;
  status: AttemptStatus;
  attemptNumber?: number;
  submissionReason?: string | null;
  startedAt: string;
  expiresAt: string;
  globalDeadlineUtc?: string | null;
  submittedAt: string | null;
  serverNow: string;
  elapsedSeconds: number;
  questionCount: number;
  answeredCount: number;
  violationCount: number;
  resultsPublished?: boolean;
  hasUnsynchronized?: boolean;
  score?: number;
  totalPoints?: number;
  accuracy?: number;
  answerReview?: AnswerReviewItem[];
  questions: StudentQuestion[];
  answers: Record<string, number>;
}

export interface LeaderboardEntry {
  rank: number;
  attemptId: string;
  studentId: string;
  specialId: string;
  name: string;
  registrationNumber?: string;
  branch?: string;
  year?: string;
  classroom?: string;
  section: string;
  score: number;
  totalPoints: number;
  accuracy: number;
  elapsedSeconds: number;
  violationCount: number;
  status: AttemptStatus;
  submittedAt: string | null;
  /** Podium label for the top three, otherwise null. */
  title?: 'winner' | 'first_runner_up' | 'second_runner_up' | null;
  /** What separated this entry from the one ranked directly above it. */
  decidedBy?: 'score' | 'time' | 'violations' | 'submission_order' | null;
  /** True when at least one neighbouring entry has exactly the same score. */
  tiedOnScore?: boolean;
  /** True when the attempt was flagged or recorded any proctoring violation. */
  flagged?: boolean;
  /** Correct / wrong / unanswered per difficulty tier. */
  tiers?: Record<'basic' | 'intermediate' | 'hard' | 'very_hard', { correct: number; wrong: number; unanswered: number; total: number }>;
}

export interface AdminLeaderboardResponse {
  quiz: {
    id: string;
    title: string;
    subject: string;
    status: QuizStatus;
    durationMinutes: number;
    maxViolations: number;
    totalPoints: number;
    questionCount: number;
  };
  leaderboard: LeaderboardEntry[];
  /** Number of ranked attempts in total (the list above may be capped). */
  totalRanked: number;
  /** Number of participants currently sitting the exam (the list below is capped at 100). */
  inProgressTotal: number;
  inProgress: Array<{
    attemptId: string;
    studentId: string;
    specialId: string;
    name: string;
    section: string;
    startedAt: string;
    expiresAt: string;
    answeredCount: number;
    violationCount: number;
  }>;
  serverNow: string;
}

export interface AdminAttemptRow {
  id: string;
  quizId: string;
  quizTitle: string;
  studentId: string;
  specialId: string;
  studentName: string;
  registrationNumber?: string;
  branch?: string;
  year?: string;
  classroom?: string;
  section: string;
  status: AttemptStatus;
  submissionReason?: string | null;
  instructionsAcknowledgedAt?: string | null;
  startedAt: string;
  expiresAt: string;
  submittedAt: string | null;
  elapsedSeconds: number;
  score: number;
  totalPoints: number;
  accuracy: number;
  answeredCount: number;
  questionCount: number;
  bankVersion?: string | null;
  roundId?: string | null;
  hasUnsynchronized?: boolean;
  unsynchronizedResponses?: Array<{
    questionId: string;
    selectedOptionIndex: number | null;
    receivedAt: string;
    reason: string;
  }>;
  violationCount: number;
  violations: ViolationEvent[];
  attemptNumber?: number;
  isSuperseded?: boolean;
  sessionLocked?: boolean;
}

export interface TrashItem {
  id: string;
  kind: 'quiz' | 'participant' | 'attempt';
  label: string;
  detail: string;
  deletedAt: string;
  deletedBy: string;
  expiresAt: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actor: string;
  targetStudentId: string | null;
  targetSpecialId: string | null;
  quizId: string | null;
  attemptId: string | null;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminOverview {
  kpis: {
    activeQuizzes: number;
    totalQuizzes: number;
    registeredStudents: number;
    activeStudents: number;
    disabledStudents?: number;
    totalSubmissions: number;
    inProgressAttempts: number;
    totalViolations: number;
    flaggedSubmissions: number;
  };
  recentSubmissions: AdminAttemptRow[];
  recentViolations: Array<{
    id: string;
    attemptId: string;
    quizTitle: string;
    specialId: string;
    studentName: string;
    type: ViolationType;
    detail: string;
    timestamp: string;
  }>;
}

export interface AdminStatus {
  needsSetup: boolean;
  envManaged: boolean;
}

/** Difficulty levels supported by the JSON question-bank importer. */
export type QuestionBankDifficulty = 'easy' | 'medium' | 'hard' | 'challenging';

/** A raw question as it appears in an uploaded JSON file (answer as text, not index). */
export interface UploadedQuestion {
  id: string | number;
  difficulty: QuestionBankDifficulty;
  question: string;
  options: string[];
  answer: string;
}

/** Validated question ready for storage (correct answer converted to option index). */
export interface ValidatedQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctOptionIndex: number;
  difficulty: QuestionBankDifficulty;
  points: number;
  category: string;
  setId: string;
  sourceFile: string;
  explanation?: string;
}

/** Per-difficulty breakdown for display. */
export interface QuestionBankDifficultyStats {
  easy: number;
  medium: number;
  hard: number;
  challenging: number;
}

/** Preview result returned before committing an import. */
export interface QuestionBankPreview {
  filename: string;
  valid: boolean;
  questionCount: number;
  difficultyStats: QuestionBankDifficultyStats;
  questions: ValidatedQuestion[];
  errors: string[];
  warnings: string[];
}

/** Metadata for a stored question bank (no answer keys exposed). */
export interface QuestionBankMetadata {
  id: string;
  filename: string;
  setId: string;
  title: string;
  subject: string;
  description?: string;
  allocatedRound?: 'round_1' | 'round_2' | null;
  questionCount: number;
  difficultyStats: QuestionBankDifficultyStats;
  version: string;
  createdAt: string;
  updatedAt: string;
}

/** Request to assign a bank to a competition round. */
export interface AssignBankToRoundRequest {
  bankId: string;
  roundId: string;
  roundLabel: 'round_1' | 'round_2';
}

/** Batch assignment for a participant in Round 1. */
export interface ParticipantBatchAssignment {
  id: string;
  participantId: string;
  batchId: 'batch_1' | 'batch_2';
  assignedAt: string;
  assignedBy: string;
}

/** Request to assign a participant to a batch. */
export interface AssignParticipantToBatchRequest {
  participantId: string;
  batchId: 'batch_1' | 'batch_2';
}

/** An assigned question for a participant's attempt. */
export interface AttemptQuestionAssignment {
  id: string;
  attemptId: string;
  questionId: string;
  position: number;
  sourceFile: string | null;
  optionOrder: number[];
  question?: {
    id: string;
    prompt: string;
    options: string[];
    correctOptionIndex: number;
    points: number;
    difficulty: QuestionBankDifficulty;
  };
}

/** Qualification result for Round 1. */
export interface Round1QualificationResult {
  id: string;
  roundId: string;
  studentId: string;
  studentSpecialId: string;
  studentName: string;
  batchId: 'batch_1' | 'batch_2';
  quizBatchId: string;
  attemptId: string;
  score: number;
  totalPoints: number;
  accuracy: number;
  rank: number;
  qualified: boolean;
  createdAt: string;
}

/** Round 1 qualification summary. */
export interface Round1QualificationSummary {
  roundId: string;
  roundName: string;
  totalParticipants: number;
  totalQualified: number;
  qualificationThreshold: number;
  results: Round1QualificationResult[];
}

/** A finalist qualified for Round 2 from Round 1. */
export interface Round2QualificationEntry {
  id: string;
  studentId: string;
  round1Rank: number;
  round1Score: number;
  qualifiedAt: string;
  qualifiedBy: string;
  student: StudentProfile;
}

/** A Round 2 leaderboard entry. */
export interface Round2LeaderboardEntry {
  id: string;
  studentId: string;
  attemptId: string;
  score: number;
  totalPoints: number;
  accuracy: number;
  rank: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  elapsedSeconds: number;
  createdAt: string;
  student: StudentProfile;
}

/** Round 2 leaderboard summary. */
export interface Round2LeaderboardSummary {
  roundId: string;
  roundName: string;
  totalParticipants: number;
  champion: Round2LeaderboardEntry | null;
  results: Round2LeaderboardEntry[];
}

/** Request to finalize Round 2 qualification (admin sets Top 50 finalists). */
export interface FinalizeRound2QualificationRequest {
  roundId: string;
  qualifiedBy: string;
  results: Array<{ studentId: string; round1Rank: number; round1Score: number }>;
}

/** Request to save Round 2 leaderboard entry. */
export interface SaveRound2LeaderboardRequest {
  roundId: string;
  studentId: string;
  attemptId: string;
  score: number;
  totalPoints: number;
  accuracy: number;
  rank: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  elapsedSeconds: number;
}

/** Tie-breaker reserve question (open-text, no MCQ options). */
export interface TiebreakerReserveQuestion {
  id: string;
  prompt: string;
  correctAnswer: string;
  points: number;
  negativePoints: number;
  category: string;
  sourceFile?: string;
  createdAt: string;
  updatedAt: string;
}

/** Tie-breaker session state. */
export interface TiebreakerSession {
  id: string;
  roundId: string;
  roundName: string;
  tiedScore: number;
  status: 'pending' | 'active' | 'completed' | 'cancelled';
  currentQuestionIndex: number;
  totalQuestions: number;
  timePerQuestionSeconds: number;
  suddenDeathMode: boolean;
  suddenDeathQuestionIndex: number;
  championStudentId?: string;
  championConfirmedAt?: string;
  championConfirmedBy?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Tie-breaker participant (one per tied student in a session). */
export interface TiebreakerParticipant {
  id: string;
  sessionId: string;
  studentId: string;
  score: number;
  correctCount: number;
  incorrectCount: number;
  passCount: number;
  suddenDeathRound: number;
  eliminated: boolean;
  eliminatedAt?: string;
  joinedAt: string;
  student?: StudentProfile;
}

/** Tie-breaker answer (one per participant per question). */
export interface TiebreakerAnswer {
  id: string;
  sessionId: string;
  participantId: string;
  studentId: string;
  questionId: string;
  questionIndex: number;
  isSuddenDeath: boolean;
  selectedText?: string;
  isCorrect: boolean;
  pointsAwarded: number;
  answeredAt?: string;
  timeTakenSeconds?: number;
  createdAt: string;
}

/** Tie-breaker result (final outcome per session). */
export interface TiebreakerResult {
  id: string;
  sessionId: string;
  roundId: string;
  championStudentId: string;
  championScore: number;
  tiedScore: number;
  totalQuestions: number;
  suddenDeathQuestions: number;
  resolvedAt: string;
  resolvedBy: string;
  method: 'rapid_fire' | 'sudden_death';
  metadata: Record<string, unknown>;
}

/** Request to start a tie-breaker session. */
export interface StartTiebreakerSessionRequest {
  roundId: string;
  tiedScore: number;
  studentIds: string[];
  totalQuestions?: number;
  timePerQuestionSeconds?: number;
}

/** Request to submit a tie-breaker answer. */
export interface SubmitTiebreakerAnswerRequest {
  sessionId: string;
  studentId: string;
  questionIndex: number;
  selectedText?: string;
  timeTakenSeconds?: number;
  isSuddenDeath?: boolean;
}

/** Request to evaluate tie-breaker answers (admin). */
export interface EvaluateTiebreakerAnswerRequest {
  sessionId: string;
  participantId: string;
  questionIndex: number;
  isCorrect: boolean;
  pointsAwarded: number;
}

/** Request to confirm champion and publish results. */
export interface ConfirmChampionRequest {
  sessionId: string;
  championStudentId: string;
  resolvedBy: string;
  method: 'rapid_fire' | 'sudden_death';
}

/** Complete tie-breaker session summary with participants and answers. */
export interface TiebreakerSessionSummary {
  session: TiebreakerSession;
  participants: TiebreakerParticipant[];
  answers: TiebreakerAnswer[];
  currentQuestion?: TiebreakerReserveQuestion;
}
