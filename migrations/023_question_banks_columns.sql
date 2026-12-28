-- Migration: Add missing question_count and difficulty_stats columns to question_banks
-- (referenced by listQuestionBanks and saveQuestionBank in server/supabaseDb.ts).
-- Backfills from questions (verified bank_id and difficulty_tier in 005_questions.sql).
-- Idempotent and safe to re-run.

ALTER TABLE question_banks
  ADD COLUMN IF NOT EXISTS question_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE question_banks
  ADD COLUMN IF NOT EXISTS difficulty_stats JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill question_count
UPDATE question_banks qb
SET question_count = COALESCE((
  SELECT COUNT(*) FROM questions q WHERE q.bank_id = qb.id
), 0);

-- Backfill difficulty_stats
UPDATE question_banks qb
SET difficulty_stats = COALESCE((
  SELECT jsonb_object_agg(tier, cnt) FROM (
    SELECT difficulty_tier AS tier, COUNT(*) AS cnt
    FROM questions
    WHERE bank_id = qb.id
    GROUP BY difficulty_tier
  ) t
), '{}'::jsonb);
