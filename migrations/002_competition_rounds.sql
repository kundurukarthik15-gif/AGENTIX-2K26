-- Migration: competition_rounds
-- Supports two-round quiz competition structure. Round 1 and Round 2 metadata.

CREATE TABLE IF NOT EXISTS competition_rounds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  start_at_utc TIMESTAMPTZ,
  end_at_utc TIMESTAMPTZ,
  is_active BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_competition_rounds_active ON competition_rounds(is_active);
CREATE INDEX IF NOT EXISTS idx_competition_rounds_start_end ON competition_rounds(start_at_utc, end_at_utc);