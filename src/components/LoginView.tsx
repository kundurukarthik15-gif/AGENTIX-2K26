import { useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound, Lock, ReceiptText } from 'lucide-react';
import { EVENT_INFO } from '../config/event';
import { ApiError, api } from '../lib/api';
import type { StudentProfile } from '../types';
import { SKILLFORGE_LOGO_PATH, SKILLFORGE_URL, VIGNAN_LOGO_PATH } from './BrandLogo';
import { ExternalLink } from 'lucide-react';
import { SiteFooter } from './SiteFooter';

interface LoginViewProps {
  onStudentLogin: (student: StudentProfile) => void;
  onAdminLogin: (envManaged: boolean) => void;
}

/** Subtle, static AI-inspired neural geometry overlay for visual depth without clutter. */
function NeuralBackdrop() {
  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      aria-hidden="true"
    >
      <svg
        className="h-full w-full opacity-[0.22]"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
      >
        <defs>
          <radialGradient id="neural-fade" cx="50%" cy="46%" r="58%">
            <stop offset="0%" stopColor="#060A14" stopOpacity="0.92" />
            <stop offset="55%" stopColor="#060A14" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#060A14" stopOpacity="0.05" />
          </radialGradient>
          <linearGradient id="neural-line-blue" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#3B82F6" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#22D3EE" stopOpacity="0.18" />
          </linearGradient>
          <linearGradient id="neural-line-purple" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#3B82F6" stopOpacity="0.15" />
          </linearGradient>
        </defs>

        {/* Left perimeter network */}
        <g stroke="url(#neural-line-blue)" strokeWidth="1">
          <line x1="90" y1="160" x2="250" y2="230" />
          <line x1="250" y1="230" x2="180" y2="410" />
          <line x1="90" y1="160" x2="180" y2="410" />
          <line x1="180" y1="410" x2="80" y2="560" />
          <line x1="180" y1="410" x2="310" y2="520" />
          <line x1="310" y1="520" x2="210" y2="710" />
          <line x1="80" y1="560" x2="210" y2="710" />
          <line x1="250" y1="230" x2="380" y2="140" />
        </g>

        {/* Right perimeter network */}
        <g stroke="url(#neural-line-purple)" strokeWidth="1">
          <line x1="1350" y1="170" x2="1190" y2="245" />
          <line x1="1190" y1="245" x2="1270" y2="420" />
          <line x1="1350" y1="170" x2="1270" y2="420" />
          <line x1="1270" y1="420" x2="1365" y2="590" />
          <line x1="1270" y1="420" x2="1125" y2="540" />
          <line x1="1125" y1="540" x2="1235" y2="730" />
          <line x1="1365" y1="590" x2="1235" y2="730" />
          <line x1="1190" y1="245" x2="1055" y2="145" />
        </g>

        {/* Subtle geometric nodes */}
        <g fill="#22D3EE">
          <circle cx="90" cy="160" r="3" opacity="0.7" />
          <circle cx="250" cy="230" r="3.5" opacity="0.8" />
          <circle cx="180" cy="410" r="3" opacity="0.65" />
          <circle cx="310" cy="520" r="2.5" opacity="0.55" />
          <circle cx="80" cy="560" r="2.5" opacity="0.45" />
          <circle cx="210" cy="710" r="3" opacity="0.6" />
          <circle cx="380" cy="140" r="2.5" opacity="0.45" />
        </g>
        <g fill="#A78BFA">
          <circle cx="1350" cy="170" r="3" opacity="0.7" />
          <circle cx="1190" cy="245" r="3.5" opacity="0.8" />
          <circle cx="1270" cy="420" r="3" opacity="0.65" />
          <circle cx="1125" cy="540" r="2.5" opacity="0.55" />
          <circle cx="1365" cy="590" r="2.5" opacity="0.45" />
          <circle cx="1235" cy="730" r="3" opacity="0.6" />
          <circle cx="1055" cy="145" r="2.5" opacity="0.45" />
        </g>

        {/* Center readability scrim */}
        <rect width="1440" height="900" fill="url(#neural-fade)" />
      </svg>
    </div>
  );
}

