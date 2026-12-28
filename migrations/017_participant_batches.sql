-- Migration: participant_batches
-- Assigns participants to competition batches (Round 1: Batch 1 or Batch 2).

CREATE TABLE IF NOT EXISTS participant_batches (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL, -- 'batch_1' or 'batch_2'
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  assigned_by TEXT NOT NULL DEFAULT 'admin'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_participant_batches_participant ON participant_batches(participant_id);
CREATE INDEX IF NOT EXISTS idx_participant_batches_batch ON participant_batches(batch_id);

-- Migration: attempt_questions
-- Links each attempt to its assigned questions with position and source metadata.
-- Supports per-participant randomized question order and option order.

CREATE TABLE IF NOT EXISTS attempt_questions (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  source_file TEXT,
  option_order JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attempt_questions_attempt_id ON attempt_questions(attempt_id);
CREATE INDEX IF NOT EXISTS idx_attempt_questions_question_id ON attempt_questions(question_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempt_questions_attempt_position ON attempt_questions(attempt_id, position);