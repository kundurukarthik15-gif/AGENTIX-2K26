-- Migration: questions
-- Individual questions extracted from question bank JSON files.
-- correct answers are kept server-side only (never exposed to frontend).

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  bank_id TEXT REFERENCES question_banks(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '[]',
  correct_option_index INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 10,
  difficulty TEXT NOT NULL DEFAULT 'medium',
  difficulty_tier TEXT NOT NULL DEFAULT 'intermediate',
  category TEXT NOT NULL DEFAULT 'General',
  set_id TEXT,
  source_file TEXT,
  explanation TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_questions_bank_id ON questions(bank_id);
CREATE INDEX IF NOT EXISTS idx_questions_set_id ON questions(set_id);
CREATE INDEX IF NOT EXISTS idx_questions_difficulty_tier ON questions(difficulty_tier);
CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category);