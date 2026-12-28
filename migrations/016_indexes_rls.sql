-- Migration: indexes, constraints, and Row Level Security (RLS)
-- RLS is enabled on all tables and denies unauthorized direct access by default.
-- The backend service role bypasses RLS; frontend never has direct DB access.

-- Additional indexes for performance
CREATE INDEX IF NOT EXISTS idx_quiz_batches_bank_version ON quiz_batches(bank_version);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_bank_version ON quiz_attempts(bank_version);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_submitted ON quiz_attempts(submitted_at) WHERE submitted_at IS NOT NULL;

-- Enable RLS on all tables
ALTER TABLE participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE competition_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE quiz_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE quiz_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE attempt_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE qualification_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE leaderboard_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE retake_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE trash ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_meta ENABLE ROW LEVEL SECURITY;

-- Deny all direct access by default (service role bypasses RLS; frontend has no DB access)
CREATE POLICY IF NOT EXISTS deny_all_participants ON participants FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_competition_rounds ON competition_rounds FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_quiz_batches ON quiz_batches FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_question_banks ON question_banks FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_questions ON questions FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_quiz_attempts ON quiz_attempts FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_attempt_questions ON attempt_questions FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_responses ON responses FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_qualification_results ON qualification_results FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_leaderboard_snapshots ON leaderboard_snapshots FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_audit_logs ON audit_logs FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_sessions ON sessions FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_retake_authorizations ON retake_authorizations FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_trash ON trash FOR ALL USING (false);
CREATE POLICY IF NOT EXISTS deny_all_app_meta ON app_meta FOR ALL USING (false);