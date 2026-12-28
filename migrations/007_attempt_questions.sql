-- Migration: attempt_questions
-- Links each attempt to its assigned questions with position and source metadata.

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