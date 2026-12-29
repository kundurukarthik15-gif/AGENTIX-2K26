import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  QuestionBankStore,
  normalizeDifficultyTier,
  resolveCorrectOptionIndex,
  sanitizeBankFilename,
  type BankQuestion,
} from './questionBank.ts';
import { createDefaultQuizConfig, normalizeQuizConfig, type QuizChannelConfig } from './quizConfig.ts';
import { config } from './config.ts';

import {
  TrashRestoreError,
  type AttemptStatus,
  type AuditLogEntry,
  type PersistedSession,
  type QuizStatus,
  type RetakeAuthorization,
  type StoredAttempt,
  type StoredParticipant,
  type StoredQuestion,
  type StoredQuiz,
  type TrashItem,
  type TrashKind,
  type ViolationEvent,
  type ViolationType,
} from './dbTypes.ts';

export {
  TrashRestoreError,
  type AttemptStatus,
  type AuditLogEntry,
  type PersistedSession,
  type QuizStatus,
  type RetakeAuthorization,
  type StoredAttempt,
  type StoredParticipant,
  type StoredQuestion,
  type StoredQuiz,
  type TrashItem,
  type TrashKind,
  type ViolationEvent,
  type ViolationType,
};

function assertOk<T extends { error: { message: string } | null }>(res: T, ctx: string): T {
  if (res.error) throw new Error(`Supabase ${ctx} failed: ${res.error.message}`);
  return res;
}

function makeId(prefix: string): string { return `${prefix}_${crypto.randomBytes(6).toString('hex')}`; }
function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  if (typeof raw === 'object') {
    return raw as T;
  }
  return fallback;
}

function parseBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === 't' || normalized === '1';
  }
  return false;
}

export class SupabaseQuizDatabase {
  readonly dbPath: string;
  readonly isCustomOrTest: boolean;
  readonly questionBanks: QuestionBankStore;
  private sb: SupabaseClient;
  private hasFinalizedColumn: boolean | null = null;
  private readonly finalizedDateKeys = new Set<string>();

  constructor(questionBanks?: QuestionBankStore) {
    this.questionBanks = questionBanks ?? new QuestionBankStore();
    this.dbPath = 'supabase://' + (config.supabase.url || 'unknown');
    this.isCustomOrTest = process.env.NODE_ENV === 'test';
    const supabaseUrl = config.supabase.url;
    const supabaseKey = config.supabase.serviceRoleKey;
    if (!supabaseUrl || !supabaseKey) {
      throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set when DB_DRIVER=supabase');
    }
    this.sb = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  initSchema(): void {
    // Migrations are applied externally via Supabase SQL editor or migration runner.
  }

  async runTransaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
  async getMeta(key: string): Promise<string | null> {
    const { data, error } = await this.sb.from('app_meta').select('value').eq('key', key).maybeSingle();
    if (error || !data) return null;
    return String(data.value);
  }

  async setMeta(key: string, value: string): Promise<void> {
    assertOk(await this.sb.from('app_meta').upsert({ key, value }), 'setMeta');
  }

  async deleteMeta(key: string): Promise<void> {
    assertOk(await this.sb.from('app_meta').delete().eq('key', key), 'deleteMeta');
  }

  async getAdminPasswordHash(): Promise<string | null> { return this.getMeta('admin_password_hash'); }
  async setAdminPasswordHash(hash: string): Promise<void> { await this.setMeta('admin_password_hash', hash); }

  async listParticipants(): Promise<StoredParticipant[]> {
    const { data, error } = await this.sb.from('participants').select('*').order('special_id', { ascending: true });
    if (error || !data || !Array.isArray(data)) return [];
    return data.map((r) => this.mapParticipant(r));
  }

  async getParticipantById(id: string): Promise<StoredParticipant | null> {
    const { data, error } = await this.sb.from('participants').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return this.mapParticipant(data);
  }

  async getParticipantBySpecialId(specialId: string): Promise<StoredParticipant | null> {
    const { data, error } = await this.sb.from('participants').select('*').ilike('special_id', specialId).maybeSingle();
    if (error || !data) return null;
    return this.mapParticipant(data);
  }

  async getExistingSpecialIdSet(): Promise<Set<string>> {
    const { data, error } = await this.sb.from('participants').select('special_id');
    if (error || !data) return new Set();
    return new Set(data.map((r) => String(r.special_id).toUpperCase()));
  }

  async countParticipants(): Promise<{ total: number; active: number; disabled: number; pinProtected: number }> {
    const { data, error } = await this.sb.from('participants').select('active, pin_hash');
    if (error || !data) return { total: 0, active: 0, disabled: 0, pinProtected: 0 };
    return {
      total: data.length,
      active: data.filter((r) => r.active).length,
      disabled: data.filter((r) => !r.active).length,
      pinProtected: data.filter((r) => r.pin_hash).length,
    };
  }

  async insertParticipant(p: StoredParticipant): Promise<void> {
    assertOk(await this.sb.from('participants').insert({
      id: p.id, special_id: p.specialId.toUpperCase(), name: p.name,
      registration_number: p.registrationNumber, receipt_number: p.receiptNumber.toUpperCase(),
      branch: p.branch, year: p.year, classroom: p.classroom,
      section: p.section || p.classroom || p.branch,
      batch_id: p.batchId || 'batch_1',
      active: p.active,
      pin_hash: p.pinHash, created_at: p.createdAt, updated_at: p.updatedAt,
    }), 'insertParticipant');
  }

  async updateParticipant(p: StoredParticipant): Promise<void> {
    assertOk(await this.sb.from('participants').update({
      special_id: p.specialId.toUpperCase(), name: p.name,
      registration_number: p.registrationNumber, receipt_number: p.receiptNumber.toUpperCase(),
      branch: p.branch, year: p.year, classroom: p.classroom,
      section: p.section || p.classroom || p.branch,
      batch_id: p.batchId || 'batch_1',
      active: p.active,
      pin_hash: p.pinHash, updated_at: p.updatedAt,
    }).eq('id', p.id), 'updateParticipant');
  }

  async deleteParticipant(id: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('participants').delete({ count: 'exact' }).eq('id', id),
      'deleteParticipant'
    );
    return (result.count ?? 0) > 0;
  }

  async listQuizzes(): Promise<StoredQuiz[]> {
    const { data, error } = await this.sb.from('quiz_batches').select('*').order('created_at', { ascending: true });
    if (error || !data) return [];
    return data.map((r) => this.mapQuiz(r));
  }

  async getQuizById(id: string): Promise<StoredQuiz | null> {
    const { data, error } = await this.sb.from('quiz_batches').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return this.mapQuiz(data);
  }

  async insertQuiz(q: StoredQuiz): Promise<void> {
    assertOk(await this.sb.from('quiz_batches').insert({
      id: q.id, title: q.title, subject: q.subject, description: q.description, status: q.status,
      duration_minutes: q.durationMinutes, max_violations: q.maxViolations,
      shuffle_questions: q.shuffleQuestions ? 1 : 0, shuffle_options: q.shuffleOptions ? 1 : 0,
      show_results_after_submit: q.showResultsAfterSubmit ? 1 : 0, show_leaderboard: q.showLeaderboard ? 1 : 0,
      allow_retake: q.allowRetake ? 1 : 0,
      question_bank_file: sanitizeBankFilename(q.questionBankFile),
      allocate_count: q.allocateCount && q.allocateCount > 0 ? Math.floor(q.allocateCount) : null,
      config_json: q.config, start_at_utc: q.startAtUtc ?? null,
      global_deadline_utc: q.globalDeadlineUtc ?? null,
      config_locked: q.configLocked ? 1 : 0, bank_version: q.bankVersion ?? null,
      round_id: q.roundId ?? null,
      created_at: q.createdAt, updated_at: q.updatedAt,
    }), 'insertQuiz');
  }

  async updateQuiz(q: StoredQuiz): Promise<void> {
    assertOk(await this.sb.from('quiz_batches').update({
      title: q.title, subject: q.subject, description: q.description, status: q.status,
      duration_minutes: q.durationMinutes, max_violations: q.maxViolations,
      shuffle_questions: q.shuffleQuestions ? 1 : 0, shuffle_options: q.shuffleOptions ? 1 : 0,
      show_results_after_submit: q.showResultsAfterSubmit ? 1 : 0, show_leaderboard: q.showLeaderboard ? 1 : 0,
      allow_retake: q.allowRetake ? 1 : 0,
      question_bank_file: sanitizeBankFilename(q.questionBankFile),
      allocate_count: q.allocateCount && q.allocateCount > 0 ? Math.floor(q.allocateCount) : null,
      config_json: q.config, start_at_utc: q.startAtUtc ?? null,
      global_deadline_utc: q.globalDeadlineUtc ?? null,
      config_locked: q.configLocked ? 1 : 0, bank_version: q.bankVersion ?? null,
      ...(q.roundId !== undefined ? { round_id: q.roundId } : {}),
      updated_at: q.updatedAt,
    }).eq('id', q.id), 'updateQuiz');
  }

