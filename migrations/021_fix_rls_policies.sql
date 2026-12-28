-- Migration: Fix invalid `CREATE POLICY IF NOT EXISTS` statements from 016, 018, and 019.
-- Postgres does not support IF NOT EXISTS on CREATE POLICY; DROP POLICY IF EXISTS + CREATE POLICY
-- makes every deny-all RLS policy idempotent and safe to re-run.
-- Service role bypasses RLS; direct anon/authenticated access is denied.

-- From 016_indexes_rls.sql
ALTER TABLE participants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_participants ON participants;
CREATE POLICY deny_all_participants ON participants FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE competition_rounds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_competition_rounds ON competition_rounds;
CREATE POLICY deny_all_competition_rounds ON competition_rounds FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE quiz_batches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_quiz_batches ON quiz_batches;
CREATE POLICY deny_all_quiz_batches ON quiz_batches FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE question_banks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_question_banks ON question_banks;
CREATE POLICY deny_all_question_banks ON question_banks FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE questions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_questions ON questions;
CREATE POLICY deny_all_questions ON questions FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE quiz_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_quiz_attempts ON quiz_attempts;
CREATE POLICY deny_all_quiz_attempts ON quiz_attempts FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE attempt_questions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_attempt_questions ON attempt_questions;
CREATE POLICY deny_all_attempt_questions ON attempt_questions FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE responses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_responses ON responses;
CREATE POLICY deny_all_responses ON responses FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE qualification_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_qualification_results ON qualification_results;
CREATE POLICY deny_all_qualification_results ON qualification_results FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE leaderboard_snapshots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_leaderboard_snapshots ON leaderboard_snapshots;
CREATE POLICY deny_all_leaderboard_snapshots ON leaderboard_snapshots FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_audit_logs ON audit_logs;
CREATE POLICY deny_all_audit_logs ON audit_logs FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_sessions ON sessions;
CREATE POLICY deny_all_sessions ON sessions FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE retake_authorizations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_retake_authorizations ON retake_authorizations;
CREATE POLICY deny_all_retake_authorizations ON retake_authorizations FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE trash ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_trash ON trash;
CREATE POLICY deny_all_trash ON trash FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE app_meta ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_app_meta ON app_meta;
CREATE POLICY deny_all_app_meta ON app_meta FOR ALL USING (false) WITH CHECK (false);

-- From 018_round2.sql
ALTER TABLE round2_qualification ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_round2_qualification ON round2_qualification;
CREATE POLICY deny_all_round2_qualification ON round2_qualification FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE round2_leaderboard ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_round2_leaderboard ON round2_leaderboard;
CREATE POLICY deny_all_round2_leaderboard ON round2_leaderboard FOR ALL USING (false) WITH CHECK (false);

-- From 019_tiebreaker.sql
ALTER TABLE tiebreaker_reserve_questions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_tiebreaker_reserve_questions ON tiebreaker_reserve_questions;
CREATE POLICY deny_all_tiebreaker_reserve_questions ON tiebreaker_reserve_questions FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE tiebreaker_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_tiebreaker_sessions ON tiebreaker_sessions;
CREATE POLICY deny_all_tiebreaker_sessions ON tiebreaker_sessions FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE tiebreaker_participants ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_tiebreaker_participants ON tiebreaker_participants;
CREATE POLICY deny_all_tiebreaker_participants ON tiebreaker_participants FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE tiebreaker_answers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_tiebreaker_answers ON tiebreaker_answers;
CREATE POLICY deny_all_tiebreaker_answers ON tiebreaker_answers FOR ALL USING (false) WITH CHECK (false);

ALTER TABLE tiebreaker_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_all_tiebreaker_results ON tiebreaker_results;
CREATE POLICY deny_all_tiebreaker_results ON tiebreaker_results FOR ALL USING (false) WITH CHECK (false);
