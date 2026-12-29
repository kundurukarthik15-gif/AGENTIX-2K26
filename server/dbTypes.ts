import type { BankQuestion } from './questionBank.ts';
import type { QuizChannelConfig } from './quizConfig.ts';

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

export type StoredQuestion = BankQuestion;

export interface StoredQuiz {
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
  questionBankFile: string;
  allocateCount: number | null;
  config: QuizChannelConfig;
  startAtUtc: string | null;
  globalDeadlineUtc: string | null;
  configLocked: boolean;
  bankVersion: string | null;
  roundId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredParticipant {
  id: string;
  specialId: string;
  name: string;
  registrationNumber: string;
  receiptNumber: string;
  branch: string;
  year: string;
  classroom: string;
  section: string;
  batchId: string;
  active: boolean;
  pinHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredAttempt {
  id: string;
  quizId: string;
  studentId: string;
  status: AttemptStatus;
  startedAt: string;
  expiresAt: string;
  submittedAt: string | null;
  elapsedSeconds: number;
  score: number;
  totalPoints: number;
  accuracy: number;
  questionOrder: string[];
  questionSources: Record<string, string>;
  bankVersion: string | null;
  optionOrders: Record<string, number[]>;
  answers: Record<string, number>;
  unsynchronizedResponses: Array<{
    questionId: string;
    selectedOptionIndex: number | null;
    receivedAt: string;
    reason: string;
  }>;
  hasUnsynchronized: boolean;
  violations: ViolationEvent[];
  violationCount: number;
  submissionReason: string | null;
  instructionsAcknowledgedAt: string | null;
  activeSessionHash: string | null;
  attemptNumber: number;
  isSuperseded: boolean;
  supersededAt: string | null;
}

export interface PersistedSession {
  tokenHash: string;
  role: 'admin' | 'student';
  studentId: string | null;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface RetakeAuthorization {
  id: string;
  studentId: string;
  quizId: string;
  authorizedAt: string;
  authorizedBy: string;
  reason: string;
  previousAttemptId: string | null;
  usedAt: string | null;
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

export type TrashKind = 'quiz' | 'participant' | 'attempt';

export interface TrashItem {
  id: string;
  kind: TrashKind;
  label: string;
  detail: string;
  deletedAt: string;
  deletedBy: string;
}

export class TrashRestoreError extends Error {
  readonly code: 'not_found' | 'conflict';
  constructor(code: 'not_found' | 'conflict', message: string) {
    super(message);
    this.name = 'TrashRestoreError';
    this.code = code;
  }
}