  async deleteQuiz(id: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('quiz_batches').delete({ count: 'exact' }).eq('id', id),
      'deleteQuiz'
    );
    return (result.count ?? 0) > 0;
  }

  async listAttempts(): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').order('submitted_at', { ascending: false, nullsFirst: true });
    if (error || !data) return [];
    return data.map((r) => this.mapAttempt(r));
  }

  async listInProgressAttempts(): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('status', 'in_progress');
    if (error || !data) return [];
    return data.map((r) => this.mapAttempt(r));
  }

  /** In-progress attempts whose own time limit OR whose quiz's global deadline has passed. */
  async listExpiredInProgressAttempts(nowIso: string): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*, quiz_batches!inner(global_deadline_utc)').eq('status', 'in_progress').eq('is_superseded', false);
    if (error || !data || !Array.isArray(data)) return [];
    const nowMs = new Date(nowIso).getTime();
    return data
      .filter((r: any) => {
        const expiresMs = new Date(r.expires_at).getTime();
        const globalMs = r.quiz_batches?.global_deadline_utc ? new Date(r.quiz_batches.global_deadline_utc).getTime() : Infinity;
        return nowMs >= Math.min(expiresMs, globalMs);
      })
      .map((r: any) => this.mapAttempt(r));
  }

  async listAttemptsByStudent(studentId: string): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('student_id', studentId).order('submitted_at', { ascending: false, nullsFirst: true });
    if (error || !data || !Array.isArray(data)) return [];
    return data.map((r) => this.mapAttempt(r));
  }

  async listAttemptsByQuiz(quizId: string): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('quiz_batch_id', quizId).order('submitted_at', { ascending: false, nullsFirst: true });
    if (error || !data || !Array.isArray(data)) return [];
    return data.map((r) => this.mapAttempt(r));
  }

  async getAttemptById(id: string): Promise<StoredAttempt | null> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return this.mapAttempt(data);
  }

  async getInProgressAttempt(studentId: string, quizId: string): Promise<StoredAttempt | null> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('student_id', studentId).eq('quiz_batch_id', quizId).eq('status', 'in_progress').eq('is_superseded', false).order('started_at', { ascending: false }).limit(1).maybeSingle();
    if (error || !data) return null;
    return this.mapAttempt(data);
  }

  async getAnyInProgressAttemptForStudent(studentId: string): Promise<StoredAttempt | null> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('student_id', studentId).eq('status', 'in_progress').eq('is_superseded', false).order('started_at', { ascending: false }).limit(1).maybeSingle();
    if (error || !data) return null;
    return this.mapAttempt(data);
  }

  async getAttemptByStudentAndQuiz(studentId: string, quizId: string): Promise<StoredAttempt | null> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').eq('student_id', studentId).eq('quiz_batch_id', quizId).eq('is_superseded', false).limit(1).maybeSingle();
    if (error || !data) return null;
    return this.mapAttempt(data);
  }

  async supersedeAttempt(attemptId: string): Promise<void> {
    assertOk(
      await this.sb.from('quiz_attempts').update({ is_superseded: true, superseded_at: new Date().toISOString(), active_session_hash: null }).eq('id', attemptId),
      'supersedeAttempt'
    );
  }

  async insertAttempt(a: StoredAttempt): Promise<void> {
    const violationCount = Math.max(a.violationCount ?? 0, a.violations.length);
    const hasUnsync = a.hasUnsynchronized || (a.unsynchronizedResponses?.length ?? 0) > 0;
    assertOk(await this.sb.from('quiz_attempts').insert({
      id: a.id, quiz_batch_id: a.quizId, student_id: a.studentId, status: a.status,
      started_at: a.startedAt, expires_at: a.expiresAt, submitted_at: a.submittedAt ?? null,
      elapsed_seconds: a.elapsedSeconds, score: a.score, total_points: a.totalPoints, accuracy: a.accuracy,
      question_order: a.questionOrder, question_sources: a.questionSources || {},
      bank_version: a.bankVersion ?? null, option_orders: a.optionOrders, answers: a.answers,
      unsynchronized_responses: a.unsynchronizedResponses || [],
      has_unsynchronized: Boolean(hasUnsync), violations: a.violations, violation_count: violationCount,
      submission_reason: a.submissionReason, instructions_acknowledged_at: a.instructionsAcknowledgedAt ?? null,
      active_session_hash: a.activeSessionHash ?? null,
      attempt_number: Math.max(1, a.attemptNumber || 1),
      is_superseded: Boolean(a.isSuperseded), superseded_at: a.supersededAt ?? null,
    }), 'insertAttempt');
  }

  async updateAttempt(a: StoredAttempt): Promise<void> {
    const violationCount = Math.max(a.violationCount ?? 0, a.violations.length);
    const hasUnsync = a.hasUnsynchronized || (a.unsynchronizedResponses?.length ?? 0) > 0;
    assertOk(await this.sb.from('quiz_attempts').update({
      status: a.status, expires_at: a.expiresAt, submitted_at: a.submittedAt ?? null,
      elapsed_seconds: a.elapsedSeconds, score: a.score, total_points: a.totalPoints, accuracy: a.accuracy,
      answers: a.answers, unsynchronized_responses: a.unsynchronizedResponses || [],
      has_unsynchronized: Boolean(hasUnsync), violations: a.violations, violation_count: violationCount,
      submission_reason: a.submissionReason, active_session_hash: a.activeSessionHash ?? null,
    }).eq('id', a.id), 'updateAttempt');
  }

  async releaseAttemptSessionLock(attemptId: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('quiz_attempts').update({ active_session_hash: null }, { count: 'exact' }).eq('id', attemptId),
      'releaseAttemptSessionLock'
    );
    return (result.count ?? 0) > 0;
  }

  async releaseStudentSessionLocks(studentId: string): Promise<void> {
    assertOk(await this.sb.from('quiz_attempts').update({ active_session_hash: null }).eq('student_id', studentId), 'releaseStudentSessionLocks.attempts');
    assertOk(await this.sb.from('sessions').delete().eq('student_id', studentId), 'releaseStudentSessionLocks.sessions');
  }

  async deleteAttempt(id: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('quiz_attempts').delete({ count: 'exact' }).eq('id', id),
      'deleteAttempt'
    );
    return (result.count ?? 0) > 0;
  }

  async hasUnusedRetakeAuthorization(studentId: string, quizId: string): Promise<boolean> {
    const { data, error } = await this.sb.from('retake_authorizations').select('id').eq('student_id', studentId).eq('quiz_id', quizId).is('used_at', null).limit(1).maybeSingle();
    if (error || !data) return false;
    return true;
  }

  async grantRetakeAuthorization(studentId: string, quizId: string, options?: { authorizedBy?: string; reason?: string; previousAttemptId?: string | null }): Promise<RetakeAuthorization> {
    const { data: existing, error: existingError } = await this.sb.from('retake_authorizations').select('*').eq('student_id', studentId).eq('quiz_id', quizId).is('used_at', null).limit(1).maybeSingle();
    if (existing && !existingError) {
      const e = existing as any;
      return { id: e.id, studentId: e.student_id, quizId: e.quiz_id, authorizedAt: e.authorized_at, authorizedBy: e.authorized_by || 'admin', reason: e.reason || '', previousAttemptId: typeof e.previous_attempt_id === 'string' ? e.previous_attempt_id : null, usedAt: null };
    }
    const auth: RetakeAuthorization = { id: makeId('retake'), studentId, quizId, authorizedAt: new Date().toISOString(), authorizedBy: options?.authorizedBy || 'admin', reason: options?.reason || '', previousAttemptId: options?.previousAttemptId ?? null, usedAt: null };
    assertOk(await this.sb.from('retake_authorizations').insert({
      id: auth.id, student_id: auth.studentId, quiz_id: auth.quizId, authorized_at: auth.authorizedAt,
      authorized_by: auth.authorizedBy, reason: auth.reason, previous_attempt_id: auth.previousAttemptId, used_at: null,
    }), 'grantRetakeAuthorization');
    return auth;
  }

  async consumeRetakeAuthorization(studentId: string, quizId: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('retake_authorizations').update({ used_at: new Date().toISOString() }, { count: 'exact' }).eq('student_id', studentId).eq('quiz_id', quizId).is('used_at', null),
      'consumeRetakeAuthorization'
    );
    return (result.count ?? 0) > 0;
  }

  async listUnusedRetakeQuizIdsForStudent(studentId: string): Promise<string[]> {
    const { data, error } = await this.sb.from('retake_authorizations').select('quiz_id').eq('student_id', studentId).is('used_at', null);
    if (error || !data || !Array.isArray(data)) return [];
    return [...new Set(data.map((r) => r.quiz_id))];
  }

  async insertAuditLog(entry: { action: string; actor: string; targetStudentId?: string | null; targetSpecialId?: string | null; quizId?: string | null; attemptId?: string | null; reason?: string; metadata?: Record<string, unknown> }): Promise<AuditLogEntry> {
    const log: AuditLogEntry = { id: makeId('audit'), action: entry.action, actor: entry.actor, targetStudentId: entry.targetStudentId ?? null, targetSpecialId: entry.targetSpecialId ?? null, quizId: entry.quizId ?? null, attemptId: entry.attemptId ?? null, reason: entry.reason ?? '', metadata: entry.metadata ?? {}, createdAt: new Date().toISOString() };
    assertOk(await this.sb.from('audit_logs').insert({
      id: log.id, action: log.action, actor: log.actor, target_student_id: log.targetStudentId,
      target_special_id: log.targetSpecialId, quiz_id: log.quizId, attempt_id: log.attemptId,
      reason: log.reason, metadata_json: log.metadata, created_at: log.createdAt,
    }), 'insertAuditLog');
    return log;
  }

  async listAuditLogs(limit = 200): Promise<AuditLogEntry[]> {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const { data, error } = await this.sb.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(safeLimit);
    if (error || !data) return [];
    return data.map((row) => ({
      id: String(row.id), action: String(row.action), actor: String(row.actor),
      targetStudentId: typeof row.target_student_id === 'string' ? row.target_student_id : null,
      targetSpecialId: typeof row.target_special_id === 'string' ? row.target_special_id : null,
      quizId: typeof row.quiz_id === 'string' ? row.quiz_id : null,
      attemptId: typeof row.attempt_id === 'string' ? row.attempt_id : null,
      reason: String(row.reason || ''),
      metadata: typeof row.metadata_json === 'object' && row.metadata_json !== null ? row.metadata_json as Record<string, unknown> : {},
      createdAt: String(row.created_at),
    }));
  }

  async pruneExpiredSessions(): Promise<void> {
    assertOk(await this.sb.from('sessions').delete().lte('expires_at', Date.now()), 'pruneExpiredSessions');
  }

  async insertSession(session: PersistedSession): Promise<void> {
    await this.pruneExpiredSessions();
    assertOk(await this.sb.from('sessions').insert({
      token_hash: session.tokenHash, role: session.role, student_id: session.studentId ?? null,
      created_at: session.createdAt, last_seen_at: session.lastSeenAt, expires_at: session.expiresAt,
    }), 'insertSession');
  }

  async findSession(tokenHash: string): Promise<PersistedSession | null> {
    const { data, error } = await this.sb.from('sessions').select('*').eq('token_hash', tokenHash).maybeSingle();
    if (error || !data) return null;
    const session = this.mapSession(data);
    if (session.expiresAt <= Date.now()) { await this.deleteSessionByHash(tokenHash); return null; }
    return session;
  }

  async touchSession(tokenHash: string, newExpiresAt?: number): Promise<void> {
    const now = Date.now();
    if (typeof newExpiresAt === 'number') {
      assertOk(await this.sb.from('sessions').update({ last_seen_at: now, expires_at: newExpiresAt }).eq('token_hash', tokenHash), 'touchSession');
    } else {
      assertOk(await this.sb.from('sessions').update({ last_seen_at: now }).eq('token_hash', tokenHash), 'touchSession');
    }
  }

  async deleteSessionByHash(tokenHash: string): Promise<void> {
    assertOk(await this.sb.from('sessions').delete().eq('token_hash', tokenHash), 'deleteSessionByHash');
  }

  async deleteSessionsForStudent(studentId: string): Promise<void> {
    assertOk(await this.sb.from('sessions').delete().eq('student_id', studentId), 'deleteSessionsForStudent');
  }

  async revokeAllAdminSessions(): Promise<void> {
    assertOk(await this.sb.from('sessions').delete().eq('role', 'admin'), 'revokeAllAdminSessions');
  }

  // ------------------------------------------------------------------
  // Question Bank Management (Supabase)
  // ------------------------------------------------------------------

  async listQuestionBanks(): Promise<Array<{
    id: string; filename: string; setId: string; title: string | null;
    subject: string | null; description: string | null;
    allocatedRound: string | null; version: string | null;
    questionCount: number; difficultyStats: { easy: number; medium: number; hard: number; challenging: number };
    createdAt: string; updatedAt: string;
  }>> {
    const { data, error } = await this.sb
      .from('question_banks')
      .select('id, filename, set_id, title, subject, description, allocated_round, version, question_count, difficulty_stats, created_at, updated_at')
      .order('created_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id,
      filename: r.filename,
      setId: r.set_id,
      title: r.title,
      subject: r.subject,
      description: r.description,
      allocatedRound: r.allocated_round,
      version: r.version,
      questionCount: r.question_count,
      difficultyStats: parseJson<{ easy: number; medium: number; hard: number; challenging: number }>(r.difficulty_stats, { easy: 0, medium: 0, hard: 0, challenging: 0 }),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async getQuestionBank(bankId: string): Promise<any | null> {
    const { data, error } = await this.sb
      .from('question_banks')
      .select('*')
      .eq('id', bankId)
      .maybeSingle();
    if (error || !data) return null;
    return data;
  }

  async saveQuestionBank(payload: {
    filename: string; contentBase64: string; roundId?: string | null;
    roundLabel?: string | null; replace?: boolean;
  }): Promise<any> {
    const crypto = await import('node:crypto');
    const cleanB64 = payload.contentBase64.includes(',')
      ? payload.contentBase64.slice(payload.contentBase64.indexOf(',') + 1)
      : payload.contentBase64;
    const buffer = Buffer.from(cleanB64, 'base64');
    const rawText = buffer.toString('utf8');
    let parsed: unknown;
    try { parsed = JSON.parse(rawText); } catch {
      throw new Error('Invalid JSON format.');
    }
    const questions = this.extractQuestionsFromJson(parsed);
    if (questions.length === 0) {
      throw new Error('No questions found in the uploaded file.');
    }
    const validated: any[] = [];
    const seenIds = new Set<string>();
    const difficultyStats: Record<string, number> = { easy: 0, medium: 0, hard: 0, challenging: 0 };
    const errors: string[] = [];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const rowNum = i + 1;
      const qId = String(q.id ?? '').trim();
      const rawDiff = String(q.difficultyTier ?? q.difficulty_tier ?? q.difficulty ?? '').trim().toLowerCase();
      const difficultyTier = normalizeDifficultyTier(rawDiff);
      const validDiffs = ['easy', 'medium', 'hard', 'challenging', 'basic', 'intermediate', 'very_hard', 'veryhard'];
      const diffKey =
        difficultyTier === 'basic'
          ? 'easy'
          : difficultyTier === 'intermediate'
            ? 'medium'
            : difficultyTier === 'hard'
              ? 'hard'
              : 'challenging';
      const prompt = String(q.question ?? q.prompt ?? '').trim();
      const options = Array.isArray(q.options) ? q.options.map((o: unknown) => String(o ?? '').trim()) : [];
      if (!qId) { errors.push(`Row ${rowNum}: Missing question ID.`); continue; }
      if (seenIds.has(qId)) { errors.push(`Row ${rowNum}: Duplicate question ID "${qId}".`); continue; }
      if (!rawDiff || !validDiffs.includes(rawDiff.replace(/[\s-]+/g, '_'))) {
        errors.push(`Row ${rowNum}: Invalid difficulty "${rawDiff}".`); continue; }
      if (!prompt) { errors.push(`Row ${rowNum}: Missing question text.`); continue; }
      if (options.length !== 4) {
        errors.push(`Row ${rowNum}: Must have exactly 4 options (found ${options.length}).`);
        continue; }
      const uniqueOptions = new Set(options);
      if (uniqueOptions.size !== 4) {
        errors.push(`Row ${rowNum}: Options must be distinct.`); continue; }
      const correctIndex = resolveCorrectOptionIndex(q as Record<string, unknown>, options);
      if (correctIndex === -1) {
        errors.push(`Row ${rowNum}: Correct answer does not match any option.`); continue; }
      seenIds.add(qId);
      difficultyStats[diffKey] = (difficultyStats[diffKey] || 0) + 1;
      validated.push({
        id: qId, prompt, options, correctOptionIndex: correctIndex,
        difficulty: diffKey, difficultyTier,
        points: difficultyTier === 'basic' ? 1 : difficultyTier === 'intermediate' ? 2 : difficultyTier === 'hard' ? 3 : 4,
        category: q.category ?? 'General',
        setId: q.set_id ?? q.setId ?? payload.filename.replace(/\.json$/i, ''),
        sourceFile: payload.filename, explanation: q.explanation ?? undefined,
      });
    }
    if (errors.length > 0) { throw new Error(errors.join('; ')); }
    const bankId = makeId('bank');
    const now = new Date().toISOString();
    const version = `v_${crypto.createHash('sha256').update(JSON.stringify(validated)).digest('hex').slice(0, 12)}`;
    const existing = await this.sb.from('question_banks').select('id, filename').eq('filename', payload.filename).maybeSingle();
    if (existing.data && !payload.replace) {
      throw new Error(`A question bank with filename "${payload.filename}" already exists. Use "Replace" to overwrite.`);
    }
    if (existing.data && payload.replace) {
      assertOk(await this.sb.from('questions').delete().eq('bank_id', existing.data.id), 'saveQuestionBank.deleteQuestions');
      assertOk(await this.sb.from('question_banks').delete().eq('id', existing.data.id), 'saveQuestionBank.deleteBank');
    }
    const { data: bankData, error: bankError } = assertOk(await this.sb
      .from('question_banks')
      .insert({
        id: bankId, filename: payload.filename,
        set_id: validated[0]?.setId ?? payload.filename.replace(/\.json$/i, ''),
        title: payload.filename.replace(/\.json$/i, ''),
        subject: validated[0]?.category ?? 'General',
        description: `Imported from ${payload.filename}`,
        allocated_round: payload.roundLabel ?? null, version,
        question_count: validated.length,
        difficulty_stats: difficultyStats,
        created_at: now, updated_at: now,
      })
      .select()
      .maybeSingle(), 'saveQuestionBank.insertBank');
    if (bankError || !bankData) {
      throw new Error('Failed to save question bank.');
    }
    const questionRows = validated.map((q, idx) => ({
      id: makeId('q'), bank_id: bankId, prompt: q.prompt, options: q.options,
      correct_option_index: q.correctOptionIndex, points: q.points, difficulty: q.difficulty,
      difficulty_tier: q.difficultyTier, category: q.category, set_id: q.setId,
      source_file: q.sourceFile, explanation: q.explanation, created_at: now,
    }));
    const { error: qError } = await this.sb.from('questions').insert(questionRows);
    if (qError) {
      await this.sb.from('question_banks').delete().eq('id', bankId);
      throw new Error(qError.message || 'Failed to save questions.');
    }
    return { bank: bankData };
  }

  async deleteQuestionBank(bankId: string): Promise<boolean> {
    assertOk(await this.sb.from('questions').delete().eq('bank_id', bankId), 'deleteQuestionBank.questions');
    const result = assertOk(
      await this.sb.from('question_banks').delete({ count: 'exact' }).eq('id', bankId),
      'deleteQuestionBank.bank'
    );
    return (result.count ?? 0) > 0;
  }

  async assignBankToRound(payload: { bankId: string; roundId: string; roundLabel: string }): Promise<any> {
    const { data } = assertOk(await this.sb
      .from('question_banks')
      .update({ allocated_round: payload.roundLabel })
      .eq('id', payload.bankId)
      .select()
      .maybeSingle(), 'assignBankToRound');
    if (!data) throw new Error('Failed to assign bank to round.');
    return { bank: data };
  }

  private extractQuestionsFromJson(parsed: unknown): any[] {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of ['questions', 'data', 'items', 'bank', 'quiz', 'questionBank', 'results']) {
        if (Array.isArray(obj[key])) return obj[key];
      }
      if (obj.question || obj.prompt || obj.text) return [obj];
    }
    return [];
  }

  private async exportRows(table: string, column: string, value: string | number): Promise<Record<string, unknown>[]> {
    const { data, error } = assertOk(
      await this.sb.from(table).select('*').eq(column, value),
      `exportRows(${table}.${column})`
    );
    return data ?? [];
  }

  /**
   * Trash payload shape (uses real Postgres table names so restoreTrashItem mirrors it 1:1):
   *   quiz:        { quiz_batches, quiz_attempts, retake_authorizations }
   *   participant: { participants, quiz_attempts, retake_authorizations }  (sessions are revoked, not restored)
   *   attempt:     { quiz_attempts }
   */
  async trashQuiz(quizId: string, deletedBy: string): Promise<(TrashItem & { attemptsRemoved: number }) | null> {
    return this.runTransaction(async () => {
      const quiz_batches = await this.exportRows('quiz_batches', 'id', quizId);
      if (quiz_batches.length === 0) return null;
      const quiz_attempts = await this.exportRows('quiz_attempts', 'quiz_batch_id', quizId);
      // migrations/013_retake_authorizations.sql uses column `quiz_id` (not `quiz_batch_id`).
      const retake_authorizations = await this.exportRows('retake_authorizations', 'quiz_id', quizId);
      const title = String(quiz_batches[0].title);
      const deletedAt = new Date().toISOString();
      const itemId = makeId('trash');
      const detail = `${quiz_attempts.length} attempt${quiz_attempts.length === 1 ? '' : 's'} removed with this quiz channel`;
      assertOk(await this.sb.from('trash').insert({
        id: itemId, kind: 'quiz', label: title, detail,
        payload_json: { quiz_batches, quiz_attempts, retake_authorizations },
        deleted_at: deletedAt, deleted_by: deletedBy,
      }), 'trashQuiz.insertTrash');
      assertOk(await this.sb.from('quiz_batches').delete().eq('id', quizId), 'trashQuiz.deleteQuiz');
      return { id: itemId, kind: 'quiz', label: title, detail, deletedAt, deletedBy, attemptsRemoved: quiz_attempts.length };
    });
  }

  async trashParticipant(studentId: string, deletedBy: string): Promise<(TrashItem & { attemptsRemoved: number }) | null> {
    return this.runTransaction(async () => {
      const participants = await this.exportRows('participants', 'id', studentId);
      if (participants.length === 0) return null;
      const quiz_attempts = await this.exportRows('quiz_attempts', 'student_id', studentId);
      const retake_authorizations = await this.exportRows('retake_authorizations', 'student_id', studentId);
      const label = `${String(participants[0].special_id)} · ${String(participants[0].name)}`;
      const detail = `${quiz_attempts.length} attempt${quiz_attempts.length === 1 ? '' : 's'} removed with this participant`;
      const deletedAt = new Date().toISOString();
      const itemId = makeId('trash');
      assertOk(await this.sb.from('trash').insert({
        id: itemId, kind: 'participant', label, detail,
        payload_json: { participants, quiz_attempts, retake_authorizations },
        deleted_at: deletedAt, deleted_by: deletedBy,
      }), 'trashParticipant.insertTrash');
      // Active auth sessions are intentionally revoked on delete and not restored from trash.
      assertOk(await this.sb.from('sessions').delete().eq('student_id', studentId), 'trashParticipant.deleteSessions');
      assertOk(await this.sb.from('participants').delete().eq('id', studentId), 'trashParticipant.deleteParticipant');
      return { id: itemId, kind: 'participant', label, detail, deletedAt, deletedBy, attemptsRemoved: quiz_attempts.length };
    });
  }

  async trashAttempt(attemptId: string, deletedBy: string): Promise<TrashItem | null> {
    return this.runTransaction(async () => {
      const quiz_attempts = await this.exportRows('quiz_attempts', 'id', attemptId);
      if (quiz_attempts.length === 0) return null;
      const quizRows = await this.exportRows('quiz_batches', 'id', String(quiz_attempts[0].quiz_batch_id));
      const studentRows = await this.exportRows('participants', 'id', String(quiz_attempts[0].student_id));
      const quiz = quizRows[0]; const student = studentRows[0];
      const label = `${student ? String(student.special_id) : 'Unknown participant'} · ${quiz ? String(quiz.title) : 'Unknown quiz'}`;
      const detail = `Attempt ${String(quiz_attempts[0].status)} (score ${String(quiz_attempts[0].score)} / ${String(quiz_attempts[0].total_points)})`;
      const deletedAt = new Date().toISOString();
      const itemId = makeId('trash');
      assertOk(await this.sb.from('trash').insert({
        id: itemId, kind: 'attempt', label, detail,
        payload_json: { quiz_attempts }, deleted_at: deletedAt, deleted_by: deletedBy,
      }), 'trashAttempt.insertTrash');
      assertOk(await this.sb.from('quiz_attempts').delete().eq('id', attemptId), 'trashAttempt.deleteAttempt');
      return { id: itemId, kind: 'attempt', label, detail, deletedAt, deletedBy };
    });
  }

  async listTrash(): Promise<TrashItem[]> {
    const { data, error } = await this.sb.from('trash').select('id, kind, label, detail, deleted_at, deleted_by').order('deleted_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r) => ({ id: String(r.id), kind: String(r.kind) as TrashKind, label: String(r.label), detail: String(r.detail || ''), deletedAt: String(r.deleted_at), deletedBy: String(r.deleted_by || 'admin') }));
  }

  async restoreTrashItem(id: string): Promise<TrashItem> {
    const { data, error } = await this.sb.from('trash').select('*').eq('id', id).maybeSingle();
    if (error || !data) throw new TrashRestoreError('not_found', 'That item is no longer in the trash.');
    const payload = (data.payload_json as Record<string, unknown[]>) || {};
    // Restore order respects FK dependencies: parents before children.
    // Falls back to legacy keys (`quizzes`, `attempts`) for trash rows created before this fix.
    const tableKeyFallbacks: ReadonlyArray<{ table: string; legacyKey?: string }> = [
      { table: 'participants' },
      { table: 'quiz_batches', legacyKey: 'quizzes' },
      { table: 'quiz_attempts', legacyKey: 'attempts' },
      { table: 'retake_authorizations' },
    ];
    try {
      await this.runTransaction(async () => {
        for (const { table, legacyKey } of tableKeyFallbacks) {
          const rows = payload[table] ?? (legacyKey ? payload[legacyKey] : undefined) ?? [];
          for (const r of rows) await this.insertRawRow(table, r as Record<string, unknown>);
        }
        assertOk(await this.sb.from('trash').delete().eq('id', id), 'restoreTrashItem.deleteTrash');
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/participants_special_id_key|idx_participants_special_id/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'A participant with the same Participant ID has been created since. Remove or rename it first.');
      }
      if (/idx_quiz_attempts_unique/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'This participant already has a newer attempt for that quiz, so the old one cannot be restored.');
      }
      if (/unique|duplicate/i.test(msg)) throw new TrashRestoreError('conflict', 'Part of this item already exists, so it cannot be restored again.');
      if (/foreign key/i.test(msg)) throw new TrashRestoreError('conflict', 'A quiz or participant this item depends on no longer exists. Restore that first.');
      throw err;
    }
    return { id, kind: String(data.kind) as TrashKind, label: String(data.label), detail: String(data.detail || ''), deletedAt: String(data.deleted_at), deletedBy: String(data.deleted_by || 'admin') };
  }

  private async insertRawRow(table: string, row: Record<string, unknown>): Promise<void> {
    const allowed = ['participants', 'quiz_batches', 'quiz_attempts', 'retake_authorizations'];
    if (!allowed.includes(table)) throw new Error(`Refusing to restore into unexpected table "${table}".`);
    const cols = Object.keys(row);
    if (cols.length === 0) return;
    const values = cols.map((c) => (table === 'quiz_attempts' && c === 'active_session_hash') ? null : row[c]);
    assertOk(await this.sb.from(table).insert(Object.fromEntries(cols.map((c, i) => [c, values[i]]))), `insertRawRow(${table})`);
  }

  async getTrashItemSummary(id: string): Promise<TrashItem | null> {
    const items = await this.listTrash();
    return items.find((t) => t.id === id) ?? null;
  }

  async purgeTrashItem(id: string): Promise<boolean> {
    const result = assertOk(
      await this.sb.from('trash').delete({ count: 'exact' }).eq('id', id),
      'purgeTrashItem'
    );
    return (result.count ?? 0) > 0;
  }

  async purgeExpiredTrash(retentionDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const result = assertOk(
      await this.sb.from('trash').delete({ count: 'exact' }).lt('deleted_at', cutoff),
      'purgeExpiredTrash'
    );
    return result.count ?? 0;
  }

  async getAttemptTotals(): Promise<{ submitted: number; inProgress: number; flagged: number; totalViolations: number }> {
    const { data, error } = await this.sb.from('quiz_attempts').select('status, violation_count');
    if (error || !data) return { submitted: 0, inProgress: 0, flagged: 0, totalViolations: 0 };
    const submitted = data.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled').length;
    const inProgress = data.filter((r) => r.status === 'in_progress').length;
    const flagged = data.filter((r) => r.status !== 'in_progress' && (r.status === 'flagged_submitted' || r.status === 'cancelled' || Number(r.violation_count) > 0)).length;
    const totalViolations = data.reduce((sum, r) => sum + Number(r.violation_count || 0), 0);
    return { submitted, inProgress, flagged, totalViolations };
  }

  async listRecentCompletedAttempts(limit: number): Promise<StoredAttempt[]> {
    const { data, error } = await this.sb.from('quiz_attempts').select('*').neq('status', 'in_progress').neq('status', 'cancelled').order('submitted_at', { ascending: false, nullsFirst: true }).limit(Math.max(1, Math.floor(limit)));
    if (error || !data) return [];
    return data.map((r) => this.mapAttempt(r));
  }

  async listAttemptsWithRecentViolations(finishedLimit: number): Promise<StoredAttempt[]> {
    const { data: live } = await this.sb.from('quiz_attempts').select('*').eq('status', 'in_progress').gt('violation_count', 0);
    const { data: done } = await this.sb.from('quiz_attempts').select('*').neq('status', 'in_progress').filter('violation_count', 'gt', 0).order('submitted_at', { ascending: false }).limit(Math.max(1, Math.floor(finishedLimit)));
    const all: Array<Record<string, unknown>> = [...(live || []), ...(done || [])];
    return all.map((r) => this.mapAttempt(r));
  }

  async getParticipantsByIds(ids: string[]): Promise<Map<string, StoredParticipant>> {
    const result = new Map<string, StoredParticipant>();
    const unique = Array.from(new Set(ids));
    const stmtChunk = 500;
    for (let i = 0; i < unique.length; i += stmtChunk) {
      const chunk = unique.slice(i, i + stmtChunk);
      const { data, error } = await this.sb.from('participants').select('*').in('id', chunk);
      if (error || !data) continue;
      for (const r of data) { const p = this.mapParticipant(r); result.set(p.id, p); }
    }
    return result;
  }

  async getQuizAttemptStats(): Promise<Map<string, { total: number; submitted: number; inProgress: number; flagged: number; unsynchronized: number; averageAccuracy: number }>> {
    const { data, error } = await this.sb.from('quiz_attempts').select('quiz_batch_id, status, violation_count, has_unsynchronized, accuracy').eq('is_superseded', false);
    if (error || !data) return new Map();
    const grouped = new Map<string, typeof data>();
    for (const r of data) {
      const qid = String(r.quiz_batch_id);
      const arr = grouped.get(qid) || []; arr.push(r); grouped.set(qid, arr);
    }
    const map = new Map<string, { total: number; submitted: number; inProgress: number; flagged: number; unsynchronized: number; averageAccuracy: number }>();
    for (const [qid, rows] of grouped) {
      const submitted = rows.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled').length;
      const inProgress = rows.filter((r) => r.status === 'in_progress').length;
      const flagged = rows.filter((r) => r.status === 'flagged_submitted' || r.status === 'cancelled' || Number(r.violation_count) > 0).length;
      const unsynchronized = rows.filter((r) => parseBool(r.has_unsynchronized)).length;
      const submittedRows = rows.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled');
      const avgAcc = submittedRows.length > 0 ? Math.round(submittedRows.reduce((s, r) => s + Number(r.accuracy || 0), 0) / submittedRows.length) : 0;
      map.set(qid, { total: rows.length, submitted, inProgress, flagged, unsynchronized, averageAccuracy: avgAcc });
    }
    return map;
  }

  async getStudentAttemptStats(studentId?: string): Promise<Map<string, { attemptsCount: number; submittedCount: number; hasActive: boolean; totalViolations: number; averageAccuracy: number | null }>> {
    const { data, error } = await this.sb.from('quiz_attempts').select('student_id, status, violation_count, accuracy').eq('is_superseded', false);
    if (error || !data) return new Map();
    const filtered = studentId ? data.filter((r) => r.student_id === studentId) : data;
    const grouped = new Map<string, typeof filtered>();
    for (const r of filtered) {
      const sid = String(r.student_id);
    const arr = grouped.get(sid) || [];
      arr.push(r);
      grouped.set(sid, arr);
    }
    const map = new Map<string, { attemptsCount: number; submittedCount: number; hasActive: boolean; totalViolations: number; averageAccuracy: number | null }>();
    for (const [sid, rows] of grouped) {
      const submittedCount = rows.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled').length;
      const hasActive = rows.some((r) => r.status === 'in_progress');
      const totalViolations = rows.reduce((sum, r) => sum + Number(r.violation_count || 0), 0);
      const submittedRows = rows.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled');
      const avgAcc = submittedRows.length > 0 ? Math.round(submittedRows.reduce((s, r) => s + Number(r.accuracy || 0), 0) / submittedRows.length) : null;
      map.set(sid, { attemptsCount: rows.length, submittedCount, hasActive, totalViolations, averageAccuracy: submittedRows.length > 0 ? avgAcc : null });
    }
    return map;
  }

  async mapInProgressByStudent(): Promise<Map<string, StoredAttempt>> {
    const map = new Map<string, StoredAttempt>();
    for (const a of await this.listInProgressAttempts()) { if (!a.isSuperseded && !map.has(a.studentId)) map.set(a.studentId, a); }
    return map;
  }

  async listUnusedRetakeQuizIdsByStudent(): Promise<Map<string, string[]>> {
    const { data, error } = await this.sb.from('retake_authorizations').select('student_id, quiz_id').is('used_at', null);
    if (error || !data) return new Map();
    const map = new Map<string, string[]>();
    for (const r of data) { const list = map.get(r.student_id) || []; list.push(r.quiz_id); map.set(r.student_id, list); }
    return map;
  }

  async getLeaderboardFingerprint(quizId: string): Promise<string> {
    const { data: attempts } = await this.sb.from('quiz_attempts').select('submitted_at, score, violation_count, elapsed_seconds, is_superseded').eq('quiz_batch_id', quizId).neq('status', 'in_progress').neq('status', 'cancelled');
    const { data: participants } = await this.sb.from('participants').select('updated_at');
    const { data: quiz } = await this.sb.from('quiz_batches').select('updated_at').eq('id', quizId).maybeSingle();
    const aCount = attempts?.length ?? 0;
    const aMaxSubmitted = attempts?.reduce((m, r) => { const v = r.submitted_at ? new Date(r.submitted_at).getTime() : 0; return v > m ? v : m; }, 0) ?? 0;
    const aSumScore = attempts?.reduce((s, r) => s + Number(r.score || 0), 0) ?? 0;
    const aSumViolations = attempts?.reduce((s, r) => s + Number(r.violation_count || 0), 0) ?? 0;
    const aSumSuperseded = attempts?.filter((r) => parseBool(r.is_superseded)).length ?? 0;
    const aSumElapsed = attempts?.reduce((s, r) => s + Number(r.elapsed_seconds || 0), 0) ?? 0;
    const pCount = participants?.length ?? 0;
    const pMaxUpdated = participants?.reduce((m, r) => { const v = r.updated_at ? new Date(r.updated_at).getTime() : 0; return v > m ? v : m; }, 0) ?? 0;
    const qUpdated = quiz?.updated_at ?? 'none';
    return [aCount, new Date(aMaxSubmitted).toISOString(), aSumScore, aSumViolations, aSumSuperseded, aSumElapsed, pCount, new Date(pMaxUpdated).toISOString(), qUpdated].join('|');
  }

  async listLiveAttemptSummaries(quizId: string): Promise<Array<{ attemptId: string; studentId: string; startedAt: string; expiresAt: string; answeredCount: number; violationCount: number }>> {
    const { data, error } = await this.sb.from('quiz_attempts').select('id, student_id, started_at, expires_at, violation_count, answers').eq('quiz_batch_id', quizId).eq('status', 'in_progress');
    if (error || !data) return [];
    return data.map((r) => ({ attemptId: String(r.id), studentId: String(r.student_id), startedAt: String(r.started_at), expiresAt: String(r.expires_at), answeredCount: Object.keys(r.answers || {}).length, violationCount: Number(r.violation_count || 0) }));
  }

  async queryAttempts(filter: { quizId?: string; status?: string; search?: string }, limit: number, offset: number): Promise<{ rows: StoredAttempt[]; total: number }> {
    let q = this.sb.from('quiz_attempts').select('*', { count: 'exact' });
    if (filter.quizId && filter.quizId !== 'all') q = q.eq('quiz_batch_id', filter.quizId);
    if (filter.status && filter.status !== 'all') {
      if (filter.status === 'flagged') q = q.or('status.eq.flagged_submitted,violation_count.gt.0');
      else q = q.eq('status', filter.status);
    }
    const { data, error, count } = await q.order('submitted_at', { ascending: false, nullsFirst: true }).range(offset, offset + Math.max(1, Math.floor(limit)) - 1);
    if (error || !data) return { rows: [], total: 0 };
    return { rows: data.map((r) => this.mapAttempt(r)), total: count ?? 0 };
  }

  async ping(): Promise<boolean> {
    try { const { error } = await this.sb.from('app_meta').select('key').limit(1); return !error; } catch { return false; }
  }

  async backupTo(destPath: string): Promise<void> {
    const resolvedPath = destPath.toLowerCase().endsWith('.sqlite')
      ? destPath.slice(0, -'.sqlite'.length) + '.json'
      : destPath;
    const parent = path.dirname(resolvedPath);
    await fs.promises.mkdir(parent, { recursive: true });
    const meta = { backedUpAt: new Date().toISOString(), source: 'supabase', note: 'Use Supabase platform backups or pg_dump with DATABASE_URL for full database backups.' };
    await fs.promises.writeFile(resolvedPath, JSON.stringify(meta, null, 2), 'utf8');
  }

  async close(): Promise<void> {
    // Supabase JS client has no explicit close; no-op for compatibility.
  }

  private mapParticipant(row: Record<string, unknown>): StoredParticipant {
    const classroom = String(row.classroom || '');
    const section = String(row.section || classroom || '');
    return { id: String(row.id), specialId: String(row.special_id), name: String(row.name), registrationNumber: String(row.registration_number || ''), receiptNumber: String(row.receipt_number || ''), branch: String(row.branch || ''), year: String(row.year || ''), classroom, section, batchId: String(row.batch_id || 'batch_1'), active: parseBool(row.active), pinHash: typeof row.pin_hash === 'string' ? row.pin_hash : null, createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
  }

  private mapQuiz(row: Record<string, unknown>): StoredQuiz {
    const id = String(row.id);
    const rawFile = typeof row.question_bank_file === 'string' && row.question_bank_file.trim() ? row.question_bank_file.trim() : `${id}.json`;
    const safeFile = sanitizeBankFilename(rawFile);
    const rawAlloc = Number(row.allocate_count);
    const allocateCount = Number.isInteger(rawAlloc) && rawAlloc > 0 ? rawAlloc : null;
    const shuffleQuestions = Number(row.shuffle_questions) === 1;
    const shuffleOptions = Number(row.shuffle_options) === 1;
    const showResultsAfterSubmit = Number(row.show_results_after_submit) === 1;
    const maxViolations = Number(row.max_violations ?? 2);
    const configLocked = Number(row.config_locked) === 1;
    const bankVersion = typeof row.bank_version === 'string' && row.bank_version ? row.bank_version : null;
    const fallbackConfig = createDefaultQuizConfig({ questionBankFile: safeFile, allocateCount, maxViolations, shuffleQuestions, shuffleOptions, showResultsAfterSubmit, defaultPoints: 10, bankQuestionCount: allocateCount ?? 8 });
    const parsedRawConfig = parseJson<unknown>(row.config_json, {});
    const config = normalizeQuizConfig(parsedRawConfig, fallbackConfig);
    config.configLocked = configLocked || config.configLocked;
    if (bankVersion) config.bankVersion = bankVersion;
    if (typeof row.start_at_utc === 'string' && row.start_at_utc) config.schedule.startAtUtc = row.start_at_utc;
    if (typeof row.global_deadline_utc === 'string' && row.global_deadline_utc) config.schedule.globalDeadlineUtc = row.global_deadline_utc;
    return { id, title: String(row.title), subject: String(row.subject), description: String(row.description || ''), status: (row.status as QuizStatus) || 'draft', durationMinutes: Number(row.duration_minutes || 15), maxViolations, shuffleQuestions: config.features.shuffleQuestions, shuffleOptions: config.features.shuffleOptions, showResultsAfterSubmit: config.features.displayMarksAfterSubmit, showLeaderboard: Number(row.show_leaderboard) === 1, allowRetake: Number(row.allow_retake) === 1, questionBankFile: safeFile, allocateCount, config, startAtUtc: config.schedule.startAtUtc, globalDeadlineUtc: config.schedule.globalDeadlineUtc, configLocked: config.configLocked, bankVersion: config.bankVersion, roundId: typeof row.round_id === 'string' && row.round_id ? row.round_id : null, createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
  }

  private mapAttempt(row: Record<string, unknown>): StoredAttempt {
    const violations = parseJson<ViolationEvent[]>(row.violations, []);
    const storedViolations = Number(row.violation_count);
    const unsync = parseJson<Array<{ questionId: string; selectedOptionIndex: number | null; receivedAt: string; reason: string }>>(row.unsynchronized_responses, []);
    return { id: String(row.id), quizId: String(row.quiz_batch_id), studentId: String(row.student_id), status: (row.status as AttemptStatus) || 'in_progress', startedAt: String(row.started_at), expiresAt: String(row.expires_at), submittedAt: typeof row.submitted_at === 'string' ? row.submitted_at : null, elapsedSeconds: Number(row.elapsed_seconds || 0), score: Number(row.score || 0), totalPoints: Number(row.total_points || 0), accuracy: Number(row.accuracy || 0), questionOrder: parseJson<string[]>(row.question_order, []), questionSources: parseJson<Record<string, string>>(row.question_sources, {}), bankVersion: typeof row.bank_version === 'string' ? row.bank_version : null, optionOrders: parseJson<Record<string, number[]>>(row.option_orders, {}), answers: parseJson<Record<string, number>>(row.answers, {}), unsynchronizedResponses: Array.isArray(unsync) ? unsync : [], hasUnsynchronized: parseBool(row.has_unsynchronized) || (Array.isArray(unsync) && unsync.length > 0), violations, violationCount: Number.isFinite(storedViolations) && storedViolations >= violations.length ? storedViolations : violations.length, submissionReason: typeof row.submission_reason === 'string' ? row.submission_reason : null, instructionsAcknowledgedAt: typeof row.instructions_acknowledged_at === 'string' ? row.instructions_acknowledged_at : null, activeSessionHash: typeof row.active_session_hash === 'string' ? row.active_session_hash : null, attemptNumber: Math.max(1, Number(row.attempt_number || 1)), isSuperseded: parseBool(row.is_superseded), supersededAt: typeof row.superseded_at === 'string' ? row.superseded_at : null };
  }

  private mapSession(row: Record<string, unknown>): PersistedSession {
    return { tokenHash: String(row.token_hash), role: row.role === 'admin' ? 'admin' : 'student', studentId: typeof row.student_id === 'string' ? row.student_id : null, createdAt: Number(row.created_at), lastSeenAt: Number(row.last_seen_at), expiresAt: Number(row.expires_at) };
  }
  async assignParticipantToBatch(payload: { participantId: string; batchId: 'batch_1' | 'batch_2' }): Promise<{ assignment: any }> {
    const { data, error } = await this.sb.from('participant_batches').upsert({ id: makeId('batch_assign'), participant_id: payload.participantId, batch_id: payload.batchId, assigned_at: new Date().toISOString(), assigned_by: 'admin' }, { onConflict: 'participant_id' }).select().maybeSingle();
    if (error || !data) throw new Error(error?.message || 'Failed to assign batch.');
    return { assignment: data };
  }

  async getParticipantBatch(participantId: string): Promise<{ assignment: any | null }> {
    const { data, error } = await this.sb.from('participant_batches').select('*').eq('participant_id', participantId).maybeSingle();
    if (error || !data) return { assignment: null };
    return { assignment: data };
  }

  async listParticipantsByBatch(batchId: 'batch_1' | 'batch_2'): Promise<{ participants: any[]; batchId: string }> {
    const { data: assignments, error } = await this.sb.from('participant_batches').select('participant_id').eq('batch_id', batchId);
    if (error || !assignments) return { participants: [], batchId };
    const participantIds = assignments.map((a) => a.participant_id);
    const { data: participants, error: pError } = await this.sb.from('participants').select('*').in('id', participantIds);
    if (pError || !participants) return { participants: [], batchId };
    return { participants, batchId };
  }

  async saveAttemptQuestions(payload: { attemptId: string; questions: Array<{ questionId: string; position: number; sourceFile: string | null; optionOrder: number[]; }> }): Promise<void> {
    const rows = payload.questions.map((q) => ({ id: makeId('attempt_q'), attempt_id: payload.attemptId, question_id: q.questionId, position: q.position, source_file: q.sourceFile, option_order: q.optionOrder, created_at: new Date().toISOString() }));
    const { error } = await this.sb.from('attempt_questions').insert(rows);
    if (error) throw new Error(error.message || 'Failed to save attempt questions.');
  }

  async getAttemptQuestions(attemptId: string): Promise<any[]> {
    const { data, error } = await this.sb.from('attempt_questions').select('*, questions(*)').eq('attempt_id', attemptId).order('position', { ascending: true });
    if (error || !data) return [];
    return data.map((r: any) => ({ id: r.id, attemptId: r.attempt_id, questionId: r.question_id, position: r.position, sourceFile: r.source_file, optionOrder: r.option_order, question: r.questions ? { id: r.questions.id, prompt: r.questions.prompt, options: r.questions.options, correctOptionIndex: r.questions.correct_option_index, points: r.questions.points, difficulty: r.questions.difficulty } : null }));
  }

  private mapJoinedStudent(raw: unknown, fallbackId = ''): {
    id: string; specialId: string; name: string; registrationNumber?: string;
    branch?: string; year?: string; classroom?: string; section?: string; active: boolean;
  } {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
      id: typeof p.id === 'string' ? p.id : fallbackId,
      specialId: typeof p.special_id === 'string' ? p.special_id : '',
      name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Unknown',
      registrationNumber: typeof p.registration_number === 'string' && p.registration_number ? p.registration_number : undefined,
      branch: typeof p.branch === 'string' && p.branch ? p.branch : undefined,
      year: typeof p.year === 'string' && p.year ? p.year : undefined,
      classroom: typeof p.classroom === 'string' && p.classroom ? p.classroom : undefined,
      section: typeof p.section === 'string' && p.section ? p.section : undefined,
      active: parseBool(p.active),
    };
  }

  private async probeFinalizedColumn(): Promise<boolean> {
    if (this.hasFinalizedColumn === true) return true;
    const { error } = await this.sb.from('round2_qualification').select('finalized').limit(1);
    if (!error) {
      this.hasFinalizedColumn = true;
      return true;
    }
    this.hasFinalizedColumn = false;
    return false;
  }

  async listQuizRoundIds(): Promise<Record<string, string | null>> {
    const { data, error } = await this.sb.from('quiz_batches').select('id, round_id');
    if (error || !data) return {};
    const out: Record<string, string | null> = {};
    for (const row of data as Array<{ id: unknown; round_id: unknown }>) {
      out[String(row.id)] = typeof row.round_id === 'string' && row.round_id ? row.round_id : null;
    }
    return out;
  }

  async getQuizRoundId(quizId: string): Promise<string | null> {
    const { data, error } = await this.sb.from('quiz_batches').select('round_id').eq('id', quizId).maybeSingle();
    if (error || !data) return null;
    const rid = (data as { round_id?: unknown }).round_id;
    return typeof rid === 'string' && rid ? rid : null;
  }

  async findCompetitionRoundId(preferred: 'round_1' | 'round_2'): Promise<{ id: string; name: string } | null> {
    const targetName = preferred === 'round_1' ? 'Round 1' : 'Round 2';
    const byId = await this.sb.from('competition_rounds').select('id, name').eq('id', preferred).limit(1);
    if (!byId.error && byId.data && byId.data.length > 0) {
      const r = byId.data[0] as { id: string; name: string };
      return { id: String(r.id), name: String(r.name) };
    }
    const byName = await this.sb.from('competition_rounds').select('id, name').eq('name', targetName).limit(1);
    if (!byName.error && byName.data && byName.data.length > 0) {
      const r = byName.data[0] as { id: string; name: string };
      return { id: String(r.id), name: String(r.name) };
    }
    return null;
  }

  async getRound1Qualification(): Promise<{
    roundId: string; roundName: string; missingRounds?: boolean;
    totalParticipants: number; totalQualified: number; qualificationThreshold: number;
    results: Array<{
      id: string; roundId: string; studentId: string; studentSpecialId: string;
      studentName: string; batchId: 'batch_1' | 'batch_2'; quizBatchId: string;
      attemptId: string; score: number; totalPoints: number; accuracy: number;
      rank: number; qualified: boolean; createdAt: string;
    }>;
  }> {
    const round = await this.findCompetitionRoundId('round_1');
    if (!round) {
      return {
        roundId: '', roundName: 'Round 1', missingRounds: true,
        totalParticipants: 0, totalQualified: 0, qualificationThreshold: 0, results: [],
      };
    }
    const { data: rawResults } = await this.sb
      .from('qualification_results')
      .select('*, participants(special_id, name, batch_id), quiz_batches(id, title)')
      .eq('round_id', round.id)
      .order('rank', { ascending: true });
    if (!rawResults || rawResults.length === 0) {
      return { roundId: round.id, roundName: round.name, totalParticipants: 0, totalQualified: 0, qualificationThreshold: 0, results: [] };
    }

    // Deduplicate per student, keeping the highest score (tie-break by lowest rank).
    const bestByStudent = new Map<string, Record<string, unknown>>();
    for (const raw of rawResults as Record<string, unknown>[]) {
      const sid = String(raw.student_id || '');
      if (!sid) continue;
      const prev = bestByStudent.get(sid);
      if (!prev) {
        bestByStudent.set(sid, raw);
        continue;
      }
      const rawScore = Number(raw.score ?? 0);
      const prevScore = Number(prev.score ?? 0);
      const rawRank = Number(raw.rank ?? Number.MAX_SAFE_INTEGER);
      const prevRank = Number(prev.rank ?? Number.MAX_SAFE_INTEGER);
      if (rawScore > prevScore || (rawScore === prevScore && rawRank < prevRank)) {
        bestByStudent.set(sid, raw);
      }
    }

    const deduped = [...bestByStudent.values()].sort((a, b) => {
      const scoreDiff = Number(b.score ?? 0) - Number(a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return Number(a.rank ?? Number.MAX_SAFE_INTEGER) - Number(b.rank ?? Number.MAX_SAFE_INTEGER);
    });

    const qualifiedIds = new Set(await this.listRound2QualifiedStudentIds());
    const mapped = deduped.map((r, idx) => {
      const p = (r.participants && typeof r.participants === 'object' ? r.participants : {}) as Record<string, unknown>;
      const batchId: 'batch_1' | 'batch_2' = p.batch_id === 'batch_2' ? 'batch_2' : 'batch_1';
      const studentId = String(r.student_id || '');
      return {
        id: String(r.id),
        roundId: String(r.round_id),
        studentId,
        studentSpecialId: typeof p.special_id === 'string' ? p.special_id : '',
        studentName: typeof p.name === 'string' && p.name.trim() ? p.name : 'Unknown',
        batchId,
        quizBatchId: String(r.quiz_batch_id || ''),
        attemptId: String(r.attempt_id || ''),
        score: Number(r.score ?? 0),
        totalPoints: Number(r.total_points ?? 0),
        accuracy: Number(r.accuracy ?? 0),
        rank: idx + 1,
        qualified: parseBool(r.qualified) || qualifiedIds.has(studentId),
        createdAt: String(r.created_at || ''),
      };
    });

    const thresholdIdx = Math.min(50, mapped.length) - 1;
    const qualificationThreshold = thresholdIdx >= 0 ? mapped[thresholdIdx].score : 0;
    const totalQualified = mapped.filter((r) => r.qualified).length;
    return {
      roundId: round.id,
      roundName: round.name,
      totalParticipants: mapped.length,
      totalQualified,
      qualificationThreshold,
      results: mapped,
    };
  }

  // ------------------------------------------------------------------
  // Round 2: Finalist qualification and leaderboard
  // ------------------------------------------------------------------

  async setRound2Qualification(payload: {
    studentId: string; round1Rank: number; round1Score: number; qualifiedBy: string;
  }): Promise<void> {
    const existing = await this.sb.from('round2_qualification').select('id').eq('student_id', payload.studentId).maybeSingle();
    if (existing.data) {
      assertOk(await this.sb.from('round2_qualification').update({
        round1_rank: payload.round1Rank, round1_score: payload.round1Score, qualified_by: payload.qualifiedBy,
      }).eq('student_id', payload.studentId), 'setRound2Qualification.update');
      return;
    }
    assertOk(await this.sb.from('round2_qualification').insert({
      id: makeId('r2qual'),
      student_id: payload.studentId,
      round1_rank: payload.round1Rank,
      round1_score: payload.round1Score,
      qualified_by: payload.qualifiedBy,
      qualified_at: new Date().toISOString(),
    }), 'setRound2Qualification.insert');
  }

  async removeRound2Qualification(studentId: string): Promise<boolean> {
    const res = assertOk(
      await this.sb.from('round2_qualification').delete({ count: 'exact' }).eq('student_id', studentId),
      'removeRound2Qualification'
    );
    return (res.count ?? 0) > 0;
  }

  async getRound2Qualification(): Promise<Array<{
    id: string; studentId: string; round1Rank: number; round1Score: number;
    qualifiedAt: string; qualifiedBy: string;
    student: {
      id: string; specialId: string; name: string; registrationNumber?: string;
      branch?: string; year?: string; classroom?: string; section?: string; active: boolean;
    };
  }>> {
    const { data, error } = await this.sb
      .from('round2_qualification')
      .select('*, participants(*)')
      .order('round1_rank', { ascending: true });
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      studentId: String(r.student_id),
      round1Rank: Number(r.round1_rank ?? 0),
      round1Score: Number(r.round1_score ?? 0),
      qualifiedAt: String(r.qualified_at || ''),
      qualifiedBy: String(r.qualified_by || 'admin'),
      student: this.mapJoinedStudent(r.participants, String(r.student_id)),
    }));
  }

  async isRound2Qualified(studentId: string): Promise<boolean> {
    const { data, error } = await this.sb.from('round2_qualification').select('id').eq('student_id', studentId).maybeSingle();
    if (error || !data) return false;
    return true;
  }

  async listRound2QualifiedStudentIds(): Promise<string[]> {
    const { data, error } = await this.sb.from('round2_qualification').select('student_id');
    if (error || !data) return [];
    return data.map((r) => r.student_id);
  }

  async getQuestionBankByRound(roundLabel: 'round_1' | 'round_2'): Promise<Record<string, unknown> | null> {
    const { data, error } = await this.sb.from('question_banks').select('*').eq('allocated_round', roundLabel).limit(1).maybeSingle();
    if (error || !data) return null;
    return data as Record<string, unknown>;
  }

  async getRound2Leaderboard(roundId: string): Promise<Array<{
    id: string; studentId: string; attemptId: string; score: number;
    totalPoints: number; accuracy: number; rank: number;
    correctCount: number; incorrectCount: number; unansweredCount: number;
    elapsedSeconds: number; createdAt: string;
    student: {
      id: string; specialId: string; name: string; registrationNumber?: string;
      branch?: string; year?: string; classroom?: string; section?: string; active: boolean;
    };
  }>> {
    const { data, error } = await this.sb
      .from('round2_leaderboard')
      .select('*, participants(*)')
      .eq('round_id', roundId)
      .order('rank', { ascending: true });
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      studentId: String(r.student_id),
      attemptId: String(r.attempt_id || ''),
      score: Number(r.score ?? 0),
      totalPoints: Number(r.total_points ?? 0),
      accuracy: Number(r.accuracy ?? 0),
      rank: Number(r.rank ?? 0),
      correctCount: Number(r.correct_count ?? 0),
      incorrectCount: Number(r.incorrect_count ?? 0),
      unansweredCount: Number(r.unanswered_count ?? 0),
      elapsedSeconds: Number(r.elapsed_seconds ?? 0),
      createdAt: String(r.created_at || ''),
      student: this.mapJoinedStudent(r.participants, String(r.student_id)),
    }));
  }

  /**
   * Computes combined Round 1 + Round 2 leaderboard data purely in TypeScript
   * (no SQL 026 combined_leaderboard_view required).
   *
   * Columns used:
   *   quiz_batches:  id, round_id ('round_1'|'round_2'), show_results_after_submit (= 1)
   *   quiz_attempts: student_id, quiz_batch_id, status ('submitted'), is_superseded (false),
   *                  score, elapsed_seconds (timeMs = * 1000), violation_count, submitted_at
   *   participants:  id, name, special_id
   */
  async getCombinedLeaderboardData(): Promise<Array<{
    participantId: string;
    participantName: string;
    participantCode: string;
    round1: { score: number; timeMs: number; violations: number; submittedAt: string } | null;
    round2: { score: number; timeMs: number; violations: number; submittedAt: string } | null;
    combinedScore: number;
    totalTimeMs: number;
    totalViolations: number;
    lastSubmissionAt: string | null;
  }>> {
    type RoundStat = { score: number; timeMs: number; violations: number; submittedAt: string };

    const pickBetter = (a: RoundStat | undefined, b: RoundStat): RoundStat => {
      if (!a) return b;
      if (b.score !== a.score) return b.score > a.score ? b : a;
      if (b.timeMs !== a.timeMs) return b.timeMs < a.timeMs ? b : a;
      if (b.violations !== a.violations) return b.violations < a.violations ? b : a;
      return b.submittedAt.localeCompare(a.submittedAt) < 0 ? b : a;
    };

    const loadBestForRound = async (roundId: 'round_1' | 'round_2'): Promise<Map<string, RoundStat>> => {
      const best = new Map<string, RoundStat>();
      const batchRes = await this.sb
        .from('quiz_batches')
        .select('id')
        .eq('round_id', roundId)
        .eq('show_results_after_submit', 1);
      if (batchRes.error || !batchRes.data || batchRes.data.length === 0) return best;
      const batchIds = (batchRes.data as Array<{ id: unknown }>).map((b) => String(b.id));

      const attRes = await this.sb
        .from('quiz_attempts')
        .select('student_id, score, elapsed_seconds, violation_count, submitted_at')
        .in('quiz_batch_id', batchIds)
        .eq('status', 'submitted')
        .eq('is_superseded', false);
      if (attRes.error || !attRes.data) return best;

      for (const r of attRes.data as Record<string, unknown>[]) {
        const sid = String(r.student_id || '');
        if (!sid) continue;
        const candidate: RoundStat = {
          score: Number(r.score ?? 0),
          timeMs: Math.max(0, Number(r.elapsed_seconds ?? 0)) * 1000,
          violations: Math.max(0, Number(r.violation_count ?? 0)),
          submittedAt: typeof r.submitted_at === 'string' ? r.submitted_at : '',
        };
        best.set(sid, pickBetter(best.get(sid), candidate));
      }
      return best;
    };

    const [r1Best, r2Best] = await Promise.all([
      loadBestForRound('round_1'),
      loadBestForRound('round_2'),
    ]);

    const participantIds = [...new Set([...r1Best.keys(), ...r2Best.keys()])];
    if (participantIds.length === 0) return [];

    const pRes = await this.sb
      .from('participants')
      .select('id, name, special_id')
      .in('id', participantIds);
    const pMap = new Map<string, { name: string; code: string }>();
    if (!pRes.error && pRes.data) {
      for (const p of pRes.data as Record<string, unknown>[]) {
        pMap.set(String(p.id), {
          name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Unknown',
          code: typeof p.special_id === 'string' ? p.special_id : '',
        });
      }
    }

    return participantIds.map((pid) => {
      const round1 = r1Best.get(pid) ?? null;
      const round2 = r2Best.get(pid) ?? null;
      const info = pMap.get(pid);
      const timestamps = [round1?.submittedAt, round2?.submittedAt].filter(
        (t): t is string => typeof t === 'string' && t.length > 0
      );
      timestamps.sort();
      return {
        participantId: pid,
        participantName: info?.name ?? 'Unknown',
        participantCode: info?.code ?? '',
        round1,
        round2,
        combinedScore: (round1?.score ?? 0) + (round2?.score ?? 0),
        totalTimeMs: (round1?.timeMs ?? 0) + (round2?.timeMs ?? 0),
        totalViolations: (round1?.violations ?? 0) + (round2?.violations ?? 0),
        lastSubmissionAt: timestamps.length > 0 ? timestamps[timestamps.length - 1] : null,
      };
    });
  }

  async saveRound2Leaderboard(payload: {
    roundId: string; studentId: string; attemptId: string; score: number;
    totalPoints: number; accuracy: number; rank: number;
    correctCount: number; incorrectCount: number; unansweredCount: number;
    elapsedSeconds: number;
  }): Promise<void> {
    const rowValues = {
      attempt_id: payload.attemptId,
      score: Number(payload.score ?? 0),
      total_points: Number(payload.totalPoints ?? 0),
      accuracy: Math.round(Number(payload.accuracy ?? 0)),
      rank: Math.round(Number(payload.rank ?? 0)),
      correct_count: Math.round(Number(payload.correctCount ?? 0)),
      incorrect_count: Math.round(Number(payload.incorrectCount ?? 0)),
      unanswered_count: Math.round(Number(payload.unansweredCount ?? 0)),
      elapsed_seconds: Math.round(Number(payload.elapsedSeconds ?? 0)),
      created_at: new Date().toISOString(),
    };
    const existing = await this.sb.from('round2_leaderboard').select('id').eq('round_id', payload.roundId).eq('student_id', payload.studentId).maybeSingle();
    if (existing.data) {
      assertOk(await this.sb.from('round2_leaderboard').update(rowValues).eq('id', existing.data.id), 'saveRound2Leaderboard.update');
      return;
    }
    assertOk(await this.sb.from('round2_leaderboard').insert({
      id: makeId('r2lb'),
      round_id: payload.roundId,
      student_id: payload.studentId,
      ...rowValues,
    }), 'saveRound2Leaderboard.insert');
  }

  async deleteRound2Leaderboard(roundId: string): Promise<void> {
    assertOk(await this.sb.from('round2_leaderboard').delete().eq('round_id', roundId), 'deleteRound2Leaderboard');
  }

  async finalizeRound2Qualification(payload: {
    roundId: string; qualifiedBy: string; results: Array<{ studentId: string; round1Rank: number; round1Score: number }>;
  }): Promise<{ lockMode: 'column' | 'memory' }> {
    const hasColumn = await this.probeFinalizedColumn();
    const todayKey = new Date().toISOString().slice(0, 10);

    if (hasColumn) {
      const existingFinalized = await this.sb
        .from('round2_qualification')
        .select('id')
        .eq('finalized', true)
        .limit(1);
      if (!existingFinalized.error && existingFinalized.data && existingFinalized.data.length > 0) {
        const err = new Error('Round 2 qualification has already been finalized.');
        err.name = 'Round2AlreadyFinalizedError';
        throw err;
      }
    } else if (this.finalizedDateKeys.has(todayKey)) {
      const err = new Error('Round 2 qualification was already finalized today.');
      err.name = 'Round2AlreadyFinalizedError';
      throw err;
    }

    // Additive upsert: never wipe existing manually qualified rows during finalize.
    await this.runTransaction(async () => {
      for (const r of payload.results) {
        await this.setRound2Qualification({
          studentId: r.studentId,
          round1Rank: r.round1Rank,
          round1Score: r.round1Score,
          qualifiedBy: payload.qualifiedBy,
        });
      }
      if (hasColumn) {
        assertOk(
          await this.sb.from('round2_qualification').update({ finalized: true }).neq('id', ''),
          'finalizeRound2Qualification.markFinalized'
        );
      } else {
        this.finalizedDateKeys.add(todayKey);
      }
      await this.insertAuditLog({
        action: 'round2_qualification_finalized',
        actor: payload.qualifiedBy,
        quizId: payload.roundId,
        reason: `Finalized Round 2 qualification for ${payload.results.length} finalists (${hasColumn ? 'column lock' : 'in-memory daily lock'})`,
        metadata: { roundId: payload.roundId, count: payload.results.length, lockMode: hasColumn ? 'column' : 'memory' },
      });
    });

    return { lockMode: hasColumn ? 'column' : 'memory' };
  }

  async listTiebreakerReserveQuestions(): Promise<any[]> {
    const { data, error } = await this.sb.from('tiebreaker_reserve_questions').select('*').order('created_at', { ascending: true });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id, prompt: r.prompt, correctAnswer: r.correct_answer,
      points: r.points, negativePoints: r.negative_points, category: r.category,
      sourceFile: r.source_file, createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }

  async saveTiebreakerReserveQuestion(payload: {
    prompt: string; correctAnswer: string; points?: number; negativePoints?: number; category?: string;
  }): Promise<any> {
    const { data, error } = await this.sb.from('tiebreaker_reserve_questions').insert({
      id: makeId('tbq'), prompt: payload.prompt, correct_answer: payload.correctAnswer,
      points: payload.points ?? 2, negative_points: payload.negativePoints ?? 1,
      category: payload.category ?? 'General', source_file: null,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).select().maybeSingle();
    if (error || !data) throw new Error(error?.message || 'Failed to save reserve question.');
    return {
      id: data.id, prompt: data.prompt, correctAnswer: data.correct_answer,
      points: data.points, negativePoints: data.negative_points, category: data.category,
      createdAt: data.created_at, updatedAt: data.updated_at,
    };
  }

  async startTiebreakerSession(payload: {
    roundId: string; tiedScore: number; studentIds: string[];
    totalQuestions?: number; timePerQuestionSeconds?: number;
  }): Promise<any> {
    const sessionId = makeId('tbsession');
    const now = new Date().toISOString();
    assertOk(await this.sb.from('tiebreaker_sessions').insert({
      id: sessionId, round_id: payload.roundId, round_name: 'Round 2', tied_score: payload.tiedScore,
      status: 'active', current_question_index: 0,
      total_questions: payload.totalQuestions ?? 5, time_per_question_seconds: payload.timePerQuestionSeconds ?? 10,
      sudden_death_mode: false, sudden_death_question_index: 0,
      started_at: now, created_at: now, updated_at: now,
    }), 'startTiebreakerSession.session');
    const participantRows = payload.studentIds.map((studentId) => ({
      id: makeId('tbp'), session_id: sessionId, student_id: studentId, score: 0,
      correct_count: 0, incorrect_count: 0, pass_count: 0, sudden_death_round: 0,
      eliminated: false, joined_at: now,
    }));
    assertOk(await this.sb.from('tiebreaker_participants').insert(participantRows), 'startTiebreakerSession.participants');
    await this.insertAuditLog({
      action: 'tiebreaker_session_started', actor: 'admin', quizId: payload.roundId,
      reason: `Started tie-breaker for ${payload.studentIds.length} tied participants at score ${payload.tiedScore}`,
      metadata: { sessionId, studentIds: payload.studentIds, tiedScore: payload.tiedScore },
    });
    return { sessionId, status: 'active' };
  }

  async getTiebreakerSession(sessionId: string): Promise<any | null> {
    const { data, error } = await this.sb.from('tiebreaker_sessions').select('*').eq('id', sessionId).maybeSingle();
    if (error || !data) return null;
    return {
      id: data.id, roundId: data.round_id, roundName: data.round_name, tiedScore: data.tied_score,
      status: data.status, currentQuestionIndex: data.current_question_index,
      totalQuestions: data.total_questions, timePerQuestionSeconds: data.time_per_question_seconds,
      suddenDeathMode: data.sudden_death_mode, suddenDeathQuestionIndex: data.sudden_death_question_index,
      championStudentId: data.champion_student_id, championConfirmedAt: data.champion_confirmed_at,
      championConfirmedBy: data.champion_confirmed_by, startedAt: data.started_at,
      completedAt: data.completed_at, createdAt: data.created_at, updatedAt: data.updated_at,
    };
  }

  async listActiveTiebreakerSessions(roundId?: string): Promise<any[]> {
    let q = this.sb.from('tiebreaker_sessions').select('*').in('status', ['active', 'pending']);
    if (roundId) q = q.eq('round_id', roundId);
    const { data, error } = await q.order('created_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id, roundId: r.round_id, roundName: r.round_name, tiedScore: r.tied_score,
      status: r.status, currentQuestionIndex: r.current_question_index,
      totalQuestions: r.total_questions, timePerQuestionSeconds: r.time_per_question_seconds,
      suddenDeathMode: r.sudden_death_mode, suddenDeathQuestionIndex: r.sudden_death_question_index,
      championStudentId: r.champion_student_id, championConfirmedAt: r.champion_confirmed_at,
      championConfirmedBy: r.champion_confirmed_by, startedAt: r.started_at,
      completedAt: r.completed_at, createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }

  async getTiebreakerParticipants(sessionId: string): Promise<any[]> {
    const { data, error } = await this.sb
      .from('tiebreaker_participants').select('*, participants(*)')
      .eq('session_id', sessionId).order('score', { ascending: false });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id, sessionId: r.session_id, studentId: r.student_id, score: r.score,
      correctCount: r.correct_count, incorrectCount: r.incorrect_count, passCount: r.pass_count,
      suddenDeathRound: r.sudden_death_round, eliminated: r.eliminated, eliminatedAt: r.eliminated_at,
      joinedAt: r.joined_at,
      student: {
        id: r.participants?.id || '', specialId: r.participants?.special_id || '',
        name: r.participants?.name || '', registrationNumber: r.participants?.registration_number || undefined,
        branch: r.participants?.branch || undefined, year: r.participants?.year || undefined,
        classroom: r.participants?.classroom || undefined, section: r.participants?.section || undefined,
        active: r.participants?.active ?? false,
      },
    }));
  }

  async submitTiebreakerAnswer(payload: {
    sessionId: string; studentId: string; questionIndex: number;
    selectedText?: string; timeTakenSeconds?: number; isSuddenDeath?: boolean;
  }): Promise<{ id: string; questionId: string }> {
    const session = await this.getTiebreakerSession(payload.sessionId);
    if (!session) throw new Error('Tie-breaker session not found.');
    if (session.status !== 'active') throw new Error('Tie-breaker session is not active.');

    const isSuddenDeath = payload.isSuddenDeath ?? Boolean(session.suddenDeathMode);
    const participant = await this.sb.from('tiebreaker_participants')
      .select('id, student_id').eq('session_id', payload.sessionId).eq('student_id', payload.studentId).maybeSingle();
    if (participant.error || !participant.data) throw new Error('Participant not found in tie-breaker session.');

    const existing = await this.sb.from('tiebreaker_answers')
      .select('id').eq('session_id', payload.sessionId).eq('participant_id', participant.data.id)
      .eq('question_index', payload.questionIndex).eq('is_sudden_death', isSuddenDeath).maybeSingle();
    if (existing.data) throw new Error('Answer already submitted for this question.');

    // Resolve a real reserve question ID (question_id is NOT NULL FK in tiebreaker_answers).
    const reserveRes = await this.sb
      .from('tiebreaker_reserve_questions')
      .select('id')
      .order('created_at', { ascending: true });
    const reserveQuestions = (reserveRes.data ?? []) as Array<{ id: string }>;
    const resolvedQuestion = reserveQuestions[payload.questionIndex] ?? reserveQuestions[0];
    if (!resolvedQuestion) {
      throw new Error('No tie-breaker reserve questions exist. Add at least one reserve question first.');
    }

    const now = new Date().toISOString();
    const { data, error } = await this.sb.from('tiebreaker_answers').insert({
      id: makeId('tba'), session_id: payload.sessionId, participant_id: participant.data.id,
      student_id: payload.studentId, question_id: resolvedQuestion.id, question_index: payload.questionIndex,
      is_sudden_death: isSuddenDeath, selected_text: payload.selectedText ?? null,
      is_correct: false, points_awarded: 0, answered_at: now,
      time_taken_seconds: payload.timeTakenSeconds ?? null, created_at: now,
    }).select().maybeSingle();
    if (error || !data) throw new Error(error?.message || 'Failed to submit answer.');
    return { id: String(data.id), questionId: resolvedQuestion.id };
  }

  async evaluateTiebreakerAnswer(payload: {
    sessionId: string; participantId: string; questionIndex: number;
    isCorrect?: boolean; pointsAwarded?: number;
  }): Promise<{ score: number; correctCount: number; incorrectCount: number; isCorrect: boolean; pointsAwarded: number }> {
    const session = await this.getTiebreakerSession(payload.sessionId);
    if (!session) throw new Error('Tie-breaker session not found.');
    const isSuddenDeath = Boolean(session.suddenDeathMode);

    const existing = await this.sb.from('tiebreaker_answers')
      .select('id, question_id, selected_text')
      .eq('session_id', payload.sessionId)
      .eq('participant_id', payload.participantId)
      .eq('question_index', payload.questionIndex)
      .eq('is_sudden_death', isSuddenDeath)
      .maybeSingle();
    if (existing.error || !existing.data) {
      throw new Error('Tie-breaker answer not found for this question.');
    }

    const answerRow = existing.data as { id: string; question_id: string; selected_text: string | null };
    const qRes = await this.sb
      .from('tiebreaker_reserve_questions')
      .select('correct_answer, points, negative_points')
      .eq('id', answerRow.question_id)
      .maybeSingle();
    if (qRes.error || !qRes.data) {
      throw new Error('Referenced tie-breaker reserve question not found.');
    }

    // Server-side grading only: never trust client-supplied isCorrect or pointsAwarded.
    const q = qRes.data as { correct_answer: string; points: number; negative_points: number };
    const given = (answerRow.selected_text ?? '').trim().toLowerCase();
    const expected = String(q.correct_answer ?? '').trim().toLowerCase();
    const isPass = given.length === 0;
    const isCorrect = !isPass && given === expected;
    const pointsAwarded = isPass ? 0 : isCorrect ? Number(q.points ?? 2) : -Number(q.negative_points ?? 1);

    assertOk(await this.sb.from('tiebreaker_answers')
      .update({ is_correct: isCorrect, points_awarded: pointsAwarded })
      .eq('id', answerRow.id), 'evaluateTiebreakerAnswer.updateAnswer');

    const answers = await this.sb.from('tiebreaker_answers')
      .select('points_awarded, is_correct').eq('session_id', payload.sessionId).eq('participant_id', payload.participantId);
    const rows = (answers.data || []) as Array<{ points_awarded: number; is_correct: boolean }>;
    const totalScore = rows.reduce((sum, r) => sum + Number(r.points_awarded || 0), 0);
    const correctCount = rows.filter((r) => r.is_correct).length;
    const incorrectCount = rows.filter((r) => !r.is_correct).length;
    assertOk(await this.sb.from('tiebreaker_participants')
      .update({ score: totalScore, correct_count: correctCount, incorrect_count: incorrectCount })
      .eq('id', payload.participantId), 'evaluateTiebreakerAnswer.participant');
    return { score: totalScore, correctCount, incorrectCount, isCorrect, pointsAwarded };
  }

  async getTiebreakerAnswers(sessionId: string): Promise<any[]> {
    const { data, error } = await this.sb.from('tiebreaker_answers').select('*').eq('session_id', sessionId).order('question_index', { ascending: true });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id, sessionId: r.session_id, participantId: r.participant_id, studentId: r.student_id,
      questionId: r.question_id, questionIndex: r.question_index, isSuddenDeath: r.is_sudden_death,
      selectedText: r.selected_text, isCorrect: r.is_correct, pointsAwarded: r.points_awarded,
      answeredAt: r.answered_at, timeTakenSeconds: r.time_taken_seconds, createdAt: r.created_at,
    }));
  }

  async advanceTiebreakerQuestion(sessionId: string): Promise<any> {
    const session = await this.getTiebreakerSession(sessionId);
    if (!session) throw new Error('Tie-breaker session not found.');
    const nextIndex = session.currentQuestionIndex + 1;
    const isSuddenDeath = session.suddenDeathMode;
    assertOk(await this.sb.from('tiebreaker_sessions')
      .update({ current_question_index: nextIndex, updated_at: new Date().toISOString() }).eq('id', sessionId), 'advanceTiebreakerQuestion');
    return { sessionId, nextQuestionIndex: nextIndex, suddenDeathMode: isSuddenDeath };
  }

  async confirmTiebreakerChampion(payload: {
    sessionId: string; championStudentId: string; resolvedBy: string;
    method: 'rapid_fire' | 'sudden_death';
  }): Promise<any> {
    const session = await this.getTiebreakerSession(payload.sessionId);
    if (!session) throw new Error('Tie-breaker session not found.');
    const participants = await this.getTiebreakerParticipants(payload.sessionId);
    const champion = participants.find((p) => p.studentId === payload.championStudentId);
    if (!champion) throw new Error('Champion participant not found.');
    assertOk(await this.sb.from('tiebreaker_sessions')
      .update({
        champion_student_id: payload.championStudentId,
        champion_confirmed_at: new Date().toISOString(),
        champion_confirmed_by: payload.resolvedBy,
        status: 'completed',
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', payload.sessionId), 'confirmTiebreakerChampion.session');
    assertOk(await this.sb.from('tiebreaker_results').insert({
      id: makeId('tbr'),
      session_id: payload.sessionId,
      round_id: session.roundId,
      champion_student_id: payload.championStudentId,
      champion_score: champion.score,
      tied_score: session.tiedScore,
      total_questions: session.totalQuestions,
      sudden_death_questions: session.suddenDeathMode ? session.suddenDeathQuestionIndex : 0,
      resolved_at: new Date().toISOString(),
      resolved_by: payload.resolvedBy,
      method: payload.method,
      metadata: { championName: champion.student?.name, championSpecialId: champion.student?.specialId },
    }), 'confirmTiebreakerChampion.result');
    await this.insertAuditLog({
      action: 'tiebreaker_champion_confirmed', actor: payload.resolvedBy, quizId: session.roundId,
      reason: `Confirmed champion ${champion.student?.name} (score ${champion.score}) via ${payload.method}`,
      metadata: { sessionId: payload.sessionId, championStudentId: payload.championStudentId, championScore: champion.score, method: payload.method },
    });
    return { ok: true, champion: { studentId: payload.championStudentId, score: champion.score, name: champion.student?.name } };
  }

  async cancelTiebreakerSession(sessionId: string, resolvedBy: string): Promise<void> {
    assertOk(await this.sb.from('tiebreaker_sessions')
      .update({ status: 'cancelled', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', sessionId), 'cancelTiebreakerSession');
    await this.insertAuditLog({
      action: 'tiebreaker_session_cancelled', actor: resolvedBy,
      reason: 'Tie-breaker session cancelled by administrator', metadata: { sessionId },
    });
  }

  async getTiebreakerResults(roundId?: string): Promise<any[]> {
    let q = this.sb.from('tiebreaker_results').select('*, participants(special_id, name)');
    if (roundId) q = q.eq('round_id', roundId);
    const { data, error } = await q.order('resolved_at', { ascending: false });
    if (error || !data) return [];
    return data.map((r: any) => ({
      id: r.id, sessionId: r.session_id, roundId: r.round_id,
      championStudentId: r.champion_student_id, championScore: r.champion_score,
      tiedScore: r.tied_score, totalQuestions: r.total_questions,
      suddenDeathQuestions: r.sudden_death_questions, resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by, method: r.method, metadata: r.metadata,
      champion: {
        studentId: r.champion_student_id, specialId: r.participants?.special_id || '',
        name: r.participants?.name || '',
      },
    }));
  }

}
