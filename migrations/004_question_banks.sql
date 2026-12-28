-- Migration: question_banks
-- Metadata for server-side question bank JSON files (answer keys remain in JSON files on disk).

CREATE TABLE IF NOT EXISTS question_banks (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  set_id TEXT NOT NULL,
  title TEXT,
  subject TEXT,
  description TEXT,
  allocate_count INTEGER,
  version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_question_banks_filename ON question_banks(filename);
CREATE INDEX IF NOT EXISTS idx_question_banks_set_id ON question_banks(set_id);