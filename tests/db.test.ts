import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'proctordesk-db-'));
}

/** Schema as shipped by earlier builds: identical tables plus the legacy is_mock columns. */
const LEGACY_DDL = `
  CREATE TABLE participants (
    id TEXT PRIMARY KEY, special_id TEXT NOT NULL, name TEXT NOT NULL,
    registration_number TEXT NOT NULL DEFAULT '', receipt_number TEXT NOT NULL DEFAULT '',
    branch TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', classroom TEXT NOT NULL DEFAULT '',
    section TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, is_mock INTEGER NOT NULL DEFAULT 0,
    pin_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_participants_special_id_upper ON participants(UPPER(special_id));
  CREATE INDEX idx_participants_is_mock ON participants(is_mock);
  CREATE TABLE quizzes (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, subject TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft', duration_minutes INTEGER NOT NULL DEFAULT 15,
    max_violations INTEGER NOT NULL DEFAULT 2, shuffle_questions INTEGER NOT NULL DEFAULT 0,
    shuffle_options INTEGER NOT NULL DEFAULT 0, show_results_after_submit INTEGER NOT NULL DEFAULT 0,
    show_leaderboard INTEGER NOT NULL DEFAULT 0, allow_retake INTEGER NOT NULL DEFAULT 0,
    question_bank_file TEXT NOT NULL, allocate_count INTEGER, config_json TEXT NOT NULL DEFAULT '{}',
    start_at_utc TEXT, global_deadline_utc TEXT, config_locked INTEGER NOT NULL DEFAULT 0, bank_version TEXT,
    is_mock INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE attempts (
    id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL, student_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'in_progress',
    started_at TEXT NOT NULL, expires_at TEXT NOT NULL, submitted_at TEXT, elapsed_seconds INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0, total_points REAL NOT NULL DEFAULT 0, accuracy INTEGER NOT NULL DEFAULT 0,
    question_order_json TEXT NOT NULL DEFAULT '[]', question_sources_json TEXT NOT NULL DEFAULT '{}', bank_version TEXT,
    option_orders_json TEXT NOT NULL DEFAULT '{}', answers_json TEXT NOT NULL DEFAULT '{}',
    unsynchronized_responses_json TEXT NOT NULL DEFAULT '[]', has_unsynchronized INTEGER NOT NULL DEFAULT 0,
    violations_json TEXT NOT NULL DEFAULT '[]', violation_count INTEGER NOT NULL DEFAULT 0, submission_reason TEXT,
    instructions_acknowledged_at TEXT, active_session_hash TEXT, attempt_number INTEGER NOT NULL DEFAULT 1,
    is_superseded INTEGER NOT NULL DEFAULT 0, superseded_at TEXT, is_mock INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES participants(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_attempts_is_mock ON attempts(is_mock);
`;

async function openApp(dir: string) {
  process.env.DB_PATH = path.join(dir, 'app.sqlite');
  process.env.QUESTION_BANKS_DIR = path.join(dir, 'banks');
  const { QuizDatabase } = await import('../server/db.ts');
  return new QuizDatabase();
}

