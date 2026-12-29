import { useCallback, useEffect, useState } from 'react';
import { AdminDashboard, type AdminSection } from './components/admin/AdminDashboard';
import { AdminLoginView } from './components/admin/AdminLoginView';
import { LoginView } from './components/LoginView';
import { ProctoredQuiz } from './components/ProctoredQuiz';
import { SkillForgeBadge } from './components/SkillForgeBadge';
import { StudentPortal } from './components/StudentPortal';
import { SubmissionConfirmationView } from './components/SubmissionConfirmationView';
import { ApiError, api } from './lib/api';
import { exitFullscreen } from './lib/fullscreen';
import type { StudentAttemptPayload, StudentProfile } from './types';

const ADMIN_SECTIONS: AdminSection[] = [
  'overview',
  'quizzes',
  'students',
  'submissions',
  'leaderboard',
  'audit',
  'trash',
  'settings',
  'question-banks',
  'round2',
];

function parseAdminSection(pathname: string): AdminSection {
  const match = pathname.match(/^\/admin\/([^/]+)/);
  if (match && ADMIN_SECTIONS.includes(match[1] as AdminSection)) {
    return match[1] as AdminSection;
  }
  return 'overview';
}

function isAdminLoginPath(pathname: string): boolean {
  return pathname === '/admin/login' || pathname === '/admin/login/';
}

function isAdminPath(pathname: string): boolean {
  return (
    !isAdminLoginPath(pathname) &&
    (pathname === '/admin' || pathname === '/admin/' || pathname.startsWith('/admin/'))
  );
}

type AuthState =
  | { status: 'checking' }
  | { status: 'anonymous' }
  | { status: 'student'; student: StudentProfile }
  | { status: 'admin'; envManaged: boolean };

type ExamSessionState =
  | { kind: 'portal' }
  | { kind: 'taking_quiz'; attempt: StudentAttemptPayload; fullscreenRestricted: boolean }
  | { kind: 'submitted'; attempt: StudentAttemptPayload };

export default function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [auth, setAuth] = useState<AuthState>({ status: 'checking' });
  const [examState, setExamState] = useState<ExamSessionState>({ kind: 'portal' });
  const [adminNotice, setAdminNotice] = useState<string | null>(null);

  const navigate = useCallback((to: string, replace = false) => {
    if (window.location.pathname !== to) {
      if (replace) {
        window.history.replaceState({}, '', to);
      } else {
        window.history.pushState({}, '', to);
      }
    }
    setPathname(to);
  }, []);

  // Track browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Verify persistent HttpOnly server session on initial load
  useEffect(() => {
    let active = true;
    api
      .getMe()
      .then((res) => {
        if (!active) return;
        if (res.role === 'admin') {
          setAuth({ status: 'admin', envManaged: Boolean(res.envManaged) });
        } else if (res.role === 'student' && res.student) {
          setAuth({ status: 'student', student: res.student });
        } else {
          setAuth({ status: 'anonymous' });
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          setAuth({ status: 'anonymous' });
        } else {
          setAuth({ status: 'anonymous' });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Strictly redirect unauthorized visitors away from /admin and /admin/*
  useEffect(() => {
    if (auth.status === 'checking') return;

    if (isAdminPath(pathname)) {
      if (auth.status !== 'admin') {
        setAdminNotice(
          auth.status === 'student'
            ? 'Participant accounts cannot access the administrator console. Sign in with administrator credentials.'
            : 'Please sign in as an administrator to access the console.'
        );
        navigate('/admin/login', true);
      }
      return;
    }

    if (auth.status === 'admin' && (isAdminLoginPath(pathname) || !isAdminPath(pathname))) {
      navigate('/admin/overview', true);
    }
  }, [auth.status, navigate, pathname]);

  const handleLogout = useCallback(async () => {
    const wasAdmin = auth.status === 'admin';
    try {
      await api.logout();
    } catch {
      // Ignore logout network error
    }
    await exitFullscreen();
    setAuth({ status: 'anonymous' });
    setExamState({ kind: 'portal' });
    setAdminNotice(null);
    navigate(wasAdmin ? '/admin/login' : '/', true);
  }, [auth.status, navigate]);

  const handleAdminUnauthorized = useCallback(() => {
    setAuth({ status: 'anonymous' });
    setAdminNotice('Your administrator session expired. Please sign in again.');
    navigate('/admin/login', true);
  }, [navigate]);

  const isTakingQuiz = auth.status === 'student' && examState.kind === 'taking_quiz';

  const renderView = () => {
    // Brief server-verification loading state (never flashes protected admin UI)
    if (auth.status === 'checking') {
      return (
        <div className="min-h-screen flex items-center justify-center bg-arena-canvas text-ink-secondary">
          <p className="font-mono text-xs tracking-[0.2em] text-cyan">VERIFYING SESSION...</p>
        </div>
      );
    }

    // Dedicated Administrator Login Route: /admin/login
    if (isAdminLoginPath(pathname)) {
      if (auth.status === 'admin') {
        return null;
      }
      return (
        <AdminLoginView
          accessNotice={adminNotice}
          onSuccess={(envManaged) => {
            setAdminNotice(null);
            setAuth({ status: 'admin', envManaged });
            navigate('/admin/overview', true);
          }}
        />
      );
    }

    // Protected Administrator Routes: /admin and /admin/*
    if (isAdminPath(pathname)) {
      if (auth.status !== 'admin') {
        return null;
      }
      const activeSection = parseAdminSection(pathname);
      return (
        <AdminDashboard
          envManaged={auth.envManaged}
          activeSection={activeSection}
          onSectionChange={(sec) => navigate(`/admin/${sec}`)}
          onUnauthorized={handleAdminUnauthorized}
          onLogout={() => void handleLogout()}
        />
      );
    }

    // Participant Portal (/, or any non-admin path)
    if (auth.status === 'student') {
      if (examState.kind === 'taking_quiz') {
        return (
          <ProctoredQuiz
            initialAttempt={examState.attempt}
            initialFullscreenRestricted={examState.fullscreenRestricted}
            studentName={auth.student.name}
            studentSpecialId={auth.student.specialId}
            onComplete={(completedAttempt) =>
              setExamState({ kind: 'submitted', attempt: completedAttempt })
            }
          />
        );
      }

      if (examState.kind === 'submitted') {
        return (
          <SubmissionConfirmationView
            student={auth.student}
            attempt={examState.attempt}
            onBackToPortal={() => setExamState({ kind: 'portal' })}
            onLogout={() => void handleLogout()}
          />
        );
      }

      return (
        <StudentPortal
          student={auth.student}
          onStartAttempt={(attempt, fullscreenRestricted) =>
            setExamState({
              kind: 'taking_quiz',
              attempt,
              fullscreenRestricted,
            })
          }
          onLogout={() => void handleLogout()}
        />
      );
    }

    // Default: Unified sign-in (candidates enter exam portal; verified admin credentials route to /admin/overview)
    return (
      <LoginView
        onStudentLogin={(student) => {
          setAuth({ status: 'student', student });
          setExamState({ kind: 'portal' });
          navigate('/', true);
        }}
        onAdminLogin={(envManaged) => {
          setAdminNotice(null);
          setAuth({ status: 'admin', envManaged });
          setExamState({ kind: 'portal' });
          navigate('/admin/overview', true);
        }}
      />
    );
  };

  return (
    <>
      {renderView()}
      <SkillForgeBadge hidden={isTakingQuiz} />
    </>
  );
}
