import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  Trophy,
} from 'lucide-react';
import {
  api,
  downloadCsv,
  fetchCombinedLeaderboard,
  formatDurationCompact,
  type CombinedLeaderboardRow,
} from '../../lib/api';
import { enterFullscreen, exitFullscreen, isNativeFullscreen } from '../../lib/fullscreen';
import type {
  AdminLeaderboardResponse,
  AdminQuiz,
  LeaderboardEntry,
  Round2LeaderboardEntry,
} from '../../types';
import { BrandLogo } from '../BrandLogo';

const PODIUM_LABEL: Record<NonNullable<LeaderboardEntry['title']>, string> = {
  winner: 'Winner',
  first_runner_up: '1st Runner-up',
  second_runner_up: '2nd Runner-up',
};

const DECIDED_BY_LABEL: Record<NonNullable<LeaderboardEntry['decidedBy']>, string> = {
  score: 'higher score above',
  time: 'same score, slower time',
  violations: 'same score and time, more violations',
  submission_order: 'identical result, submitted later',
};

const TIER_SHORT: Array<{ key: 'basic' | 'intermediate' | 'hard' | 'very_hard'; short: string; long: string }> = [
  { key: 'basic', short: 'B', long: 'Basic' },
  { key: 'intermediate', short: 'I', long: 'Intermediate' },
  { key: 'hard', short: 'H', long: 'Hard' },
  { key: 'very_hard', short: 'V', long: 'Very Hard' },
];

type LeaderboardView = 'round1' | 'round2' | 'combined';

function TierSummary({ entry }: { entry: LeaderboardEntry }) {
  if (!entry.tiers) return null;
  return (
    <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
      {TIER_SHORT.filter((t) => entry.tiers![t.key].total > 0).map((t, i) => (
        <span key={t.key} title={`${t.long}: ${entry.tiers![t.key].correct} of ${entry.tiers![t.key].total} correct`}>
          {i > 0 ? ' · ' : ''}
          {t.short} {entry.tiers![t.key].correct}/{entry.tiers![t.key].total}
        </span>
      ))}
    </span>
  );
}

interface AdminLeaderboardTabProps {
  quizzes: AdminQuiz[];
  selectedQuizId: string;
  onSelectQuizId: (quizId: string) => void;
}

