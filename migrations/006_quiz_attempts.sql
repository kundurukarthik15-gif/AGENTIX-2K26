-- Migration: quiz_attempts
-- Replaces the legacy SQLite `attempts` table.

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id TEXT PRIMARY KEY,
  quiz_batch_id TEXT NOT NULL REFERENCES quiz_batches(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'in_progress',
  started_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  elapsed_seconds INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0,
  total_points REAL NOT NULL DEFAULT 0,
  accuracy INTEGER NOT NULL DEFAULT 0,
  question_order JSONB NOT NULL DEFAULT '[]',
  question_sources JSONB NOT NULL DEFAULT '{}',
  bank_version TEXT,
  option_orders JSONB NOT NULL DEFAULT '{}',
  answers JSONB NOT NULL DEFAULT '{}',
  unsynchronized_responses JSONB NOT NULL DEFAULT '[]',
  has_unsynchronized BOOLEAN NOT NULL DEFAULT false,
  violations JSONB NOT NULL DEFAULT '[]',
  violation_count INTEGER NOT NULL DEFAULT 0,
  submission_reason TEXT,
  instructions_acknowledged_at TIMESTAMPTZ,
  active_session_hash TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  is_superseded BOOLEAN NOT NULL DEFAULT false,
  superseded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_student_quiz ON quiz_attempts(student_id, quiz_batch_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz_status ON quiz_attempts(quiz_batch_id, status);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_in_progress ON quiz_attempts(status) WHERE status = 'in_progress';
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_recent ON quiz_attempts(COALESCE(submitted_at, started_at) DESC);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_student ON quiz_attempts(student_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_quiz_attempts_unique_active_student_quiz
  ON quiz_attempts(student_id, quiz_batch_id)
  WHERE is_superseded = false;