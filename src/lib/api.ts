import type {
  AdminAttemptRow,
  AdminLeaderboardResponse,
  AdminOverview,
  AdminQuiz,
  AdminStatus,
  AttemptStatus,
  AuditLogEntry,
  AssignParticipantToBatchRequest,
  AttemptQuestionAssignment,
  ConfirmChampionRequest,
  EvaluateTiebreakerAnswerRequest,
  FinalizeRound2QualificationRequest,
  ParticipantBatchAssignment,
  QuestionBankDifficultyStats,
  QuestionBankMetadata,
  QuestionBankPreview,
  Round1QualificationResult,
  Round1QualificationSummary,
  Round2LeaderboardEntry,
  Round2LeaderboardSummary,
  Round2QualificationEntry,
  SaveRound2LeaderboardRequest,
  StartTiebreakerSessionRequest,
  SubmitTiebreakerAnswerRequest,
  TiebreakerAnswer,
  TiebreakerParticipant,
  TiebreakerReserveQuestion,
  TiebreakerResult,
  TiebreakerSession,
  TrashItem,
  ImportCommitResponse,
  ImportPreviewResponse,
  ParticipantCounts,
  PoolSummary,
  PublicQuizSummary,
  QuizChannelConfig,
  QuizStatus,
  Role,
  StudentAttemptPayload,
  StudentProfile,
  StudentQuizItem,
  ViolationType,
} from '../types';

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  /** Seconds the server asked us to wait (from Retry-After), when present. */
  retryAfterSeconds?: number;

  constructor(message: string, status: number, data: Record<string, unknown> = {}, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// --- Resilience: retry with backoff -------------------------------------------------------------
// * 429 is returned before the server runs any handler logic, so retrying is safe for every method.
// * Network failures and 502/503/504 (e.g. a proxy restarting during a deploy) are retried only for
//   idempotent methods, so a non-idempotent call such as reporting a violation can never double-count.
// * We never sleep longer than MAX_RETRY_WAIT_MS: long lockouts (e.g. failed-login throttling) surface
//   immediately with the server's message instead of freezing the UI.
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 15_000;
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function backoffMs(attempt: number): number {
  const base = 500 * 2 ** attempt; // 500ms, 1s, 2s
  return base + Math.floor(Math.random() * base * 0.4); // jitter avoids a classroom retrying in lockstep
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  return Number.isFinite(secs) && secs >= 0 ? secs : undefined;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const idempotent = IDEMPOTENT_METHODS.has(method);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'AgentixQuiz',
    ...((options.headers as Record<string, string>) || {}),
  };

  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(path, {
        ...options,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch (networkError) {
      if (idempotent && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw networkError;
    }

    const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'));
    const retryable =
      response.status === 429 || (idempotent && [502, 503, 504].includes(response.status));
    if (retryable && attempt < MAX_RETRIES) {
      const waitMs = retryAfterSeconds !== undefined ? retryAfterSeconds * 1000 : backoffMs(attempt);
      if (waitMs <= MAX_RETRY_WAIT_MS) {
        await sleep(Math.max(waitMs, 250));
        continue;
      }
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const message =
        typeof payload.error === 'string' ? payload.error : `Request failed (${response.status}).`;
      throw new ApiError(message, response.status, payload, retryAfterSeconds);
    }
    return payload as T;
  }
}

export const api = {
  // Public & Session Auth (HttpOnly cookie managed exclusively by server)
  getPublicQuizzes: () => request<{ quizzes: PublicQuizSummary[] }>('/api/public/quizzes'),
  getAdminStatus: () => request<AdminStatus>('/api/auth/admin-status'),
  bootstrapAdmin: (password: string) =>
    request<{ role: Role; envManaged: boolean }>('/api/auth/admin/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  loginAdmin: (password: string) =>
    request<{ role: Role; envManaged: boolean }>('/api/auth/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  login: (specialId: string, receiptNumber?: string, pin?: string) =>
    request<{ role: Role; student?: StudentProfile; envManaged?: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ specialId, receiptNumber, pin }),
    }),
  loginStudent: (specialId: string, receiptNumber?: string, pin?: string) =>
    request<{ role: Role; student: StudentProfile }>('/api/auth/student/login', {
      method: 'POST',
      body: JSON.stringify({ specialId, receiptNumber, pin }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getMe: () =>
    request<{ role: Role; student?: StudentProfile; envManaged?: boolean }>('/api/auth/me'),

  // Candidate (strictly own-session only; no leaderboard, no answer keys, no other users)
  getStudentQuizzes: () => request<{ quizzes: StudentQuizItem[] }>('/api/student/quizzes'),
  startQuiz: (quizId: string, acknowledgedInstructions = false) =>
    request<{ attempt: StudentAttemptPayload }>(`/api/student/quizzes/${quizId}/start`, {
      method: 'POST',
      body: JSON.stringify({ acknowledgedInstructions }),
    }),
  getAttempt: (attemptId: string) =>
    request<{ attempt: StudentAttemptPayload }>(`/api/student/attempts/${attemptId}`),
  heartbeatAttempt: (attemptId: string) =>
    request<{ ok: boolean; status: AttemptStatus; serverNow: string }>(
      `/api/student/attempts/${attemptId}/heartbeat`,
      { method: 'POST' }
    ),
  saveAnswer: (attemptId: string, questionId: string, selectedOptionIndex: number) =>
    request<{ ok: boolean; serverNow: string }>(`/api/student/attempts/${attemptId}/answer`, {
      method: 'PUT',
      body: JSON.stringify({ questionId, selectedOptionIndex }),
    }),
  clearAnswer: (attemptId: string, questionId: string) =>
    request<{ ok: boolean; serverNow: string }>(
      `/api/student/attempts/${attemptId}/answer/${encodeURIComponent(questionId)}`,
      { method: 'DELETE' }
    ),
  reportViolation: (attemptId: string, type: ViolationType, detail: string) =>
    request<{
      cancelled?: boolean;
      autoSubmitted: boolean;
      status?: AttemptStatus;
      message?: string;
      violationCount: number;
      maxViolations: number;
      attempt?: StudentAttemptPayload;
    }>(`/api/student/attempts/${attemptId}/violation`, {
      method: 'POST',
      body: JSON.stringify({ type, detail }),
    }),
  submitAttempt: (
    attemptId: string,
    answers?: Record<string, number>,
    reason: 'manual' | 'timeout' | 'violation' = 'manual'
  ) =>
    request<{ attempt: StudentAttemptPayload }>(`/api/student/attempts/${attemptId}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers, reason }),
    }),

  // Administrator Only (strictly verified on server by requireAdmin)
  getAdminOverview: () => request<AdminOverview>('/api/admin/overview'),
  getQuestionBankSummary: () => request<PoolSummary>('/api/admin/question-bank/summary'),
  getAdminQuizzes: () =>
    request<{
      quizzes: AdminQuiz[];
      availableBankFiles?: string[];
      poolSummary?: PoolSummary;
    }>('/api/admin/quizzes'),
  createQuiz: (payload: {
    title: string;
    subject: string;
    description: string;
    status: QuizStatus;
    durationMinutes: number;
    maxViolations?: number;
    shuffleQuestions?: boolean;
    shuffleOptions?: boolean;
    showResultsAfterSubmit?: boolean;
    showLeaderboard?: boolean;
    allowRetake?: boolean;
    roundId?: string | null;
    config?: QuizChannelConfig;
    questions?: AdminQuiz['questions'];
  }) =>
    request<{ quiz: AdminQuiz }>('/api/admin/quizzes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateQuiz: (quizId: string, payload: Partial<AdminQuiz>) =>
    request<{ quiz: AdminQuiz }>(`/api/admin/quizzes/${quizId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  startQuizChannel: (quizId: string) =>
    request<{ quiz: AdminQuiz }>(`/api/admin/quizzes/${quizId}/start`, {
      method: 'PUT',
    }),
  extendQuizDeadline: (
    quizId: string,
    payload: { deadlineDateIst: string; deadlineTimeIst: string; reason: string }
  ) =>
    request<{ quiz: AdminQuiz }>(`/api/admin/quizzes/${quizId}/extend-deadline`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  duplicateQuiz: (quizId: string) =>
    request<{ quiz: AdminQuiz }>(`/api/admin/quizzes/${quizId}/duplicate`, {
      method: 'PUT',
    }),
  getAdminTrash: () => request<{ items: TrashItem[]; retentionDays: number }>('/api/admin/trash'),
  restoreTrashItem: (trashId: string) =>
    request<{ ok: boolean }>(`/api/admin/trash/${trashId}/restore`, { method: 'POST' }),
  purgeTrashItem: (trashId: string) =>
    request<{ ok: boolean }>(`/api/admin/trash/${trashId}`, { method: 'DELETE' }),
  deleteQuiz: (quizId: string) =>
    request<{ ok: boolean }>(`/api/admin/quizzes/${quizId}`, { method: 'DELETE' }),

  getAdminStudents: () =>
    request<{
      students: StudentProfile[];
      counts: ParticipantCounts;
    }>('/api/admin/students'),
  createStudent: (payload: {
    specialId: string;
    name?: string;
    receiptNumber?: string;
    registrationNumber?: string;
    branch?: string;
    year?: string;
    classroom?: string;
    batchId?: string;
    pin?: string;
  }) =>
    request<{ student: StudentProfile }>('/api/admin/students', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateStudent: (
    studentId: string,
    payload: {
      specialId?: string;
      name?: string;
      receiptNumber?: string;
      registrationNumber?: string;
      branch?: string;
      year?: string;
      classroom?: string;
      batchId?: string;
      active?: boolean;
      pin?: string;
      clearPin?: boolean;
    }
  ) =>
    request<{ student: StudentProfile }>(`/api/admin/students/${studentId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  releaseStudentSession: (studentId: string) =>
    request<{ ok: boolean }>(`/api/admin/students/${studentId}/release-session`, {
      method: 'POST',
    }),
  authorizeStudentRetake: (studentId: string, quizId: string, reason?: string) =>
    request<{ authorization: { id: string } }>(
      `/api/admin/students/${studentId}/authorize-retake`,
      {
        method: 'PUT',
        body: JSON.stringify({ quizId, reason }),
      }
    ),
  getAdminAuditLogs: (limit = 200) =>
    request<{ logs: AuditLogEntry[] }>(`/api/admin/audit-logs?limit=${limit}`),
  previewParticipantImport: (filename: string, contentBase64: string) =>
    request<ImportPreviewResponse>('/api/admin/students/import/preview', {
      method: 'POST',
      body: JSON.stringify({ filename, contentBase64 }),
    }),
  commitParticipantImport: (payload: {
    filename: string;
    contentBase64: string;
    skipDuplicates: boolean;
    allowPartial: boolean;
  }) =>
    request<ImportCommitResponse>('/api/admin/students/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteStudent: (studentId: string) =>
    request<{ ok: boolean }>(`/api/admin/students/${studentId}`, { method: 'DELETE' }),

  getAdminAttempts: (params?: {
    quizId?: string;
    status?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.quizId) query.set('quizId', params.quizId);
    if (params?.status) query.set('status', params.status);
    if (params?.search) query.set('search', params.search);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    if (params?.offset !== undefined) query.set('offset', String(params.offset));
    const qs = query.toString();
    return request<{ attempts: AdminAttemptRow[]; total: number; limit: number; offset: number }>(
      `/api/admin/attempts${qs ? `?${qs}` : ''}`
    );
  },
  forceSubmitAttempt: (attemptId: string) =>
    request<{ attempt: AdminAttemptRow }>(`/api/admin/attempts/${attemptId}/force-submit`, {
      method: 'POST',
    }),
  releaseAttemptSession: (attemptId: string) =>
    request<{ ok: boolean }>(`/api/admin/attempts/${attemptId}/release-session`, {
      method: 'POST',
    }),
  reconductAttempt: (attemptId: string) =>
    request<{
      reconducted: boolean;
      attemptId: string;
      studentId: string;
      quizId: string;
      nextAttemptNumber: number;
    }>(`/api/admin/attempts/${attemptId}/reconduct`, {
      method: 'POST',
    }),
  deleteAttempt: (attemptId: string) =>
    request<{ ok: boolean }>(`/api/admin/attempts/${attemptId}`, { method: 'DELETE' }),

  getAdminLeaderboard: (quizId: string, limit?: number) =>
    request<AdminLeaderboardResponse>(
      `/api/admin/quizzes/${quizId}/leaderboard${limit !== undefined ? `?limit=${limit}` : ''}`
    ),

  changeAdminPassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/admin/settings/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  // --- Question Bank Management ---
  getQuestionBanks: () =>
    request<{ banks: QuestionBankMetadata[] }>('/api/admin/question-banks'),
  previewQuestionBank: (filename: string, contentBase64: string) =>
    request<QuestionBankPreview>('/api/admin/question-bank/upload', {
      method: 'POST',
      body: JSON.stringify({ filename, contentBase64 }),
    }),
  saveQuestionBank: (payload: {
    filename: string;
    contentBase64: string;
    roundId?: string | null;
    roundLabel?: 'round_1' | 'round_2' | null;
    replace?: boolean;
  }) =>
    request<{ bank: QuestionBankMetadata }>('/api/admin/question-banks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteQuestionBank: (bankId: string) =>
    request<{ ok: boolean }>(`/api/admin/question-banks/${bankId}`, {
      method: 'DELETE',
    }),
  assignBankToRound: (payload: {
    bankId: string;
    roundId: string;
    roundLabel: 'round_1' | 'round_2';
  }) =>
    request<{ bank: QuestionBankMetadata }>('/api/admin/question-banks/assign-round', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Round 1 Batch Management ---
  assignParticipantToBatch: (payload: AssignParticipantToBatchRequest) =>
    request<{ assignment: ParticipantBatchAssignment }>(
      '/api/admin/round1/assign-batch',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  getParticipantBatch: (participantId: string) =>
    request<{ assignment: ParticipantBatchAssignment | null }>(
      `/api/admin/round1/participant/${participantId}/batch`
    ),
  listParticipantsByBatch: (batchId: 'batch_1' | 'batch_2') =>
    request<{
      participants: StudentProfile[];
      batchId: string;
    }>(`/api/admin/round1/batch/${batchId}/participants`),

  // --- Round 1 Qualification ---
  getRound1Qualification: () =>
    request<Round1QualificationSummary>(
      '/api/admin/round1/qualification'
    ),

  // --- Round 2 Qualification ---
  getRound2Qualification: () =>
    request<Round2QualificationEntry[]>('/api/admin/round2/qualification'),
  setRound2Qualification: (payload: {
    studentId: string; round1Rank: number; round1Score: number; qualifiedBy: string;
  }) =>
    request<{ ok: boolean }>('/api/admin/round2/qualification', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  isRound2Qualified: (studentId: string) =>
    request<{ qualified: boolean }>(
      `/api/admin/round2/qualified/${studentId}`
    ),
  listRound2QualifiedStudentIds: () =>
    request<{ studentIds: string[] }>('/api/admin/round2/qualified-students'),
  removeRound2Qualification: (studentId: string) =>
    request<{ ok: boolean }>(`/api/admin/round2/qualification/${encodeURIComponent(studentId)}`, {
      method: 'DELETE',
    }),
  finalizeRound2Qualification: (payload: FinalizeRound2QualificationRequest) =>
    request<{ ok: boolean; lockMode?: 'column' | 'memory' }>('/api/admin/round2/qualification/finalize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --- Round 2 Leaderboard ---
  getRound2Leaderboard: (roundId?: string) =>
    request<Round2LeaderboardSummary>(
      roundId ? `/api/admin/round2/leaderboard/${encodeURIComponent(roundId)}` : '/api/admin/round2/leaderboard'
    ),
  fetchCombinedLeaderboard: async (): Promise<CombinedLeaderboardRow[]> => {
    const res = await request<{ rows: CombinedLeaderboardRow[]; generatedAt: string }>(
      '/api/admin/combined-leaderboard'
    );
    return res.rows;
  },
  saveRound2Leaderboard: (payload: SaveRound2LeaderboardRequest) =>
    request<{ ok: boolean }>('/api/admin/round2/leaderboard', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteRound2Leaderboard: (roundId: string) =>
    request<{ ok: boolean }>(`/api/admin/round2/leaderboard/${roundId}`, {
      method: 'DELETE',
    }),

  // --- Championship Tie-Breaker ---
  getTiebreakerReserveQuestions: () =>
    request<{ questions: TiebreakerReserveQuestion[] }>('/api/admin/tiebreaker/reserve-questions'),
  saveTiebreakerReserveQuestion: (payload: {
    prompt: string; correctAnswer: string; points?: number; negativePoints?: number; category?: string;
  }) =>
    request<{ question: TiebreakerReserveQuestion }>('/api/admin/tiebreaker/reserve-questions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  startTiebreakerSession: (payload: StartTiebreakerSessionRequest) =>
    request<{ sessionId: string; status: string }>('/api/admin/tiebreaker/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getTiebreakerSession: (sessionId: string) =>
    request<TiebreakerSession>(`/api/admin/tiebreaker/sessions/${sessionId}`),
  listTiebreakerSessions: (roundId?: string) =>
    request<{ sessions: TiebreakerSession[] }>(
      `/api/admin/tiebreaker/sessions${roundId ? `?roundId=${roundId}` : ''}`
    ),
  getTiebreakerParticipants: (sessionId: string) =>
    request<{ participants: TiebreakerParticipant[] }>(
      `/api/admin/tiebreaker/sessions/${sessionId}/participants`
    ),
  submitTiebreakerAnswer: (payload: SubmitTiebreakerAnswerRequest) =>
    request<{ id: string }>('/api/admin/tiebreaker/answers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  evaluateTiebreakerAnswer: (payload: { sessionId: string; participantId: string; questionIndex: number }) =>
    request<{ score: number; correctCount: number; incorrectCount: number; isCorrect: boolean; pointsAwarded: number }>(
      '/api/admin/tiebreaker/answers/evaluate',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  getTiebreakerAnswers: (sessionId: string) =>
    request<{ answers: TiebreakerAnswer[] }>(
      `/api/admin/tiebreaker/sessions/${sessionId}/answers`
    ),
  advanceTiebreakerQuestion: (sessionId: string) =>
    request<{ sessionId: string; nextQuestionIndex: number; suddenDeathMode: boolean }>(
      `/api/admin/tiebreaker/sessions/${sessionId}/advance`,
      { method: 'POST' }
    ),
  confirmTiebreakerChampion: (payload: ConfirmChampionRequest) =>
    request<{ ok: boolean; champion: { studentId: string; score: number; name?: string } }>(
      '/api/admin/tiebreaker/champion',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  cancelTiebreakerSession: (sessionId: string, resolvedBy: string) =>
    request<{ ok: boolean }>(
      `/api/admin/tiebreaker/sessions/${sessionId}/cancel`,
      { method: 'POST', body: JSON.stringify({ resolvedBy }) }
    ),
  getTiebreakerResults: (roundId?: string) =>
    request<{ results: TiebreakerResult[] }>(
      `/api/admin/tiebreaker/results${roundId ? `?roundId=${roundId}` : ''}`
    ),
};

export type { QuestionBankMetadata, QuestionBankPreview, QuestionBankDifficultyStats };

export interface CombinedLeaderboardRound {
  score: number;
  timeMs: number;
  violations: number;
  submittedAt: string;
}

export interface CombinedLeaderboardRow {
  participantId: string;
  participantName: string;
  participantCode: string;
  round1: CombinedLeaderboardRound | null;
  round2: CombinedLeaderboardRound | null;
  combinedScore: number;
  totalTimeMs: number;
  totalViolations: number;
  lastSubmissionAt: string | null;
  rank: number;
  tiedWith: string[];
}

export async function fetchCombinedLeaderboard(): Promise<CombinedLeaderboardRow[]> {
  return api.fetchCombinedLeaderboard();
}

// --- Formatting Helpers ---

export function formatTimer(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatDurationCompact(totalSeconds: number): string {
  const clamped = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatViolationType(type: ViolationType): string {
  switch (type) {
    case 'TAB_SWITCH':
      return 'Tab Switch';
    case 'WINDOW_BLUR':
      return 'Window Focus Lost';
    case 'FULLSCREEN_EXIT':
      return 'Exited Fullscreen';
    case 'SHORTCUT_BLOCKED':
      return 'Restricted Shortcut';
    case 'CONTEXT_MENU':
      return 'Right-Click Blocked';
    case 'COPY_PASTE':
      return 'Copy/Paste Blocked';
    default:
      return type;
  }
}

export function formatAttemptStatus(status: AttemptStatus): {
  label: string;
  tone: 'neutral' | 'nominal' | 'warning' | 'critical';
} {
  switch (status) {
    case 'in_progress':
      return { label: 'In progress', tone: 'neutral' };
    case 'submitted':
      return { label: 'Submitted', tone: 'nominal' };
    case 'auto_submitted':
      return { label: 'Time expired', tone: 'warning' };
    case 'flagged_submitted':
      return { label: 'Auto-submitted (violations)', tone: 'critical' };
    case 'cancelled':
      return { label: 'Cancelled — Tab Switch', tone: 'critical' };
    default:
      return { label: String(status), tone: 'neutral' };
  }
}

export function formatSubmissionReason(reason?: string | null): string {
  switch (reason) {
    case 'manual':
      return 'Submitted by participant';
    case 'timeout':
      return 'Individual timer expired (auto-submitted)';
    case 'global_deadline':
      return 'Global examination deadline reached (auto-submitted)';
    case 'disconnect':
      return 'Disconnected — recovery disabled (auto-submitted)';
    case 'violation':
      return 'Violation limit reached (auto-submitted)';
    case 'admin_force_submit':
      return 'Submitted by administrator';
    default:
      return 'Final submission recorded';
  }
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escapeCell = (cell: string | number) => {
    const str = String(cell ?? '');
    const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${neutralized.replaceAll('"', '""')}"`;
  };
  const csv = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
