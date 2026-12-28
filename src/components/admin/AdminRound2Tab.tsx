import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Trophy,
  Users,
  XCircle,
  Zap,
} from 'lucide-react';
import { api, formatDateTime } from '../../lib/api';
import type {
  Round1QualificationResult,
  Round2LeaderboardEntry,
  Round2QualificationEntry,
  TiebreakerParticipant,
  TiebreakerResult,
  TiebreakerSession,
} from '../../types';

interface AdminRound2TabProps {
  onClose: () => void;
}

const TOP_N = 50;

export function AdminRound2Tab({ onClose }: AdminRound2TabProps) {
  const [round1Results, setRound1Results] = useState<Round1QualificationResult[]>([]);
  const [round2Qualified, setRound2Qualified] = useState<Round2QualificationEntry[]>([]);
  const [round2Leaderboard, setRound2Leaderboard] = useState<Round2LeaderboardEntry[]>([]);
  const [round1Summary, setRound1Summary] = useState<{
    roundId: string;
    roundName: string;
    missingRounds?: boolean;
    totalParticipants: number;
    totalQualified: number;
    qualificationThreshold: number;
  } | null>(null);
  const [round2Id, setRound2Id] = useState<string>('round_2');

  // Tie-breaker state
  const [sessions, setSessions] = useState<TiebreakerSession[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [sessionParticipants, setSessionParticipants] = useState<TiebreakerParticipant[]>([]);
  const [tieResults, setTieResults] = useState<TiebreakerResult[]>([]);
  const [newTiedScore, setNewTiedScore] = useState<string>('0');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [answerStudentId, setAnswerStudentId] = useState<string>('');
  const [answerText, setAnswerText] = useState<string>('');
  const [answerQuestionIndex, setAnswerQuestionIndex] = useState<string>('0');
  const [championStudentId, setChampionStudentId] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const fetchTiebreakerDetails = useCallback(async (sessionId: string) => {
    if (!sessionId) {
      setSessionParticipants([]);
      return;
    }
    try {
      const pRes = await api.getTiebreakerParticipants(sessionId);
      setSessionParticipants(pRes.participants);
      if (pRes.participants.length > 0) {
        setAnswerStudentId((prev) => prev || pRes.participants[0].studentId);
        setChampionStudentId((prev) => prev || pRes.participants[0].studentId);
      }
    } catch {
      setSessionParticipants([]);
    }
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [round1Res, round2Res, lbRes, tbRes, resRes] = await Promise.all([
        api.getRound1Qualification(),
        api.getRound2Qualification(),
        api.getRound2Leaderboard(),
        api.listTiebreakerSessions(),
        api.getTiebreakerResults(),
      ]);
      setRound1Results(round1Res.results);
      setRound2Qualified(round2Res);
      setRound2Leaderboard(lbRes.results ?? []);
      setRound2Id(lbRes.roundId || 'round_2');
      setRound1Summary({
        roundId: round1Res.roundId,
        roundName: round1Res.roundName,
        missingRounds: (round1Res as { missingRounds?: boolean }).missingRounds,
        totalParticipants: round1Res.totalParticipants,
        totalQualified: round1Res.totalQualified,
        qualificationThreshold: round1Res.qualificationThreshold,
      });
      setSessions(tbRes.sessions ?? []);
      setTieResults(resRes.results ?? []);
      const activeId = selectedSessionId || tbRes.sessions?.[0]?.id || '';
      if (activeId) {
        setSelectedSessionId(activeId);
        await fetchTiebreakerDetails(activeId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Round 2 data.');
    } finally {
      setLoading(false);
    }
  }, [fetchTiebreakerDetails, selectedSessionId]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const qualifiedStudentIds = new Set(round2Qualified.map((q) => q.studentId));
  const candidates = round1Results.slice(0, TOP_N);

  const handleAutoSelectTop50 = async () => {
    if (round1Summary?.missingRounds || !round1Summary?.roundId) {
      setError('Seed competition_rounds — see migration 024');
      return;
    }
    if (round1Results.length === 0) {
      setError('No Round 1 results available.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      // Additive merge: preserve all manually qualified finalists AND add top Round 1 candidates up to TOP_N.
      const merged = new Map<string, { studentId: string; round1Rank: number; round1Score: number }>();
      for (const q of round2Qualified) {
        merged.set(q.studentId, { studentId: q.studentId, round1Rank: q.round1Rank, round1Score: q.round1Score });
      }
      for (const r of round1Results) {
        if (merged.size >= TOP_N) break;
        if (!merged.has(r.studentId)) {
          merged.set(r.studentId, { studentId: r.studentId, round1Rank: r.rank, round1Score: r.score });
        }
      }
      for (const entry of merged.values()) {
        await api.setRound2Qualification({
          studentId: entry.studentId,
          round1Rank: entry.round1Rank,
          round1Score: entry.round1Score,
          qualifiedBy: 'admin',
        });
      }
      setSuccess(`Auto-selected top finalists (${merged.size} total qualified; existing selections preserved).`);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to select top 50 students.');
    } finally {
      setSaving(false);
    }
  };

  const handleQualifyStudent = async (studentId: string, rank: number, score: number) => {
    if (qualifiedStudentIds.has(studentId)) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await api.setRound2Qualification({
        studentId,
        round1Rank: rank,
        round1Score: score,
        qualifiedBy: 'admin',
      });
      setSuccess('Student qualified for Round 2.');
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to qualify student.');
    } finally {
      setSaving(false);
    }
  };

  const handleDemoteStudent = async (studentId: string) => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await api.removeRound2Qualification(studentId);
      setSuccess('Student removed from Round 2 qualification.');
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to demote student.');
    } finally {
      setSaving(false);
    }
  };

  const handleFinalize = async () => {
    if (round1Summary?.missingRounds || !round1Summary?.roundId) {
      setError('Seed competition_rounds — see migration 024');
      return;
    }
    if (round2Qualified.length === 0) return;
    if (!window.confirm(`Finalize Round 2 qualification with ${round2Qualified.length} students?`)) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await api.finalizeRound2Qualification({
        roundId: round1Summary.roundId,
        qualifiedBy: 'admin',
        results: round2Qualified.map((q) => ({
          studentId: q.studentId,
          round1Rank: q.round1Rank,
          round1Score: q.round1Score,
        })),
      });
      setSuccess(`Round 2 qualification finalized (${res.lockMode === 'column' ? 'DB lock' : 'in-memory daily lock'}).`);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to finalize.');
    } finally {
      setSaving(false);
    }
  };

  const toggleTieStudent = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId]
    );
  };

  const handleCreateTiebreaker = async () => {
    if (selectedStudentIds.length < 2) {
      setError('Select at least 2 participants for a tie-breaker session.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const created = await api.startTiebreakerSession({
        roundId: round2Id,
        tiedScore: Number(newTiedScore) || 0,
        studentIds: selectedStudentIds,
      });
      setSelectedSessionId(created.sessionId);
      setSelectedStudentIds([]);
      setSuccess(`Tie-breaker session ${created.sessionId} started.`);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create tie-breaker session.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitTieAnswer = async () => {
    if (!selectedSessionId || !answerStudentId) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const idx = Math.max(0, Number(answerQuestionIndex) || 0);
      await api.submitTiebreakerAnswer({
        sessionId: selectedSessionId,
        studentId: answerStudentId,
        questionIndex: idx,
        selectedText: answerText,
      });
      const participant = sessionParticipants.find((p) => p.studentId === answerStudentId);
      if (participant) {
        await api.evaluateTiebreakerAnswer({
          sessionId: selectedSessionId,
          participantId: participant.id,
          questionIndex: idx,
        });
      }
      setAnswerText('');
      setSuccess('Tie-breaker answer submitted and graded server-side.');
      await fetchTiebreakerDetails(selectedSessionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit tie-breaker answer.');
    } finally {
      setSaving(false);
    }
  };

  const handleAdvanceTie = async () => {
    if (!selectedSessionId) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.advanceTiebreakerQuestion(selectedSessionId);
      setAnswerQuestionIndex(String(res.nextQuestionIndex));
      setSuccess(`Advanced to question #${res.nextQuestionIndex + 1}.`);
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to advance question.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmChampion = async () => {
    if (!selectedSessionId || !championStudentId) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.confirmTiebreakerChampion({
        sessionId: selectedSessionId,
        championStudentId,
        resolvedBy: 'admin',
        method: 'rapid_fire',
      });
      setSuccess(`Champion confirmed: ${res.champion.name || res.champion.studentId} (score ${res.champion.score}).`);
      setSelectedSessionId('');
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm champion.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancelTie = async () => {
    if (!selectedSessionId) return;
    setSaving(true);
    setError(null);
    try {
      await api.cancelTiebreakerSession(selectedSessionId, 'admin');
      setSuccess('Tie-breaker session cancelled.');
      setSelectedSessionId('');
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel tie-breaker session.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <Loader2 className="h-6 w-6 animate-spin text-cyan mb-2" />
        <p className="text-sm text-ink-secondary">Loading Round 2 data...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-cyan">
            AGENTIX 2K26 · ROUND 2 QUALIFICATION
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold text-ink">
            Round 2 — Top {TOP_N} Selection
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Manage Round 2 finalists, view the Round 2 leaderboard, and run championship tie-breakers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={saving}
            className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${saving ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border-strong bg-surface-elevated px-3.5 py-2 text-xs font-semibold text-ink hover:border-red-400/60 hover:text-critical transition-colors whitespace-nowrap shrink-0"
          >
            Back to Overview
          </button>
        </div>
      </div>

      {round1Summary?.missingRounds && (
        <div className="rounded-lg border border-amber-400/40 bg-warning-soft px-4 py-3 text-sm text-warning">
          Seed <code>competition_rounds</code> — see migration 024. Manual qualification remains available below.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}

      {success && (
        <div className="rounded-lg border border-nominal/40 bg-nominal/10 px-4 py-3 text-sm text-nominal flex items-center gap-2">
          <Check className="h-4 w-4" /> <span>{success}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl card-dark p-5">
          <p className="text-xs font-medium text-ink-muted">Round 1 Participants</p>
          <p className="mt-2 font-mono text-2xl font-bold text-ink tabular-nums">
            {round1Summary?.totalParticipants ?? 0}
          </p>
        </div>
        <div className="rounded-xl card-dark p-5">
          <p className="text-xs font-medium text-ink-muted">Round 2 Qualified</p>
          <p className="mt-2 font-mono text-2xl font-bold text-cyan tabular-nums">
            {round2Qualified.length}
          </p>
        </div>
        <div className="rounded-xl card-dark p-5">
          <p className="text-xs font-medium text-ink-muted">Remaining Slots</p>
          <p className="mt-2 font-mono text-2xl font-bold text-purple tabular-nums">
            {Math.max(0, TOP_N - round2Qualified.length)}
          </p>
        </div>
        <div className="rounded-xl card-dark p-5">
          <p className="text-xs font-medium text-ink-muted">Qualification Threshold</p>
          <p className="mt-2 font-mono text-2xl font-bold text-ink tabular-nums">
            {round1Summary?.qualificationThreshold ?? 0}
          </p>
        </div>
      </div>

      {/* Round 1 Candidates */}
      <section className="rounded-2xl card-dark overflow-hidden">
        <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-purple" />
            <h2 className="font-display text-sm font-bold text-ink">
              Round 1 Leaderboard — Top {TOP_N} Candidates
            </h2>
          </div>
          <p className="text-xs text-ink-muted">{round1Results.length} students</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border-hairline">
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Rank</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Student</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">ID</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Score</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Accuracy</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider text-right">Status</th>
                <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {candidates.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-sm text-ink-muted">
                    {round1Summary?.missingRounds
                      ? 'Seed competition_rounds — see migration 024'
                      : 'No candidates available for Round 2 selection.'}
                  </td>
                </tr>
              ) : (
                candidates.map((student, idx) => {
                  const isQualified = qualifiedStudentIds.has(student.studentId);
                  const rank = student.rank ?? idx + 1;
                  return (
                    <tr
                      key={student.studentId}
                      className={`border-b border-border-hairline ${isQualified ? 'bg-amber-500/10' : ''}`}
                    >
                      <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">#{rank}</td>
                      <td className="px-5 py-3.5 text-sm font-medium text-ink">{student.studentName}</td>
                      <td className="px-5 py-3.5 text-sm font-mono text-ink-muted">{student.studentSpecialId}</td>
                      <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">{student.score}</td>
                      <td className="px-5 py-3.5 text-sm font-mono text-ink-muted tabular-nums">{student.accuracy}%</td>
                      <td className="px-5 py-3.5 text-sm text-right">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${
                            isQualified
                              ? 'bg-nominal/10 text-nominal border border-nominal/30'
                              : 'bg-surface-elevated text-ink-muted border border-border-hairline'
                          }`}
                        >
                          {isQualified ? 'Qualified' : 'Pending'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-sm text-right">
                        {isQualified ? (
                          <span className="inline-flex items-center text-xs text-nominal font-medium">
                            <Check className="mr-1 h-3.5 w-3.5" /> Qualified
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleQualifyStudent(student.studentId, rank, student.score)}
                            disabled={saving}
                            className="inline-flex items-center gap-1 rounded-lg border border-cyan/40 bg-blue-600/10 px-2.5 py-1 text-xs font-semibold text-cyan hover:bg-blue-600/20 transition-colors disabled:opacity-50"
                          >
                            <ArrowRight className="h-3.5 w-3.5" /> Qualify
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {candidates.length > 0 && (
          <div className="border-t border-border-hairline bg-surface-elevated/50 p-4">
            <button
              type="button"
              onClick={() => void handleAutoSelectTop50()}
              disabled={saving}
              className="w-full flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold bg-cyan/20 border border-cyan/40 text-cyan hover:bg-cyan/30 transition-colors disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-4 w-4" />}
              <span>Auto-Select Top {TOP_N} (preserves existing finalists)</span>
            </button>
          </div>
        )}
      </section>

      {/* Round 2 Qualified Finalists */}
      <section className="rounded-2xl card-dark overflow-hidden">
        <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-cyan" />
            <h2 className="font-display text-sm font-bold text-ink">
              Round 2 Qualified Finalists ({round2Qualified.length})
            </h2>
          </div>
        </div>

        {round2Qualified.length === 0 ? (
          <div className="p-8 text-center text-sm text-ink-muted">No students qualified for Round 2 yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border-hairline">
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">#</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Student</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">ID</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">R1 Rank</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">R1 Score</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider text-right">Qualified At</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {round2Qualified.map((q, idx) => (
                  <tr key={q.studentId} className="border-b border-border-hairline">
                    <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">#{idx + 1}</td>
                    <td className="px-5 py-3.5 text-sm font-medium text-ink">{q.student?.name ?? 'Unknown'}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink-muted">{q.student?.specialId ?? ''}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">#{q.round1Rank}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">{q.round1Score}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink-muted tabular-nums text-right">
                      {formatDateTime(q.qualifiedAt)}
                    </td>
                    <td className="px-5 py-3.5 text-sm text-right">
                      <button
                        type="button"
                        onClick={() => void handleDemoteStudent(q.studentId)}
                        disabled={saving}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-400/40 bg-critical-soft px-2.5 py-1 text-xs font-semibold text-critical hover:opacity-90 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" /> Demote
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {round2Qualified.length > 0 && (
          <div className="border-t border-border-hairline bg-surface-elevated/50 p-4">
            <button
              type="button"
              onClick={() => void handleFinalize()}
              disabled={saving}
              className="w-full flex items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber hover:bg-amber-500/20 transition-colors disabled:opacity-50"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>Finalize Round 2 Qualification</span>
            </button>
          </div>
        )}
      </section>

      {/* Round 2 Leaderboard */}
      <section className="rounded-2xl card-dark overflow-hidden">
        <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-cyan" />
            <h2 className="font-display text-sm font-bold text-ink">
              Round 2 Leaderboard ({round2Leaderboard.length})
            </h2>
          </div>
        </div>
        {round2Leaderboard.length === 0 ? (
          <div className="p-8 text-center text-sm text-ink-muted">No Round 2 leaderboard entries yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border-hairline">
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Rank</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Student</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">ID</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Score</th>
                  <th className="px-5 py-3 text-xs font-semibold text-ink-muted uppercase tracking-wider">Accuracy</th>
                </tr>
              </thead>
              <tbody>
                {round2Leaderboard.map((entry) => (
                  <tr key={entry.id} className="border-b border-border-hairline">
                    <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">#{entry.rank}</td>
                    <td className="px-5 py-3.5 text-sm font-medium text-ink">{entry.student?.name ?? 'Unknown'}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink-muted">{entry.student?.specialId ?? ''}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink tabular-nums">{entry.score}</td>
                    <td className="px-5 py-3.5 text-sm font-mono text-ink-muted tabular-nums">{entry.accuracy}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Championship Tie-Breaker Panel */}
      <section className="rounded-2xl card-dark p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-purple" />
          <h2 className="font-display text-sm font-bold text-ink">Championship Tie-Breaker</h2>
        </div>

        {/* Create Session Form */}
        <div className="space-y-3 rounded-xl border border-border-hairline p-4 bg-surface-elevated/40">
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Create Session</p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-ink-secondary flex items-center gap-2">
              Tied Score
              <input
                type="number"
                value={newTiedScore}
                onChange={(e) => setNewTiedScore(e.target.value)}
                className="w-24 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleCreateTiebreaker()}
              disabled={saving || selectedStudentIds.length < 2}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan/40 bg-cyan/15 px-3 py-1.5 text-xs font-semibold text-cyan hover:bg-cyan/25 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" /> Start Session ({selectedStudentIds.length} selected)
            </button>
          </div>
          {round2Qualified.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {round2Qualified.map((q) => (
                <label
                  key={q.studentId}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border-hairline px-2.5 py-1 text-xs text-ink cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedStudentIds.includes(q.studentId)}
                    onChange={() => toggleTieStudent(q.studentId)}
                  />
                  <span>{q.student?.name ?? q.studentId}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Active Session Controls */}
        {sessions.length > 0 && (
          <div className="space-y-3 rounded-xl border border-border-hairline p-4 bg-surface-elevated/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Active Session</p>
              <select
                value={selectedSessionId}
                onChange={(e) => {
                  setSelectedSessionId(e.target.value);
                  void fetchTiebreakerDetails(e.target.value);
                }}
                className="rounded-lg border border-border-strong bg-surface px-2.5 py-1 text-xs text-ink"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} · Q{(s.currentQuestionIndex ?? 0) + 1} · {s.status}
                  </option>
                ))}
              </select>
            </div>

            {sessionParticipants.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-ink-secondary">Submit & Grade Answer</p>
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={answerStudentId}
                      onChange={(e) => setAnswerStudentId(e.target.value)}
                      className="rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink"
                    >
                      {sessionParticipants.map((p) => (
                        <option key={p.id} value={p.studentId}>
                          {p.student?.name || p.studentId} ({p.score} pts)
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      value={answerQuestionIndex}
                      onChange={(e) => setAnswerQuestionIndex(e.target.value)}
                      className="w-16 rounded-lg border border-border-strong bg-surface px-2 py-1.5 text-xs text-ink"
                      title="Question index"
                    />
                    <input
                      type="text"
                      placeholder="Answer text"
                      value={answerText}
                      onChange={(e) => setAnswerText(e.target.value)}
                      className="flex-1 min-w-[140px] rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSubmitTieAnswer()}
                      disabled={saving}
                      className="rounded-lg border border-cyan/40 bg-cyan/15 px-3 py-1.5 text-xs font-semibold text-cyan disabled:opacity-50"
                    >
                      Submit
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-ink-secondary">Session Actions</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleAdvanceTie()}
                      disabled={saving}
                      className="rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-ink disabled:opacity-50"
                    >
                      Advance Q
                    </button>
                    <select
                      value={championStudentId}
                      onChange={(e) => setChampionStudentId(e.target.value)}
                      className="rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-ink"
                    >
                      {sessionParticipants.map((p) => (
                        <option key={p.id} value={p.studentId}>
                          {p.student?.name || p.studentId}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleConfirmChampion()}
                      disabled={saving}
                      className="rounded-lg border border-nominal/40 bg-nominal/15 px-3 py-1.5 text-xs font-semibold text-nominal disabled:opacity-50"
                    >
                      Confirm Champion
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCancelTie()}
                      disabled={saving}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-400/40 bg-critical-soft px-3 py-1.5 text-xs font-semibold text-critical disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Cancel
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Completed Tie-Breaker Results */}
        {tieResults.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Completed Results</p>
            <div className="space-y-1.5">
              {tieResults.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-hairline px-3 py-2 text-xs text-ink"
                >
                  <span>
                    Champion: <strong>{typeof r.metadata?.championName === 'string' && r.metadata.championName ? r.metadata.championName : r.championStudentId}</strong> ({r.championScore} pts · {r.method})
                  </span>
                  <span className="text-ink-muted font-mono">{formatDateTime(r.resolvedAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
