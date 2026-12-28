-- Migration: Enable Row Level Security on participant_batches (missing in 017_participant_batches.sql).
-- Idempotent and safe to re-run. Service role bypasses RLS; direct access is denied.

ALTER TABLE participant_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deny_all_participant_batches ON participant_batches;
CREATE POLICY deny_all_participant_batches ON participant_batches
  FOR ALL USING (false) WITH CHECK (false);
