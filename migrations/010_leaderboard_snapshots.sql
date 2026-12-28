-- Migration: leaderboard_snapshots
-- Cached leaderboard snapshots with fingerprint for cache invalidation.

CREATE TABLE IF NOT EXISTS leaderboard_snapshots (
  id TEXT PRIMARY KEY,
  quiz_batch_id TEXT NOT NULL REFERENCES quiz_batches(id) ON DELETE CASCADE,
  round_id TEXT REFERENCES competition_rounds(id) ON DELETE SET NULL,
  snapshot_data JSONB NOT NULL DEFAULT '{}',
  fingerprint TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_snapshots_quiz_batch ON leaderboard_snapshots(quiz_batch_id);
CREATE INDEX IF NOT EXISTS idx_leaderboard_snapshots_created_at ON leaderboard_snapshots(created_at DESC);