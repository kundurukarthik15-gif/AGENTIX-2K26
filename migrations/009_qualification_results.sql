-- Migration: qualification_results
-- Stores per-round qualification outcomes for the two-round competition.

CREATE TABLE IF NOT EXISTS qualification_results (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  quiz_batch_id TEXT NOT NULL REFERENCES quiz_batches(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  total_points REAL NOT NULL,
  accuracy INTEGER NOT NULL,
  rank INTEGER,
  qualified BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_qualification_results_round ON qualification_results(round_id);
CREATE INDEX IF NOT EXISTS idx_qualification_results_student ON qualification_results(student_id);
CREATE INDEX IF NOT EXISTS idx_qualification_results_qualified ON qualification_results(qualified);
CREATE UNIQUE INDEX IF NOT EXISTS idx_qualification_results_round_student
  ON qualification_results(round_id, student_id);