-- Migration: retake_authorizations
-- Admin-authorized reattempts for participants.

CREATE TABLE IF NOT EXISTS retake_authorizations (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  quiz_id TEXT NOT NULL REFERENCES quiz_batches(id) ON DELETE CASCADE,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  authorized_by TEXT NOT NULL DEFAULT 'admin',
  reason TEXT NOT NULL DEFAULT '',
  previous_attempt_id TEXT,
  used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_retake_auth_student_quiz ON retake_authorizations(student_id, quiz_id, used_at);