describe('legacy mock-data purge migration', () => {
  it('deletes flagged rows, keeps real data, takes a backup first and drops the columns', async () => {
    const dir = tmp();
    const dbFile = path.join(dir, 'app.sqlite');
    const legacy = new DatabaseSync(dbFile);
    legacy.exec(LEGACY_DDL);
    const now = new Date().toISOString();
    const p = legacy.prepare(
      `INSERT INTO participants (id, special_id, name, is_mock, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
    );
    p.run('stu_real', 'REAL-1', 'Real Person', 0, now, now);
    p.run('stu_mock', 'MOCK-1', 'Sample Person', 1, now, now);
    const q = legacy.prepare(
      `INSERT INTO quizzes (id, title, subject, question_bank_file, is_mock, created_at, updated_at) VALUES (?, ?, 'General', 'x.json', ?, ?, ?)`
    );
    q.run('quiz_real', 'Real Quiz', 0, now, now);
    q.run('quiz_mock', 'Sample Quiz', 1, now, now);
    const a = legacy.prepare(
      `INSERT INTO attempts (id, quiz_id, student_id, started_at, expires_at, is_mock) VALUES (?, ?, ?, ?, ?, ?)`
    );
    a.run('att_real', 'quiz_real', 'stu_real', now, now, 0);
    a.run('att_mock_flag', 'quiz_real', 'stu_real', now, now, 1);
    a.run('att_of_mock_student', 'quiz_real', 'stu_mock', now, now, 0);
    a.run('att_of_mock_quiz', 'quiz_mock', 'stu_real', now, now, 0);
    legacy.close();

    const db = await openApp(dir);
    try {
      assert.deepEqual(db.listParticipants().map((x) => x.specialId), ['REAL-1']);
      assert.deepEqual(db.listQuizzes().map((x) => x.id), ['quiz_real']);
      assert.deepEqual(db.listAttempts().map((x) => x.id), ['att_real']);

      for (const table of ['participants', 'quizzes', 'attempts']) {
        const cols = db.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        assert.ok(!cols.some((c) => c.name === 'is_mock'), `${table}.is_mock should be dropped`);
      }
      const backups = fs.readdirSync(path.join(dir, 'backups'));
      assert.equal(backups.length, 1);
      assert.match(backups[0], /^pre-mock-purge-/);
      const snap = new DatabaseSync(path.join(dir, 'backups', backups[0]));
      const count = snap.prepare('SELECT COUNT(*) AS c FROM participants').get() as { c: number };
      assert.equal(Number(count.c), 2, 'backup must contain the pre-purge data');
      snap.close();
    } finally {
      db.close();
    }

    // Re-opening is a clean no-op (no second purge, no new backup).
    const again = await openApp(dir);
    assert.equal(again.listParticipants().length, 1);
    again.close();
    assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is a no-op on a fresh database (no mock columns are ever created)', async () => {
    const dir = tmp();
    const db = await openApp(dir);
    const cols = db.db.prepare('PRAGMA table_info(participants)').all() as Array<{ name: string }>;
    assert.ok(!cols.some((c) => c.name === 'is_mock'));
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('backups', () => {
  it('writes a restorable snapshot containing the database AND the question banks, and prunes old ones', async () => {
    const dir = tmp();
    const db = await openApp(dir);
    const now = new Date().toISOString();
    db.insertParticipant({
      id: 'stu_1', specialId: 'BK-1', name: 'Backup Person', registrationNumber: '', receiptNumber: 'R1',
      branch: '', year: '', classroom: '', section: '', batchId: 'batch_1', active: true, pinHash: null, createdAt: now, updatedAt: now,
    });
    fs.mkdirSync(path.join(dir, 'banks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'banks', 'set_a.json'), JSON.stringify({ setId: 'set_a', questions: [] }));

    const { createBackup, pruneBackups } = await import('../server/backup.ts');
    const dest = path.join(dir, 'out');
    const first = await createBackup(db, dest);
    await new Promise((r) => setTimeout(r, 15));
    const second = await createBackup(db, dest);
    await new Promise((r) => setTimeout(r, 15));
    await createBackup(db, dest);

    const snap = new DatabaseSync(path.join(first, 'agentix.sqlite'));
    const row = snap.prepare("SELECT name FROM participants WHERE special_id = 'BK-1'").get() as { name: string };
    assert.equal(row.name, 'Backup Person');
    snap.close();
    assert.ok(fs.existsSync(path.join(first, 'question-banks', 'set_a.json')), 'answer keys must be backed up too');

    assert.equal(pruneBackups(dest, 2), 1);
    assert.equal(fs.existsSync(first), false);
    assert.equal(fs.existsSync(second), true);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('trash retention', () => {
  it('purges only items older than the retention window', async () => {
    const dir = tmp();
    const db = await openApp(dir);
    const now = new Date().toISOString();
    for (const id of ['old', 'recent']) {
      db.insertParticipant({
        id: `stu_${id}`, specialId: `TRASH-${id.toUpperCase()}`, name: id, registrationNumber: '', receiptNumber: 'R',
        branch: '', year: '', classroom: '', section: '', batchId: 'batch_1', active: true, pinHash: null, createdAt: now, updatedAt: now,
      });
    }
    const oldItem = db.trashParticipant('stu_old', 'admin');
    const recentItem = db.trashParticipant('stu_recent', 'admin');
    assert.ok(oldItem && recentItem);
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    db.db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?').run(fortyDaysAgo, oldItem.id);

    assert.equal(db.purgeExpiredTrash(30), 1);
    assert.deepEqual(db.listTrash().map((t) => t.id), [recentItem.id]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
