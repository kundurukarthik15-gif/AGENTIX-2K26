/**
 * SQLite → Supabase PostgreSQL migration script.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... DB_PATH=./data/agentix.sqlite \
 *   node scripts/migrate-sqlite-to-supabase.ts
 *
 * Schema migration (CREATE TABLE etc.) must be run separately against Supabase
 * using the SQL files in the migrations/ directory.
 */

import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DB_PATH = process.env.DB_PATH || './data/agentix.sqlite';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.');
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

console.log(`Source SQLite: ${DB_PATH}`);
console.log(`Target Supabase: ${SUPABASE_URL}`);

const sqlite = new DatabaseSync(DB_PATH);

function sqliteSelect<T>(sql: string, params: Array<string | number> = []): T[] {
  const stmt = sqlite.prepare(sql);
  return stmt.all(...params) as T[];
}

interface SqliteParticipant {
  id: string; special_id: string; name: string; registration_number: string;
  receipt_number: string; branch: string; year: string; classroom: string;
  section: string; active: number; pin_hash: string | null;
  created_at: string; updated_at: string;
}

interface SqliteQuiz {
  id: string; title: string; subject: string; description: string; status: string;
  duration_minutes: number; max_violations: number; shuffle_questions: number;
  shuffle_options: number; show_results_after_submit: number; show_leaderboard: number;
  allow_retake: number; question_bank_file: string; allocate_count: number | null;
  config_json: string; start_at_utc: string | null; global_deadline_utc: string | null;
  config_locked: number; bank_version: string | null; created_at: string; updated_at: string;
}

interface SqliteAttempt {
  id: string; quiz_id: string; student_id: string; status: string; started_at: string;
  expires_at: string; submitted_at: string | null; elapsed_seconds: number; score: number;
  total_points: number; accuracy: number; question_order_json: string;
  question_sources_json: string; bank_version: string | null; option_orders_json: string;
  answers_json: string; unsynchronized_responses_json: string; has_unsynchronized: number;
  violations_json: string; violation_count: number; submission_reason: string | null;
  instructions_acknowledged_at: string | null; active_session_hash: string | null;
  attempt_number: number; is_superseded: number; superseded_at: string | null;
}

interface SqliteSession {
  token_hash: string; role: string; student_id: string | null;
  created_at: number; last_seen_at: number; expires_at: number;
}

interface SqliteRetakeAuth {
  id: string; student_id: string; quiz_id: string; authorized_at: string;
  authorized_by: string; reason: string; previous_attempt_id: string | null;
  used_at: string | null;
}

interface SqliteAuditLog {
  id: string; action: string; actor: string; target_student_id: string | null;
  target_special_id: string | null; quiz_id: string | null; attempt_id: string | null;
  reason: string; metadata_json: string; created_at: string;
}

interface SqliteTrash {
  id: string; kind: string; label: string; detail: string; payload_json: string;
  deleted_at: string; deleted_by: string;
}

interface SqliteAppMeta { key: string; value: string; }

console.log('\nReading SQLite data...');
const participants: SqliteParticipant[] = sqliteSelect<SqliteParticipant>('SELECT * FROM participants');
const quizzes: SqliteQuiz[] = sqliteSelect<SqliteQuiz>('SELECT * FROM quizzes');
const attempts: SqliteAttempt[] = sqliteSelect<SqliteAttempt>('SELECT * FROM attempts');
const sessions: SqliteSession[] = sqliteSelect<SqliteSession>('SELECT * FROM sessions');
const retakeAuths: SqliteRetakeAuth[] = sqliteSelect<SqliteRetakeAuth>('SELECT * FROM retake_authorizations');
const auditLogs: SqliteAuditLog[] = sqliteSelect<SqliteAuditLog>('SELECT * FROM audit_logs');
const trashItems: SqliteTrash[] = sqliteSelect<SqliteTrash>('SELECT * FROM trash');
const appMeta: SqliteAppMeta[] = sqliteSelect<SqliteAppMeta>('SELECT * FROM app_meta');

console.log(`  participants: ${participants.length}`);
console.log(`  quizzes: ${quizzes.length}`);
console.log(`  attempts: ${attempts.length}`);
console.log(`  sessions: ${sessions.length}`);
console.log(`  retake_authorizations: ${retakeAuths.length}`);
console.log(`  audit_logs: ${auditLogs.length}`);
console.log(`  trash: ${trashItems.length}`);
console.log(`  app_meta: ${appMeta.length}`);

console.log('\nMigrating to Supabase...');

async function batchInsert(table: string, rows: any[]): Promise<number> {
  if (rows.length === 0) return 0;
  const { error } = await sb.from(table).insert(rows);
  if (error) {
    console.error(`  ERROR inserting into ${table}:`, error.message);
    return 0;
  }
  return rows.length;
}

