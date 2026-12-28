-- Migration: Round 2 competition support
-- Adds allocated_round to question_banks, creates round2_qualification table
-- and RLS policies for Round 2 tables.

-- Add allocated_round column to question_banks if missing (idempotent)
ALTER TABLE question_banks
  ADD COLUMN IF NOT EXISTS allocated_round TEXT;

-- Round 2 qualification: tracks participants eligible for Round 2
-- (Top 50 from Round 1, finalized by admin)
CREATE TABLE IF NOT EXISTS round2_qualification (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  round1_rank INTEGER NOT NULL,
  round1_score REAL NOT NULL,
  qualified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  qualified_by TEXT NOT NULL DEFAULT 'admin'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_round2_qualification_student ON round2_qualification(student_id);
CREATE INDEX IF NOT EXISTS idx_round2_qualification_rank ON round2_qualification(round1_rank);

-- Round 2 leaderboard snapshot: final results published after Round 2 closes
CREATE TABLE IF NOT EXISTS round2_leaderboard (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  total_points REAL NOT NULL,
  accuracy INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  correct_count INTEGER NOT NULL DEFAULT 0,
  incorrect_count INTEGER NOT NULL DEFAULT 0,
  unanswered_count INTEGER NOT NULL DEFAULT 0,
  elapsed_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_round2_leaderboard_round ON round2_leaderboard(round_id);
CREATE INDEX IF NOT EXISTS idx_round2_leaderboard_student ON round2_leaderboard(student_id);
CREATE INDEX IF NOT EXISTS idx_round2_leaderboard_rank ON round2_leaderboard(rank);
CREATE UNIQUE INDEX IF NOT EXISTS idx_round2_leaderboard_round_student
  ON round2_leaderboard(round_id, student_id);

-- Enable RLS on new tables
ALTER TABLE round2_qualification ENABLE ROW LEVEL SECURITY;
ALTER TABLE round2_leaderboard ENABLE ROW LEVEL SECURITY;

-- Deny all direct access (service role bypasses RLS; frontend has no DB access)
CREATE POLICY IF NOT EXISTS deny_all_round2_qualification ON round2_qualification FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_round2_leaderboard ON round2_leaderboard FOR ALL USING (false);
