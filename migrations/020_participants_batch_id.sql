-- Migration: add batch_id column to participants table
-- Assigns each participant to a competition batch (batch_1 or batch_2)
-- Used for batch-scoped quiz eligibility: only batch members can attend a batch-specific quiz.

ALTER TABLE participants
ADD COLUMN IF NOT EXISTS batch_id TEXT NOT NULL DEFAULT 'batch_1';

CREATE INDEX IF NOT EXISTS idx_participants_batch_id ON participants(batch_id);

-- Backfill any existing rows that might be null (shouldn't happen with NOT NULL DEFAULT, but safety first)
UPDATE participants SET batch_id = 'batch_1' WHERE batch_id IS NULL;

COMMENT ON COLUMN participants.batch_id IS 'Competition batch assignment: batch_1 or batch_2. Used for batch-scoped quiz eligibility.';