export function LoginView({ onStudentLogin, onAdminLogin }: LoginViewProps) {
  const [specialId, setSpecialId] = useState('');
  const [receiptNumber, setReceiptNumber] = useState('');
  const [studentPin, setStudentPin] = useState('');
  const [requiresPin, setRequiresPin] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = specialId.trim().toUpperCase();
    const cleanedReceipt = receiptNumber.trim();
    if (!cleaned) {
      setError('Enter your assigned Participant ID.');
      return;
    }
    setLoading(true);
    try {
      const res = await api.login(
        cleaned,
        cleanedReceipt || undefined,
        requiresPin ? studentPin : undefined
      );
      if (res.role === 'admin') {
        onAdminLogin(Boolean(res.envManaged));
        return;
      }
      if (res.student) {
        onStudentLogin(res.student);
        return;
      }
      setError('Unable to sign in.');
    } catch (err) {
      if (err instanceof ApiError && err.data.requiresPin) {
        setRequiresPin(true);
        setTimeout(() => {
          document.getElementById('student-pin-input')?.focus();
        }, 0);
      }
      if (err instanceof ApiError && err.data.requiresReceipt) {
        setTimeout(() => {
          document.getElementById('receipt-number-input')?.focus();
        }, 0);
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  const eventMetaItems = [
    EVENT_INFO.date.trim() ? EVENT_INFO.date.trim() : null,
    EVENT_INFO.participation,
  ].filter((item): item is string => Boolean(item));

  return (
    <div className="relative min-h-screen flex flex-col bg-arena-canvas text-ink overflow-x-hidden">
      {/* Continuous seamless AI neural geometry spanning the entire landing page */}
      <NeuralBackdrop />

      <main className="relative z-10 flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-8 pt-4 sm:pt-5 lg:pt-6 pb-8">
        {/* Desktop seamless 3-column layout: upper-left Vignan · top-center event stack · upper-right SkillForge */}
        <div className="grid grid-cols-2 md:grid-cols-[120px_1fr_120px] lg:grid-cols-[148px_1fr_148px] items-start gap-x-4 gap-y-3 md:gap-x-6">
          {/* Upper-left: Vignan's logo + centered label */}
          <div className="order-1 flex flex-col items-center justify-self-start select-none">
            <img
              src={VIGNAN_LOGO_PATH}
              alt="Vignan's Institute of Information Technology"
              referrerPolicy="no-referrer"
              className="h-12 sm:h-14 md:h-16 lg:h-[76px] w-auto object-contain block"
            />
            <span className="mt-1.5 font-display text-[11px] sm:text-xs lg:text-[13px] font-extrabold tracking-[0.14em] text-ink text-center whitespace-nowrap">
              VIGNAN&apos;S
            </span>
          </div>

          {/* Upper-right: SkillForge logo + centered label */}
          <a
            href={SKILLFORGE_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Visit SkillForge"
            className="group relative order-2 md:order-3 flex flex-col items-center justify-self-end select-none cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan/70"
          >
            <img
              src={SKILLFORGE_LOGO_PATH}
              alt="SkillForge"
              referrerPolicy="no-referrer"
              className="h-12 sm:h-14 md:h-16 lg:h-[76px] w-auto object-contain block transition-transform duration-200 group-hover:scale-105"
            />
            <span className="mt-1.5 font-display text-[11px] sm:text-xs lg:text-[13px] font-extrabold tracking-[0.06em] text-ink text-center whitespace-nowrap">
              SkillForge
            </span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-full right-0 mt-2 z-50 flex items-center gap-2 rounded-xl border border-cyan/40 bg-[#0B1120]/95 px-2.5 py-1.5 shadow-lg shadow-black/50 backdrop-blur-md opacity-0 scale-95 origin-top-right transition-all duration-200 group-hover:opacity-100 group-hover:scale-100 group-focus-visible:opacity-100 group-focus-visible:scale-100 whitespace-nowrap"
            >
              <img src={SKILLFORGE_LOGO_PATH} alt="" className="h-5 w-5 rounded-md object-contain shrink-0" />
              <span className="font-display text-xs font-bold tracking-tight text-ink">SkillForge</span>
              <ExternalLink className="h-3 w-3 text-cyan shrink-0" />
            </span>
          </a>

          {/* Center column starting from the top of the screen between both logos */}
          <div className="order-3 md:order-2 col-span-2 md:col-span-1 flex flex-col items-center text-center md:pt-1">
            <p className="font-display text-sm sm:text-base lg:text-[19px] font-extrabold tracking-[0.16em] text-cyan drop-shadow-[0_0_12px_rgba(34,211,238,0.4)]">
              {EVENT_INFO.department}
            </p>

            <p className="mt-1 font-sans text-xs sm:text-[13px] font-medium italic tracking-[0.08em] text-ink-secondary">
              Organizes
            </p>
            <h1 className="mt-0.5 font-display text-[clamp(2.25rem,5.2vw,3.6rem)] font-extrabold tracking-tight leading-[1.03] text-brand-gradient [text-wrap:balance]">
              {EVENT_INFO.eventName}
            </h1>

            <p className="mt-1 font-sans text-xs sm:text-[13px] font-medium italic tracking-[0.08em] text-ink-secondary">
              Featuring
            </p>
            <p className="mt-0.5 font-display text-base sm:text-xl lg:text-[22px] font-bold tracking-[0.12em] text-ink">
              {EVENT_INFO.eventSubtitle}
            </p>

            <p className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs sm:text-sm font-medium text-ink-secondary">
              {eventMetaItems.map((item, idx) => (
                <span key={item} className="inline-flex items-center gap-3">
                  {idx > 0 && (
                    <span className="text-border-strong" aria-hidden="true">
                      ·
                    </span>
                  )}
                  <span>{item}</span>
                </span>
              ))}
            </p>

            {/* Primary Functional Element: Participant Special ID Login */}
            <section
              aria-labelledby="participant-login-heading"
              className="mt-5 w-full max-w-[420px] overflow-hidden rounded-2xl card-dark text-left shadow-2xl shadow-black/50"
            >
              <div className="accent-rule" />
              <div className="p-5 sm:p-6">
                <h2
                  id="participant-login-heading"
                  className="font-display text-xl font-bold tracking-tight text-ink"
                >
                  Participant Login
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-ink-secondary">
                  Sign in with your assigned Participant ID and Receipt Number.
                </p>

                {error && (
                  <div
                    role="alert"
                    className="mt-3.5 rounded-lg border border-red-500/40 bg-critical-soft px-3.5 py-2.5 text-sm text-critical"
                  >
                    {error}
                  </div>
                )}

                <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
                <div>
                  <label
                    htmlFor="special-id-input"
                    className="block text-xs font-semibold text-ink-secondary"
                  >
                    Participant ID
                  </label>
                  <div className="relative mt-1.5">
                    <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cyan/80" />
                    <input
                      id="special-id-input"
                      type="text"
                      value={specialId}
                      onChange={(e) => {
                        setSpecialId(e.target.value.toUpperCase());
                        setRequiresPin(false);
                        setStudentPin('');
                      }}
                      placeholder="Enter your assigned Participant ID"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      className="w-full min-h-[42px] rounded-lg border border-border-strong bg-[#070C18] pl-10 pr-4 py-2 font-mono text-sm uppercase tracking-wider text-ink placeholder:text-ink-muted/70 focus:border-cyan focus:bg-[#091022] transition-colors"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="receipt-number-input"
                    className="block text-xs font-semibold text-ink-secondary"
                  >
                    Receipt Number
                  </label>
                  <div className="relative mt-1.5">
                    <ReceiptText className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-purple/85" />
                    <input
                      id="receipt-number-input"
                      type="text"
                      value={receiptNumber}
                      onChange={(e) => setReceiptNumber(e.target.value.toUpperCase())}
                      placeholder="Enter your Receipt Number"
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      className="w-full min-h-[42px] rounded-lg border border-border-strong bg-[#070C18] pl-10 pr-4 py-2 font-mono text-sm uppercase tracking-wider text-ink placeholder:text-ink-muted/70 focus:border-cyan focus:bg-[#091022] transition-colors"
                    />
                  </div>
                </div>

                {requiresPin && (
                  <div>
                    <label
                      htmlFor="student-pin-input"
                      className="block text-xs font-semibold text-ink-secondary"
                    >
                      Access PIN
                    </label>
                    <div className="relative mt-2">
                      <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-purple" />
                      <input
                        id="student-pin-input"
                        type="password"
                        autoComplete="current-password"
                        value={studentPin}
                        onChange={(e) => setStudentPin(e.target.value)}
                        placeholder="Enter your Access PIN"
                        className="w-full min-h-[44px] rounded-lg border border-border-strong bg-[#070C18] pl-10 pr-4 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-cyan focus:bg-[#091022] transition-colors"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-electric flex w-full min-h-[42px] items-center justify-center gap-2 rounded-lg px-5 py-2 text-sm font-semibold whitespace-nowrap"
                >
                  <span>{loading ? 'Verifying...' : 'Sign In'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            </div>
          </section>
          </div>
        </div>
      </main>

      <div className="relative z-10">
        <SiteFooter />
      </div>
    </div>
  );
}
