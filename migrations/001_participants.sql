-- Migration: participants
-- Preserves existing participant IDs and relationships from SQLite.

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  special_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  registration_number TEXT NOT NULL DEFAULT '',
  receipt_number TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  classroom TEXT NOT NULL DEFAULT '',
  section TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  pin_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_participants_special_id_upper ON participants(UPPER(special_id));
CREATE INDEX IF NOT EXISTS idx_participants_branch ON participants(branch);
CREATE INDEX IF NOT EXISTS idx_participants_year ON participants(year);
CREATE INDEX IF NOT EXISTS idx_participants_classroom ON participants(classroom);
CREATE INDEX IF NOT EXISTS idx_participants_active ON participants(active);