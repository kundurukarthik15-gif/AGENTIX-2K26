import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  BookOpen,
  ClipboardCheck,
  FileText,
  History,
  Trash2,
  LayoutDashboard,
  LogOut,
  Maximize2,
  Minimize2,
  RefreshCw,
  Settings,
  ShieldAlert,
  Trophy,
  Users,
} from 'lucide-react';
import {
  ApiError,
  api,
  formatAttemptStatus,
  formatDateTime,
  formatViolationType,
} from '../../lib/api';
import { enterFullscreen, exitFullscreen, isNativeFullscreen } from '../../lib/fullscreen';
import type {
  AdminOverview,
  AdminQuiz,
  ParticipantCounts,
  StudentProfile,
} from '../../types';
import { BrandLogo, SkillForgeLogo, VignanLogo } from '../BrandLogo';
import { AdminAuditTab } from './AdminAuditTab';
import { AdminTrashTab } from './AdminTrashTab';
import { AdminLeaderboardTab } from './AdminLeaderboardTab';
import { AdminQuizzesTab } from './AdminQuizzesTab';
import { AdminStudentsTab } from './AdminStudentsTab';
import { AdminSubmissionsTab } from './AdminSubmissionsTab';
import { QuestionBankManager } from './QuestionBankManager';
import { AdminRound2Tab } from './AdminRound2Tab';

export type AdminSection =
  | 'overview'
  | 'quizzes'
  | 'students'
  | 'submissions'
  | 'leaderboard'
  | 'audit'
  | 'trash'
  | 'settings'
  | 'question-banks'
  | 'round2';

interface AdminDashboardProps {
  envManaged: boolean;
  activeSection: AdminSection;
  onSectionChange: (section: AdminSection) => void;
  onUnauthorized: () => void;
  onLogout: () => void;
}

