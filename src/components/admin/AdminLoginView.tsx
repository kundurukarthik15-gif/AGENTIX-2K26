import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Lock, ShieldCheck } from 'lucide-react';
import { api } from '../../lib/api';
import type { AdminStatus } from '../../types';
import { InstitutionalHeader } from '../BrandLogo';
import { SiteFooter } from '../SiteFooter';

interface AdminLoginViewProps {
  onSuccess: (envManaged: boolean) => void;
  accessNotice?: string | null;
}

export function AdminLoginView({ onSuccess, accessNotice }: AdminLoginViewProps) {
  const [adminStatus, setAdminStatus] = useState<AdminStatus | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getAdminStatus()
      .then((res) => {
        if (active) setAdminStatus(res);
      })
      .catch(() => {
        if (active) setError('Unable to reach authentication server.');
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const needsSetup = adminStatus?.needsSetup === true;

    if (needsSetup) {
      if (password.trim().length < 10) {
        setError('Create an administrator password of at least 10 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setLoading(true);
      try {
        const res = await api.bootstrapAdmin(password.trim());
        onSuccess(res.envManaged);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to configure administrator password.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!password) {
      setError('Enter the administrator password.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.loginAdmin(password);
      onSuccess(res.envManaged);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-arena-canvas text-ink">
      <InstitutionalHeader sticky={false} />
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md overflow-hidden rounded-2xl card-dark shadow-2xl shadow-black/60">
          <div className="accent-rule" />
          <div className="p-8">
            <div className="text-center border-b border-border-hairline pb-5">
              <p className="font-display text-[11px] font-bold tracking-[0.06em] text-ink">
                VIGNAN’S INSTITUTE OF INFORMATION TECHNOLOGY (AUTONOMOUS)
              </p>
              <p className="mt-1 font-display text-[11px] font-semibold tracking-[0.12em] text-cyan">
                DEPARTMENT OF DATA SCIENCE
              </p>
              <p className="mt-2 font-display text-lg font-extrabold tracking-tight text-brand-gradient">
                AGENTIX 2K26
              </p>
              <p className="text-[11px] font-bold tracking-[0.14em] text-ink-secondary">
                AI QUIZ CHAMPIONSHIP
              </p>
            </div>

            <div className="mt-6">
              <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-purple">
                RESTRICTED ACCESS
              </p>
              <h1 className="mt-1.5 font-display text-2xl font-extrabold tracking-tight text-ink">
                {adminStatus?.needsSetup ? 'Initialize Admin Account' : 'Administrator Sign In'}
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
                {adminStatus?.needsSetup
                  ? 'First-time setup: create a secure server-stored administrator password to unlock the console.'
                  : 'Authorized examination administrators only. Sessions are verified and enforced on the server.'}
              </p>
            </div>

            {accessNotice && (
              <div
                role="status"
                className="mt-5 rounded-lg border border-amber-400/40 bg-warning-soft px-3.5 py-2.5 text-xs font-medium text-warning"
              >
                {accessNotice}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-5 rounded-lg border border-red-500/40 bg-critical-soft px-3.5 py-2.5 text-sm text-critical"
              >
                {error}
              </div>
            )}

            {checkingStatus ? (
              <div className="mt-6 h-32 rounded-xl bg-surface-elevated/60" />
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="admin-password" className="block text-xs font-semibold tracking-wide text-ink-secondary">
                    {adminStatus?.needsSetup ? 'New Administrator Password' : 'Administrator Password'}
                  </label>
                  <div className="relative mt-2">
                    {adminStatus?.needsSetup ? (
                      <ShieldCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cyan" />
                    ) : (
                      <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-purple" />
                    )}
                    <input
                      id="admin-password"
                      type="password"
                      autoComplete={adminStatus?.needsSetup ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={adminStatus?.needsSetup ? 'Minimum 6 characters' : 'Enter password'}
                      className="w-full rounded-lg border border-border-strong bg-[#070C18] pl-10 pr-4 py-3 text-sm text-ink placeholder:text-ink-muted/70 focus:border-cyan focus:bg-[#091022]"
                    />
                  </div>
                </div>

                {adminStatus?.needsSetup && (
                  <div>
                    <label htmlFor="admin-confirm" className="block text-xs font-semibold tracking-wide text-ink-secondary">
                      Confirm Password
                    </label>
                    <input
                      id="admin-confirm"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="mt-2 w-full rounded-lg border border-border-strong bg-[#070C18] px-4 py-3 text-sm text-ink placeholder:text-ink-muted/70 focus:border-cyan focus:bg-[#091022]"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-electric flex w-full items-center justify-center gap-2 rounded-lg px-5 py-3 text-sm font-semibold"
                >
                  <span>
                    {loading
                      ? 'Authenticating...'
                      : adminStatus?.needsSetup
                        ? 'Create Admin Password'
                        : 'Sign In to Admin Console'}
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            )}
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