export function AdminLeaderboardTab({
  quizzes,
  selectedQuizId,
  onSelectQuizId,
}: AdminLeaderboardTabProps) {
  const [view, setView] = useState<LeaderboardView>('combined');
  const [data, setData] = useState<AdminLeaderboardResponse | null>(null);
  const [round2Rows, setRound2Rows] = useState<Round2LeaderboardEntry[]>([]);
  const [combinedRows, setCombinedRows] = useState<CombinedLeaderboardRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(() => isNativeFullscreen());
  const [presentMode, setPresentMode] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const activeId = selectedQuizId || quizzes[0]?.id || '';

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      if (view === 'combined') {
        const rows = await fetchCombinedLeaderboard();
        setCombinedRows(rows);
        setError(null);
      } else if (view === 'round2') {
        const res = await api.getRound2Leaderboard();
        setRound2Rows(res.results ?? []);
        setError(null);
      } else if (activeId) {
        const res = await api.getAdminLeaderboard(activeId, showAll ? 5000 : 100);
        setData(res);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [view, activeId, showAll]);

  const handleExportCombinedCsv = () => {
    downloadCsv(
      'combined-leaderboard.csv',
      ['Rank', 'Tied', 'Participant Name', 'Participant Code', 'Round 1 Score', 'Round 2 Score', 'Combined Score', 'Total Time (ms)', 'Total Violations'],
      combinedRows.map((row) => [
        row.rank,
        row.tiedWith.length > 0 ? 'Tied' : '',
        row.participantName,
        row.participantCode,
        row.round1 ? row.round1.score : '',
        row.round2 ? row.round2.score : '',
        row.combinedScore,
        row.totalTimeMs,
        row.totalViolations,
      ])
    );
  };

  const handleExportResults = async () => {
    if (view === 'combined') {
      handleExportCombinedCsv();
      return;
    }
    if (view === 'round2') {
      downloadCsv(
        'round2-leaderboard.csv',
        ['Rank', 'Participant ID', 'Name', 'Score', 'Total Points', 'Accuracy', 'Time (s)'],
        round2Rows.map((e) => [
          e.rank,
          e.student?.specialId ?? '',
          e.student?.name ?? '',
          e.score,
          e.totalPoints,
          e.accuracy,
          e.elapsedSeconds,
        ])
      );
      return;
    }
    if (!activeId) return;
    try {
      const full = await api.getAdminLeaderboard(activeId, 5000);
      downloadCsv(
        `${full.quiz.title.replace(/[^A-Za-z0-9]+/g, '-')}-results.csv`,
        [
          'Rank',
          'Title',
          'Participant ID',
          'Name',
          'Section',
          'Score',
          'Out of',
          'Time (s)',
          'Violations',
          'Basic correct',
          'Intermediate correct',
          'Hard correct',
          'Very hard correct',
          'Ranked below previous because of',
        ],
        full.leaderboard.map((e) => [
          e.rank,
          e.title ? PODIUM_LABEL[e.title] : '',
          e.specialId,
          e.name,
          e.section,
          e.score,
          e.totalPoints,
          e.elapsedSeconds,
          e.violationCount,
          e.tiers ? `${e.tiers.basic.correct}/${e.tiers.basic.total}` : '',
          e.tiers ? `${e.tiers.intermediate.correct}/${e.tiers.intermediate.total}` : '',
          e.tiers ? `${e.tiers.hard.correct}/${e.tiers.hard.total}` : '',
          e.tiers ? `${e.tiers.very_hard.correct}/${e.tiers.very_hard.total}` : '',
          e.decidedBy ? DECIDED_BY_LABEL[e.decidedBy] : '',
        ])
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export results.');
    }
  };

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void loadBoard();
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoRefresh, loadBoard]);

  useEffect(() => {
    const sync = () => {
      setIsFullscreen(isNativeFullscreen());
    };
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const handleToggleFullscreenPresenter = async () => {
    if (presentMode || isNativeFullscreen()) {
      setPresentMode(false);
      await exitFullscreen();
    } else {
      setPresentMode(true);
      await enterFullscreen();
    }
  };

  const hasRound2Data = combinedRows.some((r) => r.round2 !== null);

  const wrapperClass = presentMode
    ? 'fixed inset-0 z-[80] overflow-y-auto bg-arena-canvas p-8 sm:p-12 space-y-6'
    : 'space-y-6';

  return (
    <div className={wrapperClass}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          {presentMode && <BrandLogo />}
          <div>
            <h2 className={`font-display font-extrabold text-ink ${presentMode ? 'text-4xl' : 'text-2xl'}`}>
              {view === 'combined'
                ? 'Combined Championship Leaderboard'
                : view === 'round2'
                  ? 'Round 2 Leaderboard'
                  : presentMode && data
                    ? data.quiz.title
                    : 'Live Championship Leaderboard'}
            </h2>
            <p className="mt-1 text-sm text-ink-secondary">
              {view === 'combined'
                ? `${combinedRows.length} ranked across Round 1 + Round 2`
                : view === 'round2'
                  ? `${round2Rows.length} finalists ranked`
                  : data
                    ? `${data.totalRanked} completed · ${data.inProgressTotal} currently in exam`
                    : 'Select a round to display live standings.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* View toggle: [ Round 1 ] [ Round 2 ] [ Combined ] */}
          <div className="inline-flex rounded-lg border border-border-strong bg-surface-elevated p-0.5" role="tablist" aria-label="Leaderboard view">
            {([
              { id: 'round1', label: 'Round 1' },
              { id: 'round2', label: 'Round 2' },
              { id: 'combined', label: 'Combined' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={view === tab.id}
                onClick={() => setView(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  view === tab.id
                    ? 'bg-cyan/20 text-cyan'
                    : 'text-ink-secondary hover:text-ink'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {!presentMode && view === 'round1' && quizzes.length > 0 && (
            <select
              value={activeId}
              onChange={(e) => onSelectQuizId(e.target.value)}
              aria-label="Select quiz leaderboard"
              className="rounded-lg border border-border-strong bg-surface-elevated px-3 py-2 text-xs font-medium text-ink focus:border-cyan"
            >
              {quizzes.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.title}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className="rounded-lg border border-border-strong bg-surface-elevated px-3 py-2 text-xs font-semibold text-ink-secondary hover:text-cyan hover:border-cyan/60 transition-colors whitespace-nowrap shrink-0"
          >
            Auto-refresh: {autoRefresh ? '5s' : 'Off'}
          </button>

          <button
            type="button"
            onClick={() => void loadBoard()}
            className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {!presentMode && (
            <button
              type="button"
              onClick={() => void handleExportResults()}
              data-testid="export-results"
              className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleToggleFullscreenPresenter()}
            className="btn-electric flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
          >
            {presentMode || isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Exit Fullscreen</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Fullscreen Display</span>
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}

      {/* COMBINED VIEW */}
      {view === 'combined' && (
        <>
          {!hasRound2Data && (
            <div className="rounded-lg border border-amber-400/40 bg-warning-soft px-4 py-3 text-sm text-warning">
              Round 2 data will appear once SQL 024 (seed competition_rounds) is applied and Round 2 attempts are recorded.
            </div>
          )}

          <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
            {combinedRows.length === 0 ? (
              <div className="p-12 text-center">
                <Trophy className="mx-auto h-8 w-8 text-cyan" />
                <p className="mt-3 text-sm font-semibold text-ink">Waiting for published submissions</p>
                <p className="mt-1 text-xs text-ink-muted">
                  Participants appear here once a published Round 1 or Round 2 attempt is submitted.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                      <th className="py-3.5 pl-6 pr-3">Rank</th>
                      <th className="py-3.5 px-3">Participant</th>
                      <th className="py-3.5 px-3 text-right">Round 1</th>
                      <th className="py-3.5 px-3 text-right">Round 2</th>
                      <th className="py-3.5 pl-3 pr-6 text-right">Combined</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-hairline">
                    {combinedRows.map((row) => (
                      <tr key={row.participantId} className="hover:bg-surface-elevated/55 transition-colors">
                        <td className="py-4 pl-6 pr-3 font-mono font-bold text-sm tabular-nums text-ink">
                          <span>#{row.rank}</span>
                          {row.tiedWith.length > 0 && (
                            <span className="ml-2 inline-flex items-center rounded-full border border-amber-400/40 bg-warning-soft px-2 py-0.5 text-[10px] font-semibold text-warning">
                              Tied
                            </span>
                          )}
                        </td>
                        <td className="py-4 px-3">
                          <div className="font-semibold text-sm text-ink">{row.participantName}</div>
                          <div className="font-mono text-xs text-cyan/90">{row.participantCode}</div>
                        </td>
                        <td className="py-4 px-3 text-right font-mono text-sm text-ink-secondary tabular-nums">
                          {row.round1 ? row.round1.score : '-'}
                        </td>
                        <td className="py-4 px-3 text-right font-mono text-sm text-ink-secondary tabular-nums">
                          {row.round2 ? row.round2.score : '-'}
                        </td>
                        <td className="py-4 pl-3 pr-6 text-right font-mono font-bold text-sm text-ink tabular-nums">
                          {row.combinedScore}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ROUND 2 VIEW */}
      {view === 'round2' && (
        <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
          {round2Rows.length === 0 ? (
            <div className="p-12 text-center">
              <Trophy className="mx-auto h-8 w-8 text-cyan" />
              <p className="mt-3 text-sm font-semibold text-ink">No Round 2 rankings yet</p>
              <p className="mt-1 text-xs text-ink-muted">
                Round 2 data will appear once SQL 024 (seed competition_rounds) is applied and Round 2 attempts are recorded.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                    <th className="py-3.5 pl-6 pr-3 w-20">Rank</th>
                    <th className="py-3.5 px-3">Candidate</th>
                    <th className="py-3.5 px-3">Special ID</th>
                    <th className="py-3.5 px-3 text-right">Score</th>
                    <th className="py-3.5 px-3 text-right">Accuracy</th>
                    <th className="py-3.5 pl-3 pr-6 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-hairline">
                  {round2Rows.map((entry) => (
                    <tr key={entry.id} className="hover:bg-surface-elevated/55 transition-colors">
                      <td className="py-4 pl-6 pr-3 font-mono font-bold text-sm text-ink tabular-nums">#{entry.rank}</td>
                      <td className="py-4 px-3 font-semibold text-sm text-ink">{entry.student?.name ?? 'Unknown'}</td>
                      <td className="py-4 px-3 font-mono text-xs text-cyan/90">{entry.student?.specialId ?? ''}</td>
                      <td className="py-4 px-3 text-right font-mono font-bold text-sm text-ink tabular-nums">{entry.score}/{entry.totalPoints}</td>
                      <td className="py-4 px-3 text-right font-mono text-sm text-ink-secondary tabular-nums">{entry.accuracy}%</td>
                      <td className="py-4 pl-3 pr-6 text-right font-mono text-sm text-ink-secondary tabular-nums">{formatDurationCompact(entry.elapsedSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ROUND 1 (SINGLE-QUIZ) VIEW — unchanged behavior */}
      {view === 'round1' && (
        quizzes.length === 0 ? (
          <div className="rounded-2xl card-dark p-10 text-center text-sm text-ink-muted">
            Create a quiz round first to view live championship rankings.
          </div>
        ) : (
          <>
            {data && data.leaderboard.length > 0 && (
              <section aria-label="Podium" className="grid gap-4 md:grid-cols-3">
                {data.leaderboard.slice(0, 3).map((entry) => {
                  const label = entry.title ? PODIUM_LABEL[entry.title] : `#${entry.rank}`;
                  const tone =
                    entry.rank === 1
                      ? 'border-amber-400/50 bg-gradient-to-br from-amber-500/15 via-blue-500/5 to-transparent'
                      : entry.rank === 2
                        ? 'border-cyan/40 bg-gradient-to-br from-cyan/10 to-transparent'
                        : 'border-purple/40 bg-gradient-to-br from-purple/10 to-transparent';
                  return (
                    <div
                      key={entry.attemptId}
                      data-testid={`podium-${entry.rank}`}
                      className={`rounded-2xl border p-5 ${tone} ${presentMode ? 'p-7' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`flex items-center gap-1.5 font-display font-extrabold ${
                            presentMode ? 'text-xl' : 'text-sm'
                          } ${entry.rank === 1 ? 'text-amber-400' : entry.rank === 2 ? 'text-cyan' : 'text-purple'}`}
                        >
                          <Trophy className={presentMode ? 'h-6 w-6' : 'h-4 w-4'} />
                          {label}
                        </span>
                        <span className="font-mono text-xs text-ink-muted">#{entry.rank}</span>
                      </div>
                      <div className={`mt-3 font-display font-bold text-ink ${presentMode ? 'text-3xl' : 'text-lg'}`}>
                        {entry.name}
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-cyan/90">
                        {entry.specialId}
                        {entry.section ? ` · ${entry.section}` : ''}
                      </div>
                      <div className="mt-4 flex items-end justify-between gap-3">
                        <div className={`font-mono font-extrabold text-ink tabular-nums ${presentMode ? 'text-4xl' : 'text-2xl'}`}>
                          {entry.score}
                          <span className="text-sm font-semibold text-ink-muted">/{entry.totalPoints}</span>
                        </div>
                        <div className="text-right text-xs text-ink-secondary tabular-nums">
                          <div>{formatDurationCompact(entry.elapsedSeconds)}</div>
                          <div>{entry.accuracy}% accuracy</div>
                        </div>
                      </div>
                      <div className="mt-3">
                        <TierSummary entry={entry} />
                      </div>
                      {entry.decidedBy && entry.decidedBy !== 'score' && (
                        <p className="mt-3 text-[11px] text-warning">Ranked here: {DECIDED_BY_LABEL[entry.decidedBy]}.</p>
                      )}
                      {entry.flagged && (
                        <p className="mt-2 flex items-center gap-1 text-[11px] font-semibold text-critical">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          {entry.violationCount} proctoring violation{entry.violationCount === 1 ? '' : 's'} recorded. Review before announcing.
                        </p>
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            <div className="rounded-2xl card-dark overflow-hidden shadow-xl shadow-black/40">
              {!data || data.leaderboard.length === 0 ? (
                <div className="p-12 text-center">
                  <Trophy className="mx-auto h-8 w-8 text-cyan" />
                  <p className="mt-3 text-sm font-semibold text-ink">Waiting for first submission</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    Candidates appear on the leaderboard the moment they submit their exam.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-border-hairline bg-[#070C18] text-xs font-semibold text-ink-secondary">
                        <th className="py-3.5 pl-6 pr-3 w-20">Rank</th>
                        <th className="py-3.5 px-3">Candidate</th>
                        <th className="py-3.5 px-3">Special ID</th>
                        <th className="py-3.5 px-3">Section</th>
                        <th className="py-3.5 px-3 text-right">Score</th>
                        <th className="py-3.5 px-3">By difficulty</th>
                        <th className="py-3.5 px-3 text-right">Accuracy</th>
                        <th className="py-3.5 px-3 text-right">Time</th>
                        <th className="py-3.5 pl-3 pr-6 text-right">Violations</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-hairline">
                      {data.leaderboard.map((entry) => (
                        <tr
                          key={entry.attemptId}
                          className={
                            entry.rank === 1
                              ? 'bg-gradient-to-r from-amber-500/12 via-blue-500/6 to-transparent'
                              : 'hover:bg-surface-elevated/55 transition-colors'
                          }
                        >
                          <td className={`py-4 pl-6 pr-3 font-mono font-bold tabular-nums ${presentMode ? 'text-xl' : 'text-sm'}`}>
                            <span
                              className={
                                entry.rank === 1
                                  ? 'text-amber-400'
                                  : entry.rank === 2
                                    ? 'text-cyan'
                                    : entry.rank === 3
                                      ? 'text-purple'
                                      : 'text-ink-muted'
                              }
                            >
                              #{entry.rank}
                            </span>
                          </td>
                          <td className={`py-4 px-3 font-semibold text-ink ${presentMode ? 'text-lg' : 'text-sm'}`}>
                            <span>{entry.name}</span>
                          </td>
                          <td className="py-4 px-3 font-mono text-xs text-cyan/90">{entry.specialId}</td>
                          <td className="py-4 px-3 text-xs text-ink-muted">{entry.section}</td>
                          <td className={`py-4 px-3 text-right font-mono font-bold text-ink tabular-nums ${presentMode ? 'text-lg' : 'text-sm'}`}>
                            {entry.score}/{entry.totalPoints}
                          </td>
                          <td className="py-4 px-3">
                            <TierSummary entry={entry} />
                            {entry.decidedBy && entry.decidedBy !== 'score' && (
                              <div className="mt-0.5 text-[10px] text-warning">{DECIDED_BY_LABEL[entry.decidedBy]}</div>
                            )}
                          </td>
                          <td className="py-4 px-3 text-right font-mono text-sm text-ink-secondary tabular-nums">{entry.accuracy}%</td>
                          <td className="py-4 px-3 text-right font-mono text-sm text-ink-secondary tabular-nums">{formatDurationCompact(entry.elapsedSeconds)}</td>
                          <td className={`py-4 pl-3 pr-6 text-right font-mono text-sm font-bold tabular-nums ${entry.violationCount > 0 ? 'text-critical' : 'text-nominal'}`}>
                            {entry.violationCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {data && data.totalRanked > data.leaderboard.length && (
                    <div className="flex items-center justify-between gap-3 border-t border-border-hairline px-4 py-3 text-xs text-ink-secondary">
                      <span>
                        Showing the top {data.leaderboard.length} of {data.totalRanked.toLocaleString()} ranked participants.
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAll(true)}
                        data-testid="show-all-ranked"
                        className="rounded-lg border border-cyan/50 bg-cyan/10 px-3 py-1.5 font-semibold text-cyan hover:bg-cyan/20"
                      >
                        Show all
                      </button>
                    </div>
                  )}
                  {showAll && data && data.totalRanked > 100 && (
                    <div className="border-t border-border-hairline px-4 py-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setShowAll(false)}
                        className="font-semibold text-cyan hover:underline"
                      >
                        Show only the top 100
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {data && data.inProgressTotal > 0 && !presentMode && (
              <section className="rounded-2xl card-dark p-5">
                <h3 className="font-display text-sm font-bold text-ink">
                  Currently Taking Exam ({data.inProgressTotal})
                </h3>
                <div className="mt-4 divide-y divide-border-hairline">
                  {data.inProgress.map((s) => (
                    <div key={s.attemptId} className="flex items-center justify-between gap-4 py-3 text-sm">
                      <div>
                        <span className="font-semibold text-ink">{s.name}</span>
                        <span className="mx-2 text-border-strong" aria-hidden="true">·</span>
                        <span className="font-mono text-xs text-cyan">{s.specialId}</span>
                      </div>
                      <div className="flex items-center gap-4 text-xs tabular-nums">
                        <span className="text-ink-secondary">
                          Answered {s.answeredCount}/{data.quiz.questionCount}
                        </span>
                        <span
                          className={`flex items-center gap-1 font-semibold ${
                            s.violationCount > 0 ? 'text-critical' : 'text-nominal'
                          }`}
                        >
                          {s.violationCount > 0 && <ShieldAlert className="h-3.5 w-3.5" />}
                          <span>{s.violationCount} violations</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )
      )}
    </div>
  );
}
