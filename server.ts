import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import compression from 'compression';
import express from 'express';
import {
  SupabaseQuizDatabase,
  type AttemptStatus,
  type PersistedSession,
  type QuizStatus,
  type RetakeAuthorization,
  type StoredAttempt,
  type StoredParticipant,
  type StoredQuestion,
  type StoredQuiz,
  type ViolationType,
} from './server/supabaseDb.ts';
import { QuizDatabase } from './server/db.ts';
import {
  buildTemplateCsv,
  buildTemplateXlsxBuffer,
  parseUploadToMatrix,
  validateParticipantMatrix,
} from './server/participantImport.ts';
import {
  BUNDLED_BANKS_DIR,
  DIFFICULTY_TIERS,
  getQuestionBanksDir,
  seedBundledQuestionBanks,
  sanitizeBankFilename,
  type BankQuestion,
  type DifficultyTier,
  type LoadedQuestionBank,
  type QuestionDifficulty,
} from './server/questionBank.ts';
import {
  computeMarkingBounds,
  createDefaultQuizConfig,
  getEligiblePool,
  getQuestionMarks,
  isParticipantEligible,
  istToUtcIso,
  normalizeQuizConfig,
  roundMark,
  selectQuestionsForAttempt,
  expectedQuestionCount,
  validateChannelConfig,
  type QuizChannelConfig,
} from './server/quizConfig.ts';
import {
  adminPasswordProblem,
  config,
  validateRuntimeConfig,
} from './server/config.ts';
import { log } from './server/logger.ts';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { RateLimiter } from './server/rateLimit.ts';
import { loadStaticAssets } from './server/staticAssets.ts';
import { TrashRestoreError } from './server/dbTypes.ts';
import { defaultBackupDir, startBackupScheduler } from './server/backup.ts';

const PORT = config.port;
const SESSION_COOKIE_NAME = 'agentix_session';
const SESSION_TTL_MS = config.sessionTtlMs; // 12 hours
const SESSION_TOUCH_INTERVAL_MS = 10_000;
const lastTouchAt = new Map<string, number>();
const ACTIVE_SESSION_LOCK_MS = 45_000; // 45s live heartbeat window prevents simultaneous dual-device exams

// --- Session cache to reduce DB load on every authenticated request ---
const SESSION_CACHE_TTL_MS = 5_000; // Cache sessions for 5 seconds
const sessionCache = new Map<string, { record: PersistedSession; expiresAt: number }>();
const SESSION_CACHE_MAX_SIZE = 10_000;

function evictAdminSessionsFromCache(): void {
  for (const [hash, entry] of sessionCache) {
    if (entry.record.role === 'admin') sessionCache.delete(hash);
  }
}

function evictStudentSessionsFromCache(studentId: string): void {
  for (const [hash, entry] of sessionCache) {
    if (entry.record.studentId === studentId) sessionCache.delete(hash);
  }
}

// --- SQLite write queue to serialize writes (SQLite single-writer limitation) ---
type WriteFn = () => Promise<void>;
const writeQueue: WriteFn[] = [];
let writeQueueProcessing = false;
async function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    writeQueue.push(async () => {
      try { resolve(await fn()); } catch (err) { reject(err); }
    });
    if (!writeQueueProcessing) processWriteQueue();
  });
}
async function processWriteQueue(): Promise<void> {
  if (writeQueueProcessing) return;
  writeQueueProcessing = true;
  while (writeQueue.length > 0) {
    const fn = writeQueue.shift()!;
    await fn();
  }
  writeQueueProcessing = false;
}

const VALID_VIOLATION_TYPES = new Set<ViolationType>([
  'TAB_SWITCH',
  'WINDOW_BLUR',
  'FULLSCREEN_EXIT',
  'SHORTCUT_BLOCKED',
  'CONTEXT_MENU',
  'COPY_PASTE',
]);

declare global {
  namespace Express {
    interface Request {
      auth?: {
        role: 'admin' | 'student';
        studentId?: string;
        expiresAt: number;
      };
      sessionTokenHash?: string;
      authSource?: 'cookie' | 'bearer';
      requestId?: string;
    }
  }
}

// --- Persistent SQLite Database (metadata, participants, sessions, attempts, violations only) ---
// --- Persistent Database (SQLite or Supabase PostgreSQL) ---
const database =
  config.dbDriver === 'supabase'
    ? new SupabaseQuizDatabase()
    : new QuizDatabase();
// --- Server-side JSON Question Bank Store (zero DB queries for questions) ---
const questionBanks = database.questionBanks;

// --- Security & Validation Helpers ---

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(password, salt, keyBuf.length);
    return keyBuf.length === derived.length && crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

function safeCompareStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getEnvAdminPasscode(): string {
  const value = process.env.ADMIN_PASSCODE;
  return typeof value === 'string' ? value.trim() : '';
}

function getAdminLoginId(): string {
  const value = process.env.ADMIN_LOGIN_ID;
  const cleaned = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return cleaned || 'ADMIN';
}

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isHttpsRequest(req: express.Request): boolean {
  // In "auto" Secure mode we only mark the cookie Secure when the direct connection is TLS.
  // We deliberately ignore x-forwarded-proto here because a misconfigured proxy can mark the
  // cookie Secure while the browser is on plain HTTP, causing the browser to never send it back
  // and producing 401s on every authenticated request.
  return req.secure;
}

function cookieAttributes(req: express.Request): string[] {
  const secure =
    config.cookieSecure === 'always' ? true : config.cookieSecure === 'never' ? false : isHttpsRequest(req);
  const attrs: string[] = ['Path=/', 'HttpOnly'];
  if (config.cookieSameSite === 'None') {
    // SameSite=None is only valid together with Secure (embedding scenario); otherwise fall back to Lax.
    if (secure) attrs.push('Secure', 'SameSite=None', 'Partitioned');
    else attrs.push('SameSite=Lax');
  } else {
    if (secure) attrs.push('Secure');
    attrs.push(`SameSite=${config.cookieSameSite}`);
  }
  return attrs;
}

function setSessionCookie(req: express.Request, res: express.Response, rawToken: string) {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    [`${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`, ...cookieAttributes(req), `Max-Age=${maxAgeSec}`].join('; ')
  );
}

function clearSessionCookie(req: express.Request, res: express.Response) {
  res.setHeader('Set-Cookie', [`${SESSION_COOKIE_NAME}=`, ...cookieAttributes(req), 'Max-Age=0'].join('; '));
}

function verifyCsrfForCookieMutation(req: express.Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  if (req.authSource !== 'cookie') return true;

  const customHeader = req.headers['x-requested-with'];
  if (typeof customHeader === 'string' && customHeader === 'AgentixQuiz') {
    return true;
  }

  const origin = req.headers.origin;
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  if (typeof origin === 'string' && typeof hostHeader === 'string') {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const expectedHost = hostHeader.split(',')[0].trim().toLowerCase();
      return originHost === expectedHost;
    } catch {
      return false;
    }
  }
  return false;
}

// --- Rate Limiting ---
// Login limiters count FAILURES only, so a classroom of students behind one campus NAT address can
// all sign in at once, while guessing attacks are throttled per participant ID and per address.
const loginLimiter = new RateLimiter();
// Authenticated API traffic is limited per SESSION (never per IP) for the same NAT reason.
const sessionLimiter = new RateLimiter(100_000);

const STUDENT_FAIL_WINDOW_MS = 5 * 60_000;
const STUDENT_FAIL_PER_ID = 8;
const STUDENT_FAIL_PER_IP = 400;
const ADMIN_FAIL_WINDOW_MS = 10 * 60_000;
const ADMIN_FAIL_PER_IP = 10;
const ADMIN_FAIL_GLOBAL = 60;
const SESSION_REQS_PER_MIN_STUDENT = 300;
const SESSION_REQS_PER_MIN_ADMIN = 1200;

function sendLoginRateLimited(res: express.Response, retryAfterSeconds: number) {
  const secs = Math.max(1, retryAfterSeconds);
  res.setHeader('Retry-After', String(secs));
  const mins = Math.ceil(secs / 60);
  res.status(429).json({
    error: `Too many failed sign-in attempts. Please wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`,
  });
}

function clientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/** Records an administrator-relevant event in the tamper-evident audit trail. */
async function audit(
  action: string,
  fields: {
    reason?: string;
    targetStudentId?: string | null;
    targetSpecialId?: string | null;
    quizId?: string | null;
    attemptId?: string | null;
    metadata?: Record<string, unknown>;
    actor?: string;
  } = {}
): Promise<void> {
  try {
    await database.insertAuditLog({ action, actor: fields.actor ?? getAdminLoginId(), ...fields });
  } catch (err) {
    log.error('failed to write audit log', err, { action });
  }
}

// --- Persistent Server Session Helpers ---

async function createPersistentSession(record: { role: 'admin' | 'student'; studentId?: string }): Promise<{
  rawToken: string;
  tokenHash: string;
}> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  await enqueueWrite(async () => {
    await database.insertSession({
      tokenHash,
      role: record.role,
      studentId: record.studentId ?? null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
  });
  return { rawToken, tokenHash };
}

/**
 * Checks whether an in-progress attempt is actively locked by a DIFFERENT live session.
 * Returns true if blocked (simultaneous dual-device attempt detected).
 */
async function isAttemptLockedByOtherSession(
  attempt: StoredAttempt,
  currentSessionHash: string | null
): Promise<boolean> {
  if (attempt.status !== 'in_progress') return false;
  if (!attempt.activeSessionHash) return false;
  if (currentSessionHash && attempt.activeSessionHash === currentSessionHash) return false;

  const ownerSession = await database.findSession(attempt.activeSessionHash);
  if (!ownerSession) return false;

  return Date.now() - ownerSession.lastSeenAt < ACTIVE_SESSION_LOCK_MS;
}

// --- Domain Helpers (Server-Side Question Bank Allocation & Grading) ---

function getQuizBank(quiz: StoredQuiz): LoadedQuestionBank {
  return questionBanks.load(quiz.questionBankFile);
}

function getAttemptQuestions(attempt: StoredAttempt, quiz: StoredQuiz): BankQuestion[] {
  const assigned: BankQuestion[] = [];
  const seen = new Set<string>();
  const sources = attempt.questionSources || {};
  for (const qId of attempt.questionOrder) {
    if (seen.has(qId)) continue;
    const preferredFile = sources[qId] || quiz.questionBankFile;
    const question = questionBanks.findQuestion(qId, preferredFile);
    if (question) {
      seen.add(qId);
      assigned.push(question);
    }
  }
  return assigned;
}

function getEffectiveQuestionCount(quiz: StoredQuiz, bank: LoadedQuestionBank): number {
  const cfgCount = quiz.config?.retrieval?.questionCount;
  if (quiz.config?.retrieval?.mode === 'difficulty_balanced') {
    const dc = quiz.config.retrieval.difficultyCounts;
    const sum = dc.basic + dc.intermediate + dc.hard + dc.very_hard;
    if (sum > 0) return sum;
  }
  if (typeof cfgCount === 'number' && cfgCount > 0) {
    return cfgCount;
  }
  const alloc = quiz.allocateCount ?? bank.allocateCount;
  if (alloc && alloc < bank.questions.length) {
    return alloc;
  }
  return bank.questions.length;
}

function getEffectiveTotalPoints(quiz: StoredQuiz, _bank: LoadedQuestionBank): number {
  return computeMarkingBounds(quiz.config).maxMarks;
}

function recordUnsynchronizedResponse(
  attempt: StoredAttempt,
  questionId: string,
  selectedOptionIndex: number | null,
  reason: string
): void {
  if (!Array.isArray(attempt.unsynchronizedResponses)) {
    attempt.unsynchronizedResponses = [];
  }
  if (attempt.unsynchronizedResponses.length < 100) {
    attempt.unsynchronizedResponses.push({
      questionId: questionId.slice(0, 80),
      selectedOptionIndex:
        typeof selectedOptionIndex === 'number' && Number.isInteger(selectedOptionIndex)
          ? selectedOptionIndex
          : null,
      receivedAt: new Date().toISOString(),
      reason: reason.slice(0, 120),
    });
  }
  attempt.hasUnsynchronized = true;
}

function gradeAttempt(
  attempt: StoredAttempt,
  quiz: StoredQuiz,
  finalStatus: AttemptStatus,
  submissionReason: 'manual' | 'timeout' | 'global_deadline' | 'violation' | 'disconnect' | 'admin_force_submit' = 'manual'
): StoredAttempt {
  const nowMs = Date.now();
  const expiresAtMs = new Date(attempt.expiresAt).getTime();
  const submittedAtMs = Number.isFinite(expiresAtMs) ? Math.min(nowMs, expiresAtMs) : nowMs;
  const startedAtMs = new Date(attempt.startedAt).getTime();
  const elapsedSeconds = Math.max(1, Math.round((submittedAtMs - startedAtMs) / 1000));
  const assignedQuestions = getAttemptQuestions(attempt, quiz);
  const marking = quiz.config.marking;

  let maxPossible = 0;
  let rawScore = 0;
  for (const question of assignedQuestions) {
    const qMarks = getQuestionMarks(question, marking);
    maxPossible += qMarks.positive;
    const selected = attempt.answers[question.id];
    if (typeof selected !== 'number') {
      rawScore += qMarks.unanswered;
    } else if (selected === question.correctOptionIndex) {
      rawScore += qMarks.positive;
    } else {
      rawScore -= qMarks.negative;
    }
  }

  const totalPoints = assignedQuestions.length > 0 ? roundMark(maxPossible) : attempt.totalPoints;
  const finalScore = roundMark(
    marking.allowNegativeFinalScore ? rawScore : Math.max(0, rawScore)
  );
  const accuracy =
    totalPoints > 0 ? Math.max(0, Math.min(100, Math.round((finalScore / totalPoints) * 100))) : 0;

  attempt.status = finalStatus;
  attempt.submissionReason = submissionReason;
  attempt.violationCount = Math.max(attempt.violationCount ?? 0, attempt.violations.length);
  attempt.submittedAt = new Date(submittedAtMs).toISOString();
  attempt.elapsedSeconds = elapsedSeconds;
  attempt.score = finalScore;
  attempt.totalPoints = totalPoints;
  attempt.accuracy = accuracy;
  attempt.activeSessionHash = null;
  invalidateCombinedLeaderboardCache();
  return attempt;
}

async function finalizeIfExpired(attempt: StoredAttempt, quiz: StoredQuiz): Promise<boolean> {
  if (attempt.status !== 'in_progress') return false;
  const nowMs = Date.now();
  const attemptExpMs = new Date(attempt.expiresAt).getTime();
  const globalExpMs = quiz.globalDeadlineUtc ? new Date(quiz.globalDeadlineUtc).getTime() : Infinity;
  const effectiveExpMs = Math.min(attemptExpMs, globalExpMs);
  if (nowMs >= effectiveExpMs) {
    const reason = globalExpMs <= attemptExpMs ? 'global_deadline' : 'timeout';
    if (attempt.expiresAt !== new Date(effectiveExpMs).toISOString()) {
      attempt.expiresAt = new Date(effectiveExpMs).toISOString();
    }
    gradeAttempt(attempt, quiz, 'auto_submitted', reason);
    await database.updateAttempt(attempt);
    return true;
  }
  return false;
}

async function finalizeAllExpiredAttempts(): Promise<void> {
  // SQLite tells us which attempts are past their deadline; only those are loaded and graded.
  const expired = await database.listExpiredInProgressAttempts(new Date().toISOString());
  if (expired.length === 0) return;
  const quizzesById = new Map((await database.listQuizzes()).map((q) => [q.id, q]));
  for (const att of expired) {
    const q = quizzesById.get(att.quizId);
    if (q) await finalizeIfExpired(att, q);
  }
}

interface TierStat {
  correct: number;
  wrong: number;
  unanswered: number;
  total: number;
}

/** Correct / wrong / unanswered counts per difficulty tier for one finished attempt. */
function computeTierBreakdown(attempt: StoredAttempt, quiz: StoredQuiz): Record<DifficultyTier, TierStat> {
  const out = {} as Record<DifficultyTier, TierStat>;
  for (const tier of DIFFICULTY_TIERS) out[tier] = { correct: 0, wrong: 0, unanswered: 0, total: 0 };
  for (const q of getAttemptQuestions(attempt, quiz)) {
    const stat = out[q.difficultyTier];
    stat.total += 1;
    const chosen = attempt.answers[q.id];
    if (typeof chosen !== 'number') stat.unanswered += 1;
    else if (chosen === q.correctOptionIndex) stat.correct += 1;
    else stat.wrong += 1;
  }
  return out;
}

const PODIUM_TITLES = ['winner', 'first_runner_up', 'second_runner_up'] as const;

const LEADERBOARD_CACHE_MAX_AGE_MS = 15_000;
const leaderboardCache = new Map<
  string,
  { fingerprint: string; builtAt: number; value: Awaited<ReturnType<typeof buildLeaderboard>> }
>();

type RankedCombinedRow = {
  participantId: string;
  participantName: string;
  participantCode: string;
  round1: { score: number; timeMs: number; violations: number; submittedAt: string } | null;
  round2: { score: number; timeMs: number; violations: number; submittedAt: string } | null;
  combinedScore: number;
  totalTimeMs: number;
  totalViolations: number;
  lastSubmissionAt: string | null;
  rank: number;
  tiedWith: string[];
};

let combinedLeaderboardCache: { builtAt: number; generatedAt: string; rows: RankedCombinedRow[] } | null = null;

function invalidateCombinedLeaderboardCache(): void {
  combinedLeaderboardCache = null;
}

async function getCombinedLeaderboardCached(): Promise<{ rows: RankedCombinedRow[]; generatedAt: string }> {
  if (combinedLeaderboardCache && Date.now() - combinedLeaderboardCache.builtAt < LEADERBOARD_CACHE_MAX_AGE_MS) {
    return { rows: combinedLeaderboardCache.rows, generatedAt: combinedLeaderboardCache.generatedAt };
  }
  const raw = await database.getCombinedLeaderboardData();
  raw.sort((a, b) => {
    if (b.combinedScore !== a.combinedScore) return b.combinedScore - a.combinedScore;
    if (a.totalTimeMs !== b.totalTimeMs) return a.totalTimeMs - b.totalTimeMs;
    if (a.totalViolations !== b.totalViolations) return a.totalViolations - b.totalViolations;
    const at = a.lastSubmissionAt ?? '\uffff';
    const bt = b.lastSubmissionAt ?? '\uffff';
    return at.localeCompare(bt);
  });

  // Equal rank on exact tie (same combinedScore + totalTimeMs + totalViolations)
  const rows: RankedCombinedRow[] = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (
      j < raw.length &&
      raw[j].combinedScore === raw[i].combinedScore &&
      raw[j].totalTimeMs === raw[i].totalTimeMs &&
      raw[j].totalViolations === raw[i].totalViolations
    ) {
      j++;
    }
    const rank = i + 1;
    const groupIds = raw.slice(i, j).map((r) => r.participantId);
    for (let k = i; k < j; k++) {
      rows.push({
        ...raw[k],
        rank,
        tiedWith: groupIds.length > 1 ? groupIds.filter((id) => id !== raw[k].participantId) : [],
      });
    }
    i = j;
  }

  const generatedAt = new Date().toISOString();
  combinedLeaderboardCache = { builtAt: Date.now(), generatedAt, rows };
  return { rows, generatedAt };
}

/**
 * The standings only change when an attempt finishes (or a participant/quiz is edited). Building them is
 * the most expensive admin computation (grading breakdowns for every ranked attempt), and several admin
 * screens poll it every few seconds, so reuse the result until a cheap SQL fingerprint says it is stale.
 */