const insertedParticipants = await batchInsert('participants', participants.map((p) => ({
  id: p.id, special_id: p.special_id, name: p.name, registration_number: p.registration_number,
  receipt_number: p.receipt_number, branch: p.branch, year: p.year, classroom: p.classroom,
  section: p.section, active: p.active === 1, pin_hash: p.pin_hash,
  created_at: p.created_at, updated_at: p.updated_at,
})));

const insertedQuizzes = await batchInsert('quiz_batches', quizzes.map((q) => ({
  id: q.id, title: q.title, subject: q.subject, description: q.description, status: q.status,
  duration_minutes: q.duration_minutes, max_violations: q.max_violations,
  shuffle_questions: q.shuffle_questions, shuffle_options: q.shuffle_options,
  show_results_after_submit: q.show_results_after_submit, show_leaderboard: q.show_leaderboard,
  allow_retake: q.allow_retake, question_bank_file: q.question_bank_file,
  allocate_count: q.allocate_count,
  config_json: JSON.parse(q.config_json || '{}'),
  start_at_utc: q.start_at_utc, global_deadline_utc: q.global_deadline_utc,
  config_locked: q.config_locked === 1, bank_version: q.bank_version,
  created_at: q.created_at, updated_at: q.updated_at,
})));

const insertedAttempts = await batchInsert('quiz_attempts', attempts.map((a) => ({
  id: a.id, quiz_batch_id: a.quiz_id, student_id: a.student_id, status: a.status,
  started_at: a.started_at, expires_at: a.expires_at, submitted_at: a.submitted_at,
  elapsed_seconds: a.elapsed_seconds, score: a.score, total_points: a.total_points,
  accuracy: a.accuracy,
  question_order: JSON.parse(a.question_order_json || '[]'),
  question_sources: JSON.parse(a.question_sources_json || '{}'),
  bank_version: a.bank_version,
  option_orders: JSON.parse(a.option_orders_json || '{}'),
  answers: JSON.parse(a.answers_json || '{}'),
  unsynchronized_responses: JSON.parse(a.unsynchronized_responses_json || '[]'),
  has_unsynchronized: a.has_unsynchronized === 1,
  violations: JSON.parse(a.violations_json || '[]'),
  violation_count: a.violation_count, submission_reason: a.submission_reason,
  instructions_acknowledged_at: a.instructions_acknowledged_at,
  active_session_hash: a.active_session_hash, attempt_number: a.attempt_number,
  is_superseded: a.is_superseded === 1, superseded_at: a.superseded_at,
})));

const insertedSessions = await batchInsert('sessions', sessions.map((s) => ({
  token_hash: s.token_hash, role: s.role, student_id: s.student_id,
  created_at: s.created_at, last_seen_at: s.last_seen_at, expires_at: s.expires_at,
})));

const insertedRetakeAuths = await batchInsert('retake_authorizations', retakeAuths.map((r) => ({
  id: r.id, student_id: r.student_id, quiz_id: r.quiz_id, authorized_at: r.authorized_at,
  authorized_by: r.authorized_by, reason: r.reason, previous_attempt_id: r.previous_attempt_id,
  used_at: r.used_at,
})));

const insertedAuditLogs = await batchInsert('audit_logs', auditLogs.map((a) => ({
  id: a.id, action: a.action, actor: a.actor, target_student_id: a.target_student_id,
  target_special_id: a.target_special_id, quiz_id: a.quiz_id, attempt_id: a.attempt_id,
  reason: a.reason, metadata_json: JSON.parse(a.metadata_json || '{}'), created_at: a.created_at,
})));

const insertedTrash = await batchInsert('trash', trashItems.map((t) => ({
  id: t.id, kind: t.kind, label: t.label, detail: t.detail,
  payload_json: JSON.parse(t.payload_json || '{}'), deleted_at: t.deleted_at,
  deleted_by: t.deleted_by,
})));

console.log('\nVerifying record counts...');

const checks: Array<{ table: string; sqliteCount: number; supabaseCount: number; ok: boolean }> = [];

async function checkCount(table: string, sqliteCount: number): Promise<void> {
  const { count, error } = await sb.from(table).select('*', { head: true, count: 'exact' });
  const supabaseCount = count ?? 0;
  const ok = supabaseCount === sqliteCount;
  checks.push({ table, sqliteCount, supabaseCount: supabaseCount, ok });
  console.log(`  ${table}: SQLite=${sqliteCount}, Supabase=${supabaseCount} ${ok ? 'OK' : 'MISMATCH'}`);
}

await checkCount('participants', participants.length);
await checkCount('quiz_batches', quizzes.length);
await checkCount('quiz_attempts', attempts.length);
await checkCount('sessions', sessions.length);
await checkCount('retake_authorizations', retakeAuths.length);
await checkCount('audit_logs', auditLogs.length);
await checkCount('trash', trashItems.length);
await checkCount('app_meta', appMeta.length);

const allOk = checks.every((c) => c.ok);
console.log(`\n${allOk ? 'All record counts match!' : 'Some counts do not match - review above.'}`);

sqlite.close();

if (!allOk) {
  process.exit(1);
}

console.log('\nMigration complete.');