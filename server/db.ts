import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  QuestionBankStore,
  sanitizeBankFilename,
  type BankQuestion,
} from './questionBank.ts';
import {
  createDefaultQuizConfig,
  normalizeQuizConfig,
  type QuizChannelConfig,
} from './quizConfig.ts';
import { TrashRestoreError } from './dbTypes.ts';
export { TrashRestoreError };
import type {
  QuestionBankDifficultyStats,
  QuestionBankMetadata,
  QuestionBankPreview,
} from '../src/types.ts';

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

const DATA_DIR = path.resolve(process.cwd(), 'data');

function resolveDbPath(): string {
  const custom = process.env.DB_PATH?.trim();
  if (custom) {
    if (custom === ':memory:') return ':memory:';
    const resolved = path.resolve(process.cwd(), custom);
    const parent = path.dirname(resolved);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    return resolved;
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (process.env.NODE_ENV === 'test') {
    return path.resolve(DATA_DIR, 'agentix.test.sqlite');
  }
  return path.resolve(DATA_DIR, 'agentix.sqlite');
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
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

type RawRow = Record<string, string | number | null>;

export class QuizDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly isCustomOrTest: boolean;
  readonly questionBanks: QuestionBankStore;

  constructor(questionBanks?: QuestionBankStore) {
    this.dbPath = resolveDbPath();
    this.isCustomOrTest = Boolean(process.env.DB_PATH?.trim()) || process.env.NODE_ENV === 'test';
    this.questionBanks = questionBanks ?? new QuestionBankStore();
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.migrateQuizzesQuestionsOutOfDb();
    this.migrateAttemptsSingleAttemptSchema();
    this.migrateRemoveMockData();
  }

  private initSchema(): void {
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 30000;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
      PRAGMA mmap_size = 268435456;

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS participants (
        id TEXT PRIMARY KEY,
        special_id TEXT NOT NULL,
        name TEXT NOT NULL,
        registration_number TEXT NOT NULL DEFAULT '',
        receipt_number TEXT NOT NULL DEFAULT '',
        branch TEXT NOT NULL DEFAULT '',
        year TEXT NOT NULL DEFAULT '',
        classroom TEXT NOT NULL DEFAULT '',
        section TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        pin_hash TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_participants_special_id_upper
        ON participants(UPPER(special_id));
      CREATE INDEX IF NOT EXISTS idx_participants_branch ON participants(branch);
      CREATE INDEX IF NOT EXISTS idx_participants_year ON participants(year);
      CREATE INDEX IF NOT EXISTS idx_participants_classroom ON participants(classroom);

      CREATE TABLE IF NOT EXISTS quizzes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subject TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        duration_minutes INTEGER NOT NULL DEFAULT 15,
        max_violations INTEGER NOT NULL DEFAULT 2,
        shuffle_questions INTEGER NOT NULL DEFAULT 0,
        shuffle_options INTEGER NOT NULL DEFAULT 0,
        show_results_after_submit INTEGER NOT NULL DEFAULT 0,
        show_leaderboard INTEGER NOT NULL DEFAULT 0,
        allow_retake INTEGER NOT NULL DEFAULT 0,
        question_bank_file TEXT NOT NULL,
        allocate_count INTEGER,
        config_json TEXT NOT NULL DEFAULT '{}',
        start_at_utc TEXT,
        global_deadline_utc TEXT,
        config_locked INTEGER NOT NULL DEFAULT 0,
        bank_version TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS questions (
        id TEXT PRIMARY KEY,
        bank_id TEXT,
        prompt TEXT NOT NULL,
        options TEXT NOT NULL DEFAULT '[]',
        correct_option_index INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 10,
        difficulty TEXT NOT NULL DEFAULT 'medium',
        difficulty_tier TEXT NOT NULL DEFAULT 'intermediate',
        category TEXT NOT NULL DEFAULT 'General',
        set_id TEXT,
        source_file TEXT,
        explanation TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_questions_bank_id ON questions(bank_id);
      CREATE INDEX IF NOT EXISTS idx_questions_set_id ON questions(set_id);
      CREATE INDEX IF NOT EXISTS idx_questions_difficulty_tier ON questions(difficulty_tier);
      CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category);

      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY,
        quiz_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_progress',
        started_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        submitted_at TEXT,
        elapsed_seconds INTEGER NOT NULL DEFAULT 0,
        score REAL NOT NULL DEFAULT 0,
        total_points REAL NOT NULL DEFAULT 0,
        accuracy INTEGER NOT NULL DEFAULT 0,
        question_order_json TEXT NOT NULL DEFAULT '[]',
        question_sources_json TEXT NOT NULL DEFAULT '{}',
        bank_version TEXT,
        option_orders_json TEXT NOT NULL DEFAULT '{}',
        answers_json TEXT NOT NULL DEFAULT '{}',
        unsynchronized_responses_json TEXT NOT NULL DEFAULT '[]',
        has_unsynchronized INTEGER NOT NULL DEFAULT 0,
        violations_json TEXT NOT NULL DEFAULT '[]',
        violation_count INTEGER NOT NULL DEFAULT 0,
        submission_reason TEXT,
        instructions_acknowledged_at TEXT,
        active_session_hash TEXT,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        is_superseded INTEGER NOT NULL DEFAULT 0,
        superseded_at TEXT,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
        FOREIGN KEY (student_id) REFERENCES participants(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_attempts_student_quiz ON attempts(student_id, quiz_id);
      CREATE INDEX IF NOT EXISTS idx_attempts_quiz_status ON attempts(quiz_id, status);
      CREATE INDEX IF NOT EXISTS idx_attempts_in_progress ON attempts(status) WHERE status = 'in_progress';
      CREATE INDEX IF NOT EXISTS idx_attempts_recent ON attempts(COALESCE(submitted_at, started_at) DESC);
      CREATE INDEX IF NOT EXISTS idx_attempts_student ON attempts(student_id);

      CREATE TABLE IF NOT EXISTS trash (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        payload_json TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        deleted_by TEXT NOT NULL DEFAULT 'admin'
      );
      CREATE INDEX IF NOT EXISTS idx_trash_deleted_at ON trash(deleted_at);

      CREATE TABLE IF NOT EXISTS retake_authorizations (
        id TEXT PRIMARY KEY,
        student_id TEXT NOT NULL,
        quiz_id TEXT NOT NULL,
        authorized_at TEXT NOT NULL,
        authorized_by TEXT NOT NULL DEFAULT 'admin',
        reason TEXT NOT NULL DEFAULT '',
        previous_attempt_id TEXT,
        used_at TEXT,
        FOREIGN KEY (student_id) REFERENCES participants(id) ON DELETE CASCADE,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_retake_auth_student_quiz
        ON retake_authorizations(student_id, quiz_id, used_at);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        target_student_id TEXT,
        target_special_id TEXT,
        quiz_id TEXT,
        attempt_id TEXT,
        reason TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        student_id TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_student_id ON sessions(student_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    `);
  }

  /**
   * Ensures attempts table persistently stores submission_reason, instructions_acknowledged_at,
   * and violation_count, and enforces a strict database-level UNIQUE(student_id, quiz_id) index
   * so no participant can ever hold more than one attempt per examination.
   */
  private migrateAttemptsSingleAttemptSchema(): void {
    const columns = this.db.prepare('PRAGMA table_info(attempts)').all() as Array<{ name: string }>;
    const colNames = new Set(columns.map((c) => c.name));

    if (!colNames.has('violation_count')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN violation_count INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!colNames.has('submission_reason')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN submission_reason TEXT;`);
    }
    if (!colNames.has('instructions_acknowledged_at')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN instructions_acknowledged_at TEXT;`);
    }
    if (!colNames.has('attempt_number')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN attempt_number INTEGER NOT NULL DEFAULT 1;`);
    }
    if (!colNames.has('is_superseded')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN is_superseded INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!colNames.has('superseded_at')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN superseded_at TEXT;`);
    }
    if (!colNames.has('question_sources_json')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN question_sources_json TEXT NOT NULL DEFAULT '{}';`);
    }
    if (!colNames.has('bank_version')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN bank_version TEXT;`);
    }
    if (!colNames.has('unsynchronized_responses_json')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN unsynchronized_responses_json TEXT NOT NULL DEFAULT '[]';`);
    }
    if (!colNames.has('has_unsynchronized')) {
      this.db.exec(`ALTER TABLE attempts ADD COLUMN has_unsynchronized INTEGER NOT NULL DEFAULT 0;`);
    }

    // Ensure quizzes table has quiz channel config columns
    const qCols = this.db.prepare('PRAGMA table_info(quizzes)').all() as Array<{ name: string }>;
    const qColNames = new Set(qCols.map((c) => c.name));
    if (!qColNames.has('config_json')) {
      this.db.exec(`ALTER TABLE quizzes ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';`);
    }
    if (!qColNames.has('start_at_utc')) {
      this.db.exec(`ALTER TABLE quizzes ADD COLUMN start_at_utc TEXT;`);
    }
    if (!qColNames.has('global_deadline_utc')) {
      this.db.exec(`ALTER TABLE quizzes ADD COLUMN global_deadline_utc TEXT;`);
    }
    if (!qColNames.has('config_locked')) {
      this.db.exec(`ALTER TABLE quizzes ADD COLUMN config_locked INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!qColNames.has('bank_version')) {
      this.db.exec(`ALTER TABLE quizzes ADD COLUMN bank_version TEXT;`);
    }

    // Ensure participants table has receipt_number column
    const pCols = this.db.prepare('PRAGMA table_info(participants)').all() as Array<{ name: string }>;
    const pColNames = new Set(pCols.map((c) => c.name));
    if (!pColNames.has('receipt_number')) {
      this.db.exec(`ALTER TABLE participants ADD COLUMN receipt_number TEXT NOT NULL DEFAULT '';`);
    }
    if (!pColNames.has('batch_id')) {
      this.db.exec(`ALTER TABLE participants ADD COLUMN batch_id TEXT DEFAULT 'batch_1';`);
    }

    // Create participant_batches table if not exists
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS participant_batches (
        id TEXT PRIMARY KEY,
        participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL DEFAULT 'batch_1',
        assigned_at TEXT NOT NULL DEFAULT '',
        assigned_by TEXT NOT NULL DEFAULT 'admin'
      );
    `);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_participant_batches_participant ON participant_batches(participant_id);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_participant_batches_batch ON participant_batches(batch_id);`);

    // Create attempt_questions table if not exists
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS attempt_questions (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        source_file TEXT,
        option_orders_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT ''
      );
    `);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_attempt_questions_attempt_id ON attempt_questions(attempt_id);`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_attempt_questions_question_id ON attempt_questions(question_id);`);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_attempt_questions_attempt_position ON attempt_questions(attempt_id, position);`);

    // Ensure retake_authorizations has audit metadata columns
    const rCols = this.db.prepare('PRAGMA table_info(retake_authorizations)').all() as Array<{ name: string }>;
    const rColNames = new Set(rCols.map((c) => c.name));
    if (!rColNames.has('authorized_by')) {
      this.db.exec(`ALTER TABLE retake_authorizations ADD COLUMN authorized_by TEXT NOT NULL DEFAULT 'admin';`);
    }
    if (!rColNames.has('reason')) {
      this.db.exec(`ALTER TABLE retake_authorizations ADD COLUMN reason TEXT NOT NULL DEFAULT '';`);
    }
    if (!rColNames.has('previous_attempt_id')) {
      this.db.exec(`ALTER TABLE retake_authorizations ADD COLUMN previous_attempt_id TEXT;`);
    }

    // Ensure results publication defaults to hidden until explicitly authorized by admin (one-time migration)
    if (this.getMeta('results_publish_default_v1') !== '1') {
      this.db.exec(`UPDATE quizzes SET show_results_after_submit = 0;`);
      this.setMeta('results_publish_default_v1', '1');
    }

    // Backfill violation_count and submission_reason on any pre-existing records
    const rows = this.db
      .prepare('SELECT id, status, violations_json, violation_count, submission_reason FROM attempts')
      .all() as Array<{
      id: string;
      status: string;
      violations_json: string;
      violation_count: number;
      submission_reason: string | null;
    }>;

    const backfillStmt = this.db.prepare(
      'UPDATE attempts SET violation_count = ?, submission_reason = ? WHERE id = ?'
    );
    for (const r of rows) {
      let vCount = Number(r.violation_count || 0);
      try {
        const parsed = JSON.parse(r.violations_json || '[]');
        if (Array.isArray(parsed)) vCount = parsed.length;
      } catch {
        // Keep existing count
      }
      let reason = r.submission_reason;
      if (!reason && r.status !== 'in_progress') {
        reason =
          r.status === 'flagged_submitted'
            ? 'violation'
            : r.status === 'auto_submitted'
              ? 'timeout'
              : 'manual';
      }
      if (vCount !== Number(r.violation_count || 0) || reason !== r.submission_reason) {
        backfillStmt.run(vCount, reason ?? null, r.id);
      }
    }

    // Safely deduplicate any historical duplicate (student_id, quiz_id) pairs before enforcing UNIQUE
    const dupGroups = this.db
      .prepare(
        `SELECT student_id, quiz_id, COUNT(*) AS cnt
         FROM attempts
         GROUP BY student_id, quiz_id
         HAVING cnt > 1`
      )
      .all() as Array<{ student_id: string; quiz_id: string; cnt: number }>;

    if (dupGroups.length > 0) {
      const delStmt = this.db.prepare('DELETE FROM attempts WHERE id = ?');
      for (const grp of dupGroups) {
        const allForPair = this.db
          .prepare(
            `SELECT id, status, COALESCE(submitted_at, started_at) AS ts
             FROM attempts
             WHERE student_id = ? AND quiz_id = ?
             ORDER BY (CASE WHEN status != 'in_progress' THEN 1 ELSE 0 END) DESC, ts DESC`
          )
          .all(grp.student_id, grp.quiz_id) as Array<{ id: string }>;
        for (let i = 1; i < allForPair.length; i += 1) {
          delStmt.run(allForPair[i].id);
        }
      }
    }

    // Replace full-table unique index with partial unique index enforcing at most ONE active
    // (non-superseded) attempt per (student_id, quiz_id). Previous attempts are preserved when
    // an administrator explicitly authorizes a reattempt.
    this.db.exec(`DROP INDEX IF EXISTS idx_attempts_unique_student_quiz;`);
    this.db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_unique_active_student_quiz
       ON attempts(student_id, quiz_id)
       WHERE is_superseded = 0;`
    );
  }

  /**
   * One-time migration: moves any legacy questions stored in quizzes.questions_json
   * into dedicated server-side JSON files under server/question-banks/ and removes
   * the questions_json column from SQLite.
   */
  private migrateQuizzesQuestionsOutOfDb(): void {
    const columns = this.db.prepare('PRAGMA table_info(quizzes)').all() as Array<{ name: string }>;
    const colNames = new Set(columns.map((c) => c.name));

    if (!colNames.has('questions_json')) {
      if (!colNames.has('question_bank_file')) {
        this.db.exec(`ALTER TABLE quizzes ADD COLUMN question_bank_file TEXT NOT NULL DEFAULT '';`);
        const rows = this.db.prepare('SELECT id FROM quizzes').all() as Array<{ id: string }>;
        const stmt = this.db.prepare('UPDATE quizzes SET question_bank_file = ? WHERE id = ?');
        for (const r of rows) {
          stmt.run(sanitizeBankFilename(`${r.id}.json`), r.id);
        }
      }
      if (!colNames.has('allocate_count')) {
        this.db.exec(`ALTER TABLE quizzes ADD COLUMN allocate_count INTEGER;`);
      }
      return;
    }

    const legacyRows = this.db.prepare('SELECT * FROM quizzes').all() as Array<Record<string, unknown>>;
    const rowBankFile = new Map<string, string>();

    for (const row of legacyRows) {
      const quizId = String(row.id);
      const bankFile = sanitizeBankFilename(`${quizId}.json`);
      rowBankFile.set(quizId, bankFile);

      // Export verbatim only if the file does not already exist (never overwrite manual edits)
      if (!this.questionBanks.exists(bankFile)) {
        let parsedQuestions: BankQuestion[] = [];
        try {
          const parsed = JSON.parse(String(row.questions_json || '[]'));
          if (Array.isArray(parsed)) {
            parsedQuestions = parsed as BankQuestion[];
          }
        } catch {
          parsedQuestions = [];
        }
        this.questionBanks.save(bankFile, {
          setId: quizId,
          title: String(row.title || 'Untitled Quiz'),
          subject: String(row.subject || 'General'),
          description: String(row.description || ''),
          allocateCount: null,
          questions: parsedQuestions,
        });
      }
    }

    this.db.exec('PRAGMA foreign_keys = OFF;');
    try {
      this.runTransaction(() => {
        this.db.exec(`
          CREATE TABLE quizzes_new (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            subject TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft',
            duration_minutes INTEGER NOT NULL DEFAULT 15,
            max_violations INTEGER NOT NULL DEFAULT 2,
            shuffle_questions INTEGER NOT NULL DEFAULT 0,
            shuffle_options INTEGER NOT NULL DEFAULT 0,
            show_results_after_submit INTEGER NOT NULL DEFAULT 0,
            show_leaderboard INTEGER NOT NULL DEFAULT 0,
            allow_retake INTEGER NOT NULL DEFAULT 0,
            question_bank_file TEXT NOT NULL,
            allocate_count INTEGER,
            is_mock INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `);

        const insertNew = this.db.prepare(
          `INSERT INTO quizzes_new (
            id, title, subject, description, status, duration_minutes, max_violations,
            shuffle_questions, shuffle_options, show_results_after_submit, show_leaderboard,
            allow_retake, question_bank_file, allocate_count, is_mock, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        for (const row of legacyRows) {
          const quizId = String(row.id);
          const bankFile = rowBankFile.get(quizId) ?? sanitizeBankFilename(`${quizId}.json`);
          const rawAlloc = Number(row.allocate_count);
          const allocateCount = Number.isInteger(rawAlloc) && rawAlloc > 0 ? rawAlloc : null;
          insertNew.run(
            quizId,
            String(row.title || 'Untitled Quiz'),
            String(row.subject || 'General'),
            String(row.description || ''),
            row.status === 'active' || row.status === 'closed' ? row.status : 'draft',
            Number(row.duration_minutes || 15),
            Number(row.max_violations ?? 2),
            Number(row.shuffle_questions) === 1 ? 1 : 0,
            Number(row.shuffle_options) === 1 ? 1 : 0,
            Number(row.show_results_after_submit) === 1 ? 1 : 0,
            Number(row.show_leaderboard) === 1 ? 1 : 0,
            Number(row.allow_retake) === 1 ? 1 : 0,
            bankFile,
            allocateCount,
            Number(row.is_mock) === 1 ? 1 : 0,
            String(row.created_at || new Date().toISOString()),
            String(row.updated_at || new Date().toISOString())
          );
        }

        this.db.exec('DROP TABLE quizzes;');
        this.db.exec('ALTER TABLE quizzes_new RENAME TO quizzes;');
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  runTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors
      }
      throw err;
    }
  }

  // --- App Meta ---

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
  }

  getAdminPasswordHash(): string | null {
    return this.getMeta('admin_password_hash');
  }

  setAdminPasswordHash(hash: string): void {
    this.setMeta('admin_password_hash', hash);
  }

  // Legacy sample/mock JSON auto-seeding intentionally removed.
  // Production databases must contain only real administrator-created quiz channels,
  // registered participants, and examination records.

  // --- Row Mappers ---

  private mapParticipant(row: Record<string, unknown>): StoredParticipant {
    const classroom = String(row.classroom || '');
    const section = String(row.section || classroom || '');
    return {
      id: String(row.id),
      specialId: String(row.special_id),
      name: String(row.name),
      registrationNumber: String(row.registration_number || ''),
      receiptNumber: String(row.receipt_number || ''),
      branch: String(row.branch || ''),
      year: String(row.year || ''),
      classroom,
      section,
      batchId: String(row.batch_id || 'batch_1'),
      active: Number(row.active) === 1,
      pinHash: typeof row.pin_hash === 'string' ? row.pin_hash : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapQuiz(row: Record<string, unknown>): StoredQuiz {
    const id = String(row.id);
    const rawFile = typeof row.question_bank_file === 'string' && row.question_bank_file.trim()
      ? row.question_bank_file.trim()
      : `${id}.json`;
    const safeFile = sanitizeBankFilename(rawFile);
    const rawAlloc = Number(row.allocate_count);
    const allocateCount = Number.isInteger(rawAlloc) && rawAlloc > 0 ? rawAlloc : null;
    const shuffleQuestions = Number(row.shuffle_questions) === 1;
    const shuffleOptions = Number(row.shuffle_options) === 1;
    const showResultsAfterSubmit = Number(row.show_results_after_submit) === 1;
    const maxViolations = Number(row.max_violations ?? 2);
    const configLocked = Number(row.config_locked) === 1;
    const bankVersion = typeof row.bank_version === 'string' && row.bank_version ? row.bank_version : null;

    const fallbackConfig = createDefaultQuizConfig({
      questionBankFile: safeFile,
      allocateCount,
      maxViolations,
      shuffleQuestions,
      shuffleOptions,
      showResultsAfterSubmit,
      defaultPoints: 10,
      bankQuestionCount: allocateCount ?? 8,
    });
    let parsedRawConfig: unknown = {};
    try {
      parsedRawConfig = JSON.parse(String(row.config_json || '{}'));
    } catch {
      parsedRawConfig = {};
    }
    const config = normalizeQuizConfig(parsedRawConfig, fallbackConfig);
    config.configLocked = configLocked || config.configLocked;
    if (bankVersion) config.bankVersion = bankVersion;
    if (typeof row.start_at_utc === 'string' && row.start_at_utc) {
      config.schedule.startAtUtc = row.start_at_utc;
    }
    if (typeof row.global_deadline_utc === 'string' && row.global_deadline_utc) {
      config.schedule.globalDeadlineUtc = row.global_deadline_utc;
    }

    return {
      id,
      title: String(row.title),
      subject: String(row.subject),
      description: String(row.description || ''),
      status: (row.status as QuizStatus) || 'draft',
      durationMinutes: Number(row.duration_minutes || 15),
      maxViolations,
      shuffleQuestions: config.features.shuffleQuestions,
      shuffleOptions: config.features.shuffleOptions,
      showResultsAfterSubmit: config.features.displayMarksAfterSubmit,
      showLeaderboard: Number(row.show_leaderboard) === 1,
      allowRetake: Number(row.allow_retake) === 1,
      questionBankFile: safeFile,
      allocateCount,
      config,
      startAtUtc: config.schedule.startAtUtc,
      globalDeadlineUtc: config.schedule.globalDeadlineUtc,
      configLocked: config.configLocked,
      bankVersion: config.bankVersion,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapAttempt(row: Record<string, unknown>): StoredAttempt {
    const violations = parseJson<ViolationEvent[]>(row.violations_json, []);
    const storedViolations = Number(row.violation_count);
    const unsync = parseJson<
      Array<{
        questionId: string;
        selectedOptionIndex: number | null;
        receivedAt: string;
        reason: string;
      }>
    >(row.unsynchronized_responses_json, []);
    return {
      id: String(row.id),
      quizId: String(row.quiz_id),
      studentId: String(row.student_id),
      status: (row.status as AttemptStatus) || 'in_progress',
      startedAt: String(row.started_at),
      expiresAt: String(row.expires_at),
      submittedAt: typeof row.submitted_at === 'string' ? row.submitted_at : null,
      elapsedSeconds: Number(row.elapsed_seconds || 0),
      score: Number(row.score || 0),
      totalPoints: Number(row.total_points || 0),
      accuracy: Number(row.accuracy || 0),
      questionOrder: parseJson<string[]>(row.question_order_json, []),
      questionSources: parseJson<Record<string, string>>(row.question_sources_json, {}),
      bankVersion: typeof row.bank_version === 'string' ? row.bank_version : null,
      optionOrders: parseJson<Record<string, number[]>>(row.option_orders_json, {}),
      answers: parseJson<Record<string, number>>(row.answers_json, {}),
      unsynchronizedResponses: Array.isArray(unsync) ? unsync : [],
      hasUnsynchronized: Number(row.has_unsynchronized) === 1 || (Array.isArray(unsync) && unsync.length > 0),
      violations,
      violationCount: Number.isFinite(storedViolations) && storedViolations >= violations.length ? storedViolations : violations.length,
      submissionReason: typeof row.submission_reason === 'string' ? row.submission_reason : null,
      instructionsAcknowledgedAt:
        typeof row.instructions_acknowledged_at === 'string'
          ? row.instructions_acknowledged_at
          : null,
      activeSessionHash:
        typeof row.active_session_hash === 'string' ? row.active_session_hash : null,
      attemptNumber: Math.max(1, Number(row.attempt_number || 1)),
      isSuperseded: Number(row.is_superseded) === 1,
      supersededAt: typeof row.superseded_at === 'string' ? row.superseded_at : null,
    };
  }

  private mapSession(row: Record<string, unknown>): PersistedSession {
    return {
      tokenHash: String(row.token_hash),
      role: row.role === 'admin' ? 'admin' : 'student',
      studentId: typeof row.student_id === 'string' ? row.student_id : null,
      createdAt: Number(row.created_at),
      lastSeenAt: Number(row.last_seen_at),
      expiresAt: Number(row.expires_at),
    };
  }

  // --- Participants ---

  listParticipants(): StoredParticipant[] {
    const rows = this.db
      .prepare('SELECT * FROM participants ORDER BY special_id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapParticipant(r));
  }

  getParticipantById(id: string): StoredParticipant | null {
    const row = this.db.prepare('SELECT * FROM participants WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapParticipant(row) : null;
  }

  getParticipantBySpecialId(specialId: string): StoredParticipant | null {
    const row = this.db
      .prepare('SELECT * FROM participants WHERE UPPER(special_id) = UPPER(?)')
      .get(specialId) as Record<string, unknown> | undefined;
    return row ? this.mapParticipant(row) : null;
  }

  getExistingSpecialIdSet(): Set<string> {
    const rows = this.db.prepare('SELECT UPPER(special_id) AS sid FROM participants').all() as Array<{
      sid: string;
    }>;
    return new Set(rows.map((r) => r.sid));
  }

  countParticipants(): {
    total: number;
    active: number;
    disabled: number;
    pinProtected: number;
  } {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN active = 0 THEN 1 ELSE 0 END) AS disabled,
          SUM(CASE WHEN pin_hash IS NOT NULL THEN 1 ELSE 0 END) AS pin_protected
         FROM participants`
      )
      .get() as Record<string, number | null>;
    return {
      total: Number(row?.total || 0),
      active: Number(row?.active || 0),
      disabled: Number(row?.disabled || 0),
      pinProtected: Number(row?.pin_protected || 0),
    };
  }

  insertParticipant(p: StoredParticipant): void {
    this.db
      .prepare(
        `INSERT INTO participants (
          id, special_id, name, registration_number, receipt_number, branch, year, classroom, section, batch_id,
          active, pin_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        p.id,
        p.specialId.toUpperCase(),
        p.name,
        p.registrationNumber,
        p.receiptNumber.toUpperCase(),
        p.branch,
        p.year,
        p.classroom,
        p.section || p.classroom || p.branch,
        p.batchId || 'batch_1',
        p.active ? 1 : 0,
        p.pinHash,
        p.createdAt,
        p.updatedAt
      );
  }

  updateParticipant(p: StoredParticipant): void {
    this.db
      .prepare(
        `UPDATE participants
         SET special_id = ?, name = ?, registration_number = ?, receipt_number = ?, branch = ?, year = ?,
             classroom = ?, section = ?, batch_id = ?, active = ?, pin_hash = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        p.specialId.toUpperCase(),
        p.name,
        p.registrationNumber,
        p.receiptNumber.toUpperCase(),
        p.branch,
        p.year,
        p.classroom,
        p.section || p.classroom || p.branch,
        p.batchId || 'batch_1',
        p.active ? 1 : 0,
        p.pinHash,
        p.updatedAt,
        p.id
      );
  }

  deleteParticipant(id: string): boolean {
    const res = this.runTransaction(() => {
      this.db.prepare('DELETE FROM sessions WHERE student_id = ?').run(id);
      const info = this.db.prepare('DELETE FROM participants WHERE id = ?').run(id);
      return Number(info.changes) > 0;
    });
    return res;
  }

  // --- Quizzes ---

  listQuizzes(): StoredQuiz[] {
    const rows = this.db
      .prepare('SELECT * FROM quizzes ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapQuiz(r));
  }

  getQuizById(id: string): StoredQuiz | null {
    const row = this.db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapQuiz(row) : null;
  }

  insertQuiz(q: StoredQuiz): void {
    this.db
      .prepare(
        `INSERT INTO quizzes (
          id, title, subject, description, status, duration_minutes, max_violations,
          shuffle_questions, shuffle_options, show_results_after_submit, show_leaderboard,
          allow_retake, question_bank_file, allocate_count, config_json, start_at_utc,
          global_deadline_utc, config_locked, bank_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        q.id,
        q.title,
        q.subject,
        q.description,
        q.status,
        q.durationMinutes,
        q.maxViolations,
        q.shuffleQuestions ? 1 : 0,
        q.shuffleOptions ? 1 : 0,
        q.showResultsAfterSubmit ? 1 : 0,
        q.showLeaderboard ? 1 : 0,
        q.allowRetake ? 1 : 0,
        sanitizeBankFilename(q.questionBankFile),
        q.allocateCount && q.allocateCount > 0 ? Math.floor(q.allocateCount) : null,
        JSON.stringify(q.config),
        q.startAtUtc ?? null,
        q.globalDeadlineUtc ?? null,
        q.configLocked ? 1 : 0,
        q.bankVersion ?? null,
        q.createdAt,
        q.updatedAt
      );
  }

  updateQuiz(q: StoredQuiz): void {
    this.db
      .prepare(
        `UPDATE quizzes
         SET title = ?, subject = ?, description = ?, status = ?, duration_minutes = ?,
             max_violations = ?, shuffle_questions = ?, shuffle_options = ?,
             show_results_after_submit = ?, show_leaderboard = ?, allow_retake = ?,
             question_bank_file = ?, allocate_count = ?, config_json = ?,
             start_at_utc = ?, global_deadline_utc = ?, config_locked = ?,
             bank_version = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        q.title,
        q.subject,
        q.description,
        q.status,
        q.durationMinutes,
        q.maxViolations,
        q.shuffleQuestions ? 1 : 0,
        q.shuffleOptions ? 1 : 0,
        q.showResultsAfterSubmit ? 1 : 0,
        q.showLeaderboard ? 1 : 0,
        q.allowRetake ? 1 : 0,
        sanitizeBankFilename(q.questionBankFile),
        q.allocateCount && q.allocateCount > 0 ? Math.floor(q.allocateCount) : null,
        JSON.stringify(q.config),
        q.startAtUtc ?? null,
        q.globalDeadlineUtc ?? null,
        q.configLocked ? 1 : 0,
        q.bankVersion ?? null,
        q.updatedAt,
        q.id
      );
  }

  saveAttemptQuestions(payload: { attemptId: string; questions: Array<{ questionId: string; position: number; sourceFile: string | null; optionOrder: number[]; }>; }): void {
    const stmt = this.db.prepare(`INSERT INTO attempt_questions (id, attempt_id, question_id, position, source_file, option_orders_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const now = new Date().toISOString();
    for (const q of payload.questions) {
      stmt.run(makeId('attempt_q'), payload.attemptId, q.questionId, q.position, q.sourceFile ?? null, JSON.stringify(q.optionOrder), now);
    }
  }

  getAttemptQuestions(attemptId: string): Array<{ id: string; attemptId: string; questionId: string; position: number; sourceFile: string | null; optionOrder: number[]; question: { id: string; prompt: string; options: string[]; correctOptionIndex: number; points: number; difficulty: string; } | null; }> {
    const rows = this.db.prepare(`SELECT aq.*, q.prompt, q.options, q.correct_option_index, q.points, q.difficulty FROM attempt_questions aq LEFT JOIN questions q ON aq.question_id = q.id WHERE aq.attempt_id = ? ORDER BY aq.position ASC`).all(attemptId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      attemptId: String(r.attempt_id),
      questionId: String(r.question_id),
      position: Number(r.position),
      sourceFile: typeof r.source_file === 'string' ? r.source_file : null,
      optionOrder: parseJson(r.option_orders_json, []),
      question: r.question_id ? { id: String(r.question_id), prompt: String(r.prompt || ''), options: parseJson<string[]>(r.options, []), correctOptionIndex: Number(r.correct_option_index || 0), points: Number(r.points || 0), difficulty: String(r.difficulty || 'medium') } : null,
    }));
  }

  getRound1Qualification(): { roundId: string; roundName: string; totalParticipants: number; totalQualified: number; qualificationThreshold: number; results: Array<{ id: string; roundId: string; studentId: string; studentSpecialId: string; studentName: string; batchId: 'batch_1' | 'batch_2'; quizBatchId: string; attemptId: string; score: number; totalPoints: number; accuracy: number; rank: number; qualified: boolean; createdAt: string; }>; } {
    const quizRows = this.db.prepare(`SELECT qb.* FROM quizzes qb WHERE qb.title LIKE '%Round 1%' OR qb.title LIKE '%round_1%'`).all() as Array<Record<string, unknown>>;
    if (quizRows.length === 0) {
      return { roundId: '', roundName: 'Round 1', totalParticipants: 0, totalQualified: 0, qualificationThreshold: 0, results: [] };
    }
    const quizIds = quizRows.map((r) => String(r.id));
    const placeholders = quizIds.map(() => '?').join(',');
    const attemptRows = this.db.prepare(`SELECT a.*, p.special_id, p.name, p.batch_id FROM attempts a JOIN participants p ON a.student_id = p.id WHERE a.quiz_id IN (${placeholders}) AND a.status != 'in_progress' AND a.status != 'cancelled' AND a.is_superseded = 0 ORDER BY a.score DESC, a.elapsed_seconds ASC`).all(...quizIds) as Array<Record<string, unknown>>;
    const totalParticipants = attemptRows.length;
    const qualified = attemptRows.filter((r) => Number(r.score) > 0);
    const totalQualified = Math.min(totalParticipants, 50);
    const qualificationThreshold = totalQualified > 0 ? Math.min(...qualified.map((r) => Number(r.score))) : 0;
    const results = attemptRows.slice(0, totalQualified).map((r, idx) => ({
      id: makeId('qual'),
      roundId: 'round_1',
      studentId: String(r.student_id),
      studentSpecialId: String(r.special_id),
      studentName: String(r.name),
      batchId: (String(r.batch_id) as 'batch_1' | 'batch_2') || 'batch_1',
      quizBatchId: String(r.quiz_id),
      attemptId: String(r.id),
      score: Number(r.score),
      totalPoints: Number(r.total_points),
      accuracy: Number(r.accuracy),
      rank: idx + 1,
      qualified: idx < totalQualified,
      createdAt: String(r.submitted_at || r.created_at),
    }));
    return { roundId: 'round_1', roundName: 'Round 1', totalParticipants, totalQualified, qualificationThreshold, results };
  }

  deleteQuiz(id: string): boolean {
    const info = this.db.prepare('DELETE FROM quizzes WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  assignParticipantToBatch(payload: {
    participantId: string;
    batchId: 'batch_1' | 'batch_2';
  }): { assignment: any } {
    const id = makeId('batch_assign');
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM participant_batches WHERE participant_id = ?')
      .get(payload.participantId);
    if (existing) {
      this.db.prepare('UPDATE participant_batches SET batch_id = ?, assigned_at = ?, assigned_by = ? WHERE participant_id = ?').run(payload.batchId, now, 'admin', payload.participantId);
    } else {
      this.db.prepare('INSERT INTO participant_batches (id, participant_id, batch_id, assigned_at, assigned_by) VALUES (?, ?, ?, ?, ?)').run(id, payload.participantId, payload.batchId, now, 'admin');
    }
    return { assignment: { id, participantId: payload.participantId, batchId: payload.batchId } };
  }

  getParticipantBatch(participantId: string): { assignment: any | null } {
    const row = this.db.prepare('SELECT * FROM participant_batches WHERE participant_id = ?').get(participantId) as Record<string, unknown> | undefined;
    if (!row) return { assignment: null };
    return { assignment: { id: String(row.id), participantId: String(row.participant_id), batchId: String(row.batch_id) as 'batch_1' | 'batch_2', assignedAt: String(row.assigned_at), assignedBy: String(row.assigned_by) } };
  }

  listParticipantsByBatch(batchId: 'batch_1' | 'batch_2'): { participants: StoredParticipant[]; batchId: string; } {
    const rows = this.db.prepare(`SELECT p.* FROM participants p JOIN participant_batches pb ON p.id = pb.participant_id WHERE pb.batch_id = ?`).all(batchId) as Array<Record<string, unknown>>;
    return { participants: rows.map((r) => this.mapParticipant(r)), batchId };
  }

  // --- Attempts ---

  listAttempts(): StoredAttempt[] {
    const rows = this.db
      .prepare('SELECT * FROM attempts ORDER BY COALESCE(submitted_at, started_at) DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  /** Only attempts that still need server-side deadline enforcement (uses partial index). */
  listInProgressAttempts(): StoredAttempt[] {
    const rows = this.db
      .prepare(`SELECT * FROM attempts WHERE status = 'in_progress'`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  listAttemptsByStudent(studentId: string): StoredAttempt[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM attempts WHERE student_id = ? ORDER BY COALESCE(submitted_at, started_at) DESC'
      )
      .all(studentId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  listAttemptsByQuiz(quizId: string): StoredAttempt[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM attempts WHERE quiz_id = ? ORDER BY COALESCE(submitted_at, started_at) DESC'
      )
      .all(quizId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  getAttemptById(id: string): StoredAttempt | null {
    const row = this.db.prepare('SELECT * FROM attempts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAttempt(row) : null;
  }

  getInProgressAttempt(studentId: string, quizId: string): StoredAttempt | null {
    const row = this.db
      .prepare(
        `SELECT * FROM attempts
         WHERE student_id = ? AND quiz_id = ? AND status = 'in_progress' AND is_superseded = 0
         ORDER BY started_at DESC LIMIT 1`
      )
      .get(studentId, quizId) as Record<string, unknown> | undefined;
    return row ? this.mapAttempt(row) : null;
  }

  getAnyInProgressAttemptForStudent(studentId: string): StoredAttempt | null {
    const row = this.db
      .prepare(
        `SELECT * FROM attempts
         WHERE student_id = ? AND status = 'in_progress' AND is_superseded = 0
         ORDER BY started_at DESC LIMIT 1`
      )
      .get(studentId) as Record<string, unknown> | undefined;
    return row ? this.mapAttempt(row) : null;
  }

  getAttemptByStudentAndQuiz(studentId: string, quizId: string): StoredAttempt | null {
    const row = this.db
      .prepare(
        `SELECT * FROM attempts
         WHERE student_id = ? AND quiz_id = ? AND is_superseded = 0
         LIMIT 1`
      )
      .get(studentId, quizId) as Record<string, unknown> | undefined;
    return row ? this.mapAttempt(row) : null;
  }

  supersedeAttempt(attemptId: string): void {
    this.db
      .prepare(
        `UPDATE attempts
         SET is_superseded = 1, superseded_at = ?, active_session_hash = NULL
         WHERE id = ?`
      )
      .run(new Date().toISOString(), attemptId);
  }

  hasSubmittedAttempt(studentId: string, quizId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM attempts
         WHERE student_id = ? AND quiz_id = ? AND status != 'in_progress' AND status != 'cancelled' AND is_superseded = 0
         LIMIT 1`
      )
      .get(studentId, quizId) as { found: number } | undefined;
    return Boolean(row);
  }

  insertAttempt(a: StoredAttempt): void {
    const violationCount = Math.max(a.violationCount ?? 0, a.violations.length);
    const hasUnsync = a.hasUnsynchronized || (a.unsynchronizedResponses?.length ?? 0) > 0;
    this.db
      .prepare(
        `INSERT INTO attempts (
          id, quiz_id, student_id, status, started_at, expires_at, submitted_at,
          elapsed_seconds, score, total_points, accuracy, question_order_json,
          question_sources_json, bank_version, option_orders_json, answers_json,
          unsynchronized_responses_json, has_unsynchronized,
          violations_json, violation_count, submission_reason, instructions_acknowledged_at,
          active_session_hash, attempt_number, is_superseded, superseded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        a.id,
        a.quizId,
        a.studentId,
        a.status,
        a.startedAt,
        a.expiresAt,
        a.submittedAt,
        a.elapsedSeconds,
        a.score,
        a.totalPoints,
        a.accuracy,
        JSON.stringify(a.questionOrder),
        JSON.stringify(a.questionSources || {}),
        a.bankVersion ?? null,
        JSON.stringify(a.optionOrders),
        JSON.stringify(a.answers),
        JSON.stringify(a.unsynchronizedResponses || []),
        hasUnsync ? 1 : 0,
        JSON.stringify(a.violations),
        violationCount,
        a.submissionReason,
        a.instructionsAcknowledgedAt,
        a.activeSessionHash,
        Math.max(1, a.attemptNumber || 1),
        a.isSuperseded ? 1 : 0,
        a.supersededAt ?? null
      );
  }

  updateAttempt(a: StoredAttempt): void {
    const violationCount = Math.max(a.violationCount ?? 0, a.violations.length);
    const hasUnsync = a.hasUnsynchronized || (a.unsynchronizedResponses?.length ?? 0) > 0;
    this.db
      .prepare(
        `UPDATE attempts
         SET status = ?, expires_at = ?, submitted_at = ?, elapsed_seconds = ?, score = ?,
             total_points = ?, accuracy = ?, answers_json = ?,
             unsynchronized_responses_json = ?, has_unsynchronized = ?,
             violations_json = ?, violation_count = ?, submission_reason = ?,
             active_session_hash = ?
         WHERE id = ?`
      )
      .run(
        a.status,
        a.expiresAt,
        a.submittedAt,
        a.elapsedSeconds,
        a.score,
        a.totalPoints,
        a.accuracy,
        JSON.stringify(a.answers),
        JSON.stringify(a.unsynchronizedResponses || []),
        hasUnsync ? 1 : 0,
        JSON.stringify(a.violations),
        violationCount,
        a.submissionReason,
        a.activeSessionHash,
        a.id
      );
  }

  releaseAttemptSessionLock(attemptId: string): boolean {
    const info = this.db
      .prepare('UPDATE attempts SET active_session_hash = NULL WHERE id = ?')
      .run(attemptId);
    return Number(info.changes) > 0;
  }

  releaseStudentSessionLocks(studentId: string): void {
    this.runTransaction(() => {
      this.db
        .prepare('UPDATE attempts SET active_session_hash = NULL WHERE student_id = ?')
        .run(studentId);
      this.db.prepare('DELETE FROM sessions WHERE student_id = ?').run(studentId);
    });
  }

  deleteAttempt(id: string): boolean {
    const info = this.db.prepare('DELETE FROM attempts WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  // --- Retake Authorizations ---

  hasUnusedRetakeAuthorization(studentId: string, quizId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM retake_authorizations
         WHERE student_id = ? AND quiz_id = ? AND used_at IS NULL
         LIMIT 1`
      )
      .get(studentId, quizId) as { found: number } | undefined;
    return Boolean(row);
  }

  grantRetakeAuthorization(
    studentId: string,
    quizId: string,
    options?: { authorizedBy?: string; reason?: string; previousAttemptId?: string | null }
  ): RetakeAuthorization {
    const existing = this.db
      .prepare(
        `SELECT * FROM retake_authorizations
         WHERE student_id = ? AND quiz_id = ? AND used_at IS NULL
         LIMIT 1`
      )
      .get(studentId, quizId) as Record<string, unknown> | undefined;
    if (existing) {
      return {
        id: String(existing.id),
        studentId: String(existing.student_id),
        quizId: String(existing.quiz_id),
        authorizedAt: String(existing.authorized_at),
        authorizedBy: String(existing.authorized_by || 'admin'),
        reason: String(existing.reason || ''),
        previousAttemptId:
          typeof existing.previous_attempt_id === 'string' ? existing.previous_attempt_id : null,
        usedAt: null,
      };
    }
    const auth: RetakeAuthorization = {
      id: makeId('retake'),
      studentId,
      quizId,
      authorizedAt: new Date().toISOString(),
      authorizedBy: options?.authorizedBy || 'admin',
      reason: options?.reason || '',
      previousAttemptId: options?.previousAttemptId ?? null,
      usedAt: null,
    };
    this.db
      .prepare(
        `INSERT INTO retake_authorizations (
          id, student_id, quiz_id, authorized_at, authorized_by, reason, previous_attempt_id, used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        auth.id,
        auth.studentId,
        auth.quizId,
        auth.authorizedAt,
        auth.authorizedBy,
        auth.reason,
        auth.previousAttemptId
      );
    return auth;
  }

  consumeRetakeAuthorization(studentId: string, quizId: string): boolean {
    const info = this.db
      .prepare(
        `UPDATE retake_authorizations
         SET used_at = ?
         WHERE student_id = ? AND quiz_id = ? AND used_at IS NULL`
      )
      .run(new Date().toISOString(), studentId, quizId);
    return Number(info.changes) > 0;
  }

  listUnusedRetakeQuizIdsForStudent(studentId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT quiz_id FROM retake_authorizations
         WHERE student_id = ? AND used_at IS NULL`
      )
      .all(studentId) as Array<{ quiz_id: string }>;
    return rows.map((r) => r.quiz_id);
  }

  // --- Audit Logs ---

  insertAuditLog(entry: {
    action: string;
    actor: string;
    targetStudentId?: string | null;
    targetSpecialId?: string | null;
    quizId?: string | null;
    attemptId?: string | null;
    reason?: string;
    metadata?: Record<string, unknown>;
  }): AuditLogEntry {
    const log: AuditLogEntry = {
      id: makeId('audit'),
      action: entry.action,
      actor: entry.actor,
      targetStudentId: entry.targetStudentId ?? null,
      targetSpecialId: entry.targetSpecialId ?? null,
      quizId: entry.quizId ?? null,
      attemptId: entry.attemptId ?? null,
      reason: entry.reason ?? '',
      metadata: entry.metadata ?? {},
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO audit_logs (
          id, action, actor, target_student_id, target_special_id,
          quiz_id, attempt_id, reason, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        log.id,
        log.action,
        log.actor,
        log.targetStudentId,
        log.targetSpecialId,
        log.quizId,
        log.attemptId,
        log.reason,
        JSON.stringify(log.metadata),
        log.createdAt
      );
    return log;
  }

  listAuditLogs(limit = 200): AuditLogEntry[] {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      let metadata: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(String(row.metadata_json || '{}'));
        if (parsed && typeof parsed === 'object') metadata = parsed as Record<string, unknown>;
      } catch {
        metadata = {};
      }
      return {
        id: String(row.id),
        action: String(row.action),
        actor: String(row.actor),
        targetStudentId:
          typeof row.target_student_id === 'string' ? row.target_student_id : null,
        targetSpecialId:
          typeof row.target_special_id === 'string' ? row.target_special_id : null,
        quizId: typeof row.quiz_id === 'string' ? row.quiz_id : null,
        attemptId: typeof row.attempt_id === 'string' ? row.attempt_id : null,
        reason: String(row.reason || ''),
        metadata,
        createdAt: String(row.created_at),
      };
    });
  }

  // --- Sessions ---

  pruneExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  }

  insertSession(session: PersistedSession): void {
    this.pruneExpiredSessions();
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, role, student_id, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        session.tokenHash,
        session.role,
        session.studentId,
        session.createdAt,
        session.lastSeenAt,
        session.expiresAt
      );
  }

  findSession(tokenHash: string): PersistedSession | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    const session = this.mapSession(row);
    if (session.expiresAt <= Date.now()) {
      this.deleteSessionByHash(tokenHash);
      return null;
    }
    return session;
  }

  touchSession(tokenHash: string, newExpiresAt?: number): void {
    const now = Date.now();
    if (typeof newExpiresAt === 'number') {
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?')
        .run(now, newExpiresAt, tokenHash);
    } else {
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?')
        .run(now, tokenHash);
    }
  }

  deleteSessionByHash(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteSessionsForStudent(studentId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE student_id = ?').run(studentId);
  }

  revokeAllAdminSessions(): void {
    this.db.prepare(`DELETE FROM sessions WHERE role = 'admin'`).run();
  }

  // --- Trash (recoverable deletion) ---
  // Deleting a quiz, participant or attempt cascades to a lot of data. Before anything is removed we
  // snapshot the affected rows into the `trash` table (same transaction), so an accidental delete can be
  // undone from the admin Trash tab until it is purged or its retention period ends.

  private exportRows(table: string, where: string, ...params: Array<string | number>): RawRow[] {
    return this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...params) as RawRow[];
  }

  private insertTrash(kind: TrashKind, label: string, detail: string, payload: Record<string, RawRow[]>, deletedBy: string): TrashItem {
    const item: TrashItem = {
      id: makeId('trash'),
      kind,
      label,
      detail,
      deletedAt: new Date().toISOString(),
      deletedBy,
    };
    this.db
      .prepare(
        `INSERT INTO trash (id, kind, label, detail, payload_json, deleted_at, deleted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(item.id, kind, label, detail, JSON.stringify(payload), item.deletedAt, deletedBy);
    return item;
  }

  trashQuiz(quizId: string, deletedBy: string): (TrashItem & { attemptsRemoved: number }) | null {
    return this.runTransaction(() => {
      const quizzes = this.exportRows('quizzes', 'id = ?', quizId);
      if (quizzes.length === 0) return null;
      const attempts = this.exportRows('attempts', 'quiz_id = ?', quizId);
      const retakes = this.exportRows('retake_authorizations', 'quiz_id = ?', quizId);
      const title = String(quizzes[0].title);
      const item = this.insertTrash(
        'quiz',
        title,
        `${attempts.length} attempt${attempts.length === 1 ? '' : 's'} removed with this quiz channel`,
        { quizzes, attempts, retake_authorizations: retakes },
        deletedBy
      );
      this.db.prepare('DELETE FROM quizzes WHERE id = ?').run(quizId);
      return { ...item, attemptsRemoved: attempts.length };
    });
  }

  trashParticipant(studentId: string, deletedBy: string): (TrashItem & { attemptsRemoved: number }) | null {
    return this.runTransaction(() => {
      const participants = this.exportRows('participants', 'id = ?', studentId);
      if (participants.length === 0) return null;
      const attempts = this.exportRows('attempts', 'student_id = ?', studentId);
      const retakes = this.exportRows('retake_authorizations', 'student_id = ?', studentId);
      const item = this.insertTrash(
        'participant',
        `${String(participants[0].special_id)} · ${String(participants[0].name)}`,
        `${attempts.length} attempt${attempts.length === 1 ? '' : 's'} removed with this participant`,
        { participants, attempts, retake_authorizations: retakes },
        deletedBy
      );
      this.db.prepare('DELETE FROM sessions WHERE student_id = ?').run(studentId);
      this.db.prepare('DELETE FROM participants WHERE id = ?').run(studentId);
      return { ...item, attemptsRemoved: attempts.length };
    });
  }

  trashAttempt(attemptId: string, deletedBy: string): TrashItem | null {
    return this.runTransaction(() => {
      const attempts = this.exportRows('attempts', 'id = ?', attemptId);
      if (attempts.length === 0) return null;
      const quiz = this.exportRows('quizzes', 'id = ?', String(attempts[0].quiz_id))[0];
      const student = this.exportRows('participants', 'id = ?', String(attempts[0].student_id))[0];
      const item = this.insertTrash(
        'attempt',
        `${student ? String(student.special_id) : 'Unknown participant'} · ${quiz ? String(quiz.title) : 'Unknown quiz'}`,
        `Attempt ${String(attempts[0].status)} (score ${String(attempts[0].score)} / ${String(attempts[0].total_points)})`,
        { attempts },
        deletedBy
      );
      this.db.prepare('DELETE FROM attempts WHERE id = ?').run(attemptId);
      return item;
    });
  }

  listTrash(): TrashItem[] {
    const rows = this.db
      .prepare('SELECT id, kind, label, detail, deleted_at, deleted_by FROM trash ORDER BY deleted_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as TrashKind,
      label: String(r.label),
      detail: String(r.detail || ''),
      deletedAt: String(r.deleted_at),
      deletedBy: String(r.deleted_by || 'admin'),
    }));
  }

  private insertRawRow(table: string, row: RawRow): void {
    if (!['participants', 'quizzes', 'attempts', 'retake_authorizations'].includes(table)) {
      throw new Error(`Refusing to restore into unexpected table "${table}".`);
    }
    const known = new Set(
      (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name)
    );
    const cols = Object.keys(row).filter((c) => known.has(c));
    if (cols.length === 0) return;
    const values = cols.map((c) => {
      // A restored live attempt must not keep a stale session lock.
      if (table === 'attempts' && c === 'active_session_hash') return null;
      return row[c];
    });
    this.db
      .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...values);
  }

  restoreTrashItem(id: string): TrashItem {
    const row = this.db.prepare('SELECT * FROM trash WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new TrashRestoreError('not_found', 'That item is no longer in the trash.');
    const payload = JSON.parse(String(row.payload_json)) as Record<string, RawRow[]>;
    try {
      this.runTransaction(() => {
        for (const table of ['participants', 'quizzes', 'attempts', 'retake_authorizations']) {
          for (const r of payload[table] || []) this.insertRawRow(table, r);
        }
        this.db.prepare('DELETE FROM trash WHERE id = ?').run(id);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed: participants\.special_id|idx_participants_special_id_upper/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'A participant with the same Participant ID has been created since. Remove or rename it first.');
      }
      if (/UNIQUE constraint failed: attempts|idx_attempts_unique/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'This participant already has a newer attempt for that quiz, so the old one cannot be restored.');
      }
      if (/UNIQUE constraint failed/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'Part of this item already exists, so it cannot be restored again.');
      }
      if (/FOREIGN KEY constraint failed/i.test(msg)) {
        throw new TrashRestoreError('conflict', 'A quiz or participant this item depends on no longer exists. Restore that first.');
      }
      throw err;
    }
    return {
      id,
      kind: String(row.kind) as TrashKind,
      label: String(row.label),
      detail: String(row.detail || ''),
      deletedAt: String(row.deleted_at),
      deletedBy: String(row.deleted_by || 'admin'),
    };
  }

  getTrashItemSummary(id: string): TrashItem | null {
    return this.listTrash().find((t) => t.id === id) ?? null;
  }

  purgeTrashItem(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM trash WHERE id = ?').run(id).changes) > 0;
  }

  purgeExpiredTrash(retentionDays: number): number {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    return Number(this.db.prepare('DELETE FROM trash WHERE deleted_at < ?').run(cutoff).changes);
  }

  // --- Aggregations for admin dashboards ---
  // Computed in SQL so the dashboards stay fast with tens of thousands of attempts: nothing below loads
  // and JSON-parses the whole attempts table.

  getAttemptTotals(): { submitted: number; inProgress: number; flagged: number; totalViolations: number } {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) FILTER (WHERE status != 'in_progress' AND status != 'cancelled') AS submitted,
           COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress,
           COUNT(*) FILTER (WHERE status != 'in_progress' AND (status IN ('flagged_submitted', 'cancelled') OR violation_count > 0)) AS flagged,
           COALESCE(SUM(violation_count), 0) AS total_violations
         FROM attempts`
      )
      .get() as Record<string, number | null>;
    return {
      submitted: Number(row?.submitted || 0),
      inProgress: Number(row?.in_progress || 0),
      flagged: Number(row?.flagged || 0),
      totalViolations: Number(row?.total_violations || 0),
    };
  }

  listRecentCompletedAttempts(limit: number): StoredAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM attempts WHERE status != 'in_progress' AND status != 'cancelled'
         ORDER BY COALESCE(submitted_at, '') DESC LIMIT ?`
      )
      .all(Math.max(1, Math.floor(limit))) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  /** Attempts that have recorded violations: every live one plus the most recent finished ones. */
  listAttemptsWithRecentViolations(finishedLimit: number): StoredAttempt[] {
    const live = this.db
      .prepare(`SELECT * FROM attempts WHERE status = 'in_progress' AND violation_count > 0`)
      .all() as Array<Record<string, unknown>>;
    const done = this.db
      .prepare(
        `SELECT * FROM attempts WHERE status != 'in_progress' AND violation_count > 0
         ORDER BY COALESCE(submitted_at, started_at) DESC LIMIT ?`
      )
      .all(Math.max(1, Math.floor(finishedLimit))) as Array<Record<string, unknown>>;
    return [...live, ...done].map((r) => this.mapAttempt(r));
  }

  getParticipantsByIds(ids: string[]): Map<string, StoredParticipant> {
    const result = new Map<string, StoredParticipant>();
    const unique = Array.from(new Set(ids));
    const stmtChunk = 500; // stay far below SQLite's bound-parameter limit
    for (let i = 0; i < unique.length; i += stmtChunk) {
      const chunk = unique.slice(i, i + stmtChunk);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db
        .prepare(`SELECT * FROM participants WHERE id IN (${placeholders})`)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const p = this.mapParticipant(r);
        result.set(p.id, p);
      }
    }
    return result;
  }

  /** Per-quiz counters over non-superseded attempts. */
  getQuizAttemptStats(): Map<
    string,
    { total: number; submitted: number; inProgress: number; flagged: number; unsynchronized: number; averageAccuracy: number }
  > {
    const rows = this.db
      .prepare(
        `SELECT quiz_id,
           COUNT(*) AS total,
           COUNT(*) FILTER (WHERE status != 'in_progress' AND status != 'cancelled') AS submitted,
           COUNT(*) FILTER (WHERE status = 'in_progress') AS in_progress,
           COUNT(*) FILTER (WHERE status IN ('flagged_submitted', 'cancelled') OR violation_count > 0) AS flagged,
           COUNT(*) FILTER (WHERE has_unsynchronized = 1) AS unsynchronized,
           AVG(accuracy) FILTER (WHERE status != 'in_progress' AND status != 'cancelled') AS avg_accuracy
         FROM attempts WHERE is_superseded = 0 GROUP BY quiz_id`
      )
      .all() as Array<Record<string, number | string | null>>;
    const map = new Map<string, ReturnType<QuizDatabase['getQuizAttemptStats']> extends Map<string, infer V> ? V : never>();
    for (const r of rows) {
      map.set(String(r.quiz_id), {
        total: Number(r.total || 0),
        submitted: Number(r.submitted || 0),
        inProgress: Number(r.in_progress || 0),
        flagged: Number(r.flagged || 0),
        unsynchronized: Number(r.unsynchronized || 0),
        averageAccuracy: r.avg_accuracy === null ? 0 : Math.round(Number(r.avg_accuracy)),
      });
    }
    return map;
  }

  /** Per-participant counters over non-superseded attempts (optionally for a single participant). */
  getStudentAttemptStats(studentId?: string): Map<
    string,
    { attemptsCount: number; submittedCount: number; hasActive: boolean; totalViolations: number; averageAccuracy: number | null }
  > {
    const rows = this.db
      .prepare(
        `SELECT student_id,
           COUNT(*) AS attempts_count,
           COUNT(*) FILTER (WHERE status != 'in_progress' AND status != 'cancelled') AS submitted_count,
           COUNT(*) FILTER (WHERE status = 'in_progress') AS active_count,
           COALESCE(SUM(violation_count), 0) AS total_violations,
           AVG(accuracy) FILTER (WHERE status != 'in_progress' AND status != 'cancelled') AS avg_accuracy
         FROM attempts WHERE is_superseded = 0 ${studentId ? 'AND student_id = ?' : ''}
         GROUP BY student_id`
      )
      .all(...(studentId ? [studentId] : [])) as Array<Record<string, number | string | null>>;
    const map = new Map<string, { attemptsCount: number; submittedCount: number; hasActive: boolean; totalViolations: number; averageAccuracy: number | null }>();
    for (const r of rows) {
      map.set(String(r.student_id), {
        attemptsCount: Number(r.attempts_count || 0),
        submittedCount: Number(r.submitted_count || 0),
        hasActive: Number(r.active_count || 0) > 0,
        totalViolations: Number(r.total_violations || 0),
        averageAccuracy: r.avg_accuracy === null ? null : Math.round(Number(r.avg_accuracy)),
      });
    }
    return map;
  }

  /** Live (in-progress, non-superseded) attempts keyed by participant. */
  mapInProgressByStudent(): Map<string, StoredAttempt> {
    const map = new Map<string, StoredAttempt>();
    for (const a of this.listInProgressAttempts()) {
      if (!a.isSuperseded && !map.has(a.studentId)) map.set(a.studentId, a);
    }
    return map;
  }

  listUnusedRetakeQuizIdsByStudent(): Map<string, string[]> {
    const rows = this.db
      .prepare(`SELECT DISTINCT student_id, quiz_id FROM retake_authorizations WHERE used_at IS NULL`)
      .all() as Array<{ student_id: string; quiz_id: string }>;
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const list = map.get(r.student_id) || [];
      list.push(r.quiz_id);
      map.set(r.student_id, list);
    }
    return map;
  }

  /**
   * Cheap fingerprint of everything a quiz leaderboard depends on (finished attempts, participant details and
   * the quiz definition). Lets callers reuse an expensive computed standing until something actually changes.
   */
  getLeaderboardFingerprint(quizId: string): string {
    const a = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(MAX(submitted_at), '') AS m, COALESCE(SUM(score), 0) AS s,
                COALESCE(SUM(violation_count), 0) AS v, COALESCE(SUM(is_superseded), 0) AS sup,
                COALESCE(SUM(elapsed_seconds), 0) AS t
         FROM attempts WHERE quiz_id = ? AND status != 'in_progress' AND status != 'cancelled'`
      )
      .get(quizId) as Record<string, number | string>;
    const p = this.db
      .prepare(`SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM participants`)
      .get() as Record<string, number | string>;
    const q = this.db.prepare(`SELECT updated_at FROM quizzes WHERE id = ?`).get(quizId) as
      | { updated_at: string }
      | undefined;
    return [a.c, a.m, a.s, a.v, a.sup, a.t, p.c, p.m, q?.updated_at ?? 'none'].join('|');
  }

  /**
   * In-progress attempts whose own time limit OR whose quiz's global deadline has passed. Decided in SQL, so
   * the periodic sweep only parses the (usually zero) attempts that actually need finalising instead of every
   * live attempt.
   */
  listExpiredInProgressAttempts(nowIso: string): StoredAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT a.* FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
         WHERE a.status = 'in_progress'
           AND (julianday(a.expires_at) <= julianday(?)
                OR (q.global_deadline_utc IS NOT NULL AND julianday(q.global_deadline_utc) <= julianday(?)))`
      )
      .all(nowIso, nowIso) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAttempt(r));
  }

  /** Light-weight summary of the live attempts of one quiz (no JSON parsing in JavaScript). */
  listLiveAttemptSummaries(quizId: string): Array<{
    attemptId: string;
    studentId: string;
    startedAt: string;
    expiresAt: string;
    answeredCount: number;
    violationCount: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, student_id, started_at, expires_at, violation_count,
                (SELECT COUNT(*) FROM json_each(answers_json)) AS answered
         FROM attempts WHERE quiz_id = ? AND status = 'in_progress'`
      )
      .all(quizId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      attemptId: String(r.id),
      studentId: String(r.student_id),
      startedAt: String(r.started_at),
      expiresAt: String(r.expires_at),
      answeredCount: Number(r.answered || 0),
      violationCount: Number(r.violation_count || 0),
    }));
  }

  /** Filtered, paged attempt search used by the Submissions tab. Filtering happens in SQL. */
  queryAttempts(
    filter: { quizId?: string; status?: string; search?: string },
    limit: number,
    offset: number
  ): { rows: StoredAttempt[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filter.quizId && filter.quizId !== 'all') {
      where.push('a.quiz_id = ?');
      params.push(filter.quizId);
    }
    if (filter.status && filter.status !== 'all') {
      if (filter.status === 'flagged') {
        where.push(`(a.status = 'flagged_submitted' OR a.violation_count > 0)`);
      } else {
        where.push('a.status = ?');
        params.push(filter.status);
      }
    }
    const term = (filter.search || '').trim().toLowerCase();
    if (term) {
      const escaped = term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      where.push(
        `LOWER(p.name || ' ' || p.special_id || ' ' || p.registration_number || ' ' || p.branch || ' ' || p.classroom || ' ' || q.title) LIKE ? ESCAPE '\\'`
      );
      params.push(`%${escaped}%`);
    }
    const from = `FROM attempts a JOIN participants p ON p.id = a.student_id JOIN quizzes q ON q.id = a.quiz_id`;
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS c ${from} ${whereSql}`).get(...params) as { c: number }).c
    );
    const rows = this.db
      .prepare(
        `SELECT a.* ${from} ${whereSql}
         ORDER BY COALESCE(a.submitted_at, a.started_at) DESC, a.id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, Math.max(1, Math.floor(limit)), Math.max(0, Math.floor(offset))) as Array<Record<string, unknown>>;
    return { rows: rows.map((r) => this.mapAttempt(r)), total };
  }

  // --- Operations: health, backup, shutdown ---

  /** Cheap liveness probe of the SQLite connection. */
  ping(): boolean {
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  /**
   * Consistent online backup using VACUUM INTO (safe while the app is serving traffic).
   * The destination file must not already exist.
   */
  backupTo(destPath: string): void {
    if (this.dbPath === ':memory:') {
      throw new Error('Cannot back up an in-memory database.');
    }
    const parent = path.dirname(destPath);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
    if (fs.existsSync(destPath)) {
      throw new Error(`Backup target already exists: ${destPath}`);
    }
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  /** Flush the WAL into the main database file and close the connection. */
  close(): void {
    try {
      if (this.dbPath !== ':memory:') {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } catch {
      // best effort
    }
    this.db.close();
  }

  // --- One-time purge of legacy mock/demo data ---

  /**
   * Earlier builds carried an `is_mock` flag so development sample data could be told apart from
   * real records. Production no longer has any concept of mock data. On startup, if the legacy
   * columns are still present, any rows flagged as mock (and everything hanging off them) are
   * removed and the columns/indexes are dropped. A backup is written first whenever rows are
   * actually deleted.
   */
  private migrateRemoveMockData(): void {
    const hasMockColumn = (table: string): boolean => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      return cols.some((c) => c.name === 'is_mock');
    };
    const tables = ['participants', 'quizzes', 'attempts'].filter(hasMockColumn);
    if (tables.length === 0) return;

    const count = (sql: string): number =>
      Number((this.db.prepare(sql).get() as { c: number } | undefined)?.c || 0);

    const mockParticipants = tables.includes('participants')
      ? count('SELECT COUNT(*) AS c FROM participants WHERE is_mock = 1')
      : 0;
    const mockQuizzes = tables.includes('quizzes')
      ? count('SELECT COUNT(*) AS c FROM quizzes WHERE is_mock = 1')
      : 0;
    const mockAttempts = tables.includes('attempts')
      ? count(
          tables.includes('participants')
            ? 'SELECT COUNT(*) AS c FROM attempts WHERE is_mock = 1 OR student_id IN (SELECT id FROM participants WHERE is_mock = 1)'
            : 'SELECT COUNT(*) AS c FROM attempts WHERE is_mock = 1'
        )
      : 0;

    if (mockParticipants + mockQuizzes + mockAttempts > 0 && this.dbPath !== ':memory:') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(path.dirname(this.dbPath), 'backups', `pre-mock-purge-${stamp}.sqlite`);
      this.backupTo(backupPath);
      console.warn(`[db] Backed up database to ${backupPath} before purging legacy mock data.`);
    }

    this.db.exec('PRAGMA foreign_keys = OFF;');
    try {
      this.runTransaction(() => {
        if (mockParticipants > 0) {
          this.db.exec(`
            DELETE FROM sessions WHERE student_id IN (SELECT id FROM participants WHERE is_mock = 1);
            DELETE FROM retake_authorizations WHERE student_id IN (SELECT id FROM participants WHERE is_mock = 1);
            DELETE FROM audit_logs WHERE target_student_id IN (SELECT id FROM participants WHERE is_mock = 1);
          `);
        }
        if (tables.includes('attempts')) {
          this.db.exec(
            tables.includes('participants')
              ? 'DELETE FROM attempts WHERE is_mock = 1 OR student_id IN (SELECT id FROM participants WHERE is_mock = 1);'
              : 'DELETE FROM attempts WHERE is_mock = 1;'
          );
        }
        if (mockQuizzes > 0) {
          this.db.exec(`
            DELETE FROM attempts WHERE quiz_id IN (SELECT id FROM quizzes WHERE is_mock = 1);
            DELETE FROM retake_authorizations WHERE quiz_id IN (SELECT id FROM quizzes WHERE is_mock = 1);
            DELETE FROM quizzes WHERE is_mock = 1;
          `);
        }
        if (tables.includes('participants')) this.db.exec('DELETE FROM participants WHERE is_mock = 1;');

        this.db.exec(`
          DROP INDEX IF EXISTS idx_participants_is_mock;
          DROP INDEX IF EXISTS idx_attempts_is_mock;
        `);
        for (const table of tables) {
          this.db.exec(`ALTER TABLE ${table} DROP COLUMN is_mock;`);
        }
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
    console.warn(
      `[db] Removed legacy mock data: ${mockParticipants} participant(s), ${mockAttempts} attempt(s), ${mockQuizzes} quiz channel(s).`
    );
  }

  async listQuestionBanks(): Promise<Array<{
    id: string;
    filename: string;
    setId: string;
    title: string | null;
    subject: string | null;
    description: string | null;
    allocatedRound: string | null;
    version: string | null;
    questionCount: number;
    difficultyStats: QuestionBankDifficultyStats;
    createdAt: string;
    updatedAt: string;
  }>> {
    const files = this.questionBanks.listAvailableBankFiles();
    const result: Array<{
      id: string;
      filename: string;
      setId: string;
      title: string | null;
      subject: string | null;
      description: string | null;
      allocatedRound: string | null;
      version: string | null;
      questionCount: number;
      difficultyStats: QuestionBankDifficultyStats;
      createdAt: string;
      updatedAt: string;
    }> = [];
    for (const filename of files) {
      const loaded = this.questionBanks.load(filename);
      const allocatedRound = this.getMeta(`bank_round_${loaded.filename}`);
      const easy = loaded.questions.filter((q) => q.difficulty === 'easy').length;
      const medium = loaded.questions.filter((q) => q.difficulty === 'medium').length;
      const hard = loaded.questions.filter((q) => q.difficulty === 'hard').length;
      const challenging = loaded.questions.filter((q) => (q.difficulty as string) === 'challenging').length;
      result.push({
        id: loaded.filename,
        filename: loaded.filename,
        setId: loaded.setId,
        title: loaded.title ?? null,
        subject: loaded.subject ?? null,
        description: loaded.description ?? null,
        allocatedRound,
        version: `v_${loaded.questions.length}_${loaded.mtimeMs}`,
        questionCount: loaded.questions.length,
        difficultyStats: { easy, medium, hard, challenging },
        createdAt: new Date(loaded.mtimeMs).toISOString(),
        updatedAt: new Date(loaded.mtimeMs).toISOString(),
      });
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async saveQuestionBank(payload: {
    filename: string;
    contentBase64: string;
    roundId?: string | null;
    roundLabel?: string | null;
    replace?: boolean;
  }): Promise<{ bank: any }> {
    const cleanB64 = payload.contentBase64.includes(',')
      ? payload.contentBase64.slice(payload.contentBase64.indexOf(',') + 1)
      : payload.contentBase64;
    const buffer = Buffer.from(cleanB64, 'base64');
    const rawText = buffer.toString('utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('Invalid JSON format.');
    }
    const questions = this.extractQuestionsFromJson(parsed);
    if (questions.length === 0) {
      throw new Error('No questions found in the uploaded file.');
    }
    const validated: any[] = [];
    const seenIds = new Set<string>();
    const difficultyStats: QuestionBankDifficultyStats = {
      easy: 0,
      medium: 0,
      hard: 0,
      challenging: 0,
    };
    const errors: string[] = [];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const rowNum = i + 1;
      const qId = String(q.id ?? '').trim();
      const difficulty = String(q.difficulty ?? '').trim().toLowerCase();
      const prompt = String(q.question ?? '').trim();
      const options = Array.isArray(q.options)
        ? q.options.map((o: any) => String(o).trim())
        : [];
      const answer = String(q.answer ?? '').trim();
      if (!qId) {
        errors.push(`Row ${rowNum}: Missing question ID.`);
        continue;
      }
      if (seenIds.has(qId)) {
        errors.push(`Row ${rowNum}: Duplicate question ID "${qId}".`);
        continue;
      }
      if (!['easy', 'medium', 'hard', 'challenging'].includes(difficulty)) {
        errors.push(`Row ${rowNum}: Invalid difficulty "${difficulty}".`);
        continue;
      }
      if (!prompt) {
        errors.push(`Row ${rowNum}: Missing question text.`);
        continue;
      }
      if (options.length !== 4) {
        errors.push(
          `Row ${rowNum}: Must have exactly 4 options (found ${options.length}).`
        );
        continue;
      }
      const uniqueOptions = new Set(options);
      if (uniqueOptions.size !== 4) {
        errors.push(`Row ${rowNum}: Options must be distinct.`);
        continue;
      }
      const correctIndex = options.indexOf(answer);
      if (correctIndex === -1) {
        errors.push(
          `Row ${rowNum}: Correct answer does not match any option.`
        );
        continue;
      }
      seenIds.add(qId);
      difficultyStats[difficulty as keyof typeof difficultyStats] =
        (difficultyStats[difficulty as keyof typeof difficultyStats] || 0) + 1;
      validated.push({
        id: qId,
        prompt,
        options,
        correctOptionIndex: correctIndex,
        difficulty,
        points:
          difficulty === 'easy'
            ? 1
            : difficulty === 'medium'
              ? 2
              : difficulty === 'hard'
                ? 3
                : 4,
        category: q.category ?? 'General',
        setId: q.set_id ?? payload.filename.replace(/\.json$/i, ''),
        sourceFile: payload.filename,
        explanation: q.explanation ?? undefined,
      });
    }
    if (errors.length > 0) {
      throw new Error(errors.join('; '));
    }

    const filename = sanitizeBankFilename(payload.filename);
    const now = new Date().toISOString();
    const version = `v_${crypto
      .createHash('sha256')
      .update(JSON.stringify(validated))
      .digest('hex')
      .slice(0, 12)}`;

    const existing = (await this.listQuestionBanks()).find(
      (b) => b.filename === filename
    );
    if (existing && !payload.replace) {
      throw new Error(
        `A question bank with filename "${payload.filename}" already exists. Use "Replace" to overwrite.`
      );
    }

    this.questionBanks.save(filename, {
      setId: validated[0]?.setId ?? filename.replace(/\.json$/i, ''),
      title: filename.replace(/\.json$/i, ''),
      subject: validated[0]?.category ?? 'General',
      description: `Imported from ${payload.filename}`,
      allocateCount: null,
      questions: validated.map((q) => ({
        id: q.id,
        prompt: q.prompt,
        options: q.options,
        correctOptionIndex: q.correctOptionIndex,
        difficulty: q.difficulty,
        points: q.points,
        category: q.category,
        explanation: q.explanation,
      })),
    });

    if (payload.roundLabel) {
      this.setMeta(`bank_round_${filename}`, payload.roundLabel);
    }

    const loaded = this.questionBanks.load(filename);

    return {
      bank: {
        id: loaded.filename,
        filename: loaded.filename,
        setId: loaded.setId,
        title: loaded.title,
        subject: loaded.subject,
        description: loaded.description,
        allocatedRound:
          payload.roundLabel ?? (existing?.allocatedRound ?? null),
        version,
        questionCount: validated.length,
        difficultyStats,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  async deleteQuestionBank(bankId: string): Promise<boolean> {
    const banks = await this.listQuestionBanks();
    const bank = banks.find((b) => b.id === bankId);
    if (!bank) return false;
    const deleted = this.questionBanks.delete(bank.filename);
    if (deleted) {
      this.deleteMeta(`bank_round_${bank.filename}`);
    }
    return deleted;
  }

  async assignBankToRound(payload: {
    bankId: string;
    roundId: string;
    roundLabel: string;
  }): Promise<any> {
    const banks = await this.listQuestionBanks();
    const bank = banks.find((b) => b.id === payload.bankId);
    if (!bank) throw new Error('Question bank not found.');
    this.setMeta(`bank_round_${bank.filename}`, payload.roundLabel);
    return { bank: { ...bank, allocatedRound: payload.roundLabel } };
  }

  private extractQuestionsFromJson(parsed: unknown): any[] {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of [
        'questions',
        'data',
        'items',
        'bank',
        'quiz',
        'questionBank',
        'results',
      ]) {
        if (Array.isArray(obj[key])) return obj[key];
      }
      if (obj.question || obj.prompt || obj.text) return [obj];
    }
    return [];
  }

  // Round 2 & Tie-Breaker stubs — implemented on Supabase driver (see GAP 10)
  async listQuizRoundIds(): Promise<Record<string, string | null>> {
    return {};
  }
  async getQuizRoundId(_quizId: string): Promise<string | null> {
    return null;
  }
  async findCompetitionRoundId(_preferred: 'round_1' | 'round_2'): Promise<{ id: string; name: string } | null> {
    return null;
  }
  async setRound2Qualification(_payload: {
    studentId: string; round1Rank: number; round1Score: number; qualifiedBy: string;
  }): Promise<void> {
    throw new Error('Not implemented on SQLite driver');
  }
  async removeRound2Qualification(_studentId: string): Promise<boolean> {
    throw new Error('Not implemented on SQLite driver');
  }
  async getRound2Qualification(): Promise<unknown[]> {
    throw new Error('Not implemented on SQLite driver');
  }
  async isRound2Qualified(_studentId: string): Promise<boolean> {
    return false;
  }
  async listRound2QualifiedStudentIds(): Promise<string[]> {
    return [];
  }
  async getRound2Leaderboard(_roundId: string): Promise<unknown[]> {
    throw new Error('Not implemented on SQLite driver');
  }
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
    return [];
  }
  async saveRound2Leaderboard(_payload: {
    roundId: string; studentId: string; attemptId: string; score: number;
    totalPoints: number; accuracy: number; rank: number;
    correctCount: number; incorrectCount: number; unansweredCount: number;
    elapsedSeconds: number;
  }): Promise<void> {
    throw new Error('Not implemented on SQLite driver');
  }
  async deleteRound2Leaderboard(_roundId: string): Promise<void> {
    throw new Error('Not implemented on SQLite driver');
  }
  async finalizeRound2Qualification(_payload: {
    roundId: string; qualifiedBy: string; results: Array<{ studentId: string; round1Rank: number; round1Score: number }>;
  }): Promise<{ lockMode: 'column' | 'memory' }> {
    throw new Error('Not implemented on SQLite driver');
  }
  async startTiebreakerSession(_payload: {
    roundId: string; tiedScore: number; studentIds: string[];
    totalQuestions?: number; timePerQuestionSeconds?: number;
  }): Promise<{ sessionId: string; status: string }> {
    throw new Error('Not implemented on SQLite driver');
  }
  async listTiebreakerReserveQuestions(): Promise<unknown[]> {
    throw new Error('Not implemented on SQLite driver');
  }
  async saveTiebreakerReserveQuestion(_payload: {
    prompt: string; correctAnswer: string; points?: number; negativePoints?: number; category?: string;
  }): Promise<unknown> {
    throw new Error('Not implemented on SQLite driver');
  }
  async getTiebreakerSession(_sessionId: string): Promise<unknown | null> {
    throw new Error('Not implemented on SQLite driver');
  }
  async listActiveTiebreakerSessions(_roundId?: string): Promise<unknown[]> {
    throw new Error('Not implemented on SQLite driver');
  }
  async getTiebreakerParticipants(_sessionId: string): Promise<unknown[]> {
    throw new Error('Not implemented on SQLite driver');
  }
  async submitTiebreakerAnswer(_payload: {
    sessionId: string; studentId: string; questionIndex: number;
    selectedText?: string; timeTakenSeconds?: number; isSuddenDeath?: boolean;
  }): Promise<{ id: string; questionId: string }> {
    throw new Error('Not implemented on SQLite driver');
  }
  async evaluateTiebreakerAnswer(_payload: {
    sessionId: string; participantId: string; questionIndex: number;
    isCorrect?: boolean; pointsAwarded?: number;
  }): Promise<{ score: number; correctCount: number; incorrectCount: number; isCorrect: boolean; pointsAwarded: number }> {
    throw new Error('Not implemented on SQLite driver');
  }
  async getTiebreakerAnswers(_sessionId: string): Promise<unknown[]> {
    throw new Error('Not implemented - see GAP 10');
  }
  async advanceTiebreakerQuestion(_sessionId: string): Promise<unknown> {
    throw new Error('Not implemented - see GAP 10');
  }
  async confirmTiebreakerChampion(_payload: {
    sessionId: string; championStudentId: string; resolvedBy: string;
    method: 'rapid_fire' | 'sudden_death';
  }): Promise<unknown> {
    throw new Error('Not implemented - see GAP 10');
  }
  async cancelTiebreakerSession(_sessionId: string, _resolvedBy: string): Promise<void> {
    throw new Error('Not implemented - see GAP 10');
  }
  async getTiebreakerResults(_roundId?: string): Promise<unknown[]> {
    throw new Error('Not implemented - see GAP 10');
  }
}