export function AdminDashboard({
  envManaged,
  activeSection,
  onSectionChange,
  onUnauthorized,
  onLogout,
}: AdminDashboardProps) {
  const section = activeSection;
  const setSection = onSectionChange;
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [quizzes, setQuizzes] = useState<AdminQuiz[]>([]);
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [participantCounts, setParticipantCounts] = useState<ParticipantCounts | null>(null);
  // Bumped after every successful refresh so server-driven tabs (Submissions) re-query.
  const [refreshToken, setRefreshToken] = useState(0);
  const [leaderboardQuizId, setLeaderboardQuizId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(() => isNativeFullscreen());

  // Settings state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [settingsMsg, setSettingsMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, qz, st] = await Promise.all([
        api.getAdminOverview(),
        api.getAdminQuizzes(),
        api.getAdminStudents(),
      ]);
      setOverview(ov);
      setQuizzes(qz.quizzes);
      setStudents(st.students);
      setParticipantCounts(st.counts);
      setRefreshToken((n) => n + 1);
      setLeaderboardQuizId((prev) => prev || qz.quizzes[0]?.id || '');
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const sync = () => setIsFullscreen(isNativeFullscreen());
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const handleToggleFullscreen = async () => {
    if (isNativeFullscreen()) {
      await exitFullscreen();
    } else {
      await enterFullscreen();
    }
  };

  const handlePasswordChange = async (e: FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    if (newPassword.trim().length < 10) {
      setSettingsMsg({ type: 'err', text: 'New password must be at least 10 characters.' });
      return;
    }
    setSavingPassword(true);
    try {
      await api.changeAdminPassword(currentPassword, newPassword.trim());
      setCurrentPassword('');
      setNewPassword('');
      setSettingsMsg({ type: 'ok', text: 'Admin password updated successfully.' });
    } catch (err) {
      setSettingsMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not update password.',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const navItems: Array<{ id: AdminSection; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'quizzes', label: 'Quizzes', icon: BookOpen },
    { id: 'students', label: 'Participants', icon: Users },
    { id: 'submissions', label: 'Submissions', icon: ClipboardCheck },
    { id: 'leaderboard', label: 'Leaderboard', icon: Trophy },
    { id: 'audit', label: 'Audit Log', icon: History },
    { id: 'trash', label: 'Trash', icon: Trash2 },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'question-banks', label: 'Question Banks', icon: FileText },
    { id: 'round2', label: 'Round 2', icon: Trophy },
  ];

  return (
    <div className="min-h-screen flex bg-arena-canvas text-ink">
      {/* Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-border-hairline bg-[#070C18]">
        <div className="accent-rule" />
        <div className="border-b border-border-hairline px-4 py-4 space-y-3">
          <VignanLogo size="xs" />
          <div className="space-y-0.5">
            <p className="text-[10px] font-semibold tracking-[0.12em] text-cyan">
              DEPARTMENT OF DATA SCIENCE
            </p>
            <BrandLogo compact />
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg border px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'border-cyan/40 bg-gradient-to-r from-blue-600/25 to-purple-600/15 text-ink'
                    : 'border-transparent text-ink-secondary hover:bg-surface-elevated hover:text-ink'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-cyan' : 'text-ink-muted'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-border-hairline p-3 space-y-1">
          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            className="flex w-full items-center gap-3 rounded-lg px-3.5 py-2 text-xs font-semibold text-ink-secondary hover:bg-surface-elevated hover:text-cyan transition-colors whitespace-nowrap shrink-0"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            <span>{isFullscreen ? 'Exit Fullscreen' : 'Class Fullscreen'}</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center gap-3 rounded-lg px-3.5 py-2 text-xs font-semibold text-ink-secondary hover:bg-critical-soft hover:text-critical transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Context Header */}
        <header className="sticky top-0 z-20 border-b border-border-hairline bg-[#060A14]/92 backdrop-blur-md">
          <div className="accent-rule lg:hidden" />
          <div className="px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="lg:hidden">
                <VignanLogo size="xs" />
              </div>
              <p className="text-sm font-medium text-ink-secondary truncate">
                <span className="hidden lg:inline font-mono text-xs text-cyan">ADMIN CONSOLE</span>
                <span className="hidden lg:inline mx-2 text-border-strong" aria-hidden="true">/</span>
                <span className="text-ink font-bold">
                  {navItems.find((n) => n.id === section)?.label}
                </span>
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden md:block">
                <SkillForgeLogo size="xs" showClubTag={false} />
              </div>
              <button
                type="button"
                onClick={() => void refreshAll()}
                className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="lg:hidden rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink hover:border-red-400/60 hover:text-critical transition-colors whitespace-nowrap shrink-0"
              >
                Sign out
              </button>
            </div>
          </div>
        </header>

        {/* Mobile Nav Row */}
        <div className="lg:hidden border-b border-border-hairline bg-[#070C18] px-4 py-2 overflow-x-auto flex items-center gap-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                section === item.id
                  ? 'bg-accent-soft text-cyan border border-cyan/40'
                  : 'text-ink-secondary hover:text-ink border border-transparent'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 mx-auto w-full max-w-[1280px] px-6 py-8">
          {error && (
            <div className="mb-6 rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
              {error}
            </div>
          )}

          {section === 'overview' && overview && (
            <div className="space-y-8">
              <div>
                <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-cyan">
                  AGENTIX 2K26 · COMMAND OVERVIEW
                </p>
                <h1 className="mt-1 font-display text-2xl font-extrabold text-ink">
                  Championship Dashboard
                </h1>
                <p className="mt-1 text-sm text-ink-secondary">
                  Monitor active examination rounds, Special ID candidates, submissions, and violation alerts.
                </p>
              </div>

              {/* 4-column KPI Cards */}
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div className="rounded-xl card-dark p-5">
                  <p className="text-xs font-medium text-ink-muted">Active Rounds</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-cyan tabular-nums">
                    {overview.kpis.activeQuizzes}
                    <span className="ml-1.5 font-sans text-xs font-normal text-ink-muted">
                      / {overview.kpis.totalQuizzes} total
                    </span>
                  </p>
                </div>
                <div className="rounded-xl card-dark p-5">
                  <p className="text-xs font-medium text-ink-muted">Registered Participants</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-ink tabular-nums">
                    {overview.kpis.registeredStudents}
                  </p>
                </div>
                <div className="rounded-xl card-dark p-5">
                  <p className="text-xs font-medium text-ink-muted">Total Submissions</p>
                  <p className="mt-2 font-mono text-2xl font-bold text-purple tabular-nums">
                    {overview.kpis.totalSubmissions}
                    {overview.kpis.inProgressAttempts > 0 && (
                      <span className="ml-1.5 font-sans text-xs font-semibold text-cyan">
                        +{overview.kpis.inProgressAttempts} live
                      </span>
                    )}
                  </p>
                </div>
                <div className="rounded-xl card-dark p-5">
                  <p className="text-xs font-medium text-ink-muted">Violations Logged</p>
                  <p
                    className={`mt-2 font-mono text-2xl font-bold tabular-nums ${
                      overview.kpis.totalViolations > 0 ? 'text-critical' : 'text-nominal'
                    }`}
                  >
                    {overview.kpis.totalViolations}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Recent Submissions */}
                <section className="lg:col-span-7 rounded-2xl card-dark overflow-hidden">
                  <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
                    <h2 className="font-display text-sm font-bold text-ink">Recent Submissions</h2>
                    <button
                      type="button"
                      onClick={() => setSection('submissions')}
                      className="text-xs font-semibold text-cyan hover:underline"
                    >
                      View all
                    </button>
                  </div>
                  {overview.recentSubmissions.length === 0 ? (
                    <p className="p-6 text-sm text-ink-muted">No submissions recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-border-hairline">
                      {overview.recentSubmissions.map((sub) => {
                        const meta = formatAttemptStatus(sub.status ?? 'in_progress');
                        return (
                          <div
                            key={sub.id}
                            className="flex items-center justify-between gap-4 px-5 py-3.5 text-sm hover:bg-surface-elevated/40 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-ink truncate">{sub.studentName}</p>
                              <p className="text-xs text-ink-muted truncate">
                                <span className="font-mono text-cyan/90">{sub.specialId}</span>
                                <span className="mx-1.5 text-border-strong" aria-hidden="true">·</span>
                                <span>{sub.quizTitle}</span>
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-mono text-xs font-bold text-ink tabular-nums">
                                {sub.score}/{sub.totalPoints} ({sub.accuracy}%)
                              </p>
                              <p
                                className={`text-xs font-medium ${
                                  meta.tone === 'nominal'
                                    ? 'text-nominal'
                                    : meta.tone === 'warning'
                                      ? 'text-warning'
                                      : 'text-critical'
                                }`}
                              >
                                {meta.label}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Recent Proctoring Warnings */}
                <section className="lg:col-span-5 rounded-2xl card-dark overflow-hidden">
                  <div className="flex items-center justify-between border-b border-border-hairline px-5 py-4">
                    <h2 className="font-display text-sm font-bold text-ink">Recent Violations</h2>
                    <button
                      type="button"
                      onClick={() => setSection('submissions')}
                      className="text-xs font-semibold text-cyan hover:underline"
                    >
                      Inspect logs
                    </button>
                  </div>
                  {overview.recentViolations.length === 0 ? (
                    <p className="p-6 text-sm text-nominal">Zero violations recorded.</p>
                  ) : (
                    <div className="divide-y divide-border-hairline">
                      {overview.recentViolations.map((v) => (
                        <div key={v.id} className="flex items-start gap-3 px-5 py-3.5 hover:bg-surface-elevated/40 transition-colors">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-critical" />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-critical">
                              {formatViolationType(v.type)}
                            </p>
                            <p className="mt-0.5 text-xs text-ink truncate">
                              {v.studentName} (<span className="font-mono text-cyan/90">{v.specialId}</span>)
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                              {formatDateTime(v.timestamp)}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}

          {section === 'quizzes' && (
            <AdminQuizzesTab
              quizzes={quizzes}
              onRefresh={refreshAll}
              onOpenLeaderboard={(quizId) => {
                setLeaderboardQuizId(quizId);
                setSection('leaderboard');
              }}
            />
          )}

          {section === 'students' && (
            <AdminStudentsTab
              students={students}
              quizzes={quizzes}
              counts={participantCounts}
              onRefresh={refreshAll}
            />
          )}

          {section === 'submissions' && (
            <AdminSubmissionsTab
              refreshToken={refreshToken}
              quizzes={quizzes}
              onRefresh={refreshAll}
            />
          )}

          {section === 'leaderboard' && (
            <AdminLeaderboardTab
              quizzes={quizzes}
              selectedQuizId={leaderboardQuizId}
              onSelectQuizId={setLeaderboardQuizId}
            />
          )}

          {section === 'audit' && <AdminAuditTab />}

          {section === 'trash' && <AdminTrashTab onRestored={refreshAll} />}

          {section === 'settings' && (
            <div className="max-w-lg space-y-6">
              <div>
                <h2 className="font-display text-2xl font-bold text-ink">Admin Settings</h2>
                <p className="mt-1 text-sm text-ink-secondary">
                  Manage administrator credentials for the AGENTIX 2K26 console.
                </p>
              </div>

              <section className="rounded-2xl card-dark p-6 space-y-4">
                <h3 className="font-display text-base font-bold text-ink">Admin Password</h3>
                {envManaged ? (
                  <p className="text-sm text-ink-secondary leading-relaxed">
                    The admin password is controlled by the server environment variable{' '}
                    <span className="font-mono text-xs text-cyan">ADMIN_PASSCODE</span>. Update it in your hosting secrets panel to change access.
                  </p>
                ) : (
                  <form onSubmit={handlePasswordChange} className="space-y-4">
                    {settingsMsg && (
                      <div
                        className={`rounded-lg border px-3.5 py-2.5 text-sm ${
                          settingsMsg.type === 'ok'
                            ? 'border-emerald-500/40 bg-nominal-soft text-nominal'
                            : 'border-red-500/40 bg-critical-soft text-critical'
                        }`}
                      >
                        {settingsMsg.text}
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-semibold text-ink-secondary">
                        Current Password
                      </label>
                      <input
                        type="password"
                        required
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2.5 text-sm text-ink focus:border-cyan"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-ink-secondary">
                        New Password (min 10 characters)
                      </label>
                      <input
                        type="password"
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-border-strong bg-[#070C18] px-3.5 py-2.5 text-sm text-ink focus:border-cyan"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingPassword}
                      className="btn-electric rounded-lg px-5 py-2.5 text-xs font-semibold"
                    >
                      {savingPassword ? 'Updating...' : 'Update Password'}
                    </button>
                  </form>
                )}
              </section>
            </div>
          )}

          {section === 'question-banks' && (
            <QuestionBankManager
              onClose={() => setSection('overview')}
              onBankSaved={refreshAll}
            />
          )}

          {section === 'round2' && (
            <AdminRound2Tab onClose={() => setSection('overview')} />
          )}
        </main>
      </div>
    </div>
  );
}
