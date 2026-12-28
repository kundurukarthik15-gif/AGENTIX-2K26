-- Migration: Championship tie-breaker support
-- Tables for rapid-fire tie-breaker sessions, reserve question bank, answers and results.
-- All tables use RLS with deny-all default policies (service role bypasses; frontend has no DB access).

-- Reserve question bank for tie-breaker (separate from main competition banks).
-- These are open-text (no MCQ options) rapid-fire questions.
CREATE TABLE IF NOT EXISTS tiebreaker_reserve_questions (
  id TEXT PRIMARY KEY,
  prompt TEXT NOT NULL,
  correct_answer TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 2,
  negative_points INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL DEFAULT 'General',
  source_file TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tiebreaker_reserve_created ON tiebreaker_reserve_questions(created_at);

-- Tie-breaker session: one session per tied group.
-- status: 'pending' | 'active' | 'completed' | 'cancelled'
CREATE TABLE IF NOT EXISTS tiebreaker_sessions (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  round_name TEXT NOT NULL DEFAULT 'Round 2',
  tied_score REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  current_question_index INTEGER NOT NULL DEFAULT 0,
  total_questions INTEGER NOT NULL DEFAULT 5,
  time_per_question_seconds INTEGER NOT NULL DEFAULT 10,
  sudden_death_mode BOOLEAN NOT NULL DEFAULT false,
  sudden_death_question_index INTEGER NOT NULL DEFAULT 0,
  champion_student_id TEXT REFERENCES participants(id) ON DELETE SET NULL,
  champion_confirmed_at TIMESTAMPTZ,
  champion_confirmed_by TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tiebreaker_sessions_round ON tiebreaker_sessions(round_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_sessions_status ON tiebreaker_sessions(status);

-- Tie-breaker participant: each tied participant in a session.
-- score resets to zero at session start; sudden_death_round increments per extra question.
CREATE TABLE IF NOT EXISTS tiebreaker_participants (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tiebreaker_sessions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  score INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  incorrect_count INTEGER NOT NULL DEFAULT 0,
  pass_count INTEGER NOT NULL DEFAULT 0,
  sudden_death_round INTEGER NOT NULL DEFAULT 0,
  eliminated BOOLEAN NOT NULL DEFAULT false,
  eliminated_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tiebreaker_participants_session_student
  ON tiebreaker_participants(session_id, student_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_participants_session ON tiebreaker_participants(session_id);

-- Tie-breaker answers: one row per participant per question.
-- For open-text answers, selected_text stores the participant's typed answer.
-- is_correct and points_awarded are evaluated server-side.
CREATE TABLE IF NOT EXISTS tiebreaker_answers (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tiebreaker_sessions(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES tiebreaker_participants(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES tiebreaker_reserve_questions(id) ON DELETE CASCADE,
  question_index INTEGER NOT NULL,
  is_sudden_death BOOLEAN NOT NULL DEFAULT false,
  selected_text TEXT,
  is_correct BOOLEAN NOT NULL DEFAULT false,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  answered_at TIMESTAMPTZ,
  time_taken_seconds INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tiebreaker_answers_session ON tiebreaker_answers(session_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_answers_participant ON tiebreaker_answers(participant_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_answers_question ON tiebreaker_answers(question_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tiebreaker_answers_unique
  ON tiebreaker_answers(session_id, participant_id, question_index, is_sudden_death);

-- Tie-breaker results: final outcome per session.
-- Stores the champion and final scores for auditability.
CREATE TABLE IF NOT EXISTS tiebreaker_results (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tiebreaker_sessions(id) ON DELETE CASCADE,
  round_id TEXT NOT NULL REFERENCES competition_rounds(id) ON DELETE CASCADE,
  champion_student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  champion_score INTEGER NOT NULL,
  tied_score REAL NOT NULL,
  total_questions INTEGER NOT NULL,
  sudden_death_questions INTEGER NOT NULL DEFAULT 0,
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_by TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'rapid_fire', -- 'rapid_fire' | 'sudden_death'
  metadata JSONB NOT NULL DEFAULT '{}'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tiebreaker_results_session ON tiebreaker_results(session_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_results_round ON tiebreaker_results(round_id);
CREATE INDEX IF NOT EXISTS idx_tiebreaker_results_champion ON tiebreaker_results(champion_student_id);

-- Enable RLS on new tables
ALTER TABLE tiebreaker_reserve_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiebreaker_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiebreaker_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiebreaker_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tiebreaker_results ENABLE ROW LEVEL SECURITY;

-- Deny all direct access (service role bypasses RLS; frontend has no DB access)
CREATE POLICY IF NOT EXISTS deny_all_tiebreaker_reserve_questions ON tiebreaker_reserve_questions FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_tiebreaker_sessions ON tiebreaker_sessions FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_tiebreaker_participants ON tiebreaker_participants FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_tiebreaker_answers ON tiebreaker_answers FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_tiebreaker_results ON tiebreaker_results FOR ALL USING (false);