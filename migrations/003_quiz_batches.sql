-- Migration: quiz_batches
-- Replaces the legacy SQLite `quizzes` table. A quiz batch is a single examination channel.

CREATE TABLE IF NOT EXISTS quiz_batches (
  id TEXT PRIMARY KEY,
  round_id TEXT REFERENCES competition_rounds(id) ON DELETE SET NULL,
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
  question_bank_file TEXT NOT NULL DEFAULT '',
  allocate_count INTEGER,
  config_json JSONB NOT NULL DEFAULT '{}',
  start_at_utc TIMESTAMPTZ,
  global_deadline_utc TIMESTAMPTZ,
  config_locked INTEGER NOT NULL DEFAULT 0,
  bank_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quiz_batches_round_id ON quiz_batches(round_id);
CREATE INDEX IF NOT EXISTS idx_quiz_batches_status ON quiz_batches(status);
CREATE INDEX IF NOT EXISTS idx_quiz_batches_created_at ON quiz_batches(created_at);