async function getLeaderboardCached(quizId: string) {
  await finalizeAllExpiredAttempts();
  const fingerprint = await database.getLeaderboardFingerprint(quizId);
  const hit = leaderboardCache.get(quizId);
  if (hit && hit.fingerprint === fingerprint && Date.now() - hit.builtAt < LEADERBOARD_CACHE_MAX_AGE_MS) {
    return hit.value;
  }
  const value = await buildLeaderboard(quizId);
  leaderboardCache.set(quizId, {
    fingerprint: await database.getLeaderboardFingerprint(quizId),
    builtAt: Date.now(),
    value,
  });
  if (leaderboardCache.size > 50) leaderboardCache.delete(leaderboardCache.keys().next().value as string);
  return value;
}

async function buildLeaderboard(quizId: string) {
  const quiz = await database.getQuizById(quizId);
  if (!quiz) return [];

  const quizAttempts = await database.listAttemptsByQuiz(quizId);
  for (const att of quizAttempts) {
    if (att.status === 'in_progress') await finalizeIfExpired(att, quiz);
  }

  const participantsById = new Map((await database.listParticipants()).map((s) => [s.id, s]));
  const bestByStudent = new Map<string, StoredAttempt>();

  for (const att of quizAttempts) {
    if (att.isSuperseded) continue;
    if (att.status === 'in_progress' || att.status === 'cancelled') continue;
    const student = participantsById.get(att.studentId);
    if (!student) continue;
    const prev = bestByStudent.get(att.studentId);
    if (!prev) {
      bestByStudent.set(att.studentId, att);
    } else if (
      att.score > prev.score ||
      (att.score === prev.score && att.elapsedSeconds < prev.elapsedSeconds) ||
      (att.score === prev.score && att.elapsedSeconds === prev.elapsedSeconds && att.violations.length < prev.violations.length)
    ) {
      bestByStudent.set(att.studentId, att);
    }
  }

  const sorted = Array.from(bestByStudent.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.elapsedSeconds !== b.elapsedSeconds) return a.elapsedSeconds - b.elapsedSeconds;
    if (a.violations.length !== b.violations.length) return a.violations.length - b.violations.length;
    return (a.submittedAt || '').localeCompare(b.submittedAt || '');
  });

  return sorted.map((att, idx) => {
    const student = participantsById.get(att.studentId)!;
    // Why does this participant sit below the one above them? (Gives the admin an auditable tie-break trail.)
    let decidedBy: 'score' | 'time' | 'violations' | 'submission_order' | null = null;
    if (idx > 0) {
      const prev = sorted[idx - 1];
      if (prev.score !== att.score) decidedBy = 'score';
      else if (prev.elapsedSeconds !== att.elapsedSeconds) decidedBy = 'time';
      else if (prev.violations.length !== att.violations.length) decidedBy = 'violations';
      else decidedBy = 'submission_order';
    }
    const next = sorted[idx + 1];
    const prevAttempt = idx > 0 ? sorted[idx - 1] : null;
    const tiedOnScore =
      (prevAttempt !== null && prevAttempt.score === att.score) || (next !== undefined && next.score === att.score);
    return {
      title: idx < PODIUM_TITLES.length ? PODIUM_TITLES[idx] : null,
      decidedBy,
      tiedOnScore,
      flagged: att.status === 'flagged_submitted' || att.violations.length > 0,
      tiers: computeTierBreakdown(att, quiz),
      rank: idx + 1,
      attemptId: att.id,
      studentId: student.id,
      specialId: student.specialId,
      name: student.name,
      registrationNumber: student.registrationNumber,
      branch: student.branch,
      year: student.year,
      classroom: student.classroom,
      section: student.classroom || student.section || student.branch,
      score: att.score,
      totalPoints: att.totalPoints,
      accuracy: att.accuracy,
      elapsedSeconds: att.elapsedSeconds,
      violationCount: att.violations.length,
      status: att.status,
      submittedAt: att.submittedAt,
    };
  });
}

// Strict zero-leakage serializer for participants: sends ONLY assigned questions and options.
// Correct answers and explanations are NEVER included unless BOTH marks and answer review
// are explicitly published by the administrator and the attempt is completed.
function serializeAttemptForStudent(attempt: StoredAttempt, quiz: StoredQuiz) {
  const orderedQuestions = getAttemptQuestions(attempt, quiz);
  const isInProgress = attempt.status === 'in_progress';
  const features = quiz.config.features;
  const marking = quiz.config.marking;

  const studentQuestions = isInProgress
    ? orderedQuestions.map((q) => {
        const optOrder =
          attempt.optionOrders[q.id] && attempt.optionOrders[q.id].length === q.options.length
            ? attempt.optionOrders[q.id]
            : q.options.map((_, i) => i);
        const qMarks = getQuestionMarks(q, marking);
        return {
          id: q.id,
          prompt: q.prompt,
          options: optOrder.map((origIdx) => q.options[origIdx] ?? ''),
          points: qMarks.positive,
          negativePoints: qMarks.negative,
          difficultyTier: marking.mode === 'difficulty' ? q.difficultyTier : undefined,
        };
      })
    : [];

  const displayedAnswers: Record<string, number> = {};
  if (isInProgress) {
    for (const q of orderedQuestions) {
      const origAnswer = attempt.answers[q.id];
      if (typeof origAnswer !== 'number') continue;
      const optOrder =
        attempt.optionOrders[q.id] && attempt.optionOrders[q.id].length === q.options.length
          ? attempt.optionOrders[q.id]
          : q.options.map((_, i) => i);
      const dispIdx = optOrder.indexOf(origAnswer);
      if (dispIdx >= 0) displayedAnswers[q.id] = dispIdx;
    }
  }

  const isCompleted = !isInProgress;
  const resultsPublished = Boolean(features.displayMarksAfterSubmit || quiz.showResultsAfterSubmit);
  const showAnswerReview = Boolean(
    isCompleted && resultsPublished && features.displayCorrectAnswersAfterPublish
  );
  const violationCount = Math.max(attempt.violationCount ?? 0, attempt.violations.length);

  const answerReview = showAnswerReview
    ? orderedQuestions.map((q) => {
        const selected = attempt.answers[q.id];
        const qMarks = getQuestionMarks(q, marking);
        const isCorrect = typeof selected === 'number' && selected === q.correctOptionIndex;
        const marksAwarded =
          typeof selected !== 'number'
            ? qMarks.unanswered
            : isCorrect
              ? qMarks.positive
              : -qMarks.negative;
        return {
          id: q.id,
          prompt: q.prompt,
          options: q.options,
          selectedOptionIndex: typeof selected === 'number' ? selected : null,
          correctOptionIndex: q.correctOptionIndex,
          isCorrect,
          marksAwarded: roundMark(marksAwarded),
          explanation: q.explanation,
        };
      })
    : undefined;

  const bounds = computeMarkingBounds(quiz.config);

  return {
    id: attempt.id,
    quizId: quiz.id,
    quizTitle: quiz.title,
    quizSubject: quiz.subject,
    durationMinutes: quiz.durationMinutes,
    maxViolations: features.maxViolations,
    features: {
      mandatoryFullscreen: features.mandatoryFullscreen,
      tabSwitchDetection: features.tabSwitchDetection,
      cancelOnTabSwitch: features.cancelOnTabSwitch !== false,
      fullscreenExitDetection: features.fullscreenExitDetection,
      focusLossDetection: features.focusLossDetection,
      autoSubmitOnViolations: features.autoSubmitOnViolations,
      maxViolations: features.maxViolations,
      copyPasteRestrictions: features.copyPasteRestrictions,
      rightClickRestrictions: features.rightClickRestrictions,
      previousQuestionNav: features.previousQuestionNav,
      directQuestionNav: features.directQuestionNav,
      markForReview: features.markForReview,
      clearResponse: features.clearResponse,
      manualSubmit: features.manualSubmit,
      recoveryAfterDisconnect: features.recoveryAfterDisconnect,
      displayMarksAfterSubmit: resultsPublished,
      displayCorrectAnswersAfterPublish: Boolean(features.displayCorrectAnswersAfterPublish),
    },
    markingSummary: {
      mode: marking.mode,
      positive: marking.uniform.positive,
      negative: marking.negativeMarkingEnabled ? marking.uniform.negative : 0,
      unansweredMarks: marking.unansweredMarks,
      negativeMarkingEnabled: marking.negativeMarkingEnabled,
      maxMarks: bounds.maxMarks,
    },
    status: attempt.status,
    attemptNumber: attempt.attemptNumber || 1,
    submissionReason: attempt.submissionReason,
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    globalDeadlineUtc: quiz.globalDeadlineUtc,
    submittedAt: attempt.submittedAt,
    serverNow: new Date().toISOString(),
    elapsedSeconds: attempt.elapsedSeconds,
    questionCount: orderedQuestions.length,
    answeredCount: Object.keys(attempt.answers).length,
    violationCount,
    resultsPublished,
    hasUnsynchronized: attempt.hasUnsynchronized,
    ...(isCompleted && resultsPublished
      ? {
          score: attempt.score,
          totalPoints: attempt.totalPoints,
          accuracy: attempt.accuracy,
        }
      : {}),
    ...(answerReview ? { answerReview } : {}),
    questions: studentQuestions,
    answers: displayedAnswers,
  };
}

async function serializeAttemptForAdmin(
  attempt: StoredAttempt,
  quizMap?: Map<string, StoredQuiz>,
  participantMap?: Map<string, StoredParticipant>
) {
  const quiz = quizMap ? quizMap.get(attempt.quizId) : await database.getQuizById(attempt.quizId);
  const student = participantMap
    ? participantMap.get(attempt.studentId)
    : await database.getParticipantById(attempt.studentId);
  const sessionLocked = await isAttemptLockedByOtherSession(attempt, null);
  return {
    id: attempt.id,
    quizId: attempt.quizId,
    quizTitle: quiz ? quiz.title : 'Deleted Quiz',
    studentId: attempt.studentId,
    specialId: student ? student.specialId : 'UNKNOWN',
    studentName: student ? student.name : 'Removed Participant',
    registrationNumber: student ? student.registrationNumber : '',
    branch: student ? student.branch : '',
    year: student ? student.year : '',
    classroom: student ? student.classroom : '',
    section: student ? student.classroom || student.section || student.branch : '',
    status: attempt.status,
    submissionReason: attempt.submissionReason,
    instructionsAcknowledgedAt: attempt.instructionsAcknowledgedAt,
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    submittedAt: attempt.submittedAt,
    elapsedSeconds: attempt.elapsedSeconds,
    score: attempt.score,
    totalPoints: attempt.totalPoints,
    accuracy: attempt.accuracy,
    answeredCount: Object.keys(attempt.answers).length,
    questionCount:
      attempt.questionOrder.length > 0
        ? attempt.questionOrder.length
        : quiz
          ? getEffectiveQuestionCount(quiz, getQuizBank(quiz))
          : 0,
    bankVersion: attempt.bankVersion,
    hasUnsynchronized: attempt.hasUnsynchronized,
    unsynchronizedResponses: attempt.unsynchronizedResponses || [],
    violationCount: Math.max(attempt.violationCount ?? 0, attempt.violations.length),
    violations: attempt.violations,
    attemptNumber: attempt.attemptNumber || 1,
    isSuperseded: attempt.isSuperseded,
    sessionLocked,
  };
}

interface ParticipantStatsContext {
  stats: ReturnType<QuizDatabase['getStudentAttemptStats']>;
  inProgress: Map<string, StoredAttempt>;
  retakes: Map<string, string[]>;
}

/** Builds the batched, SQL-computed context once per request instead of per participant. */
async function buildParticipantStatsContext(): Promise<ParticipantStatsContext> {
  return {
    stats: await database.getStudentAttemptStats(),
    inProgress: await database.mapInProgressByStudent(),
    retakes: await database.listUnusedRetakeQuizIdsByStudent(),
  };
}

async function serializeParticipant(
  student: StoredParticipant,
  includeStats = false,
  context?: ParticipantStatsContext
) {
  const base = {
    id: student.id,
    specialId: student.specialId,
    name: student.name,
    registrationNumber: student.registrationNumber,
    hasReceiptNumber: Boolean(student.receiptNumber),
    ...(includeStats ? { receiptNumber: student.receiptNumber } : {}),
    branch: student.branch,
    year: student.year,
    classroom: student.classroom,
    section: student.classroom || student.section || student.branch,
    active: student.active,

    batchId: student.batchId || 'batch_1',

    hasPin: Boolean(student.pinHash),
    createdAt: student.createdAt,
    updatedAt: student.updatedAt,
  };
  if (!includeStats) return base;
  const stat = context
    ? context.stats.get(student.id)
    : (await database.getStudentAttemptStats(student.id)).get(student.id);
  const inProgress = context
    ? context.inProgress.get(student.id) || null
    : await database.getAnyInProgressAttemptForStudent(student.id);
  const authorizedRetakeQuizIds = context
    ? context.retakes.get(student.id) || []
    : await database.listUnusedRetakeQuizIdsForStudent(student.id);
  return {
    ...base,
    stats: {
      attemptsCount: stat?.attemptsCount ?? 0,
      submittedCount: stat?.submittedCount ?? 0,
      hasActiveAttempt: Boolean(inProgress),
      activeAttemptLocked: inProgress ? await isAttemptLockedByOtherSession(inProgress, null) : false,
      totalViolations: stat?.totalViolations ?? 0,
      averageAccuracy: stat?.averageAccuracy ?? null,
      authorizedRetakeQuizIds,
    },
  };
}

function normalizeAdminDifficulty(raw: unknown): QuestionDifficulty {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'easy' || lower === 'medium' || lower === 'hard') {
      return lower;
    }
  }
  return 'medium';
}

function validateQuestions(input: unknown): { questions: StoredQuestion[] } | { error: string } {
  if (!Array.isArray(input) || input.length === 0) {
    return { error: 'Add at least one question before saving.' };
  }
  if (input.length > 5000) {
    return { error: 'A question paper set file can contain at most 5,000 questions.' };
  }
  const seenIds = new Set<string>();
  const validated: StoredQuestion[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i] as Record<string, unknown>;
    const prompt = cleanString(raw?.prompt, 1000);
    if (!prompt) {
      return { error: `Question ${i + 1} needs a prompt.` };
    }
    const rawOptions = Array.isArray(raw?.options) ? raw.options : [];
    const options = rawOptions.map((opt) => cleanString(opt, 400)).filter((opt) => opt.length > 0);
    if (options.length < 2 || options.length > 6) {
      return { error: `Question ${i + 1} must have between 2 and 6 answer options.` };
    }
    const correctOptionIndex = clampInt(raw?.correctOptionIndex, 0, options.length - 1, 0);
    const points = clampInt(raw?.points, 1, 100, 10);
    const difficulty = normalizeAdminDifficulty(raw?.difficulty);
    const explanation = cleanString(raw?.explanation, 600);
    let id = cleanString(raw?.id, 80) || makeId('q');
    if (seenIds.has(id)) {
      id = makeId('q');
    }
    seenIds.add(id);
    const tier =
      raw?.difficulty === 'basic' ||
      raw?.difficulty === 'intermediate' ||
      raw?.difficulty === 'hard' ||
      raw?.difficulty === 'very_hard'
        ? raw.difficulty
        : normalizeAdminDifficulty(raw?.difficulty) === 'easy'
          ? 'basic'
          : normalizeAdminDifficulty(raw?.difficulty) === 'hard'
            ? 'hard'
            : 'intermediate';
    validated.push({
      id,
      prompt,
      options,
      correctOptionIndex,
      points,
      difficulty: normalizeAdminDifficulty(raw?.difficulty),
      difficultyTier: tier,
      category: cleanString(raw?.category, 80) || 'General',
      setId: cleanString(raw?.setId, 80) || 'default',
      sourceFile: 'manual.json',
      explanation: explanation || undefined,
    });
  }
  return { questions: validated };
}

function decodeBase64FilePayload(body: Record<string, unknown>): { filename: string; buffer: Buffer } {
  const filename = cleanString(body?.filename, 160);
  const contentBase64 = typeof body?.contentBase64 === 'string' ? body.contentBase64.trim() : '';
  if (!filename || !contentBase64) {
    throw new Error('Please choose an Excel (.xlsx) or CSV (.csv) file to upload.');
  }
  // Strip optional data URL prefix if client sends one
  const cleanB64 = contentBase64.includes(',') ? contentBase64.slice(contentBase64.indexOf(',') + 1) : contentBase64;
  const buffer = Buffer.from(cleanB64, 'base64');
  return { filename, buffer };
}

// --- Express Auth & RBAC Middleware ---

function extractSessionToken(req: express.Request): { token: string; source: 'cookie' | 'bearer' } | null {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.length > 10) {
    return { token: cookieToken, source: 'cookie' };
  }
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token.length > 10) {
      return { token, source: 'bearer' };
    }
  }
  return null;
}

async function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  // Idempotent: admin routes run this once as a prefix guard and again per-route.
  if (req.auth) {
    next();
    return;
  }
  try {
    const extracted = extractSessionToken(req);
    if (!extracted) {
      log.warn('auth: no session cookie or bearer token present', { path: req.path, ip: clientIp(req) });
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const tokenHash = hashToken(extracted.token);

    // --- Session cache: check memory cache before hitting database ---
    const cached = sessionCache.get(tokenHash);
    const now = Date.now();
    let record: PersistedSession | null = null;
    if (cached && cached.expiresAt > now) {
      record = cached.record;
      req.auth = { role: record.role, studentId: record.studentId ?? undefined, expiresAt: record.expiresAt };
      req.sessionTokenHash = tokenHash;
      req.authSource = extracted.source;
    } else {
      record = await database.findSession(tokenHash);
      if (!record) {
        log.warn('auth: session token not found in database', { path: req.path, source: extracted.source, ip: clientIp(req) });
        clearSessionCookie(req, res);
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      req.auth = { role: record.role, studentId: record.studentId ?? undefined, expiresAt: record.expiresAt };
      req.sessionTokenHash = tokenHash;
      req.authSource = extracted.source;
      // Populate cache (respect max size)
      if (sessionCache.size >= SESSION_CACHE_MAX_SIZE) {
        const firstKey = sessionCache.keys().next().value;
        if (firstKey !== undefined) sessionCache.delete(firstKey);
      }
      sessionCache.set(tokenHash, { record, expiresAt: now + SESSION_CACHE_TTL_MS });
    }

    log.info('requireAuth: session authenticated', {
      path: req.path,
      role: req.auth.role,
      studentId: req.auth.studentId,
      source: req.authSource,
      ip: clientIp(req),
    });

    if (!verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: 'Request origin verification failed.' });
      return;
    }

    const perMinute = record.role === 'admin' ? SESSION_REQS_PER_MIN_ADMIN : SESSION_REQS_PER_MIN_STUDENT;
    if (!sessionLimiter.hit(`s:${tokenHash}`, perMinute, 60_000)) {
      res.setHeader('Retry-After', '10');
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }

    const remaining = record.expiresAt - Date.now();
    const extendedExpiry = remaining < SESSION_TTL_MS - 15 * 60_000 ? Date.now() + SESSION_TTL_MS : undefined;
    const nowMs = Date.now();
    if (extendedExpiry !== undefined || nowMs - (lastTouchAt.get(tokenHash) ?? 0) >= SESSION_TOUCH_INTERVAL_MS) {
      await database.touchSession(tokenHash, extendedExpiry);
      if (lastTouchAt.size > 100_000) lastTouchAt.clear();
      lastTouchAt.set(tokenHash, nowMs);
    }
    next();
  } catch (err) {
    next(err);
  }
}

async function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  await requireAuth(req, res, async (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }
    try {
      if (!req.auth || req.auth.role !== 'admin') {
        res.status(403).json({ error: 'Administrator authorization required.' });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  });
}

