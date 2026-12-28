/**
 * Classroom load test.
 *
 *   ADMIN_PASSCODE=... node scripts/loadtest.ts --base http://localhost:3000 --students 300 --questions 30
 *
 * Simulates N participants who all sign in at the same moment (worst case), start the exam, answer every
 * question with randomised think time, send heartbeats, occasionally trigger a proctoring violation and
 * submit, while an administrator keeps the dashboards open. Afterwards it verifies that every attempt was
 * graded correctly. Run it against a THROW-AWAY instance (it creates participants and a quiz).
 *
 * Options: --base URL  --students N  --questions N  --think-ms N (avg per answer, default 400)
 *          --heartbeat-s N (default 15)  --admin-poll-ms N (default 2000; 0 = no admin polling)
 *          --ramp-s N  spread participant start times over N seconds (default 0 = everyone at once)
 *          --championship  use the real 1,000-question bank and the 10/10/5/5 difficulty-balanced paper (30 questions,
 *                          marks 1/2/3/4, max 65) instead of the small synthetic quiz
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = new Map<string, string>();
const argv = process.argv.slice(2).filter((a) => a !== '--championship');
for (let i = 0; i < argv.length; i += 2) args.set(argv[i].replace(/^--/, ''), argv[i + 1]);
const BASE = (args.get('base') || 'http://localhost:3000').replace(/\/$/, '');
const STUDENTS = Number(args.get('students') || 300);
const QUESTIONS = Number(args.get('questions') || 30);
const THINK_MS = Number(args.get('think-ms') || 400);
const HEARTBEAT_S = Number(args.get('heartbeat-s') || 15);
const ADMIN_POLL_MS = Number(args.get('admin-poll-ms') || 2000);
const RAMP_S = Number(args.get('ramp-s') || 0);
const CHAMPIONSHIP = process.argv.includes('--championship');
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || '';
if (!ADMIN_PASSCODE) {
  console.error('Set ADMIN_PASSCODE for the target server.');
  process.exit(2);
}

interface Sample { route: string; ms: number; status: number }
const samples: Sample[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (min: number, max: number) => min + Math.random() * (max - min);

class Session {
  cookie = '';
  async call(method: string, path: string, route: string, body?: unknown): Promise<{ status: number; body: any }> {
    const started = performance.now();
    let status = 0;
    try {
      const res = await fetch(BASE + path, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-requested-with': 'AgentixQuiz',
          ...(this.cookie ? { cookie: this.cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      status = res.status;
      const sc = res.headers.getSetCookie?.() ?? [];
      for (const c of sc) this.cookie = c.split(';')[0];
      const text = await res.text();
      let parsed: any = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      return { status, body: parsed };
    } catch (err) {
      status = -1; // network-level failure
      return { status, body: { error: String(err) } };
    } finally {
      samples.push({ route, ms: performance.now() - started, status });
    }
  }
}

interface RealQuestion {
  id: string;
  options: string[];
  correctOptionIndex: number;
  difficulty: string;
}
const REAL_BANK: RealQuestion[] = CHAMPIONSHIP
  ? JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'server', 'question-banks', 'agentix_ai_bank.json'), 'utf8')).questions
  : [];
const REAL_BY_ID = new Map(REAL_BANK.map((q) => [q.id, q]));
const TIER_POINTS: Record<string, number> = { basic: 1, intermediate: 2, hard: 3, very_hard: 4 };

const QUESTION_BANK = Array.from({ length: QUESTIONS }, (_, i) => ({
  id: `lq${i + 1}`,
  prompt: `Load test question ${i + 1}: what is ${i + 1} + ${i + 1}?`,
  options: [String((i + 1) * 2), String((i + 1) * 2 + 1), String((i + 1) * 2 + 2), String((i + 1) * 2 - 1)],
  correctOptionIndex: 0,
  points: 1,
  difficulty: 'easy',
  explanation: 'Arithmetic.',
}));

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  console.log(`Target ${BASE} | ${STUDENTS} students × ${QUESTIONS} questions | host: ${os.cpus().length} CPU, ${Math.round(os.totalmem() / 1e9)} GB RAM`);
  const admin = new Session();
  const login = await admin.call('POST', '/api/auth/admin/login', 'admin login', { password: ADMIN_PASSCODE });
  if (login.status !== 200) throw new Error(`admin login failed: ${login.status} ${JSON.stringify(login.body)}`);
  samples.length = 0;

  const tag = Date.now().toString(36).toUpperCase().slice(-5);
  const header = 'Participant ID,Participant Name,Receipt Number,Registration Number,Branch,Year,Classroom,Access PIN';
  const rows = Array.from({ length: STUDENTS }, (_, i) => `LT${tag}-${String(i + 1).padStart(4, '0')},Load Student ${i + 1},LTR${tag}${i + 1},REG${i + 1},CSE,3,A,`);
  const imp = await admin.call('POST', '/api/admin/students/import', 'setup', {
    filename: 'load.csv',
    contentBase64: Buffer.from([header, ...rows].join('\n')).toString('base64'),
  });
  if (imp.status !== 201 || imp.body.importedCount !== STUDENTS) throw new Error(`import failed: ${JSON.stringify(imp.body).slice(0, 300)}`);

  const bank = CHAMPIONSHIP ? `loadtest_championship_${tag}.json` : `loadtest_${tag}.json`;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  const created = await admin.call('POST', '/api/admin/quizzes', 'setup', {
    title: `Load Test ${tag}`, subject: 'General', durationMinutes: 60, questionBankFile: bank,
    questions: CHAMPIONSHIP ? REAL_BANK : QUESTION_BANK,
    config: {
      retrieval: CHAMPIONSHIP
        ? { mode: 'difficulty_balanced', questionCount: 30, difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 5 }, selectedFiles: [bank] }
        : { mode: 'selected_files', selectedFiles: [bank], questionCount: QUESTIONS },
      ...(CHAMPIONSHIP
        ? { marking: { mode: 'difficulty', byDifficulty: { basic: { positive: 1, negative: 0 }, intermediate: { positive: 2, negative: 0 }, hard: { positive: 3, negative: 0 }, very_hard: { positive: 4, negative: 0 } } } }
        : {}),
      schedule: { startAtUtc: iso(-60_000), globalDeadlineUtc: iso(4 * 3600_000) },
    },
  });
  if (created.status !== 201) throw new Error(`quiz create failed: ${JSON.stringify(created.body).slice(0, 300)}`);
  const quizId = created.body.quiz.id as string;
  const started = await admin.call('POST', `/api/admin/quizzes/${quizId}/start`, 'setup');
  if (started.status !== 200) throw new Error(`quiz start failed: ${JSON.stringify(started.body).slice(0, 300)}`);
  samples.length = 0;

  // Admin keeps the live dashboards open for the duration.
  let running = true;
  const poller = (async () => {
    while (running && ADMIN_POLL_MS > 0) {
      await Promise.all([
        admin.call('GET', '/api/admin/overview', 'admin: overview'),
        admin.call('GET', `/api/admin/attempts?quizId=${quizId}&limit=100`, 'admin: attempts page'),
        admin.call('GET', '/api/admin/students', 'admin: participants'),
        admin.call('GET', '/api/admin/quizzes', 'admin: quizzes'),
        admin.call('GET', `/api/admin/quizzes/${quizId}/leaderboard`, 'admin: leaderboard'),
      ]);
      await sleep(ADMIN_POLL_MS);
    }
  })();

  const expected = new Map<string, number>(); // specialId -> number of questions we answer correctly
  let completed = 0;
  let failedStudents = 0;

  async function student(i: number) {
    if (RAMP_S > 0) await sleep(rand(0, RAMP_S * 1000));
    const specialId = `LT${tag}-${String(i + 1).padStart(4, '0')}`;
    const s = new Session();
    const fail = () => { failedStudents += 1; };
    const lg = await s.call('POST', '/api/auth/student/login', 'student: login', { specialId, receiptNumber: `LTR${tag}${i + 1}` });
    if (lg.status !== 200) return fail();
    const list = await s.call('GET', '/api/student/quizzes', 'student: list quizzes');
    if (list.status !== 200) return fail();
    const st = await s.call('POST', `/api/student/quizzes/${quizId}/start`, 'student: start attempt', { acknowledgedInstructions: true });
    if (st.status !== 201) return fail();
    const attempt = st.body.attempt;
    let correct = 0;
    let expectedScore = 0;
    const answerFor = (q: any) => {
      if (CHAMPIONSHIP) {
        const real = REAL_BY_ID.get(q.id)!;
        return q.options.indexOf(real.options[real.correctOptionIndex]);
      }
      const want = q.prompt.match(/what is (\d+) \+/)?.[1];
      return q.options.indexOf(String(Number(want) * 2));
    };
    const hb = setInterval(() => { void s.call('POST', `/api/student/attempts/${attempt.id}/heartbeat`, 'student: heartbeat'); }, HEARTBEAT_S * 1000);
    try {
      const target = Math.floor(rand(0.4, 1) * attempt.questions.length); // each student gets a different score
      for (let n = 0; n < attempt.questions.length; n += 1) {
        await sleep(rand(THINK_MS * 0.4, THINK_MS * 1.6));
        const q = attempt.questions[n];
        const right = n < target;
        const idx = right ? answerFor(q) : (answerFor(q) + 1) % q.options.length;
        const r = await s.call('PUT', `/api/student/attempts/${attempt.id}/answer`, 'student: save answer', { questionId: q.id, selectedOptionIndex: idx });
        if (r.status !== 200) return fail();
        if (right) {
          correct += 1;
          expectedScore += CHAMPIONSHIP ? TIER_POINTS[REAL_BY_ID.get(q.id)!.difficulty] : 1;
        }
        if (n === 5 && i % 10 === 0) {
          await s.call('POST', `/api/student/attempts/${attempt.id}/violation`, 'student: report violation', { type: 'TAB_SWITCH', detail: 'load test' });
        }
        if (n % 7 === 0) await s.call('GET', `/api/student/attempts/${attempt.id}`, 'student: reload attempt');
      }
      const sub = await s.call('POST', `/api/student/attempts/${attempt.id}/submit`, 'student: submit', { reason: 'manual' });
      if (sub.status !== 200) return fail();
      expected.set(specialId, CHAMPIONSHIP ? expectedScore : correct);
      completed += 1;
    } finally {
      clearInterval(hb);
    }
  }

  const t0 = performance.now();
  await Promise.all(Array.from({ length: STUDENTS }, (_, i) => student(i)));
  const wall = (performance.now() - t0) / 1000;
  running = false;
  await poller;

  // ---- correctness under load: every grade must match what each student actually answered ----
  const rowsOut = await admin.call('GET', `/api/admin/attempts?quizId=${quizId}&limit=50000`, 'verify');
  const attempts: any[] = rowsOut.body.attempts;
  let wrong = 0;
  let notFinal = 0;
  for (const a of attempts) {
    if (a.status === 'in_progress') notFinal += 1;
    const want = expected.get(a.specialId);
    if (want !== undefined && a.score !== want) wrong += 1;
  }

  // ---- report ----
  const byRoute = new Map<string, Sample[]>();
  for (const sm of samples) byRoute.set(sm.route, [...(byRoute.get(sm.route) || []), sm]);
  console.log(`\nWall time ${wall.toFixed(1)}s | ${samples.length} requests | ${(samples.length / wall).toFixed(0)} req/s average`);
  console.log('route'.padEnd(26), 'count'.padStart(7), 'p50'.padStart(8), 'p95'.padStart(8), 'p99'.padStart(8), 'max'.padStart(8), ' errors');
  for (const [route, list] of [...byRoute.entries()].sort()) {
    const ms = list.map((x) => x.ms).sort((a, b) => a - b);
    const errors = list.filter((x) => x.status >= 400 || x.status === -1);
    const codes = [...new Set(errors.map((e) => e.status))].join(',');
    console.log(route.padEnd(26), String(list.length).padStart(7), `${pct(ms, 50).toFixed(0)}ms`.padStart(8), `${pct(ms, 95).toFixed(0)}ms`.padStart(8), `${pct(ms, 99).toFixed(0)}ms`.padStart(8), `${ms[ms.length - 1].toFixed(0)}ms`.padStart(8), errors.length ? ` ${errors.length} (${codes})` : ' 0');
  }
  const all = samples.map((x) => x.ms).sort((a, b) => a - b);
  const errTotal = samples.filter((x) => x.status >= 400 || x.status === -1).length;
  console.log(`\nAll requests: p50 ${pct(all, 50).toFixed(0)}ms | p95 ${pct(all, 95).toFixed(0)}ms | p99 ${pct(all, 99).toFixed(0)}ms | errors ${errTotal}`);
  console.log(`Students completed ${completed}/${STUDENTS} (failed ${failedStudents}) | attempts stored ${attempts.length} | still in progress ${notFinal} | WRONG GRADES ${wrong}`);
  const ok = completed === STUDENTS && wrong === 0 && notFinal === 0 && errTotal === 0 && attempts.length === STUDENTS;
  console.log(ok ? '\nRESULT: PASS' : '\nRESULT: FAIL');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