async function requireStudent(req: express.Request, res: express.Response, next: express.NextFunction) {
  await requireAuth(req, res, async (err?: unknown) => {
    if (err) {
      next(err);
      return;
    }
    if (!req.auth || req.auth.role !== 'student' || !req.auth.studentId) {
      log.warn('requireStudent: rejected (not a student session)', {
        path: req.path,
        role: req.auth?.role,
        studentId: req.auth?.studentId,
        ip: clientIp(req),
      });
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    try {
      const student = await database.getParticipantById(req.auth.studentId);
      if (!student || !student.active) {
        log.warn('requireStudent: rejected (participant not found or inactive)', {
          path: req.path,
          studentId: req.auth.studentId,
          studentFound: !!student,
          studentActive: student?.active,
          ip: clientIp(req),
        });
        await database.deleteSessionByHash(req.sessionTokenHash!);
        sessionCache.delete(req.sessionTokenHash!);
        clearSessionCookie(req, res);
        res.status(403).json({ error: 'Your Participant ID is inactive or removed.' });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  });
}

async function performStudentLogin(
  req: express.Request,
  res: express.Response,
  rawId: string,
  rawReceiptNumber: string,
  trimmedPin: string
) {
  const ip = clientIp(req);
  const idKey = `stu:${ip}:${rawId}`;
  const ipKey = `stu-ip:${ip}`;
  if (
    loginLimiter.isLimited(idKey, STUDENT_FAIL_PER_ID) ||
    loginLimiter.isLimited(ipKey, STUDENT_FAIL_PER_IP)
  ) {
    sendLoginRateLimited(
      res,
      Math.max(loginLimiter.retryAfterSeconds(idKey), loginLimiter.retryAfterSeconds(ipKey))
    );
    return;
  }
  // Only genuine credential failures count against the limiter (not "please enter your receipt" prompts).
  const denyCredentials = (status: number, body: Record<string, unknown>) => {
    loginLimiter.fail(idKey, STUDENT_FAIL_WINDOW_MS);
    loginLimiter.fail(ipKey, STUDENT_FAIL_WINDOW_MS);
    res.status(status).json(body);
  };

  const student = await database.getParticipantBySpecialId(rawId);
  if (!student) {
    denyCredentials(401, { error: 'Invalid Participant ID or Receipt Number.' });
    return;
  }
  if (!student.active) {
    denyCredentials(403, { error: 'This Participant ID is currently disabled.' });
    return;
  }

  // Separate Authentication (Participant ID + Receipt Number / PIN) from Exam Eligibility.
  // Participants who have already submitted may ALWAYS authenticate again to view their status.
  const providedReceipt = rawReceiptNumber.trim().toUpperCase();
  if (student.receiptNumber) {
    if (!providedReceipt) {
      res.status(401).json({
        error: 'Enter your Receipt Number to sign in.',
        requiresReceipt: true,
      });
      return;
    }
    if (!safeCompareStrings(providedReceipt, student.receiptNumber.trim().toUpperCase())) {
      denyCredentials(401, { error: 'Invalid Participant ID or Receipt Number.' });
      return;
    }
  } else if (!student.pinHash) {
    res.status(401).json({
      error:
        'Receipt Number is not configured for this Participant ID. Please contact the examination coordinator.',
    });
    return;
  }

  if (student.pinHash) {
    if (!trimmedPin) {
      res.status(401).json({
        error: 'This Participant ID also requires an access PIN.',
        requiresPin: true,
      });
      return;
    }
    if (!verifyPassword(trimmedPin, student.pinHash)) {
      denyCredentials(401, { error: 'Incorrect access PIN.', requiresPin: true });
      return;
    }
  }

  // Prevent simultaneous examination attempts from another active device/browser
  const existing = extractSessionToken(req);
  const currentHash = existing ? hashToken(existing.token) : null;
  const activeAttempt = await database.getAnyInProgressAttemptForStudent(student.id);
  if (activeAttempt) {
    const quiz = await database.getQuizById(activeAttempt.quizId);
    const expired = quiz ? await finalizeIfExpired(activeAttempt, quiz) : false;
    if (!expired && (await isAttemptLockedByOtherSession(activeAttempt, currentHash))) {
      res.status(409).json({
        error:
          'This Participant ID already has an active examination session on another browser or device. Please close the other window or ask an administrator to release the session.',
      });
      return;
    }
  }

  loginLimiter.reset(idKey);

  // Replace any prior session for this request (prevents role confusion / session fixation)
  if (currentHash) {
    await database.deleteSessionByHash(currentHash);
    sessionCache.delete(currentHash);
  }
  const { rawToken, tokenHash } = await createPersistentSession({
    role: 'student',
    studentId: student.id,
  });

  // If the participant is reconnecting to an in-progress attempt, enforce recoveryAfterDisconnect setting
  if (activeAttempt && activeAttempt.status === 'in_progress') {
    const activeQuiz = await database.getQuizById(activeAttempt.quizId);
    if (activeQuiz && !activeQuiz.config.features.recoveryAfterDisconnect) {
      if (activeAttempt.activeSessionHash && activeAttempt.activeSessionHash !== tokenHash) {
        await database.deleteSessionByHash(activeAttempt.activeSessionHash);
        sessionCache.delete(activeAttempt.activeSessionHash);
      }
      gradeAttempt(activeAttempt, activeQuiz, 'auto_submitted', 'disconnect');
      await database.updateAttempt(activeAttempt);
    } else {
      if (activeAttempt.activeSessionHash && activeAttempt.activeSessionHash !== tokenHash) {
        await database.deleteSessionByHash(activeAttempt.activeSessionHash);
        sessionCache.delete(activeAttempt.activeSessionHash);
      }
      activeAttempt.activeSessionHash = tokenHash;
      await database.updateAttempt(activeAttempt);
    }
  }

  setSessionCookie(req, res, rawToken);
  res.json({
    role: 'student',
    student: await serializeParticipant(student, false),
  });
}

/**
 * Shared administrator credential check used by both admin sign-in routes.
 * Applies failure throttling (per address + global), writes audit entries and starts the session.
 * Returns true when the response (success or failure) has been fully handled.
 */
async function performAdminLogin(
  req: express.Request,
  res: express.Response,
  secret: string,
  failureBody: Record<string, unknown>
): Promise<void> {
  const ip = clientIp(req);
  const ipKey = `adm:${ip}`;
  const globalKey = 'adm:global';
  if (loginLimiter.isLimited(ipKey, ADMIN_FAIL_PER_IP) || loginLimiter.isLimited(globalKey, ADMIN_FAIL_GLOBAL)) {
    sendLoginRateLimited(
      res,
      Math.max(loginLimiter.retryAfterSeconds(ipKey), loginLimiter.retryAfterSeconds(globalKey))
    );
    return;
  }
  const envPasscode = getEnvAdminPasscode();
  const storedHash = await database.getAdminPasswordHash();
  if (envPasscode.length === 0 && !storedHash) {
    res.status(409).json({ error: 'Administrator password has not been configured yet.' });
    return;
  }
  const valid =
    envPasscode.length > 0 ? safeCompareStrings(secret, envPasscode) : verifyPassword(secret, storedHash!);
  if (!valid) {
    log.warn('admin login failed: invalid password', { ip: clientIp(req) });
    loginLimiter.fail(ipKey, ADMIN_FAIL_WINDOW_MS);
    loginLimiter.fail(globalKey, ADMIN_FAIL_WINDOW_MS);
    audit('ADMIN_LOGIN_FAILED', { reason: 'Incorrect administrator password.', metadata: { ip } });
    res.status(401).json(failureBody);
    return;
  }
  log.info('admin login successful', { ip: clientIp(req), envManaged: envPasscode.length > 0 });
  loginLimiter.reset(ipKey);
  const existing = extractSessionToken(req);
  if (existing) {
    await database.deleteSessionByHash(hashToken(existing.token));
    sessionCache.delete(hashToken(existing.token));
  }
  const { rawToken } = await createPersistentSession({ role: 'admin' });
  setSessionCookie(req, res, rawToken);
  audit('ADMIN_LOGIN', { reason: 'Administrator signed in.', metadata: { ip } });
  res.json({ role: 'admin', envManaged: envPasscode.length > 0 });
}

// --- Server Setup ---

async function bootstrapServer() {
  const { errors, warnings } = validateRuntimeConfig(Boolean(await database.getAdminPasswordHash()));
  for (const warning of warnings) log.warn(warning);
  if (errors.length > 0) {
    for (const message of errors) log.error(`Configuration error: ${message}`);
    throw new Error('Refusing to start with an unsafe production configuration (see errors above).');
  }

  if (config.seedBundledBanks) {
    const seeded = seedBundledQuestionBanks(BUNDLED_BANKS_DIR, getQuestionBanksDir());
    if (seeded.length > 0) log.info('seeded bundled question banks', { files: seeded });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Request id + structured access log. Never logs bodies, cookies or tokens.
  app.use((req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path === '/api/health' || req.path === '/api/ready') return;
      const fields = {
        requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10,
        ip: clientIp(req),
      };
      if (res.statusCode >= 500) log.error('request failed', undefined, fields);
      else if (res.statusCode >= 400) log.warn('request rejected', fields);
      else log.debug('request', fields);
    });
    next();
  });

  // API payloads are small and LAN-local, so compressing them per request costs more CPU than it saves.
  // Only large API responses (admin lists) are compressed. Static assets are precompressed at boot.
  if (config.isProd) {
    app.use(
      compression({
        threshold: 32 * 1024,
        filter: (req, res) => req.path.startsWith('/api/') && compression.filter(req, res),
      })
    );
  }

  // Block direct HTTP access to server-side question banks, source files, and SQLite databases
  app.use((req, res, next) => {
    const rawPath = req.path || '';
    let decodedPath = rawPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      decodedPath = rawPath;
    }
    const lower = decodedPath.toLowerCase();
    if (
      /^\/server(\/|$)/i.test(decodedPath) ||
      /^\/data(\/|$)/i.test(decodedPath) ||
      (lower.startsWith('/@fs') && (lower.includes('/server/') || lower.includes('/data/'))) ||
      /\.sqlite(-wal|-shm)?$/i.test(decodedPath)
    ) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  });

  // Security headers
  const contentSecurityPolicy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${config.allowEmbedding ? '*' : "'none'"}`,
  ].join('; ');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (!config.allowEmbedding) res.setHeader('X-Frame-Options', 'DENY');
    if (config.isProd) {
      // The Vite dev server needs inline scripts and websockets, so CSP/HSTS are production-only.
      res.setHeader('Content-Security-Policy', contentSecurityPolicy);
      if (isHttpsRequest(req)) {
        res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
      }
    }
    if (req.path.startsWith('/api') || req.path.startsWith('/admin')) {
      const noStore = 'no-store, no-cache, must-revalidate, private';
      res.setHeader('Cache-Control', noStore);
      res.setHeader('Pragma', 'no-cache');
      const origSetHeader = res.setHeader.bind(res);
      res.setHeader = ((name: string, value: number | string | readonly string[]) => {
        if (name.toLowerCase() === 'cache-control') {
          return origSetHeader(name, noStore);
        }
        return origSetHeader(name, value);
      }) as typeof res.setHeader;
    }
    next();
  });

  // Body parsing. Admin routes authenticate FIRST and only then get the large limit (question banks and
  // base64 spreadsheets); everything else, including unauthenticated login, is capped at 100 KB.
  app.use('/api/admin', requireAdmin, express.json({ limit: '12mb' }));
  app.use(express.json({ limit: '100kb' }));

  // Health
  app.get('/api/health', async (_req, res) => {
    res.json({ ok: true, database: 'sqlite' });
  });

  // Readiness probe for load balancers / orchestrators: database reachable and question banks readable.
  app.get('/api/ready', async (_req, res) => {
    try {
      const ready = await database.ping() && fs.existsSync(getQuestionBanksDir());
      res.status(ready ? 200 : 503).json({ ready });
    } catch (err) {
      log.error('readiness check failed', err);
      res.status(503).json({ ready: false });
    }
  });

  // Public quiz previews (no questions, no answers, no bank filenames, no participant data)
  app.get('/api/public/quizzes', async (_req, res) => {
    const active = (await database.listQuizzes())
      .filter((q) => q.status === 'active')
      .map((q) => {
        const bank = getQuizBank(q);
        return {
          id: q.id,
          title: q.title,
          subject: q.subject,
          description: q.description,
          durationMinutes: q.durationMinutes,
          questionCount: getEffectiveQuestionCount(q, bank),
          maxViolations: q.maxViolations,
          status: q.status,
        };
      });
    res.json({ quizzes: active });
  });

  // Admin setup status (called exclusively from /admin/login)
  app.get('/api/auth/admin-status', async (_req, res) => {
    const envManaged = getEnvAdminPasscode().length > 0;
    const needsSetup = !envManaged && !(await database.getAdminPasswordHash());
    res.json({ needsSetup, envManaged });
  });

  // One-time admin password claim when ADMIN_PASSCODE env var is unset
  app.post('/api/auth/admin/bootstrap', async (req, res) => {
    const envManaged = getEnvAdminPasscode().length > 0;
    if (envManaged || await database.getAdminPasswordHash()) {
      res.status(409).json({ error: 'Administrator password is already configured.' });
      return;
    }
    if (!sessionLimiter.hit(`boot:${clientIp(req)}`, 10, 60_000)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const problem = password.length > 128 ? 'must be at most 128 characters' : adminPasswordProblem(password);
    if (problem) {
      res.status(400).json({ error: `Administrator password ${problem}.` });
      return;
    }
    await database.setAdminPasswordHash(hashPassword(password));
    audit('ADMIN_PASSWORD_SET', { reason: 'Initial administrator password claimed through the setup screen.', metadata: { ip: clientIp(req) } });
    const existing = extractSessionToken(req);
    if (existing) {
      await database.deleteSessionByHash(hashToken(existing.token));
      sessionCache.delete(hashToken(existing.token));
    }
    const { rawToken } = await createPersistentSession({ role: 'admin' });
    setSessionCookie(req, res, rawToken);
    res.status(201).json({ role: 'admin', envManaged: false });
  });

  // Dedicated admin login
  app.post('/api/auth/admin/login', async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      res.status(400).json({ error: 'Enter the administrator password.' });
      return;
    }
    log.info('admin login attempt', { ip: clientIp(req) });
    performAdminLogin(req, res, password, { error: 'Incorrect administrator password.' });
  });

  // Unified sign-in: verified admin credentials route straight to /admin/overview;
  // registered participants authenticate with Participant ID + Receipt Number regardless
  // of whether their exam is not started, in progress, completed, or terminated.
  app.post('/api/auth/login', async (req, res) => {
    const rawId = cleanString(req.body?.specialId, 40).toUpperCase();
    const rawReceipt = cleanString(req.body?.receiptNumber, 60);
    const rawSecret = typeof req.body?.pin === 'string' ? req.body.pin : '';
    const trimmedPin = rawSecret.trim();

    if (!rawId) {
      res.status(400).json({ error: 'Enter your Participant ID to continue.' });
      return;
    }

    if (safeCompareStrings(rawId, getAdminLoginId())) {
      const adminSecret = rawSecret || rawReceipt;
      if (!adminSecret) {
        res.status(401).json({
          error: 'Enter your access passcode to continue.',
          requiresPin: true,
        });
        return;
      }
      performAdminLogin(req, res, adminSecret, { error: 'Incorrect access passcode.', requiresPin: true });
      return;
    }

    performStudentLogin(req, res, rawId, rawReceipt, trimmedPin);
  });

  // Strict participant-only login route
  app.post('/api/auth/student/login', async (req, res) => {
    const rawId = cleanString(req.body?.specialId, 40).toUpperCase();
    const rawReceipt = cleanString(req.body?.receiptNumber, 60);
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!rawId) {
      res.status(400).json({ error: 'Enter your Participant ID to continue.' });
      return;
    }
    performStudentLogin(req, res, rawId, rawReceipt, pin);
  });

  app.post('/api/auth/logout', async (req, res) => {
    const extracted = extractSessionToken(req);
    if (extracted) {
      if (extracted.source === 'cookie') {
        req.authSource = 'cookie';
        if (!verifyCsrfForCookieMutation(req)) {
          res.status(403).json({ error: 'Cross-site request rejected.' });
          return;
        }
      }
      const tokenHash = hashToken(extracted.token);
      const session = await database.findSession(tokenHash);
      if (session?.role === 'student' && session.studentId) {
        const activeAtt = await database.getAnyInProgressAttemptForStudent(session.studentId);
        if (activeAtt && activeAtt.activeSessionHash === tokenHash) {
          const activeQuiz = await database.getQuizById(activeAtt.quizId);
          if (activeQuiz && !activeQuiz.config.features.recoveryAfterDisconnect) {
            gradeAttempt(activeAtt, activeQuiz, 'auto_submitted', 'disconnect');
          } else {
            activeAtt.activeSessionHash = null;
          }
          await database.updateAttempt(activeAtt);
        }
      }
      await database.deleteSessionByHash(tokenHash);
      sessionCache.delete(tokenHash);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, async (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.auth.role === 'admin') {
      res.json({
        role: 'admin',
        envManaged: getEnvAdminPasscode().length > 0,
      });
      return;
    }
    const student = await database.getParticipantById(req.auth!.studentId!);
    if (!student || !student.active) {
      await database.deleteSessionByHash(req.sessionTokenHash!);
      sessionCache.delete(req.sessionTokenHash!);
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Participant session invalid.' });
      return;
    }
    res.json({
      role: 'student',
      student: await serializeParticipant(student, false),
    });
  });

  // --- Participant Routes (strictly scoped to own session only) ---

  const computeEffectiveChannelStatus = (
    quiz: StoredQuiz,
    nowMs: number
  ): 'draft' | 'upcoming' | 'active' | 'expired' | 'closed' => {
    if (quiz.status === 'draft') return 'draft';
    if (quiz.status === 'closed') return 'closed';
    if (quiz.globalDeadlineUtc && nowMs >= new Date(quiz.globalDeadlineUtc).getTime()) {
      return 'expired';
    }
    if (quiz.startAtUtc && nowMs < new Date(quiz.startAtUtc).getTime()) {
      return 'upcoming';
    }
    return 'active';
  };

  app.get('/api/student/quizzes', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const studentId = req.auth.studentId;
    const student = await database.getParticipantById(studentId);
    const studentSpecialId = student?.specialId || '';
    const studentAttempts = (await database.listAttemptsByStudent(studentId))
      .filter((a) => !a.isSuperseded);

    const authorizedQuizIds = new Set(await database.listUnusedRetakeQuizIdsForStudent(studentId));
    const quizRoundIds = await database.listQuizRoundIds();
    const isR2Qualified = await database.isRound2Qualified(studentId);
    const nowMs = Date.now();
    const serverNow = new Date(nowMs).toISOString();

    const quizzes = await Promise.all(
      (await database.listQuizzes())
        .filter((q) => {
          // Draft channels MUST remain hidden from students
          if (q.status === 'draft') return false;
          // Round 2 quizzes are visible only to students in round2_qualification
          if (quizRoundIds[q.id] === 'round_2' && !isR2Qualified) return false;
          const hasAttempt = studentAttempts.some((a) => a.quizId === q.id);
          const eligible = isParticipantEligible(q.config, studentSpecialId);
          // Active/published channels appear to eligible students (or those with an existing attempt)
          if (q.status === 'active') return eligible || hasAttempt;
          // Closed channels appear only if the student has an attempt or was explicitly assigned
          return q.status === 'closed' && (hasAttempt || eligible);
        })
        .map(async (q) => {
          const myAttempts = studentAttempts
            .filter((a) => a.quizId === q.id)
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
          const latest = myAttempts[0] || null;
          if (latest) await finalizeIfExpired(latest, q);
        const bank = getQuizBank(q);
        const features = q.config.features;
        const marking = q.config.marking;
        const resultsPublished = Boolean(features.displayMarksAfterSubmit || q.showResultsAfterSubmit);
        const showAnswerReview = Boolean(resultsPublished && features.displayCorrectAnswersAfterPublish);
        const retakeAuthorized = authorizedQuizIds.has(q.id);
        const isCompleted = Boolean(latest && latest.status !== 'in_progress');
        const bounds = computeMarkingBounds(q.config);
        const effectiveStatus = computeEffectiveChannelStatus(q, nowMs);

        const answerReview =
          isCompleted && showAnswerReview && latest
            ? getAttemptQuestions(latest, q).map((question) => {
                const selected = latest.answers[question.id];
                const qMarks = getQuestionMarks(question, marking);
                const isCorrect = typeof selected === 'number' && selected === question.correctOptionIndex;
                const marksAwarded =
                  typeof selected !== 'number'
                    ? qMarks.unanswered
                    : isCorrect
                      ? qMarks.positive
                      : -qMarks.negative;
                return {
                  id: question.id,
                  prompt: question.prompt,
                  options: question.options,
                  selectedOptionIndex: typeof selected === 'number' ? selected : null,
                  correctOptionIndex: question.correctOptionIndex,
                  isCorrect,
                  marksAwarded: roundMark(marksAwarded),
                  explanation: question.explanation,
                };
              })
            : undefined;

        return {
          id: q.id,
          title: q.title,
          subject: q.subject,
          description: q.description,
          status: q.status,
          effectiveStatus,
          durationMinutes: q.durationMinutes,
          questionCount: getEffectiveQuestionCount(q, bank),
          retrievalMode: q.config.retrieval.mode,
          maxViolations: features.maxViolations,
          allowRetake: false,
          retakeAuthorized,
          resultsPublished,
          startAtUtc: q.startAtUtc,
          globalDeadlineUtc: q.globalDeadlineUtc,
          serverNow,
          eligibility: {
            mode: q.config.eligibility.mode,
          },
          features: {
            mandatoryFullscreen: features.mandatoryFullscreen,
            tabSwitchDetection: features.tabSwitchDetection,
            fullscreenExitDetection: features.fullscreenExitDetection,
            focusLossDetection: features.focusLossDetection,
            autoSubmitOnViolations: features.autoSubmitOnViolations,
            maxViolations: features.maxViolations,
            copyPasteRestrictions: features.copyPasteRestrictions,
            rightClickRestrictions: features.rightClickRestrictions,
            previousQuestionNav: features.previousQuestionNav,
            directQuestionNav: features.directQuestionNav,
            markForReview: features.markForReview,
            clearResponse: features.clearResponse,
            manualSubmit: features.manualSubmit,
            recoveryAfterDisconnect: features.recoveryAfterDisconnect,
            displayMarksAfterSubmit: resultsPublished,
            displayCorrectAnswersAfterPublish: Boolean(features.displayCorrectAnswersAfterPublish),
          },
          markingSummary: {
            mode: marking.mode,
            positive: marking.uniform.positive,
            negative: marking.negativeMarkingEnabled ? marking.uniform.negative : 0,
            unansweredMarks: marking.unansweredMarks,
            negativeMarkingEnabled: marking.negativeMarkingEnabled,
            allowNegativeFinalScore: marking.allowNegativeFinalScore,
            maxMarks: bounds.maxMarks,
            minMarks: bounds.minMarks,
          },
          latestAttempt: latest
            ? {
                id: latest.id,
                status: latest.status,
                attemptNumber: latest.attemptNumber || 1,
                submissionReason: latest.submissionReason,
                answeredCount: Object.keys(latest.answers).length,
                elapsedSeconds: latest.elapsedSeconds,
                expiresAt: latest.expiresAt,
                submittedAt: latest.submittedAt,
                violationCount: Math.max(latest.violationCount ?? 0, latest.violations.length),
                resultsPublished,
                ...(isCompleted && resultsPublished
                  ? {
                      score: latest.score,
                      totalPoints: latest.totalPoints,
                      accuracy: latest.accuracy,
                    }
                  : {}),
                ...(answerReview ? { answerReview } : {}),
              }
            : null,
        };
      })
    );
    res.json({ quizzes, serverNow });
  });

  app.post('/api/student/quizzes/:quizId/start', requireStudent, async (req, res) => {
    const SINGLE_ATTEMPT_MSG =
      'Your examination has already been submitted. No further attempts are permitted.';
    const TERMINATED_MSG =
      'Your examination has been terminated due to policy violations. Only an authorized administrator can permit a reattempt.';
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const studentId = req.auth.studentId;
    const currentSessionHash = req.sessionTokenHash!;
    const quiz = await database.getQuizById(req.params.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }

    // Round 2 gating: only finalists in round2_qualification may start Round 2 quizzes.
    const quizRoundId = await database.getQuizRoundId(quiz.id);
    if (quizRoundId === 'round_2' && !(await database.isRound2Qualified(studentId))) {
      res.status(403).json({ error: 'You are not qualified for Round 2.' });
      return;
    }

    // Strict database-level eligibility check for (studentId, quiz.id)
    const existingAttempt = await database.getAttemptByStudentAndQuiz(studentId, quiz.id);
    let consumingReattemptAuth = false;
    let nextAttemptNumber = 1;

    if (existingAttempt) {
      if (existingAttempt.status === 'in_progress') {
        const expired = await finalizeIfExpired(existingAttempt, quiz);
        if (!expired) {
          if (await isAttemptLockedByOtherSession(existingAttempt, currentSessionHash)) {
            res.status(409).json({
              error: 'This examination is already open in another browser or device.',
            });
            return;
          }
          // Enforce recoveryAfterDisconnect setting when reconnecting from a different session
          const isDifferentSession =
            existingAttempt.activeSessionHash &&
            existingAttempt.activeSessionHash !== currentSessionHash;
          if (isDifferentSession && !quiz.config.features.recoveryAfterDisconnect) {
            gradeAttempt(existingAttempt, quiz, 'auto_submitted', 'disconnect');
            await database.updateAttempt(existingAttempt);
          } else {
            // Resume exact existing attempt — preserve questions, options, answers, violation count, and timer
            existingAttempt.activeSessionHash = currentSessionHash;
            await database.updateAttempt(existingAttempt);
            res.json({ attempt: serializeAttemptForStudent(existingAttempt, quiz) });
            return;
          }
        }
      }

      // Attempt is finalized (submitted / auto_submitted / flagged_submitted / cancelled).
      // Only an explicit, unused admin reattempt authorization permits starting a new attempt.
      if (!await database.hasUnusedRetakeAuthorization(studentId, quiz.id)) {
        res.status(409).json({
          error:
            existingAttempt.status === 'cancelled'
              ? 'Attempt was cancelled. Administrator must reconduct before you can retake.'
              : existingAttempt.status === 'flagged_submitted'
                ? TERMINATED_MSG
                : SINGLE_ATTEMPT_MSG,
          attemptStatus: existingAttempt.status,
          attempt: serializeAttemptForStudent(existingAttempt, quiz),
        });
        return;
      }
      consumingReattemptAuth = true;
      nextAttemptNumber = (existingAttempt.attemptNumber || 1) + 1;
    } else {
      // If a prior attempt was superseded (e.g. admin reconduct), continue incrementing attemptNumber.
      const priorForQuiz = (await database.listAttemptsByQuiz(quiz.id)).filter(
        (a) => a.studentId === studentId
      );
      if (priorForQuiz.length > 0) {
        const maxNum = Math.max(...priorForQuiz.map((a) => a.attemptNumber || 1));
        nextAttemptNumber = maxNum + 1;
        if (await database.hasUnusedRetakeAuthorization(studentId, quiz.id)) {
          consumingReattemptAuth = true;
        }
      }
    }

    // Block starting a second concurrent quiz under the same Participant ID
    const otherInProgress = await database.getAnyInProgressAttemptForStudent(studentId);
    if (otherInProgress && otherInProgress.quizId !== quiz.id) {
      const otherQuiz = await database.getQuizById(otherInProgress.quizId);
      const otherExpired = otherQuiz ? await finalizeIfExpired(otherInProgress, otherQuiz) : false;
      if (!otherExpired) {
        res.status(409).json({
          error: 'You already have another examination in progress. Finish and submit it first.',
        });
        return;
      }
    }

    if (quiz.status !== 'active') {
      res.status(403).json({ error: 'This quiz channel is not currently open.' });
      return;
    }

    const requestingStudent = await database.getParticipantById(studentId);
    if (!isParticipantEligible(quiz.config, requestingStudent?.specialId)) {
      res.status(403).json({
        error: 'You are not assigned to this quiz channel. Contact the administrator if you believe this is an error.',
      });
      return;
    }

    const nowMs = Date.now();
    // Enforce IST start time and global examination deadline (server-authoritative UTC)
    if (quiz.startAtUtc && nowMs < new Date(quiz.startAtUtc).getTime()) {
      res.status(403).json({
        error: 'This examination has not started yet. Please wait for the scheduled start time (IST).',
      });
      return;
    }
    const globalDeadlineMs = quiz.globalDeadlineUtc
      ? new Date(quiz.globalDeadlineUtc).getTime()
      : Infinity;
    if (nowMs >= globalDeadlineMs) {
      res.status(403).json({
        error: 'The global examination deadline has passed. New attempts are no longer permitted.',
      });
      return;
    }

    // Require explicit instruction acknowledgement before creating a new attempt & starting timer
    if (req.body?.acknowledgedInstructions !== true) {
      res.status(400).json({
        error: 'Please read and acknowledge all examination instructions before starting.',
      });
      return;
    }

    const allBanks = questionBanks.loadAll();
    const selectedQuestions = selectQuestionsForAttempt(quiz.config, allBanks);
    if (selectedQuestions.length === 0) {
      res.status(400).json({ error: 'No eligible questions are available in the server question bank.' });
      return;
    }
    // Safety net: never give a participant fewer questions than the paper requires. This can only happen
    // if a question bank file was changed on disk after the channel was started.
    const requiredQuestions = expectedQuestionCount(quiz.config, selectedQuestions.length);
    if (selectedQuestions.length < requiredQuestions) {
      log.error('refused to start a short exam', undefined, {
        quizId: quiz.id,
        required: requiredQuestions,
        selected: selectedQuestions.length,
      });
      res.status(503).json({
        error:
          'This examination is temporarily unavailable because its question bank was modified after it started. Please inform the examination coordinator.',
      });
      return;
    }

    // Persist assigned question IDs, source JSON files, and shuffled option orders
    const questionOrder = selectedQuestions.map((q) => q.id);
    const questionSources: Record<string, string> = {};
    const optionOrders: Record<string, number[]> = {};
    let assignedTotalPoints = 0;
    const marking = quiz.config.marking;
    const shouldShuffleOpts = quiz.config.features.shuffleOptions;

    for (const q of selectedQuestions) {
      questionSources[q.id] = q.sourceFile;
      assignedTotalPoints += getQuestionMarks(q, marking).positive;
      const baseIndices = q.options.map((_, i) => i);
      optionOrders[q.id] = shouldShuffleOpts ? shuffleArray(baseIndices) : baseIndices;
    }

    const nowIso = new Date(nowMs).toISOString();
    const individualExpiryMs = nowMs + quiz.durationMinutes * 60_000;
    const effectiveExpiryMs = Math.min(individualExpiryMs, globalDeadlineMs);

    const attempt: StoredAttempt = {
      id: makeId('att'),
      quizId: quiz.id,
      studentId,
      status: 'in_progress',
      startedAt: nowIso,
      expiresAt: new Date(effectiveExpiryMs).toISOString(),
      submittedAt: null,
      elapsedSeconds: 0,
      score: 0,
      totalPoints: roundMark(assignedTotalPoints),
      accuracy: 0,
      questionOrder,
      questionSources,
      bankVersion: quiz.bankVersion || quiz.config.bankVersion,
      optionOrders,
      answers: {},
      unsynchronizedResponses: [],
      hasUnsynchronized: false,
      violations: [],
      violationCount: 0,
      submissionReason: null,
      instructionsAcknowledgedAt: nowIso,
      activeSessionHash: currentSessionHash,
      attemptNumber: nextAttemptNumber,
      isSuperseded: false,
      supersededAt: null,
    };

    try {
      const student = await database.getParticipantById(studentId);
      await database.runTransaction(async () => {
        const raced = await database.getAttemptByStudentAndQuiz(studentId, quiz.id);
        if (consumingReattemptAuth) {
          if (raced && raced.status === 'in_progress') {
            throw new Error('UNIQUE_ATTEMPT_EXISTS');
          }
          const consumed = await database.consumeRetakeAuthorization(studentId, quiz.id);
          if (!consumed) {
            throw new Error('UNIQUE_ATTEMPT_EXISTS');
          }
          if (raced) {
            await database.supersedeAttempt(raced.id);
          }
          await database.insertAttempt(attempt);
          await database.insertAuditLog({
            action: 'REATTEMPT_STARTED',
            actor: student?.specialId || studentId,
            targetStudentId: studentId,
            targetSpecialId: student?.specialId ?? null,
            quizId: quiz.id,
            attemptId: attempt.id,
            reason: `Started authorized reattempt #${nextAttemptNumber}`,
            metadata: {
              quizTitle: quiz.title,
              previousAttemptId: raced?.id ?? null,
              attemptNumber: nextAttemptNumber,
            },
          });
        } else {
          if (raced) {
            throw new Error('UNIQUE_ATTEMPT_EXISTS');
          }
          await database.insertAttempt(attempt);
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE') || msg.includes('UNIQUE_ATTEMPT_EXISTS')) {
        res.status(409).json({ error: SINGLE_ATTEMPT_MSG });
        return;
      }
      throw err;
    }

    res.status(201).json({ attempt: serializeAttemptForStudent(attempt, quiz) });
  });

  app.get('/api/student/attempts/:attemptId', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    await finalizeIfExpired(attempt, quiz);
    if (attempt.status === 'in_progress' && (await isAttemptLockedByOtherSession(attempt, req.sessionTokenHash!))) {
      res.status(409).json({
        error: 'This examination session is active on another browser or device.',
      });
      return;
    }
    if (attempt.status === 'in_progress' && attempt.activeSessionHash !== req.sessionTokenHash) {
      attempt.activeSessionHash = req.sessionTokenHash!;
      await database.updateAttempt(attempt);
    }
    res.json({ attempt: serializeAttemptForStudent(attempt, quiz) });
  });

  app.post('/api/student/attempts/:attemptId/heartbeat', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.status(409).json({
        ok: false,
        status: 'cancelled',
        error: 'Attempt cancelled. Contact administrator to reconduct.',
      });
      return;
    }
    if ((await finalizeIfExpired(attempt, quiz)) || attempt.status !== 'in_progress') {
      res.json({ ok: false, status: attempt.status, serverNow: new Date().toISOString() });
      return;
    }
    if (await isAttemptLockedByOtherSession(attempt, req.sessionTokenHash!)) {
      res.status(409).json({ error: 'Session conflict: active on another device.' });
      return;
    }
    if (attempt.activeSessionHash !== req.sessionTokenHash) {
      attempt.activeSessionHash = req.sessionTokenHash!;
      await database.updateAttempt(attempt);
    }
    res.json({ ok: true, status: attempt.status, serverNow: new Date().toISOString() });
  });

  app.put('/api/student/attempts/:attemptId/answer', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const questionId = cleanString(req.body?.questionId, 80);
    const displayedIdx = Number(req.body?.selectedOptionIndex);

    if (await finalizeIfExpired(attempt, quiz)) {
      recordUnsynchronizedResponse(
        attempt,
        questionId,
        Number.isInteger(displayedIdx) ? displayedIdx : null,
        'received_after_deadline'
      );
      await database.updateAttempt(attempt);
      res.status(409).json({
        error: 'Time expired and your examination was automatically submitted. Late responses are flagged for administrator review.',
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.status(409).json({
        error: 'Attempt cancelled. Contact administrator to reconduct.',
        status: 'cancelled',
      });
      return;
    }
    if (attempt.status !== 'in_progress') {
      recordUnsynchronizedResponse(
        attempt,
        questionId,
        Number.isInteger(displayedIdx) ? displayedIdx : null,
        'received_after_submission'
      );
      await database.updateAttempt(attempt);
      res.status(409).json({ error: 'This attempt has already been submitted.' });
      return;
    }
    if (await isAttemptLockedByOtherSession(attempt, req.sessionTokenHash!)) {
      res.status(409).json({
        error: 'This examination session is active on another browser or device.',
      });
      return;
    }
    if (!attempt.questionOrder.includes(questionId)) {
      res.status(400).json({ error: 'Invalid answer selection.' });
      return;
    }
    const question = questionBanks.findQuestion(
      questionId,
      attempt.questionSources?.[questionId] || quiz.questionBankFile
    );
    if (!question || !Number.isInteger(displayedIdx) || displayedIdx < 0 || displayedIdx >= question.options.length) {
      res.status(400).json({ error: 'Invalid answer selection.' });
      return;
    }
    const optOrder =
      attempt.optionOrders[questionId] && attempt.optionOrders[questionId].length === question.options.length
        ? attempt.optionOrders[questionId]
        : question.options.map((_, i) => i);
    attempt.answers[questionId] = optOrder[displayedIdx];
    attempt.activeSessionHash = req.sessionTokenHash!;
    await database.updateAttempt(attempt);
    res.json({ ok: true, serverNow: new Date().toISOString() });
  });

  // Clear Response endpoint (honors quiz.config.features.clearResponse)
  app.delete('/api/student/attempts/:attemptId/answer/:questionId', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    if (!quiz.config.features.clearResponse) {
      res.status(403).json({ error: 'Clearing responses is disabled for this examination.' });
      return;
    }
    if (await finalizeIfExpired(attempt, quiz)) {
      res.status(409).json({
        error: 'Time expired and your examination was automatically submitted.',
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.status(409).json({
        error: 'Attempt cancelled. Contact administrator to reconduct.',
        status: 'cancelled',
      });
      return;
    }
    if (attempt.status !== 'in_progress') {
      res.status(409).json({ error: 'This attempt has already been submitted.' });
      return;
    }
    const questionId = cleanString(req.params.questionId, 80);
    if (!attempt.questionOrder.includes(questionId)) {
      res.status(400).json({ error: 'Invalid question.' });
      return;
    }
    delete attempt.answers[questionId];
    attempt.activeSessionHash = req.sessionTokenHash!;
    await database.updateAttempt(attempt);
    res.json({ ok: true, serverNow: new Date().toISOString() });
  });

  app.post('/api/student/attempts/:attemptId/violation', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const features = quiz.config.features;
    if (await finalizeIfExpired(attempt, quiz)) {
      res.json({
        autoSubmitted: true,
        violationCount: attempt.violations.length,
        maxViolations: features.maxViolations,
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.json({
        cancelled: true,
        autoSubmitted: false,
        status: 'cancelled',
        violationCount: attempt.violations.length,
        maxViolations: features.maxViolations,
        message: 'Quiz cancelled due to tab switching. Only admin can reconduct.',
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }
    if (attempt.status !== 'in_progress') {
      res.json({
        autoSubmitted: true,
        violationCount: attempt.violations.length,
        maxViolations: features.maxViolations,
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }

    const rawType = cleanString(req.body?.type, 40).toUpperCase();
    const mappedType =
      rawType === 'VISIBILITY_HIDDEN' ? 'TAB_SWITCH' : (rawType as ViolationType);
    const type: ViolationType = VALID_VIOLATION_TYPES.has(mappedType) ? mappedType : 'TAB_SWITCH';

    // Respect per-channel detection toggles
    if (
      (type === 'TAB_SWITCH' && !features.tabSwitchDetection) ||
      (type === 'WINDOW_BLUR' && !features.focusLossDetection) ||
      (type === 'FULLSCREEN_EXIT' && !features.fullscreenExitDetection) ||
      (type === 'COPY_PASTE' && !features.copyPasteRestrictions) ||
      (type === 'CONTEXT_MENU' && !features.rightClickRestrictions)
    ) {
      res.json({
        autoSubmitted: false,
        ignored: true,
        violationCount: attempt.violations.length,
        maxViolations: features.maxViolations,
      });
      return;
    }

    const detail = cleanString(req.body?.detail, 240) || 'Focus left the exam window.';
    const nowMs = Date.now();

    const last = attempt.violations[attempt.violations.length - 1];
    const shouldSkipDuplicate =
      last &&
      nowMs - new Date(last.timestamp).getTime() < 1500 &&
      (last.type === type ||
        ((last.type === 'TAB_SWITCH' || last.type === 'WINDOW_BLUR') &&
          (type === 'TAB_SWITCH' || type === 'WINDOW_BLUR')));

    if (!shouldSkipDuplicate) {
      attempt.violations.push({
        id: makeId('vio'),
        type,
        detail,
        timestamp: new Date(nowMs).toISOString(),
      });
    }

    attempt.violationCount = attempt.violations.length;

    // Immediate server-authoritative cancellation on tab switch (default ON unless explicitly false)
    const cancelOnTabSwitch = features.cancelOnTabSwitch !== false;
    if (type === 'TAB_SWITCH' && cancelOnTabSwitch && attempt.status === 'in_progress') {
      attempt.status = 'cancelled';
      attempt.submissionReason = 'tab_switch_violation';
      attempt.activeSessionHash = null;
      attempt.submittedAt = null;
      await database.updateAttempt(attempt);
      invalidateCombinedLeaderboardCache();
      const student = await database.getParticipantById(attempt.studentId);
      await database.insertAuditLog({
        action: 'ATTEMPT_CANCELLED_TAB_SWITCH',
        actor: student?.specialId || attempt.studentId,
        targetStudentId: attempt.studentId,
        targetSpecialId: student?.specialId ?? null,
        quizId: quiz.id,
        attemptId: attempt.id,
        reason: 'Attempt automatically cancelled due to tab switching.',
        metadata: { violationCount: attempt.violationCount, detail },
      });
      res.json({
        cancelled: true,
        autoSubmitted: false,
        status: 'cancelled',
        violationCount: attempt.violationCount,
        maxViolations: features.maxViolations,
        message: 'Quiz cancelled due to tab switching. Only admin can reconduct.',
        attempt: serializeAttemptForStudent(attempt, quiz),
      });
      return;
    }

    const shouldAutoSubmit =
      features.autoSubmitOnViolations &&
      (features.maxViolations === 0
        ? attempt.violations.length >= 1
        : attempt.violations.length >= features.maxViolations);

    if (shouldAutoSubmit) {
      gradeAttempt(attempt, quiz, 'flagged_submitted', 'violation');
    }
    await database.updateAttempt(attempt);

    res.json({
      autoSubmitted: shouldAutoSubmit,
      violationCount: attempt.violations.length,
      maxViolations: features.maxViolations,
      attempt: shouldAutoSubmit ? serializeAttemptForStudent(attempt, quiz) : undefined,
    });
  });

  app.post('/api/student/attempts/:attemptId/submit', requireStudent, async (req, res) => {
    if (!req.auth || !req.auth.studentId) {
      res.status(403).json({ error: 'Participant sign-in required.' });
      return;
    }
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt || attempt.studentId !== req.auth.studentId) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.status(409).json({
        error: 'Attempt cancelled. Contact administrator to reconduct.',
        status: 'cancelled',
      });
      return;
    }
    if (attempt.status === 'in_progress') {
      if (await isAttemptLockedByOtherSession(attempt, req.sessionTokenHash!)) {
        res.status(409).json({
          error: 'This examination session is active on another browser or device.',
        });
        return;
      }
      const nowMs = Date.now();
      const attemptExpMs = new Date(attempt.expiresAt).getTime();
      const globalExpMs = quiz.globalDeadlineUtc ? new Date(quiz.globalDeadlineUtc).getTime() : Infinity;
      const isExpired = nowMs >= Math.min(attemptExpMs, globalExpMs);
      const reason = cleanString(req.body?.reason, 20);

      // Block manual submission if administrator disabled manualSubmit while time remains
      if (!isExpired && reason === 'manual' && !quiz.config.features.manualSubmit) {
        res.status(403).json({
          error: 'Manual submission is disabled for this examination. Your attempt will auto-submit when time expires.',
        });
        return;
      }

      const incoming = req.body?.answers;
      if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
        const assignedSet = new Set(attempt.questionOrder);
        for (const [qId, dispVal] of Object.entries(incoming as Record<string, unknown>)) {
          if (!assignedSet.has(qId)) continue;
          const question = questionBanks.findQuestion(
            qId,
            attempt.questionSources?.[qId] || quiz.questionBankFile
          );
          const dispIdx = Number(dispVal);
          if (question && Number.isInteger(dispIdx) && dispIdx >= 0 && dispIdx < question.options.length) {
            if (isExpired) {
              // Never accept late unsynchronized answers into scoring; flag for admin review
              const optOrder =
                attempt.optionOrders[qId] && attempt.optionOrders[qId].length === question.options.length
                  ? attempt.optionOrders[qId]
                  : question.options.map((_, i) => i);
              const origIdx = optOrder[dispIdx];
              if (attempt.answers[qId] !== origIdx) {
                recordUnsynchronizedResponse(attempt, qId, dispIdx, 'submit_after_deadline');
              }
            } else {
              const optOrder =
                attempt.optionOrders[qId] && attempt.optionOrders[qId].length === question.options.length
                  ? attempt.optionOrders[qId]
                  : question.options.map((_, i) => i);
              attempt.answers[qId] = optOrder[dispIdx];
            }
          }
        }
      }

      const submissionReason: 'manual' | 'timeout' | 'global_deadline' | 'violation' =
        nowMs >= globalExpMs
          ? 'global_deadline'
          : isExpired || reason === 'timeout'
            ? 'timeout'
            : reason === 'violation'
              ? 'violation'
              : 'manual';
      const finalStatus: AttemptStatus =
        submissionReason === 'timeout' || submissionReason === 'global_deadline'
          ? 'auto_submitted'
          : submissionReason === 'violation'
            ? 'flagged_submitted'
            : 'submitted';
      gradeAttempt(attempt, quiz, finalStatus, submissionReason);
      await database.updateAttempt(attempt);
    }
    res.json({ attempt: serializeAttemptForStudent(attempt, quiz) });
  });

  // Explicitly block participant access to leaderboard endpoint
  app.get('/api/student/quizzes/:quizId/leaderboard', requireStudent, async (_req, res) => {
    res.status(403).json({
      error: 'Leaderboard, results, and participant standings are restricted to administrators.',
    });
  });

  // --- Admin Routes (EVERY endpoint strictly gated by requireAdmin) ---

  app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    await finalizeAllExpiredAttempts();
    const quizzes = await database.listQuizzes();
    const participantCounts = await database.countParticipants();
    const totals = await database.getAttemptTotals();
    const quizMap = new Map(quizzes.map((q) => [q.id, q]));

    const recentAttempts = await database.listRecentCompletedAttempts(6);
    const violationAttempts = await database.listAttemptsWithRecentViolations(100);
    const participantMap = await database.getParticipantsByIds([
      ...recentAttempts.map((a) => a.studentId),
      ...violationAttempts.map((a) => a.studentId),
    ]);

    const recentSubmissions = await Promise.all(
      recentAttempts.map((att) => serializeAttemptForAdmin(att, quizMap, participantMap))
    );

    const recentViolations = violationAttempts
      .flatMap((att) => {
        const quiz = quizMap.get(att.quizId);
        const student = participantMap.get(att.studentId);
        return att.violations.map((v) => ({
          id: v.id,
          attemptId: att.id,
          quizTitle: quiz ? quiz.title : 'Deleted Quiz',
          specialId: student ? student.specialId : 'UNKNOWN',
          studentName: student ? student.name : 'Removed Participant',
          type: v.type,
          detail: v.detail,
          timestamp: v.timestamp,
        }));
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 8);

    res.json({
      kpis: {
        activeQuizzes: quizzes.filter((q) => q.status === 'active').length,
        totalQuizzes: quizzes.length,
        registeredStudents: participantCounts.total,
        activeStudents: participantCounts.active,
        disabledStudents: participantCounts.disabled,
        totalSubmissions: totals.submitted,
        inProgressAttempts: totals.inProgress,
        totalViolations: totals.totalViolations,
        flaggedSubmissions: totals.flagged,
      },
      recentSubmissions,
      recentViolations,
    });
  });

  app.get('/api/admin/question-bank/summary', requireAdmin, async (_req, res) => {
    res.json(questionBanks.getPoolSummary());
  });

  // List all stored question banks (metadata only - no answer keys exposed)
  app.get('/api/admin/question-banks', requireAdmin, async (_req, res) => {
    try {
      const banks = await database.listQuestionBanks();
      res.json({ banks });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list question banks.' });
    }
  });

  // Preview and validate an uploaded JSON question bank before saving
  app.post('/api/admin/question-bank/upload', requireAdmin, async (req, res) => {
    try {
      const { filename, contentBase64 } = req.body || {};
      if (!filename || !contentBase64) {
        res.status(400).json({ error: 'Filename and file content are required.' });
        return;
      }
      const cleanB64 = typeof contentBase64 === 'string' && contentBase64.includes(',')
        ? contentBase64.slice(contentBase64.indexOf(',') + 1)
        : contentBase64;
      const buffer = Buffer.from(cleanB64, 'base64');
      const rawText = buffer.toString('utf8');
      let parsed: unknown;
      try { parsed = JSON.parse(rawText); } catch {
        res.status(400).json({ error: 'Invalid JSON format.' });
        return;
      }
      const questions = (database as any).extractQuestionsFromJson?.(parsed) ?? (Array.isArray(parsed) ? parsed : []);
      if (questions.length === 0) {
        res.status(400).json({ error: 'No questions found in the uploaded file.' });
        return;
      }
      const validated: any[] = [];
      const seenIds = new Set<string>();
      const difficultyStats: Record<string, number> = { easy: 0, medium: 0, hard: 0, challenging: 0 };
      const errors: string[] = [];
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const rowNum = i + 1;
        const qId = String(q.id ?? '').trim();
        const difficulty = String(q.difficulty ?? '').trim().toLowerCase();
        const prompt = String(q.question ?? '').trim();
        const options = Array.isArray(q.options) ? q.options.map((o: any) => String(o).trim()) : [];
        const answer = String(q.answer ?? '').trim();
        if (!qId) { errors.push(`Row ${rowNum}: Missing question ID.`); continue; }
        if (seenIds.has(qId)) { errors.push(`Row ${rowNum}: Duplicate question ID "${qId}".`); continue; }
        if (!['easy', 'medium', 'hard', 'challenging'].includes(difficulty)) {
          errors.push(`Row ${rowNum}: Invalid difficulty "${difficulty}".`); continue; }
        if (!prompt) { errors.push(`Row ${rowNum}: Missing question text.`); continue; }
        if (options.length !== 4) {
          errors.push(`Row ${rowNum}: Must have exactly 4 options (found ${options.length}).`); continue; }
        const uniqueOptions = new Set(options);
        if (uniqueOptions.size !== 4) {
          errors.push(`Row ${rowNum}: Options must be distinct.`); continue; }
        const correctIndex = options.indexOf(answer);
        if (correctIndex === -1) {
          errors.push(`Row ${rowNum}: Correct answer does not match any option.`); continue; }
        seenIds.add(qId);
        difficultyStats[difficulty as keyof typeof difficultyStats] = (difficultyStats[difficulty as keyof typeof difficultyStats] || 0) + 1;
        validated.push({
          id: qId, prompt, options, correctOptionIndex: correctIndex, difficulty,
          points: difficulty === 'easy' ? 1 : difficulty === 'medium' ? 2 : difficulty === 'hard' ? 3 : 4,
          category: q.category ?? 'General',
          setId: q.set_id ?? filename.replace(/\.json$/i, ''),
          sourceFile: filename, explanation: q.explanation ?? undefined,
        });
      }
      if (errors.length > 0) {
        res.status(400).json({ valid: false, errors, questionCount: 0, difficultyStats: { easy: 0, medium: 0, hard: 0, challenging: 0 }, questions: [], filename });
        return;
      }
      res.json({
        valid: true,
        filename,
        questionCount: validated.length,
        difficultyStats,
        questions: validated.map((q) => ({
          id: q.id, prompt: q.prompt, options: q.options, correctOptionIndex: q.correctOptionIndex,
          difficulty: q.difficulty, points: q.points, category: q.category, setId: q.setId,
        })),
        errors: [],
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Preview failed.' });
    }
  });

  // Save a validated question bank to Supabase
  app.post('/api/admin/question-banks', requireAdmin, async (req, res) => {
    try {
      const { filename, contentBase64, roundId, roundLabel, replace } = req.body || {};
      if (!filename || !contentBase64) {
        res.status(400).json({ error: 'Filename and file content are required.' });
        return;
      }
      const result = await database.saveQuestionBank({ filename, contentBase64, roundId, roundLabel, replace });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save question bank.' });
    }
  });

  // Delete a question bank and its questions
  app.delete('/api/admin/question-banks/:bankId', requireAdmin, async (req, res) => {
    try {
      const ok = await database.deleteQuestionBank(req.params.bankId);
      if (!ok) {
        res.status(404).json({ error: 'Question bank not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete question bank.' });
    }
  });

  // Assign a question bank to a competition round
  app.post('/api/admin/question-banks/assign-round', requireAdmin, async (req, res) => {
    try {
      const { bankId, roundId, roundLabel } = req.body || {};
      if (!bankId || !roundId || !roundLabel) {
        res.status(400).json({ error: 'bankId, roundId, and roundLabel are required.' });
        return;
      }
      const result = await database.assignBankToRound({ bankId, roundId, roundLabel });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to assign bank to round.' });
    }
  });

  // --- Round 1 Batch Management Routes ---

  // Assign a participant to a competition batch
  app.post('/api/admin/round1/assign-batch', requireAdmin, async (req, res) => {
    try {
      const { participantId, batchId } = req.body || {};
      if (!participantId || !batchId) {
        res.status(400).json({ error: 'participantId and batchId are required.' });
        return;
      }
      if (!['batch_1', 'batch_2'].includes(batchId)) {
        res.status(400).json({ error: 'batchId must be batch_1 or batch_2.' });
        return;
      }
      const result = await database.assignParticipantToBatch({ participantId, batchId });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to assign participant to batch.' });
    }
  });

  // Get participant's batch assignment
  app.get('/api/admin/round1/participant/:participantId/batch', requireAdmin, async (req, res) => {
    try {
      const { participantId } = req.params;
      if (!participantId) {
        res.status(400).json({ error: 'Participant ID is required.' });
        return;
      }
      const result = await database.getParticipantBatch(participantId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to get participant batch.' });
    }
  });

  // List participants by batch
  app.get('/api/admin/round1/batch/:batchId/participants', requireAdmin, async (req, res) => {
    try {
      const { batchId } = req.params;
      if (batchId !== 'batch_1' && batchId !== 'batch_2') {
        res.status(400).json({ error: 'batchId must be batch_1 or batch_2.' });
        return;
      }
      const result = await database.listParticipantsByBatch(batchId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to get participants by batch.' });
    }
  });

  // Get Round 1 qualification results
  app.get('/api/admin/round1/qualification', requireAdmin, async (_req, res) => {
    try {
      const result = await database.getRound1Qualification();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to get qualification results.' });
    }
  });

  // --- Round 2 Qualification Routes ---

  // Get Round 2 qualified finalists
  app.get('/api/admin/round2/qualification', requireAdmin, async (_req, res) => {
    try {
      const results = await database.getRound2Qualification();
      res.json(results);
    } catch (err) {
      res.status(500).json({ error: 'Failed to get Round 2 qualification.' });
    }
  });

  // Mark a participant as qualified for Round 2
  app.post('/api/admin/round2/qualification', requireAdmin, async (req, res) => {
    try {
      const { studentId, round1Rank, round1Score, qualifiedBy } = req.body || {};
      if (!studentId || typeof round1Rank !== 'number' || typeof round1Score !== 'number') {
        res.status(400).json({ error: 'studentId, round1Rank, and round1Score are required.' });
        return;
      }
      await database.setRound2Qualification({
        studentId,
        round1Rank,
        round1Score,
        qualifiedBy: qualifiedBy || 'admin',
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to set Round 2 qualification.' });
    }
  });

  // Check if a participant is qualified for Round 2
  app.get('/api/admin/round2/qualified/:studentId', requireAdmin, async (req, res) => {
    try {
      const qualified = await database.isRound2Qualified(req.params.studentId);
      res.json({ qualified });
    } catch (err) {
      res.status(500).json({ error: 'Failed to check Round 2 qualification.' });
    }
  });

  // List qualified student IDs for Round 2
  app.get('/api/admin/round2/qualified-students', requireAdmin, async (_req, res) => {
    try {
      const studentIds = await database.listRound2QualifiedStudentIds();
      res.json({ studentIds });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list Round 2 qualified students.' });
    }
  });

  // Demote / remove a participant from Round 2 qualification
  app.delete('/api/admin/round2/qualification/:studentId', requireAdmin, async (req, res) => {
    try {
      const removed = await database.removeRound2Qualification(req.params.studentId);
      if (!removed) {
        res.status(404).json({ error: 'Participant is not in Round 2 qualification.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to remove Round 2 qualification.' });
    }
  });

  // Finalize Round 2 qualification (uses DB finalized column lock, or in-memory daily lock before SQL 025)
  app.post('/api/admin/round2/qualification/finalize', requireAdmin, async (req, res) => {
    try {
      const { roundId, qualifiedBy, results } = req.body || {};
      if (!roundId || !qualifiedBy || !Array.isArray(results) || results.length === 0) {
        res.status(400).json({ error: 'roundId, qualifiedBy, and non-empty results are required.' });
        return;
      }
      const outcome = await database.finalizeRound2Qualification({ roundId, qualifiedBy, results });
      res.json({ ok: true, lockMode: outcome.lockMode });
    } catch (err) {
      if (err instanceof Error && err.name === 'Round2AlreadyFinalizedError') {
        res.status(409).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Failed to finalize Round 2 qualification.' });
    }
  });

  // --- Round 2 Leaderboard Routes ---

  // Combined Round 1 + Round 2 Leaderboard (computed in TypeScript, no SQL 026 view required)
  app.get('/api/admin/combined-leaderboard', requireAdmin, async (_req, res) => {
    try {
      const payload = await getCombinedLeaderboardCached();
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: 'Failed to load combined leaderboard.' });
    }
  });

  // Get Round 2 leaderboard (defaults to the Round 2 competition round)
  app.get('/api/admin/round2/leaderboard', requireAdmin, async (_req, res) => {
    try {
      const round = await database.findCompetitionRoundId('round_2');
      const roundId = round?.id ?? 'round_2';
      const roundName = round?.name ?? 'Round 2';
      const results = await database.getRound2Leaderboard(roundId);
      res.json({
        roundId,
        roundName,
        totalParticipants: results.length,
        champion: results[0] ?? null,
        results,
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to get Round 2 leaderboard.' });
    }
  });

  // Get Round 2 leaderboard for a specific roundId
  app.get('/api/admin/round2/leaderboard/:roundId', requireAdmin, async (req, res) => {
    try {
      const results = await database.getRound2Leaderboard(req.params.roundId);
      res.json({
        roundId: req.params.roundId,
        roundName: 'Round 2',
        totalParticipants: results.length,
        champion: results[0] ?? null,
        results,
      });
    } catch (err) {
      res.status(500).json({ error: 'Failed to get Round 2 leaderboard.' });
    }
  });

  // Save/update Round 2 leaderboard entry
  app.post('/api/admin/round2/leaderboard', requireAdmin, async (req, res) => {
    try {
      const payload = req.body || {};
      if (!payload.roundId || !payload.studentId || typeof payload.score !== 'number' || typeof payload.rank !== 'number') {
        res.status(400).json({ error: 'roundId, studentId, score, and rank are required.' });
        return;
      }
      await database.saveRound2Leaderboard(payload);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to save Round 2 leaderboard entry.' });
    }
  });

  // Delete Round 2 leaderboard for a round
  app.delete('/api/admin/round2/leaderboard/:roundId', requireAdmin, async (req, res) => {
    try {
      await database.deleteRound2Leaderboard(req.params.roundId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete Round 2 leaderboard.' });
    }
  });

  // --- Championship Tie-Breaker Routes ---

  // List tie-breaker reserve questions (open-text, no MCQ)
  app.get('/api/admin/tiebreaker/reserve-questions', requireAdmin, async (_req, res) => {
    try {
      const questions = await database.listTiebreakerReserveQuestions();
      res.json({ questions });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list tie-breaker reserve questions.' });
    }
  });

  // Save a tie-breaker reserve question
  app.post('/api/admin/tiebreaker/reserve-questions', requireAdmin, async (req, res) => {
    try {
      const { prompt, correctAnswer, points, negativePoints, category } = req.body || {};
      if (!prompt || !correctAnswer) {
        res.status(400).json({ error: 'prompt and correctAnswer are required.' });
        return;
      }
      const question = await database.saveTiebreakerReserveQuestion({
        prompt, correctAnswer, points, negativePoints, category,
      });
      res.json({ question });
    } catch (err) {
      res.status(500).json({ error: 'Failed to save tie-breaker reserve question.' });
    }
  });

  // Create/start a tie-breaker session
  app.post('/api/admin/tiebreaker/sessions', requireAdmin, async (req, res) => {
    try {
      const { roundId, tiedScore, studentIds, totalQuestions, timePerQuestionSeconds } = req.body || {};
      if (!roundId || typeof tiedScore !== 'number' || !Array.isArray(studentIds) || studentIds.length === 0) {
        res.status(400).json({ error: 'roundId, tiedScore, and non-empty studentIds are required.' });
        return;
      }
      const cleanStudentIds = studentIds.map((id) => String(id).trim()).filter(Boolean);
      if (cleanStudentIds.length === 0) {
        res.status(400).json({ error: 'At least one valid studentId is required.' });
        return;
      }
      const result = await database.startTiebreakerSession({
        roundId: String(roundId),
        tiedScore,
        studentIds: cleanStudentIds,
        totalQuestions: typeof totalQuestions === 'number' ? totalQuestions : undefined,
        timePerQuestionSeconds: typeof timePerQuestionSeconds === 'number' ? timePerQuestionSeconds : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create tie-breaker session.' });
    }
  });

  // Get tie-breaker session details
  app.get('/api/admin/tiebreaker/sessions/:sessionId', requireAdmin, async (req, res) => {
    try {
      const session = await database.getTiebreakerSession(req.params.sessionId);
      if (!session) {
        res.status(404).json({ error: 'Tie-breaker session not found.' });
        return;
      }
      res.json(session);
    } catch (err) {
      res.status(500).json({ error: 'Failed to get tie-breaker session.' });
    }
  });

  // List active tie-breaker sessions
  app.get('/api/admin/tiebreaker/sessions', requireAdmin, async (req, res) => {
    try {
      const sessions = await database.listActiveTiebreakerSessions(req.query.roundId as string | undefined);
      res.json({ sessions });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list tie-breaker sessions.' });
    }
  });

  // Get tie-breaker participants
  app.get('/api/admin/tiebreaker/sessions/:sessionId/participants', requireAdmin, async (req, res) => {
    try {
      const participants = await database.getTiebreakerParticipants(req.params.sessionId);
      res.json({ participants });
    } catch (err) {
      res.status(500).json({ error: 'Failed to get tie-breaker participants.' });
    }
  });

  // Submit a tie-breaker answer
  app.post('/api/admin/tiebreaker/answers', requireAdmin, async (req, res) => {
    try {
      const { sessionId, studentId, questionIndex, selectedText, timeTakenSeconds, isSuddenDeath } = req.body || {};
      if (!sessionId || !studentId || typeof questionIndex !== 'number') {
        res.status(400).json({ error: 'sessionId, studentId, and questionIndex are required.' });
        return;
      }
      const result = await database.submitTiebreakerAnswer({
        sessionId, studentId, questionIndex, selectedText, timeTakenSeconds, isSuddenDeath,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to submit tie-breaker answer.';
      if (/not found/i.test(msg)) {
        res.status(404).json({ error: msg });
        return;
      }
      if (/not active|already submitted/i.test(msg)) {
        res.status(409).json({ error: msg });
        return;
      }
      if (/reserve question/i.test(msg)) {
        res.status(400).json({ error: msg });
        return;
      }
      res.status(500).json({ error: msg });
    }
  });

  // Evaluate a tie-breaker answer (server grades from stored reserve question key)
  app.post('/api/admin/tiebreaker/answers/evaluate', requireAdmin, async (req, res) => {
    try {
      const { sessionId, participantId, questionIndex } = req.body || {};
      if (!sessionId || !participantId || typeof questionIndex !== 'number') {
        res.status(400).json({ error: 'sessionId, participantId, and questionIndex are required.' });
        return;
      }
      const result = await database.evaluateTiebreakerAnswer({
        sessionId, participantId, questionIndex,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to evaluate tie-breaker answer.';
      if (/not found/i.test(msg)) {
        res.status(404).json({ error: msg });
        return;
      }
      res.status(500).json({ error: msg });
    }
  });

  // Get tie-breaker answers
  app.get('/api/admin/tiebreaker/sessions/:sessionId/answers', requireAdmin, async (req, res) => {
    try {
      const answers = await database.getTiebreakerAnswers(req.params.sessionId);
      res.json({ answers });
    } catch (err) {
      res.status(500).json({ error: 'Failed to get tie-breaker answers.' });
    }
  });

  // Advance to next tie-breaker question
  app.post('/api/admin/tiebreaker/sessions/:sessionId/advance', requireAdmin, async (req, res) => {
    try {
      const result = await database.advanceTiebreakerQuestion(req.params.sessionId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to advance tie-breaker question.' });
    }
  });

  // Confirm champion and finalize tie-breaker
  app.post('/api/admin/tiebreaker/champion', requireAdmin, async (req, res) => {
    try {
      const { sessionId, championStudentId, resolvedBy, method } = req.body || {};
      if (!sessionId || !championStudentId || !resolvedBy || !method) {
        res.status(400).json({ error: 'sessionId, championStudentId, resolvedBy, and method are required.' });
        return;
      }
      const result = await database.confirmTiebreakerChampion({ sessionId, championStudentId, resolvedBy, method });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Failed to confirm tie-breaker champion.' });
    }
  });

  // Cancel tie-breaker session
  app.post('/api/admin/tiebreaker/sessions/:sessionId/cancel', requireAdmin, async (req, res) => {
    try {
      const { resolvedBy } = req.body || {};
      if (!resolvedBy) {
        res.status(400).json({ error: 'resolvedBy is required.' });
        return;
      }
      await database.cancelTiebreakerSession(req.params.sessionId, resolvedBy);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to cancel tie-breaker session.' });
    }
  });

  // Get tie-breaker results (historical)
  app.get('/api/admin/tiebreaker/results', requireAdmin, async (req, res) => {
    try {
      const results = await database.getTiebreakerResults(req.query.roundId as string | undefined);
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: 'Failed to get tie-breaker results.' });
    }
  });

  app.get('/api/admin/quizzes', requireAdmin, async (_req, res) => {
    await finalizeAllExpiredAttempts();
    const quizzes = await database.listQuizzes();
    const statsByQuiz = await database.getQuizAttemptStats();

    const poolSummary = questionBanks.getPoolSummary();
    const list = quizzes.map((q) => {
      const bank = getQuizBank(q);
      const qs = statsByQuiz.get(q.id);
      const bounds = computeMarkingBounds(q.config);
      return {
        ...q,
        allocateCount: q.config.retrieval.questionCount,
        totalBankQuestions: bank.questions.length,
        markingBounds: bounds,
        questions: bank.questions,
        stats: {
          totalAttempts: qs?.total ?? 0,
          submittedCount: qs?.submitted ?? 0,
          inProgressCount: qs?.inProgress ?? 0,
          flaggedCount: qs?.flagged ?? 0,
          unsynchronizedCount: qs?.unsynchronized ?? 0,
          averageAccuracy: qs?.averageAccuracy ?? 0,
        },
      };
    });
    res.json({
      quizzes: list,
      availableBankFiles: questionBanks.listAvailableBankFiles(),
      poolSummary,
    });
  });

  app.post('/api/admin/quizzes', requireAdmin, async (req, res) => {
    const title = cleanString(req.body?.title, 120);
    const subject = cleanString(req.body?.subject, 60) || 'Artificial Intelligence';
    const description = cleanString(req.body?.description, 400);
    if (!title) {
      res.status(400).json({ error: 'Quiz channel name is required.' });
      return;
    }
    const statusRaw = cleanString(req.body?.status, 16);
    const requestedStatus: QuizStatus = statusRaw === 'active' || statusRaw === 'closed' ? statusRaw : 'draft';
    const roundIdRaw = cleanString(req.body?.roundId, 20);
    if (roundIdRaw && roundIdRaw !== 'round_1' && roundIdRaw !== 'round_2') {
      res.status(400).json({ error: 'roundId must be "round_1" or "round_2".' });
      return;
    }
    const inferredBank = String(req.body?.config?.retrieval?.selectedFiles?.[0] || req.body?.questionBankFile || '');
    const inferredRoundMatch = inferredBank.match(/^round_(1|2)_batch_\d+\.json$/i);
    const roundId = roundIdRaw || (inferredRoundMatch ? `round_${inferredRoundMatch[1]}` : null);
    const id = makeId('quiz');
    const rawBankFile = cleanString(req.body?.questionBankFile, 84);
    let questionBankFile: string;
    try {
      questionBankFile = rawBankFile ? sanitizeBankFilename(rawBankFile) : sanitizeBankFilename(`${id}.json`);
    } catch {
      res.status(400).json({ error: 'Invalid question bank filename.' });
      return;
    }

    const fallbackCfg = createDefaultQuizConfig({
      questionBankFile: req.body?.config?.retrieval?.selectedFiles?.[0] || (rawBankFile || undefined),
      maxViolations: clampInt(req.body?.maxViolations, 0, 10, 2),
      shuffleQuestions: req.body?.shuffleQuestions !== false,
      shuffleOptions: req.body?.shuffleOptions !== false,
      showResultsAfterSubmit: Boolean(req.body?.showResultsAfterSubmit),
      defaultPoints: 1,
    });
    const config: QuizChannelConfig = normalizeQuizConfig(req.body?.config, fallbackCfg);
    config.configLocked = false;
    config.startedAtUtc = null;

    // If inline questions are provided, save them to the channel JSON file (legacy/manual editor support)
    let savedQuestions: BankQuestion[] = [];
    if (Array.isArray(req.body?.questions) && req.body.questions.length > 0) {
      const qResult = validateQuestions(req.body.questions);
      if ('error' in qResult) {
        res.status(400).json({ error: qResult.error });
        return;
      }
      const savedBank = questionBanks.save(questionBankFile, {
        setId: id,
        title,
        subject,
        category: subject,
        description,
        allocateCount: config.retrieval.questionCount,
        questions: qResult.questions,
      });
      savedQuestions = savedBank.questions;
      if (!req.body?.config) {
        config.retrieval.mode = 'selected_files';
        config.retrieval.selectedFiles = [questionBankFile];
        config.retrieval.questionCount = savedQuestions.length;
      }
    } else if (rawBankFile && questionBanks.exists(questionBankFile)) {
      savedQuestions = questionBanks.load(questionBankFile).questions;
    }

    const allBanks = questionBanks.loadAll();
    const validation = validateChannelConfig(config, allBanks, {
      requireFutureDeadline: requestedStatus === 'active',
    });

    if (requestedStatus === 'active' && !validation.ok) {
      res.status(400).json({
        error: validation.errors[0] || 'Quiz channel configuration is invalid.',
        errors: validation.errors,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const bankVersion = validation.ok ? validation.bankVersion : null;
    const isStartingNow = requestedStatus === 'active';
    config.bankVersion = bankVersion;
    config.configLocked = isStartingNow;
    config.startedAtUtc = isStartingNow ? nowIso : null;

    const quiz: StoredQuiz = {
      id,
      title,
      subject,
      description,
      status: requestedStatus,
      durationMinutes: clampInt(req.body?.durationMinutes, 1, 360, 30),
      maxViolations: config.features.maxViolations,
      shuffleQuestions: config.features.shuffleQuestions,
      shuffleOptions: config.features.shuffleOptions,
      showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
      showLeaderboard: Boolean(req.body?.showLeaderboard),
      allowRetake: false,
      questionBankFile:
        config.retrieval.selectedFiles[0] || questionBankFile,
      allocateCount: config.retrieval.questionCount,
      config,
      startAtUtc: config.schedule.startAtUtc,
      globalDeadlineUtc: config.schedule.globalDeadlineUtc,
      configLocked: config.configLocked,
      bankVersion,
      roundId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await database.insertQuiz(quiz);
    audit('QUIZ_CREATED', {
      quizId: quiz.id,
      reason: `Created quiz channel "${quiz.title}".`,
      metadata: { status: quiz.status, subject: quiz.subject },
    });

    if (isStartingNow) {
      await database.insertAuditLog({
        action: 'QUIZ_CHANNEL_STARTED',
        actor: getAdminLoginId(),
        quizId: quiz.id,
        reason: 'Created and launched quiz channel with locked configuration.',
        metadata: {
          quizTitle: quiz.title,
          bankVersion,
          retrievalMode: config.retrieval.mode,
          questionCount: config.retrieval.questionCount,
          globalDeadlineUtc: config.schedule.globalDeadlineUtc,
        },
      });
    }

    res.status(201).json({
      quiz: {
        ...quiz,
        questions: savedQuestions,
        totalBankQuestions: savedQuestions.length,
        markingBounds: computeMarkingBounds(config),
      },
    });
  });

  // Start a draft quiz channel after full validation, locking core config & question bank version
  app.put('/api/admin/quizzes/:quizId/start', requireAdmin, async (req, res) => {
    const quiz = await database.getQuizById(req.params.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz channel not found.' });
      return;
    }
    if (quiz.status === 'active' && quiz.configLocked) {
      res.status(409).json({ error: 'This quiz channel is already started and locked.' });
      return;
    }
    const allBanks = questionBanks.loadAll();
    const validation = validateChannelConfig(quiz.config, allBanks, {
      requireFutureDeadline: true,
    });
    if (!validation.ok) {
      res.status(400).json({
        error: validation.errors[0] || 'Configuration validation failed.',
        errors: validation.errors,
      });
      return;
    }
    const nowIso = new Date().toISOString();
    quiz.status = 'active';
    quiz.configLocked = true;
    quiz.bankVersion = validation.bankVersion;
    quiz.config.configLocked = true;
    quiz.config.bankVersion = validation.bankVersion;
    quiz.config.startedAtUtc = nowIso;
    quiz.updatedAt = nowIso;
    await database.updateQuiz(quiz);

    await database.insertAuditLog({
      action: 'QUIZ_CHANNEL_STARTED',
      actor: getAdminLoginId(),
      quizId: quiz.id,
      reason: 'Administrator confirmed configuration summary and started quiz channel.',
      metadata: {
        quizTitle: quiz.title,
        bankVersion: validation.bankVersion,
        eligibleCount: validation.eligibleCount,
        questionCount: quiz.config.retrieval.questionCount,
        retrievalMode: quiz.config.retrieval.mode,
        maxMarks: validation.bounds.maxMarks,
        globalDeadlineUtc: quiz.globalDeadlineUtc,
      },
    });

    res.json({
      quiz: {
        ...quiz,
        questions: getQuizBank(quiz).questions,
        markingBounds: validation.bounds,
      },
    });
  });

  // Emergency Global Deadline Extension (audited; extends only in-progress attempts capped by prior deadline)
  app.put('/api/admin/quizzes/:quizId/extend-deadline', requireAdmin, async (req, res) => {
    const quiz = await database.getQuizById(req.params.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz channel not found.' });
      return;
    }
    const deadlineDateIst = cleanString(req.body?.deadlineDateIst, 12);
    const deadlineTimeIst = cleanString(req.body?.deadlineTimeIst, 8);
    const reason = cleanString(req.body?.reason, 300);
    if (!reason || reason.length < 5) {
      res.status(400).json({ error: 'Provide a clear reason (min 5 characters) for the emergency deadline extension.' });
      return;
    }
    const nextUtc = istToUtcIso(deadlineDateIst, deadlineTimeIst);
    if (!nextUtc) {
      res.status(400).json({ error: 'Enter a valid IST date and time for the new deadline.' });
      return;
    }
    const nextMs = new Date(nextUtc).getTime();
    if (nextMs <= Date.now()) {
      res.status(400).json({ error: 'New global deadline must be in the future.' });
      return;
    }
    const prevUtc = quiz.globalDeadlineUtc;
    const prevMs = prevUtc ? new Date(prevUtc).getTime() : null;

    await database.runTransaction(async () => {
      quiz.config.schedule.deadlineDateIst = deadlineDateIst;
      quiz.config.schedule.deadlineTimeIst = deadlineTimeIst;
      quiz.config.schedule.globalDeadlineUtc = nextUtc;
      quiz.globalDeadlineUtc = nextUtc;
      quiz.updatedAt = new Date().toISOString();
      await database.updateQuiz(quiz);

      let extendedCount = 0;
      const inProgress = (await database.listAttemptsByQuiz(quiz.id))
        .filter((a) => a.status === 'in_progress' && !a.isSuperseded);
      for (const att of inProgress) {
        const startedMs = new Date(att.startedAt).getTime();
        const individualExpMs = startedMs + quiz.durationMinutes * 60_000;
        const targetExpMs = Math.min(individualExpMs, nextMs);
        const currExpMs = new Date(att.expiresAt).getTime();
        if (prevMs !== null && Math.abs(currExpMs - prevMs) < 2000 && targetExpMs > currExpMs) {
          att.expiresAt = new Date(targetExpMs).toISOString();
          await database.updateAttempt(att);
          extendedCount += 1;
        }
      }

      await database.insertAuditLog({
        action: 'EMERGENCY_DEADLINE_EXTENDED',
        actor: getAdminLoginId(),
        quizId: quiz.id,
        reason,
        metadata: {
          quizTitle: quiz.title,
          previousDeadlineUtc: prevUtc,
          newDeadlineUtc: nextUtc,
          newDeadlineIst: `${deadlineDateIst} ${deadlineTimeIst} IST`,
          extendedActiveAttempts: extendedCount,
        },
      });
    });

    res.json({ quiz: { ...quiz, markingBounds: computeMarkingBounds(quiz.config) } });
  });

  app.put('/api/admin/quizzes/:quizId', requireAdmin, async (req, res) => {
    const quiz = await database.getQuizById(req.params.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const existingAttemptsCount = (await database.listAttemptsByQuiz(quiz.id))
      .filter((a) => !a.isSuperseded).length;
    const isLocked = quiz.configLocked || existingAttemptsCount > 0;

    if (req.body?.title !== undefined) {
      const title = cleanString(req.body.title, 120);
      if (!title) {
        res.status(400).json({ error: 'Quiz title cannot be empty.' });
        return;
      }
      quiz.title = title;
    }
    if (req.body?.subject !== undefined) quiz.subject = cleanString(req.body.subject, 60) || 'General';
    if (req.body?.roundId !== undefined) {
      const roundIdRaw = req.body.roundId === null ? '' : cleanString(req.body.roundId, 20);
      if (roundIdRaw && roundIdRaw !== 'round_1' && roundIdRaw !== 'round_2') {
        res.status(400).json({ error: 'roundId must be "round_1", "round_2", or null.' });
        return;
      }
      quiz.roundId = roundIdRaw || null;
      invalidateCombinedLeaderboardCache();
    }
    if (req.body?.description !== undefined) quiz.description = cleanString(req.body.description, 400);

    const prevPublish = Boolean(quiz.showResultsAfterSubmit || quiz.config.features.displayMarksAfterSubmit);
    const prevAnswersPublish = Boolean(quiz.config.features.displayCorrectAnswersAfterPublish);
    const prevEligibilityKey = JSON.stringify(quiz.config.eligibility);

    if (isLocked) {
      // Allow non-core updates when locked: closing, toggling result publication, participant eligibility, title/description.
      if (req.body?.status === 'closed') {
        quiz.status = 'closed';
      }
      if (req.body?.showResultsAfterSubmit !== undefined) {
        const nextPub = Boolean(req.body.showResultsAfterSubmit);
        quiz.showResultsAfterSubmit = nextPub;
        quiz.config.features.displayMarksAfterSubmit = nextPub;
      }
      if (req.body?.config?.features?.displayMarksAfterSubmit !== undefined) {
        const nextPub = Boolean(req.body.config.features.displayMarksAfterSubmit);
        quiz.showResultsAfterSubmit = nextPub;
        quiz.config.features.displayMarksAfterSubmit = nextPub;
      }
      if (req.body?.config?.features?.displayCorrectAnswersAfterPublish !== undefined) {
        quiz.config.features.displayCorrectAnswersAfterPublish = Boolean(
          req.body.config.features.displayCorrectAnswersAfterPublish
        );
      }
      if (req.body?.config?.eligibility !== undefined) {
        const rawElig = req.body.config.eligibility as {
          mode?: unknown;
          allowedSpecialIds?: unknown;
        };
        const nextMode = rawElig.mode === 'selected' ? 'selected' : 'all';
        const nextIds = Array.isArray(rawElig.allowedSpecialIds)
          ? Array.from(
              new Set(
                rawElig.allowedSpecialIds
                  .map((id) => String(id || '').trim().toUpperCase())
                  .filter(Boolean)
              )
            )
          : [];
        if (nextMode === 'selected' && nextIds.length === 0) {
          res.status(400).json({
            error: 'Select at least one eligible Participant ID or switch eligibility to All registered participants.',
          });
          return;
        }
        quiz.config.eligibility = { mode: nextMode, allowedSpecialIds: nextIds };
      }
      if (req.body?.showLeaderboard !== undefined) {
        quiz.showLeaderboard = Boolean(req.body.showLeaderboard);
      }
      // Block attempts to modify locked core rules (duration, questions, retrieval, marking)
      if (
        (req.body?.durationMinutes !== undefined && Number(req.body.durationMinutes) !== quiz.durationMinutes) ||
        req.body?.questions !== undefined
      ) {
        res.status(409).json({
          error: 'Core configuration is locked because this quiz channel has already started. Use Emergency Deadline Extension for audited schedule changes.',
        });
        return;
      }
    } else {
      if (req.body?.status !== undefined) {
        const statusRaw = cleanString(req.body.status, 16);
        if (statusRaw === 'draft' || statusRaw === 'active' || statusRaw === 'closed') {
          quiz.status = statusRaw;
        }
      }
      if (req.body?.durationMinutes !== undefined) {
        quiz.durationMinutes = clampInt(req.body.durationMinutes, 1, 360, quiz.durationMinutes);
      }
      if (req.body?.maxViolations !== undefined) {
        quiz.maxViolations = clampInt(req.body.maxViolations, 0, 10, quiz.maxViolations);
        quiz.config.features.maxViolations = quiz.maxViolations;
      }
      if (req.body?.shuffleQuestions !== undefined) {
        quiz.shuffleQuestions = Boolean(req.body.shuffleQuestions);
        quiz.config.features.shuffleQuestions = quiz.shuffleQuestions;
      }
      if (req.body?.shuffleOptions !== undefined) {
        quiz.shuffleOptions = Boolean(req.body.shuffleOptions);
        quiz.config.features.shuffleOptions = quiz.shuffleOptions;
      }
      if (req.body?.showResultsAfterSubmit !== undefined) {
        quiz.showResultsAfterSubmit = Boolean(req.body.showResultsAfterSubmit);
        quiz.config.features.displayMarksAfterSubmit = quiz.showResultsAfterSubmit;
      }
      if (req.body?.showLeaderboard !== undefined) {
        quiz.showLeaderboard = Boolean(req.body.showLeaderboard);
      }
      if (req.body?.config !== undefined) {
        quiz.config = normalizeQuizConfig(req.body.config, quiz.config);
        quiz.config.configLocked = false;
        quiz.startAtUtc = quiz.config.schedule.startAtUtc;
        quiz.globalDeadlineUtc = quiz.config.schedule.globalDeadlineUtc;
        quiz.maxViolations = quiz.config.features.maxViolations;
        quiz.shuffleQuestions = quiz.config.features.shuffleQuestions;
        quiz.shuffleOptions = quiz.config.features.shuffleOptions;
        quiz.showResultsAfterSubmit = quiz.config.features.displayMarksAfterSubmit;
        quiz.allocateCount = quiz.config.retrieval.questionCount;
      }
      if (req.body?.questionBankFile !== undefined) {
        const rawFile = cleanString(req.body.questionBankFile, 84);
        if (rawFile) {
          try {
            quiz.questionBankFile = sanitizeBankFilename(rawFile);
          } catch {
            res.status(400).json({ error: 'Invalid question bank filename.' });
            return;
          }
        }
      }

      if (quiz.status === 'active') {
        const check = validateChannelConfig(quiz.config, questionBanks.loadAll(), {
          requireFutureDeadline: true,
        });
        if (!check.ok) {
          res.status(400).json({ error: check.errors[0], errors: check.errors });
          return;
        }
        quiz.configLocked = true;
        quiz.bankVersion = check.bankVersion;
        quiz.config.configLocked = true;
        quiz.config.bankVersion = check.bankVersion;
        quiz.config.startedAtUtc = new Date().toISOString();
      }
    }

    let activeBank = getQuizBank(quiz);
    if (!isLocked && req.body?.questions !== undefined && Array.isArray(req.body.questions)) {
      const qResult = validateQuestions(req.body.questions);
      if ('error' in qResult) {
        res.status(400).json({ error: qResult.error });
        return;
      }
      activeBank = questionBanks.save(quiz.questionBankFile, {
        setId: quiz.id,
        title: quiz.title,
        subject: quiz.subject,
        category: quiz.subject,
        description: quiz.description,
        allocateCount: quiz.allocateCount ?? activeBank.allocateCount,
        questions: qResult.questions,
      });
    }

    quiz.updatedAt = new Date().toISOString();
    await database.updateQuiz(quiz);

    if (prevPublish !== quiz.showResultsAfterSubmit) {
      await database.insertAuditLog({
        action: 'RESULTS_PUBLICATION_CHANGED',
        actor: getAdminLoginId(),
        quizId: quiz.id,
        reason: quiz.showResultsAfterSubmit
          ? 'Authorized publication of examination scores to participants.'
          : 'Hid examination scores from participants.',
        metadata: { quizTitle: quiz.title, published: quiz.showResultsAfterSubmit },
      });
    }
    if (prevAnswersPublish !== Boolean(quiz.config.features.displayCorrectAnswersAfterPublish)) {
      await database.insertAuditLog({
        action: 'CORRECT_ANSWERS_PUBLICATION_CHANGED',
        actor: getAdminLoginId(),
        quizId: quiz.id,
        reason: quiz.config.features.displayCorrectAnswersAfterPublish
          ? 'Authorized publication of correct answers and explanations.'
          : 'Hid correct answers and explanations from participants.',
        metadata: {
          quizTitle: quiz.title,
          published: quiz.config.features.displayCorrectAnswersAfterPublish,
        },
      });
    }
    if (prevEligibilityKey !== JSON.stringify(quiz.config.eligibility)) {
      await database.insertAuditLog({
        action: 'CHANNEL_ELIGIBILITY_UPDATED',
        actor: getAdminLoginId(),
        quizId: quiz.id,
        reason:
          quiz.config.eligibility.mode === 'all'
            ? 'Assigned quiz channel to all registered participants.'
            : `Assigned quiz channel to ${quiz.config.eligibility.allowedSpecialIds.length} selected participant(s).`,
        metadata: {
          quizTitle: quiz.title,
          eligibilityMode: quiz.config.eligibility.mode,
          allowedCount: quiz.config.eligibility.allowedSpecialIds.length,
        },
      });
    }

    audit('QUIZ_UPDATED', {
      quizId: quiz.id,
      reason: `Updated quiz channel "${quiz.title}".`,
      metadata: { status: quiz.status },
    });

    res.json({
      quiz: {
        ...quiz,
        questions: activeBank.questions,
        totalBankQuestions: activeBank.questions.length,
        markingBounds: computeMarkingBounds(quiz.config),
      },
    });
  });

  app.put('/api/admin/quizzes/:quizId/duplicate', requireAdmin, async (req, res) => {
    const source = await database.getQuizById(req.params.quizId);
    if (!source) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const sourceBank = getQuizBank(source);
    const nowIso = new Date().toISOString();
    const copyId = makeId('quiz');
    const copyBankFile = sanitizeBankFilename(`${copyId}.json`);
    const copiedBank = questionBanks.save(copyBankFile, {
      setId: copyId,
      title: `${source.title} (Copy)`.slice(0, 120),
      subject: source.subject,
      category: source.subject,
      description: source.description,
      allocateCount: source.allocateCount ?? sourceBank.allocateCount,
      questions: sourceBank.questions.map((q) => ({ ...q, id: makeId('q'), options: [...q.options] })),
    });
    const copyConfig: QuizChannelConfig = JSON.parse(JSON.stringify(source.config));
    copyConfig.configLocked = false;
    copyConfig.bankVersion = null;
    copyConfig.startedAtUtc = null;
    const copy: StoredQuiz = {
      ...source,
      id: copyId,
      title: `${source.title} (Copy)`.slice(0, 120),
      status: 'draft',
      questionBankFile: copyBankFile,
      config: copyConfig,
      configLocked: false,
      bankVersion: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await database.insertQuiz(copy);
    audit('QUIZ_DUPLICATED', {
      quizId: copy.id,
      reason: `Duplicated quiz channel "${source.title}".`,
      metadata: { sourceQuizId: source.id },
    });
    res.status(201).json({
      quiz: {
        ...copy,
        questions: copiedBank.questions,
        totalBankQuestions: copiedBank.questions.length,
        markingBounds: computeMarkingBounds(copyConfig),
      },
    });
  });

  app.delete('/api/admin/quizzes/:quizId', requireAdmin, async (req, res) => {
    const item = await database.trashQuiz(req.params.quizId, getAdminLoginId());
    if (!item) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    audit('QUIZ_DELETED', {
      quizId: req.params.quizId,
      reason: `Deleted quiz channel "${item.label}" together with its attempts (recoverable from Trash).`,
      metadata: { quizTitle: item.label, attemptsRemoved: item.attemptsRemoved, trashId: item.id },
    });
    // Question bank files stay on disk, so a restored quiz channel finds its questions again.
    res.json({ ok: true, trashId: item.id });
  });

  // --- Participant Management & Excel/CSV Import Routes ---

  app.get('/api/admin/students/template.xlsx', requireAdmin, async (_req, res) => {
    try {
      const buffer = await buildTemplateXlsxBuffer();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="agentix-2k26-participant-template.xlsx"'
      );
      res.send(buffer);
    } catch (err) {
      console.error('Failed to build XLSX template:', err);
      res.status(500).json({ error: 'Could not generate Excel template.' });
    }
  });

  app.get('/api/admin/students/template.csv', requireAdmin, async (_req, res) => {
    const csv = buildTemplateCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="agentix-2k26-participant-template.csv"'
    );
    res.send(csv);
  });

  app.post('/api/admin/students/import/preview', requireAdmin, async (req, res) => {
    try {
      const { filename, buffer } = decodeBase64FilePayload(req.body || {});
      const matrix = await parseUploadToMatrix(filename, buffer);
      const existingIds = await database.getExistingSpecialIdSet();
      const validation = validateParticipantMatrix(matrix, existingIds, getAdminLoginId());
      res.json({
        filename,
        totalRows: validation.totalRows,
        validCount: validation.validRows.length,
        invalidCount: validation.invalidRows.length,
        duplicateInFileCount: validation.duplicateInFile.length,
        duplicateInDbCount: validation.duplicateInDb.length,
        validPreview: validation.validRows.slice(0, 100),
        invalidRows: validation.invalidRows.slice(0, 100),
        duplicateInDb: validation.duplicateInDb.slice(0, 100),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to parse uploaded participant file.',
      });
    }
  });

  app.post('/api/admin/students/import', requireAdmin, async (req, res) => {
    try {
      const { filename, buffer } = decodeBase64FilePayload(req.body || {});
      const skipDuplicates = Boolean(req.body?.skipDuplicates);
      const allowPartial = Boolean(req.body?.allowPartial);

      const matrix = await parseUploadToMatrix(filename, buffer);
      const existingIds = await database.getExistingSpecialIdSet();
      const validation = validateParticipantMatrix(matrix, existingIds, getAdminLoginId());

      if (validation.totalRows === 0) {
        res.status(400).json({ error: 'No participant rows were found below the header row.' });
        return;
      }

      if (!allowPartial && validation.invalidRows.length > 0) {
        res.status(400).json({
          error: `Import blocked: ${validation.invalidRows.length} invalid row(s) found. Fix the spreadsheet or enable skipping invalid rows.`,
          invalidRows: validation.invalidRows.slice(0, 50),
        });
        return;
      }

      if (!skipDuplicates && validation.duplicateInDb.length > 0) {
        res.status(409).json({
          error: `Import blocked: ${validation.duplicateInDb.length} Participant ID(s) already exist in the database.`,
          duplicateInDb: validation.duplicateInDb.slice(0, 50),
        });
        return;
      }

      const nowIso = new Date().toISOString();
      let importedCount = 0;

      await database.runTransaction(async () => {
        for (const row of validation.validRows) {
          const participant: StoredParticipant = {
            id: makeId('stu'),
            specialId: row.specialId,
            name: '',
            registrationNumber: '',
            receiptNumber: row.receiptNumber,
            branch: '',
            year: '',
            classroom: '',
            section: '',
            batchId: row.batchId || 'batch_1',
            active: true,
            pinHash: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          await database.insertParticipant(participant);
          importedCount += 1;
        }
      });
      audit('PARTICIPANTS_IMPORTED', {
        reason: `Imported ${importedCount} participant(s) from "${filename}".`,
        metadata: {
          importedCount,
          skippedDuplicates: skipDuplicates ? validation.duplicateInDb.length : 0,
          skippedInvalid: allowPartial ? validation.invalidRows.length : 0,
        },
      });

      res.status(201).json({
        importedCount,
        skippedDuplicates: skipDuplicates ? validation.duplicateInDb.length : 0,
        skippedInvalid: allowPartial ? validation.invalidRows.length : 0,
        counts: await database.countParticipants(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to import participants.',
      });
    }
  });

  app.get('/api/admin/students', requireAdmin, async (req, res) => {
    await finalizeAllExpiredAttempts();
    const search = cleanString(req.query.search, 80).toLowerCase();
    const participants = await database.listParticipants();
    const filtered = search
      ? participants.filter(
          (s) =>
            s.name.toLowerCase().includes(search) ||
            s.specialId.toLowerCase().includes(search) ||
            s.registrationNumber.toLowerCase().includes(search)
        )
      : participants;
    const context = await buildParticipantStatsContext();
    const list = await Promise.all(filtered.map((s) => serializeParticipant(s, true, context)));
    res.json({
      students: list,
      counts: await database.countParticipants(),
    });
  });

  app.post('/api/admin/students', requireAdmin, async (req, res) => {
    const specialId = cleanString(req.body?.specialId, 40).toUpperCase().replace(/\s+/g, '-');
    const receiptNumber = cleanString(req.body?.receiptNumber, 60).toUpperCase();
    const batchId = cleanString(req.body?.batchId, 20) || 'batch_1';
    const name = cleanString(req.body?.name, 120);
    const registrationNumber = cleanString(req.body?.registrationNumber, 60);
    const branch = cleanString(req.body?.branch, 60);
    const year = cleanString(req.body?.year, 20);
    const classroom = cleanString(req.body?.classroom, 60);
    const section = cleanString(req.body?.section, 60) || classroom || branch;
    const rawPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    const pinHash = rawPin ? hashPassword(rawPin) : null;

    if (!specialId || !/^[A-Z0-9_-]{3,40}$/.test(specialId)) {
      res.status(400).json({ error: 'Participant ID must be 3–40 letters, numbers, hyphens, or underscores.' });
      return;
    }
    if (safeCompareStrings(specialId, getAdminLoginId())) {
      res.status(409).json({ error: `Participant ID "${specialId}" is reserved and cannot be assigned.` });
      return;
    }
    if (await database.getParticipantBySpecialId(specialId)) {
      res.status(409).json({ error: `Participant ID "${specialId}" already exists.` });
      return;
    }

    const nowIso = new Date().toISOString();
    const participant: StoredParticipant = {
      id: makeId('stu'),
      specialId,
      name,
      registrationNumber,
      receiptNumber,
      branch,
      year,
      classroom,
      section,
      batchId,
      active: true,
      pinHash,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await database.insertParticipant(participant);
    audit('PARTICIPANT_CREATED', {
      targetStudentId: participant.id,
      targetSpecialId: participant.specialId,
      reason: 'Registered a participant manually.',
    });
    res.status(201).json({ student: await serializeParticipant(participant, true) });
  });

  // Disabled random bulk generation per organizing-team requirements
  app.post('/api/admin/students/bulk', requireAdmin, async (_req, res) => {
    res.status(410).json({
      error:
        'Random participant ID generation is disabled. Import the official registered participant list from Excel (.xlsx) or CSV (.csv).',
    });
  });

  app.put('/api/admin/students/:studentId', requireAdmin, async (req, res) => {
    const student = await database.getParticipantById(req.params.studentId);
    if (!student) {
      res.status(404).json({ error: 'Participant not found.' });
      return;
    }
    if (req.body?.specialId !== undefined) {
      const nextId = cleanString(req.body.specialId, 40).toUpperCase().replace(/\s+/g, '-');
      if (!nextId || !/^[A-Z0-9_-]{3,40}$/.test(nextId)) {
        res.status(400).json({ error: 'Participant ID must be 3–40 letters, numbers, hyphens, or underscores.' });
        return;
      }
      if (safeCompareStrings(nextId, getAdminLoginId())) {
        res.status(409).json({ error: `Participant ID "${nextId}" is reserved.` });
        return;
      }
      const conflict = await database.getParticipantBySpecialId(nextId);
      if (conflict && conflict.id !== student.id) {
        res.status(409).json({ error: `Participant ID "${nextId}" is already assigned.` });
        return;
      }
      student.specialId = nextId;
    }
    if (req.body?.name !== undefined) {
      student.name = cleanString(req.body.name, 120);
    }
    if (req.body?.registrationNumber !== undefined) {
      student.registrationNumber = cleanString(req.body.registrationNumber, 60);
    }
    if (req.body?.branch !== undefined) {
      student.branch = cleanString(req.body.branch, 60);
    }
    if (req.body?.year !== undefined) {
      student.year = cleanString(req.body.year, 20);
    }
    if (req.body?.classroom !== undefined) {
      student.classroom = cleanString(req.body.classroom, 60);
    }
    if (req.body?.section !== undefined) {
      student.section = cleanString(req.body.section, 60);
    }
    if (req.body?.receiptNumber !== undefined) {
      student.receiptNumber = cleanString(req.body.receiptNumber, 60).toUpperCase();
    }
    if (req.body?.batchId !== undefined) {
      student.batchId = cleanString(req.body.batchId, 20) || 'batch_1';
    }
    if (req.body?.clearPin === true) {
      student.pinHash = null;
    } else if (typeof req.body?.pin === 'string' && req.body.pin.trim()) {
      student.pinHash = hashPassword(req.body.pin.trim());
    }
    if (req.body?.active !== undefined) {
      student.active = Boolean(req.body.active);
      if (!student.active) {
        await database.releaseStudentSessionLocks(student.id);
        evictStudentSessionsFromCache(student.id);
      }
    }
    student.updatedAt = new Date().toISOString();
    await database.updateParticipant(student);
    audit('PARTICIPANT_UPDATED', {
      targetStudentId: student.id,
      targetSpecialId: student.specialId,
      reason: 'Updated participant details.',
      // Field names only: never record PIN / receipt values.
      metadata: { fieldsChanged: Object.keys(req.body || {}).filter((k) => k !== 'pin' && k !== 'receiptNumber') },
    });
    res.json({ student: await serializeParticipant(student, true) });
  });

  app.post('/api/admin/students/:studentId/release-session', requireAdmin, async (req, res) => {
    const student = await database.getParticipantById(req.params.studentId);
    if (!student) {
      res.status(404).json({ error: 'Participant not found.' });
      return;
    }
    await database.releaseStudentSessionLocks(student.id);
    evictStudentSessionsFromCache(student.id);
    await database.insertAuditLog({
      action: 'RELEASE_SESSION',
      actor: getAdminLoginId(),
      targetStudentId: student.id,
      targetSpecialId: student.specialId,
      reason: 'Administrator released active session lock.',
    });
    res.json({ ok: true });
  });

  app.put('/api/admin/students/:studentId/authorize-retake', requireAdmin, async (req, res) => {
    const student = await database.getParticipantById(req.params.studentId);
    if (!student) {
      res.status(404).json({ error: 'Participant not found.' });
      return;
    }
    const quizId = cleanString(req.body?.quizId, 80);
    const quiz = await database.getQuizById(quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Examination round not found.' });
      return;
    }
    const reason =
      cleanString(req.body?.reason, 300) || 'Approved by administrator.';
    const existingAttempt = await database.getAttemptByStudentAndQuiz(student.id, quiz.id);
    if (existingAttempt && existingAttempt.status === 'in_progress') {
      res.status(409).json({
        error: 'Participant currently has an active in-progress attempt. Force-submit or wait for it to finish before permitting a reattempt.',
      });
      return;
    }
    let auth!: RetakeAuthorization;
    await database.runTransaction(async () => {
      const granted = await database.grantRetakeAuthorization(student.id, quiz.id, {
        authorizedBy: getAdminLoginId(),
        reason,
        previousAttemptId: existingAttempt?.id ?? null,
      });
      await database.insertAuditLog({
        action: 'AUTHORIZE_REATTEMPT',
        actor: getAdminLoginId(),
        targetStudentId: student.id,
        targetSpecialId: student.specialId,
        quizId: quiz.id,
        attemptId: existingAttempt?.id ?? null,
        reason,
        metadata: {
          quizTitle: quiz.title,
          previousStatus: existingAttempt?.status ?? null,
          authorizationId: granted.id,
        },
      });
      auth = granted;
    });
    res.status(201).json({ authorization: auth });
  });

  app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => {
    const limit = clampInt(req.query.limit, 1, 500, 200);
    res.json({ logs: await database.listAuditLogs(limit) });
  });

  app.delete('/api/admin/students/:studentId', requireAdmin, async (req, res) => {
    const existing = await database.getParticipantById(req.params.studentId);
    const item = await database.trashParticipant(req.params.studentId, getAdminLoginId());
    if (!item) {
      res.status(404).json({ error: 'Participant not found.' });
      return;
    }
    evictStudentSessionsFromCache(req.params.studentId);
    audit('PARTICIPANT_DELETED', {
      targetStudentId: req.params.studentId,
      targetSpecialId: existing?.specialId ?? null,
      reason: 'Deleted participant together with their attempts (recoverable from Trash).',
      metadata: { attemptsRemoved: item.attemptsRemoved, trashId: item.id },
    });
    res.json({ ok: true, trashId: item.id });
  });

  // Filtering, search and paging all happen in SQL, so this stays fast with very large result sets.
  app.get('/api/admin/attempts', requireAdmin, async (req, res) => {
    const quizId = cleanString(req.query.quizId, 64);
    const status = cleanString(req.query.status, 32);
    const search = cleanString(req.query.search, 80);
    const limit = clampInt(req.query.limit, 1, 50_000, 100);
    const offset = clampInt(req.query.offset, 0, 10_000_000, 0);

    await finalizeAllExpiredAttempts();
    const { rows, total } = await database.queryAttempts({ quizId, status, search }, limit, offset);
    const quizMap = new Map((await database.listQuizzes()).map((q) => [q.id, q]));
    const participantMap = await database.getParticipantsByIds(rows.map((a) => a.studentId));
    res.json({
      attempts: await Promise.all(rows.map((att) => serializeAttemptForAdmin(att, quizMap, participantMap))),
      total,
      limit,
      offset,
    });
  });

  app.post('/api/admin/attempts/:attemptId/force-submit', requireAdmin, async (req, res) => {
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    if (attempt.status === 'cancelled') {
      res.status(409).json({
        error: 'Attempt is cancelled and must be reconducted instead of force-submitted.',
        status: 'cancelled',
      });
      return;
    }
    if (attempt.status === 'in_progress') {
      gradeAttempt(attempt, quiz, 'auto_submitted', 'admin_force_submit');
      await database.updateAttempt(attempt);
      invalidateCombinedLeaderboardCache();
      const student = await database.getParticipantById(attempt.studentId);
      await database.insertAuditLog({
        action: 'FORCE_SUBMIT',
        actor: getAdminLoginId(),
        targetStudentId: attempt.studentId,
        targetSpecialId: student?.specialId ?? null,
        quizId: quiz.id,
        attemptId: attempt.id,
        reason: 'Administrator force-submitted active attempt.',
        metadata: { quizTitle: quiz.title },
      });
    }
    res.json({ attempt: await serializeAttemptForAdmin(attempt) });
  });

  app.post('/api/admin/attempts/:attemptId/release-session', requireAdmin, async (req, res) => {
    const attempt = await database.getAttemptById(req.params.attemptId);
    const ok = await database.releaseAttemptSessionLock(req.params.attemptId);
    if (!ok || !attempt) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    if (attempt.activeSessionHash) {
      sessionCache.delete(attempt.activeSessionHash);
    }
    const student = await database.getParticipantById(attempt.studentId);
    await database.insertAuditLog({
      action: 'RELEASE_SESSION',
      actor: getAdminLoginId(),
      targetStudentId: attempt.studentId,
      targetSpecialId: student?.specialId ?? null,
      quizId: attempt.quizId,
      attemptId: attempt.id,
      reason: 'Administrator released attempt session lock.',
    });
    res.json({ ok: true });
  });

  app.post('/api/admin/attempts/:attemptId/reconduct', requireAdmin, async (req, res) => {
    const attempt = await database.getAttemptById(req.params.attemptId);
    if (!attempt) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    const canReconduct =
      attempt.status === 'cancelled' ||
      attempt.submissionReason === 'tab_switch_violation' ||
      (attempt.status === 'flagged_submitted' && attempt.submissionReason === 'violation');
    if (!canReconduct) {
      res.status(409).json({
        error: 'Only cancelled or violation-terminated attempts can be reconducted.',
      });
      return;
    }
    const quiz = await database.getQuizById(attempt.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const student = await database.getParticipantById(attempt.studentId);
    if (attempt.activeSessionHash) {
      sessionCache.delete(attempt.activeSessionHash);
    }
    let nextAttemptNumber = (attempt.attemptNumber || 1) + 1;
    await database.runTransaction(async () => {
      await database.supersedeAttempt(attempt.id);
      await database.grantRetakeAuthorization(attempt.studentId, quiz.id, {
        authorizedBy: getAdminLoginId(),
        reason: 'Reconducted cancelled attempt.',
        previousAttemptId: attempt.id,
      });
      await database.insertAuditLog({
        action: 'reconduct_attempt',
        actor: getAdminLoginId(),
        targetStudentId: attempt.studentId,
        targetSpecialId: student?.specialId ?? null,
        quizId: quiz.id,
        attemptId: attempt.id,
        reason: 'Administrator reconducted cancelled attempt; fresh paper authorized.',
        metadata: {
          quizTitle: quiz.title,
          previousStatus: attempt.status,
          previousReason: attempt.submissionReason,
          nextAttemptNumber,
        },
      });
    });
    invalidateCombinedLeaderboardCache();
    res.json({
      reconducted: true,
      attemptId: attempt.id,
      studentId: attempt.studentId,
      quizId: quiz.id,
      nextAttemptNumber,
    });
  });

  app.delete('/api/admin/attempts/:attemptId', requireAdmin, async (req, res) => {
    const existing = await database.getAttemptById(req.params.attemptId);
    const owner = existing ? await database.getParticipantById(existing.studentId) : null;
    const item = await database.trashAttempt(req.params.attemptId, getAdminLoginId());
    if (!item) {
      res.status(404).json({ error: 'Attempt not found.' });
      return;
    }
    audit('ATTEMPT_DELETED', {
      attemptId: req.params.attemptId,
      quizId: existing?.quizId ?? null,
      targetStudentId: existing?.studentId ?? null,
      targetSpecialId: owner?.specialId ?? null,
      reason: 'Deleted an examination attempt (recoverable from Trash).',
      metadata: { status: existing?.status ?? null, score: existing?.score ?? null, trashId: item.id },
    });
    res.json({ ok: true, trashId: item.id });
  });

  // --- Trash: recover accidentally deleted quizzes, participants and attempts ---

  app.get('/api/admin/trash', requireAdmin, async (_req, res) => {
    const retentionDays = config.trashRetentionDays;
    const items = (await database.listTrash()).map((t) => ({
      ...t,
      expiresAt: new Date(new Date(t.deletedAt).getTime() + retentionDays * 24 * 60 * 60 * 1000).toISOString(),
    }));
    res.json({ items, retentionDays });
  });

  app.post('/api/admin/trash/:trashId/restore', requireAdmin, async (req, res) => {
    try {
      const item = await database.restoreTrashItem(req.params.trashId);
      audit('TRASH_RESTORED', {
        reason: `Restored ${item.kind} "${item.label}" from Trash.`,
        metadata: { kind: item.kind, trashId: item.id },
      });
      res.json({ ok: true, item });
    } catch (err) {
      if (err instanceof TrashRestoreError) {
        res.status(err.code === 'not_found' ? 404 : 409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  app.delete('/api/admin/trash/:trashId', requireAdmin, async (req, res) => {
    const summary = await database.getTrashItemSummary(req.params.trashId);
    if (!summary || !(await database.purgeTrashItem(req.params.trashId))) {
      res.status(404).json({ error: 'That item is no longer in the trash.' });
      return;
    }
    audit('TRASH_PURGED', {
      reason: `Permanently deleted ${summary.kind} "${summary.label}" from Trash.`,
      metadata: { kind: summary.kind, trashId: summary.id },
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/quizzes/:quizId/leaderboard', requireAdmin, async (req, res) => {
    const quiz = await database.getQuizById(req.params.quizId);
    if (!quiz) {
      res.status(404).json({ error: 'Quiz not found.' });
      return;
    }
    const fullLeaderboard = await getLeaderboardCached(quiz.id);
    const safeLeaderboard = Array.isArray(fullLeaderboard) ? fullLeaderboard : [];
    // A live screen only needs the top of the table. Returning every entry (with per-tier breakdowns) to each
    // open screen every few seconds is hundreds of kilobytes at 1,000 participants, so it is paged by `limit`.
    const rowLimit = clampInt(req.query.limit, 1, 5000, 100);
    const leaderboard = safeLeaderboard.slice(0, rowLimit);
    // Live attempts are summarised in SQL (answered counts via json_each) instead of parsing every attempt.
    const liveAttempts = await database.listLiveAttemptSummaries(quiz.id);
    const participantMap = await database.getParticipantsByIds(liveAttempts.map((a) => a.studentId));
    const inProgress = liveAttempts
      .map((a) => {
        const s = participantMap.get(a.studentId);
        return {
          attemptId: a.attemptId,
          studentId: a.studentId,
          specialId: s ? s.specialId : 'UNKNOWN',
          name: s ? s.name : 'Removed Participant',
          section: s ? s.classroom || s.section || s.branch : '',
          startedAt: a.startedAt,
          expiresAt: a.expiresAt,
          answeredCount: a.answeredCount,
          violationCount: a.violationCount,
        };
      })
      .sort((a, b) => b.violationCount - a.violationCount || a.startedAt.localeCompare(b.startedAt));

    const bank = getQuizBank(quiz);
    res.json({
      quiz: {
        id: quiz.id,
        title: quiz.title,
        subject: quiz.subject,
        status: quiz.status,
        durationMinutes: quiz.durationMinutes,
        maxViolations: quiz.maxViolations,
        totalPoints: getEffectiveTotalPoints(quiz, bank),
        questionCount: getEffectiveQuestionCount(quiz, bank),
        totalBankQuestions: bank.questions.length,
      },
      leaderboard,
      totalRanked: safeLeaderboard.length,
      inProgress: inProgress.slice(0, 100),
      inProgressTotal: inProgress.length,
      serverNow: new Date().toISOString(),
    });
  });

  app.post('/api/admin/settings/password', requireAdmin, async (req, res) => {
    if (getEnvAdminPasscode().length > 0) {
      res.status(400).json({ error: 'Admin password is managed by the ADMIN_PASSCODE environment variable.' });
      return;
    }
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
    const newPasswordProblem =
      newPassword.length > 128 ? 'must be at most 128 characters' : adminPasswordProblem(newPassword);
    if (newPasswordProblem) {
      res.status(400).json({ error: `New password ${newPasswordProblem}.` });
      return;
    }
    const storedHash = await database.getAdminPasswordHash();
    if (storedHash && !verifyPassword(currentPassword, storedHash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    await database.setAdminPasswordHash(hashPassword(newPassword));
    audit('ADMIN_PASSWORD_CHANGED', { reason: 'Administrator password changed; all admin sessions revoked.' });
    await database.revokeAllAdminSessions();
    evictAdminSessionsFromCache();
    const { rawToken } = await createPersistentSession({ role: 'admin' });
    setSessionCookie(req, res, rawToken);
    res.json({ ok: true });
  });

  // Unknown API route handler
  app.use('/api', async (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // --- Frontend: Vite middleware in development, prebuilt static assets in production ---
  if (config.isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (config.isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexHtml)) {
      throw new Error('Production build not found at dist/index.html. Run "npm run build" before "npm start".');
    }
    const staticAssets = loadStaticAssets(distDir);
    app.use(staticAssets.middleware);
    // Remaining files are already-compressed images etc.; a missing hashed bundle must 404 (never index.html).
    app.use('/assets', express.static(path.join(distDir, 'assets'), { index: false, maxAge: '7d' }));
    app.get('/assets', async (_req, res) => {
      res.status(404).type('text/plain').send('Not found');
    });
    app.use(express.static(distDir, { index: false, maxAge: '1d' }));
    app.get('*', async (req, res, next) => {
      if (path.extname(req.path)) {
        next();
        return;
      }
      staticAssets.sendIndex(req, res);
    });
  }

  app.use((_req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // Central error handler: JSON responses, no stack traces or internals leaked to clients.
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number };
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: 'The request is too large.' });
      return;
    }
    if (err instanceof SyntaxError && e?.status === 400) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    const clientStatus = e?.status ?? e?.statusCode;
    if (typeof clientStatus === 'number' && clientStatus >= 400 && clientStatus < 500) {
      res.status(clientStatus).json({ error: 'Invalid request.' });
      return;
    }
    log.error('unhandled route error', err, { requestId: req.requestId, method: req.method, path: req.path });
    res.status(500).json({
      error: 'Something went wrong on the server. Please try again.',
      requestId: req.requestId,
    });
  });

  // Background server-authoritative deadline sweep so expired/disconnected attempts
  // are automatically finalized and graded even when participants close their browsers.
  let sweepRunning = false;
  const expirySweep = setInterval(async () => {
    if (sweepRunning) return;
    sweepRunning = true;
    try {
      await finalizeAllExpiredAttempts();
    } catch (err) {
      log.error('deadline sweep failed', err);
    } finally {
      sweepRunning = false;
    }
  }, 10_000);
  if (typeof expirySweep.unref === 'function') expirySweep.unref();

  // Event-loop lag monitor. Node serves everyone from one thread, so a stalled loop is exactly what
  // participants feel as "the exam is slow". Warn when the worst delay in a window is large.
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();
  const loopTimer = setInterval(() => {
    const p99 = loopDelay.percentile(99) / 1e6;
    const max = loopDelay.max / 1e6;
    const fields = { p99Ms: Math.round(p99), maxMs: Math.round(max), rssMb: Math.round(process.memoryUsage().rss / 1048576) };
    if (max > 1000 || p99 > 250) log.warn('event loop lag', fields);
    else log.debug('event loop', fields);
    loopDelay.reset();
  }, 10_000);
  if (typeof loopTimer.unref === 'function') loopTimer.unref();

  // Hourly housekeeping: drop trash past its retention window.
  const runMaintenance = async () => {
    try {
      const purged = await database.purgeExpiredTrash(config.trashRetentionDays);
      if (purged > 0) log.info('purged expired trash', { purged });
    } catch (err) {
      log.error('maintenance failed', err);
    }
  };
  runMaintenance();
  const maintenanceTimer = setInterval(runMaintenance, 60 * 60 * 1000);
  if (typeof maintenanceTimer.unref === 'function') maintenanceTimer.unref();

  const stopBackups = config.backup.enabled
    ? startBackupScheduler(database, {
        dir: defaultBackupDir(database),
        intervalHours: config.backup.intervalHours,
        keep: config.backup.keep,
      })
    : () => {};

  const server = app.listen(PORT, config.host, () => {
    log.info('server listening', {
      url: `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${PORT}`,
      env: config.env,
      database: database.dbPath,
      backups: config.backup.enabled ? defaultBackupDir(database) : 'disabled',
    });
  });
  // Stay above typical load-balancer idle timeouts (60s) to avoid sporadic 502s.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    clearInterval(expirySweep);
    clearInterval(maintenanceTimer);
    clearInterval(loopTimer);
    loopDelay.disable();
    stopBackups();
    loginLimiter.stop();
    sessionLimiter.stop();
    const force = setTimeout(() => {
      log.error('forced shutdown after timeout');
      process.exit(1);
    }, 15_000);
    force.unref();
    server.close(async () => {
      try {
        await database.close();
      } catch (err) {
        log.error('database close failed', err);
      }
      log.info('shutdown complete');
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  log.error('unhandled promise rejection', reason);
});
process.on('uncaughtException', (err) => {
  // State is in SQLite (synchronous writes), so restarting is safe and the right recovery.
  log.error('uncaught exception; exiting', err);
  process.exit(1);
});

bootstrapServer().catch((err) => {
  log.error('failed to start server', err);
  process.exit(1);
});
