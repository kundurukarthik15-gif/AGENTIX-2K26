import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { ADMIN_PASSCODE, Client, adminClient, sleep, startServer, type TestServer } from './helpers.ts';

const QUESTIONS = [
  { id: 'q1', prompt: 'What is 2 + 2?', options: ['3', '4', '5', '6'], correctOptionIndex: 1, points: 1, difficulty: 'easy', explanation: 'SECRET-EXPLANATION-1' },
  { id: 'q2', prompt: 'Capital of France?', options: ['Berlin', 'Paris', 'Rome'], correctOptionIndex: 1, points: 1, difficulty: 'medium', explanation: 'SECRET-EXPLANATION-2' },
  { id: 'q3', prompt: 'Largest planet?', options: ['Earth', 'Mars', 'Jupiter', 'Venus'], correctOptionIndex: 2, points: 1, difficulty: 'hard', explanation: 'SECRET-EXPLANATION-3' },
];
const CORRECT_TEXT: Record<string, string> = {
  'What is 2 + 2?': '4',
  'Capital of France?': 'Paris',
  'Largest planet?': 'Jupiter',
};

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

let server: TestServer;
let admin: Client;

before(async () => {
  server = await startServer();
  admin = await adminClient(server.base, '10.0.0.1');
});

after(async () => {
  await server.stop();
});

async function createAndStartQuiz(
  title: string,
  opts: { deadlineMs?: number; durationMinutes?: number; bankFile?: string; extraConfig?: Record<string, unknown> } = {}
) {
  const bankFile = opts.bankFile ?? `bank_${Math.random().toString(36).slice(2, 8)}.json`;
  const created = await admin.post('/api/admin/quizzes', {
    title,
    subject: 'General',
    durationMinutes: opts.durationMinutes ?? 30,
    questionBankFile: bankFile,
    questions: QUESTIONS,
    config: {
      retrieval: { mode: 'selected_files', selectedFiles: [bankFile], questionCount: 3 },
      schedule: { startAtUtc: iso(-60_000), globalDeadlineUtc: iso(opts.deadlineMs ?? 3_600_000) },
      ...(opts.extraConfig || {}),
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const quizId = created.body.quiz.id as string;
  const started = await admin.put(`/api/admin/quizzes/${quizId}/start`);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return quizId;
}

async function addParticipant(specialId: string, receipt: string, extra: Record<string, unknown> = {}) {
  const res = await admin.post('/api/admin/students', { specialId, name: `Student ${specialId}`, receiptNumber: receipt, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.student.id as string;
}

async function studentLogin(ip: string, specialId: string, receipt: string) {
  const c = new Client(server.base, ip);
  const res = await c.post('/api/auth/student/login', { specialId, receiptNumber: receipt });
  return { client: c, res };
}

describe('platform & security basics', () => {
  it('serves liveness and readiness probes', async () => {
    const c = new Client(server.base, '10.1.0.1');
    const health = await c.get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    const ready = await c.get('/api/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.body.ready, true);
  });

  it('sets hardening headers and hides the framework', async () => {
    const res = await fetch(`${server.base}/api/health`);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    assert.ok(res.headers.get('x-request-id'));
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await new Client(server.base, '10.1.0.2').get('/api/nope');
    assert.equal(res.status, 404);
    assert.ok(res.body.error);
  });

  it('rejects malformed JSON with a clean 400 (no stack trace)', async () => {
    const res = await new Client(server.base, '10.1.0.3').request('POST', '/api/auth/login', undefined, { raw: '{"specialId": ' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Malformed/i);
    assert.ok(!JSON.stringify(res.body).includes('at '));
  });

  it('caps unauthenticated request bodies (413) but authenticates before accepting big admin bodies', async () => {
    const big = JSON.stringify({ specialId: 'X'.repeat(200_000) });
    const anon = new Client(server.base, '10.1.0.4');
    const res = await anon.request('POST', '/api/auth/login', undefined, { raw: big });
    assert.equal(res.status, 413);
    const adminAnon = await new Client(server.base, '10.1.0.5').request('POST', '/api/admin/quizzes', undefined, { raw: big });
    assert.equal(adminAnon.status, 401);
  });

  it('protects every admin and participant route when signed out', async () => {
    const c = new Client(server.base, '10.1.0.6');
    for (const url of ['/api/admin/overview', '/api/admin/quizzes', '/api/admin/students', '/api/admin/audit-logs', '/api/admin/attempts']) {
      assert.equal((await c.get(url)).status, 401, url);
    }
    assert.equal((await c.get('/api/student/quizzes')).status, 401);
    assert.equal((await c.get('/api/auth/me')).status, 401);
  });

  it('does not expose server source, data or database files', async () => {
    for (const p of ['/server/db.ts', '/server/question-banks/x.json', '/data/agentix.sqlite', '/anything.sqlite-wal']) {
      const res = await fetch(server.base + p);
      assert.equal(res.status, 404, p);
    }
  });

  it('removed the mock-data maintenance endpoint', async () => {
    const res = await admin.post('/api/admin/maintenance/delete-mock-data', { confirm: 'DELETE_MOCK_DATA' });
    assert.equal(res.status, 404);
  });
});

describe('administrator authentication', () => {
  it('rejects a wrong password and accepts the right one with a hardened cookie', async () => {
    const c = new Client(server.base, '10.2.0.1');
    const bad = await c.post('/api/auth/admin/login', { password: 'definitely-wrong-password' });
    assert.equal(bad.status, 401);
    const raw = await fetch(`${server.base}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.2.0.2' },
      body: JSON.stringify({ password: ADMIN_PASSCODE }),
    });
    assert.equal(raw.status, 200);
    const cookie = raw.headers.getSetCookie().join('\n');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
  });

  it('blocks cookie-authenticated mutations that lack the CSRF header', async () => {
    const res = await admin.request('POST', '/api/admin/students', { specialId: 'CSRF-1', name: 'Csrf Test' }, { csrf: false });
    assert.equal(res.status, 403);
    const list = await admin.get('/api/admin/students');
    assert.ok(!list.body.students.some((s: any) => s.specialId === 'CSRF-1'));
  });

  it('throttles repeated wrong admin passwords and keeps the lock after success attempts', async () => {
    const c = new Client(server.base, '10.2.0.3');
    for (let i = 0; i < 10; i += 1) {
      const r = await c.post('/api/auth/admin/login', { password: `wrong-password-${i}` });
      assert.equal(r.status, 401);
    }
    const limited = await c.post('/api/auth/admin/login', { password: 'wrong-again' });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    const evenCorrect = await c.post('/api/auth/admin/login', { password: ADMIN_PASSCODE });
    assert.equal(evenCorrect.status, 429);
  });

  it('enforces a strong password when changing it (env-managed passcode blocks change entirely)', async () => {
    const res = await admin.post('/api/admin/settings/password', { currentPassword: ADMIN_PASSCODE, newPassword: 'short' });
    assert.equal(res.status, 400);
  });
});

describe('participant sign-in', () => {
  it('lets a whole classroom behind one IP sign in at once (failures-only throttling)', async () => {
    const header = 'Participant ID,Participant Name,Receipt Number,Registration Number,Branch,Year,Classroom,Access PIN';
    const rows = Array.from({ length: 60 }, (_, i) => `NAT-${String(i + 1).padStart(3, '0')},Class Student ${i + 1},NATR-${i + 1},REG${i + 1},CSE,3,A,`);
    const csv = [header, ...rows].join('\n');
    const imp = await admin.post('/api/admin/students/import', { filename: 'class.csv', contentBase64: Buffer.from(csv).toString('base64') });
    assert.equal(imp.status, 201, JSON.stringify(imp.body));
    assert.equal(imp.body.importedCount, 60);

    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => studentLogin('172.16.0.9', `NAT-${String(i + 1).padStart(3, '0')}`, `NATR-${i + 1}`))
    );
    const failures = results.filter((r) => r.res.status !== 200);
    assert.equal(failures.length, 0, `unexpected failures: ${failures.map((f) => f.res.status).join(',')}`);
  });

  it('throttles guessing against a single participant ID without affecting others on the same IP', async () => {
    await addParticipant('GUESS-1', 'RIGHT-1');
    await addParticipant('GUESS-2', 'RIGHT-2');
    const ip = '172.16.5.5';
    for (let i = 0; i < 8; i += 1) {
      const { res } = await studentLogin(ip, 'GUESS-1', `WRONG-${i}`);
      assert.equal(res.status, 401);
    }
    const blocked = await studentLogin(ip, 'GUESS-1', 'RIGHT-1');
    assert.equal(blocked.res.status, 429);
    assert.ok(Number(blocked.res.headers.get('retry-after')) > 0);
    const other = await studentLogin(ip, 'GUESS-2', 'RIGHT-2');
    assert.equal(other.res.status, 200);
  });

  it('does not count a missing-receipt prompt as a failed attempt', async () => {
    await addParticipant('PROMPT-1', 'PR-1');
    for (let i = 0; i < 12; i += 1) {
      const c = new Client(server.base, '172.16.6.6');
      const res = await c.post('/api/auth/student/login', { specialId: 'PROMPT-1' });
      assert.equal(res.status, 401);
      assert.equal(res.body.requiresReceipt, true);
    }
    const ok = await studentLogin('172.16.6.6', 'PROMPT-1', 'PR-1');
    assert.equal(ok.res.status, 200);
  });

  it('stops participants from calling admin routes or the leaderboard', async () => {
    await addParticipant('RBAC-1', 'RB-1');
    const { client } = await studentLogin('172.16.7.7', 'RBAC-1', 'RB-1');
    assert.equal((await client.get('/api/admin/overview')).status, 403);
    assert.equal((await client.get('/api/admin/students')).status, 403);
    assert.equal((await client.get('/api/student/quizzes/anything/leaderboard')).status, 403);
  });
});

describe('complete exam lifecycle', () => {
  let quizId: string;
  const ip = '192.168.1.50';

  it('creates and launches a quiz channel', async () => {
    quizId = await createAndStartQuiz('Lifecycle Quiz', {
      extraConfig: { features: { cancelOnTabSwitch: false } },
    });
    const list = await admin.get('/api/admin/quizzes');
    assert.ok(list.body.quizzes.some((q: any) => q.id === quizId && q.status === 'active'));
  });

  it('runs a participant from sign-in to graded submission without ever leaking the answer key', async () => {
    await addParticipant('LIFE-1', 'LR-1');
    const { client, res: login } = await studentLogin(ip, 'LIFE-1', 'LR-1');
    assert.equal(login.status, 200);

    const quizzes = await client.get('/api/student/quizzes');
    assert.equal(quizzes.status, 200);
    const item = quizzes.body.quizzes.find((q: any) => q.id === quizId);
    assert.ok(item, 'quiz should be visible to an eligible participant');

    const noAck = await client.post(`/api/student/quizzes/${quizId}/start`, {});
    assert.equal(noAck.status, 400);

    const start = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    const attempt = start.body.attempt;
    assert.equal(attempt.questions.length, 3);

    const wire = JSON.stringify(start.body) + JSON.stringify(quizzes.body);
    assert.ok(!wire.includes('correctOptionIndex'), 'correctOptionIndex leaked to participant');
    assert.ok(!wire.includes('SECRET-EXPLANATION'), 'explanation leaked to participant');

    // Answer q1 and q2 correctly, q3 incorrectly. Options are shuffled per participant, so map by text.
    let answered = 0;
    for (const q of attempt.questions) {
      const correctIdx = q.options.indexOf(CORRECT_TEXT[q.prompt]);
      assert.ok(correctIdx >= 0);
      const wrongIdx = correctIdx === 0 ? 1 : 0;
      const chosen = q.prompt === 'Largest planet?' ? wrongIdx : correctIdx;
      const saved = await client.put(`/api/student/attempts/${attempt.id}/answer`, { questionId: q.id, selectedOptionIndex: chosen });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      answered += 1;
    }
    assert.equal(answered, 3);

    const hb = await client.post(`/api/student/attempts/${attempt.id}/heartbeat`);
    assert.equal(hb.status, 200);
    assert.equal(hb.body.ok, true);

    const viol = await client.post(`/api/student/attempts/${attempt.id}/violation`, { type: 'TAB_SWITCH', detail: 'switched tabs' });
    assert.equal(viol.status, 200);
    assert.equal(viol.body.violationCount, 1);
    assert.equal(viol.body.autoSubmitted, false);

    const submit = await client.post(`/api/student/attempts/${attempt.id}/submit`, { reason: 'manual' });
    assert.equal(submit.status, 200);
    assert.equal(submit.body.attempt.status, 'submitted');
    // Results are not published, so the participant must not see their score.
    assert.equal(submit.body.attempt.score, undefined);
    assert.ok(!JSON.stringify(submit.body).includes('correctOptionIndex'));

    const again = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
    assert.equal(again.status, 409);

    const late = await client.put(`/api/student/attempts/${attempt.id}/answer`, { questionId: attempt.questions[0].id, selectedOptionIndex: 0 });
    assert.equal(late.status, 409);

    // Admin sees server-side grading: 2 of 3 correct.
    const rows = await admin.get(`/api/admin/attempts?quizId=${quizId}`);
    const mine = rows.body.attempts.find((a: any) => a.specialId === 'LIFE-1');
    assert.ok(mine);
    assert.equal(mine.score, 2);
    assert.equal(mine.totalPoints, 3);
    assert.equal(mine.violationCount, 1);

    const board = await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`);
    assert.equal(board.status, 200);
    assert.equal(board.body.leaderboard[0].specialId, 'LIFE-1');
    assert.equal(board.body.leaderboard[0].rank, 1);
  });

  it('prevents the same participant using two devices during an exam, and lets an admin release the lock', async () => {
    const studentId = await addParticipant('LOCK-1', 'LK-1');
    const first = await studentLogin('192.168.1.60', 'LOCK-1', 'LK-1');
    assert.equal(first.res.status, 200);
    const start = await first.client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
    assert.equal(start.status, 201);
    await first.client.post(`/api/student/attempts/${start.body.attempt.id}/heartbeat`);

    const second = await studentLogin('192.168.1.61', 'LOCK-1', 'LK-1');
    assert.equal(second.res.status, 409);

    const release = await admin.post(`/api/admin/students/${studentId}/release-session`);
    assert.equal(release.status, 200);
    const third = await studentLogin('192.168.1.61', 'LOCK-1', 'LK-1');
    assert.equal(third.res.status, 200);
  });

  it('auto-submits and grades at the server-enforced deadline even if the browser never returns', async () => {
    const shortQuiz = await createAndStartQuiz('Deadline Quiz', { deadlineMs: 4_000 });
    await addParticipant('DEAD-1', 'DD-1');
    const { client } = await studentLogin('192.168.1.70', 'DEAD-1', 'DD-1');
    const start = await client.post(`/api/student/quizzes/${shortQuiz}/start`, { acknowledgedInstructions: true });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    const attemptId = start.body.attempt.id;
    await sleep(5_000);
    const after = await client.get(`/api/student/attempts/${attemptId}`);
    assert.equal(after.status, 200);
    assert.equal(after.body.attempt.status, 'auto_submitted');
    const rows = await admin.get(`/api/admin/attempts?quizId=${shortQuiz}`);
    const row = rows.body.attempts.find((a: any) => a.specialId === 'DEAD-1');
    assert.equal(row.status, 'auto_submitted');
    assert.equal(row.submissionReason, 'global_deadline');
  });

  it('auto-submits flagged attempts when violations reach the configured maximum', async () => {
    const strict = await createAndStartQuiz('Strict Quiz', {
      extraConfig: { features: { autoSubmitOnViolations: true, maxViolations: 2, tabSwitchDetection: true, cancelOnTabSwitch: false } },
    });
    await addParticipant('VIOL-1', 'VV-1');
    const { client } = await studentLogin('192.168.1.80', 'VIOL-1', 'VV-1');
    const start = await client.post(`/api/student/quizzes/${strict}/start`, { acknowledgedInstructions: true });
    assert.equal(start.status, 201);
    const id = start.body.attempt.id;
    const v1 = await client.post(`/api/student/attempts/${id}/violation`, { type: 'FULLSCREEN_EXIT', detail: 'one' });
    assert.equal(v1.body.autoSubmitted, false);
    await sleep(1_700); // duplicate-event debounce window is 1.5s
    const v2 = await client.post(`/api/student/attempts/${id}/violation`, { type: 'TAB_SWITCH', detail: 'two' });
    assert.equal(v2.body.autoSubmitted, true);
    const final = await client.get(`/api/student/attempts/${id}`);
    assert.equal(final.body.attempt.status, 'flagged_submitted');
  });

  it('cancels an attempt immediately on tab switch, blocks student actions, and supports admin-only reconduct', async () => {
    const tabQuiz = await createAndStartQuiz('Tab Cancel Quiz', {
      extraConfig: { features: { tabSwitchDetection: true, cancelOnTabSwitch: true, autoSubmitOnViolations: false, maxViolations: 3 } },
    });
    await addParticipant('TABC-1', 'TC-1');
    const { client } = await studentLogin('192.168.1.81', 'TABC-1', 'TC-1');
    const start1 = await client.post(`/api/student/quizzes/${tabQuiz}/start`, { acknowledgedInstructions: true });
    assert.equal(start1.status, 201);
    const attempt1Id = start1.body.attempt.id as string;
    const firstQ = start1.body.attempt.questions[0];

    // Save 1 answer while active.
    const saved = await client.put(`/api/student/attempts/${attempt1Id}/answer`, { questionId: firstQ.id, selectedOptionIndex: 0 });
    assert.equal(saved.status, 200);

    // Tab switch cancels immediately (lowercase 'tab_switch' supported).
    const vio = await client.post(`/api/student/attempts/${attempt1Id}/violation`, { type: 'tab_switch', detail: 'Switched browser tab' });
    assert.equal(vio.status, 200);
    assert.equal(vio.body.cancelled, true);
    assert.equal(vio.body.status, 'cancelled');
    assert.match(vio.body.message, /admin/i);

    // Student cannot save answers, heartbeat, submit, or restart.
    assert.equal((await client.put(`/api/student/attempts/${attempt1Id}/answer`, { questionId: firstQ.id, selectedOptionIndex: 1 })).status, 409);
    assert.equal((await client.post(`/api/student/attempts/${attempt1Id}/heartbeat`)).status, 409);
    assert.equal((await client.post(`/api/student/attempts/${attempt1Id}/submit`, { reason: 'manual' })).status, 409);
    const blockedStart = await client.post(`/api/student/quizzes/${tabQuiz}/start`, { acknowledgedInstructions: true });
    assert.equal(blockedStart.status, 409);
    assert.match(blockedStart.body.error, /cancelled/i);

    // Cancelled attempt must NOT appear in leaderboard.
    const boardBefore = await admin.get(`/api/admin/quizzes/${tabQuiz}/leaderboard`);
    assert.equal(boardBefore.status, 200);
    assert.equal(boardBefore.body.leaderboard.length, 0);

    // Student cannot reconduct their own attempt.
    assert.equal((await client.post(`/api/admin/attempts/${attempt1Id}/reconduct`)).status, 403);

    // Admin reconducts -> supersedes old attempt and authorizes fresh attempt #2.
    const rec = await admin.post(`/api/admin/attempts/${attempt1Id}/reconduct`);
    assert.equal(rec.status, 200);
    assert.equal(rec.body.reconducted, true);
    assert.equal(rec.body.nextAttemptNumber, 2);

    const start2 = await client.post(`/api/student/quizzes/${tabQuiz}/start`, { acknowledgedInstructions: true });
    assert.equal(start2.status, 201);
    assert.equal(start2.body.attempt.attemptNumber, 2);
    assert.equal(start2.body.attempt.status, 'in_progress');
    assert.equal(Object.keys(start2.body.attempt.answers || {}).length, 0);

    const attempt2Id = start2.body.attempt.id as string;
    const sub2 = await client.post(`/api/student/attempts/${attempt2Id}/submit`, { reason: 'manual' });
    assert.equal(sub2.status, 200);

    const boardAfter = await admin.get(`/api/admin/quizzes/${tabQuiz}/leaderboard`);
    assert.equal(boardAfter.body.leaderboard.length, 1);
    assert.equal(boardAfter.body.leaderboard[0].specialId, 'TABC-1');

    const logs = await admin.get('/api/admin/audit-logs?limit=200');
    const actions = new Set(logs.body.logs.map((l: any) => l.action));
    assert.ok(actions.has('ATTEMPT_CANCELLED_TAB_SWITCH'));
    assert.ok(actions.has('reconduct_attempt'));
  });
});

describe('admin dashboards (SQL aggregation, paging, search)', () => {
  it('pages and filters attempts on the server, and escapes LIKE wildcards in search', async () => {
    const quizId = await createAndStartQuiz('Paging Quiz');
    for (let i = 1; i <= 7; i += 1) {
      await addParticipant(`PG-${i}`, `PGR-${i}`, { name: i === 3 ? '100% Sure Person' : `Paging Person ${i}` });
      const { client } = await studentLogin('192.168.9.9', `PG-${i}`, `PGR-${i}`);
      const start = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
      assert.equal(start.status, 201, JSON.stringify(start.body));
      if (i <= 5) {
        const sub = await client.post(`/api/student/attempts/${start.body.attempt.id}/submit`, { reason: 'manual' });
        assert.equal(sub.status, 200);
      }
    }
    const all = await admin.get(`/api/admin/attempts?quizId=${quizId}&limit=3&offset=0`);
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 7);
    assert.equal(all.body.attempts.length, 3);
    const page3 = await admin.get(`/api/admin/attempts?quizId=${quizId}&limit=3&offset=6`);
    assert.equal(page3.body.attempts.length, 1);
    const ids = new Set([...all.body.attempts, ...page3.body.attempts].map((a: any) => a.id));
    assert.equal(ids.size, 4, 'pages must not overlap');

    const live = await admin.get(`/api/admin/attempts?quizId=${quizId}&status=in_progress`);
    assert.equal(live.body.total, 2);
    const done = await admin.get(`/api/admin/attempts?quizId=${quizId}&status=submitted`);
    assert.equal(done.body.total, 5);

    const byName = await admin.get(`/api/admin/attempts?quizId=${quizId}&search=paging%20person%204`);
    assert.equal(byName.body.total, 1);
    // A literal "%" must match only literal percent signs, never act as a wildcard.
    const percent = await admin.get(`/api/admin/attempts?quizId=${quizId}&search=${encodeURIComponent('%')}`);
    assert.equal(percent.body.total, 1);
    assert.equal(percent.body.attempts[0].specialId, 'PG-3');
    const underscore = await admin.get(`/api/admin/attempts?quizId=${quizId}&search=${encodeURIComponent('_')}`);
    assert.equal(underscore.body.total, 0);
    const injection = await admin.get(`/api/admin/attempts?search=${encodeURIComponent("'; DROP TABLE attempts;--")}`);
    assert.equal(injection.status, 200);
    assert.equal((await admin.get('/api/admin/attempts?limit=1')).status, 200);
  });

  it('computes overview, quiz and participant stats consistently with the attempt data', async () => {
    const overview = await admin.get('/api/admin/overview');
    assert.equal(overview.status, 200);
    const everything = await admin.get('/api/admin/attempts?limit=50000');
    const rows = everything.body.attempts as any[];
    const kpis = overview.body.kpis;
    assert.equal(kpis.inProgressAttempts, rows.filter((r) => r.status === 'in_progress').length);
    assert.equal(kpis.totalSubmissions, rows.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled').length);
    assert.equal(kpis.totalViolations, rows.reduce((n, r) => n + r.violationCount, 0));
    assert.ok(overview.body.recentSubmissions.length <= 6);
    assert.ok(overview.body.recentViolations.length <= 8);

    const quizzes = await admin.get('/api/admin/quizzes');
    for (const q of quizzes.body.quizzes) {
      const mine = rows.filter((r) => r.quizId === q.id && !r.isSuperseded);
      assert.equal(q.stats.totalAttempts, mine.length, q.title);
      assert.equal(q.stats.submittedCount, mine.filter((r) => r.status !== 'in_progress' && r.status !== 'cancelled').length, q.title);
      assert.equal(q.stats.inProgressCount, mine.filter((r) => r.status === 'in_progress').length, q.title);
    }

    const students = await admin.get('/api/admin/students');
    const life1 = students.body.students.find((s: any) => s.specialId === 'LIFE-1');
    assert.equal(life1.stats.submittedCount, 1);
    assert.equal(life1.stats.totalViolations, 1);
    assert.equal(life1.stats.hasActiveAttempt, false);
    const pg6 = students.body.students.find((s: any) => s.specialId === 'PG-6');
    assert.equal(pg6.stats.hasActiveAttempt, true);
    assert.equal(pg6.stats.attemptsCount, 1);
    const untouched = students.body.students.find((s: any) => s.specialId === 'NAT-001');
    assert.equal(untouched.stats.attemptsCount, 0);
    assert.equal(untouched.stats.averageAccuracy, null);
  });
});

describe('trash: recoverable deletion', () => {
  async function submittedAttempt(quizId: string, specialId: string, receipt: string, ip: string) {
    const studentId = await addParticipant(specialId, receipt);
    const { client } = await studentLogin(ip, specialId, receipt);
    const start = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    const attempt = start.body.attempt;
    const q = attempt.questions[0];
    await client.put(`/api/student/attempts/${attempt.id}/answer`, {
      questionId: q.id,
      selectedOptionIndex: q.options.indexOf(CORRECT_TEXT[q.prompt]),
    });
    const sub = await client.post(`/api/student/attempts/${attempt.id}/submit`, { reason: 'manual' });
    assert.equal(sub.status, 200);
    return { studentId, client, attemptId: attempt.id as string };
  }
  const trashIds = async () => (await admin.get('/api/admin/trash')).body.items as any[];

  it('restores a deleted participant together with their attempts, then refuses a second restore', async () => {
    const quizId = await createAndStartQuiz('Trash Quiz A');
    const { studentId } = await submittedAttempt(quizId, 'TR-1', 'TRR-1', '192.168.20.1');
    const before = (await admin.get(`/api/admin/attempts?quizId=${quizId}&search=TR-1`)).body.attempts[0];

    const del = await admin.del(`/api/admin/students/${studentId}`);
    assert.equal(del.status, 200);
    assert.ok(del.body.trashId);
    const roster = await admin.get('/api/admin/students');
    assert.ok(!roster.body.students.some((x: any) => x.specialId === 'TR-1'));
    assert.equal((await admin.get(`/api/admin/attempts?quizId=${quizId}&search=TR-1`)).body.total, 0);
    const item = (await trashIds()).find((t) => t.id === del.body.trashId);
    assert.equal(item.kind, 'participant');
    assert.match(item.detail, /1 attempt/);

    const restored = await admin.post(`/api/admin/trash/${del.body.trashId}/restore`);
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    const after = (await admin.get(`/api/admin/attempts?quizId=${quizId}&search=TR-1`)).body.attempts[0];
    assert.equal(after.id, before.id);
    assert.equal(after.score, before.score);
    assert.equal(after.status, before.status);
    const back = (await admin.get('/api/admin/students')).body.students.find((x: any) => x.specialId === 'TR-1');
    assert.equal(back.id, studentId, 'restored participant keeps its original id');
    assert.equal(back.stats.submittedCount, 1);
    // The participant can sign in again with the original receipt number.
    assert.equal((await studentLogin('192.168.20.2', 'TR-1', 'TRR-1')).res.status, 200);

    assert.equal((await admin.post(`/api/admin/trash/${del.body.trashId}/restore`)).status, 404);
  });

  it('restores a deleted quiz channel with all of its attempts', async () => {
    const quizId = await createAndStartQuiz('Trash Quiz B');
    await submittedAttempt(quizId, 'TR-2', 'TRR-2', '192.168.20.3');
    await submittedAttempt(quizId, 'TR-3', 'TRR-3', '192.168.20.4');
    const del = await admin.del(`/api/admin/quizzes/${quizId}`);
    assert.equal(del.status, 200);
    assert.ok(!(await admin.get('/api/admin/quizzes')).body.quizzes.some((q: any) => q.id === quizId));
    const item = (await trashIds()).find((t) => t.id === del.body.trashId);
    assert.match(item.detail, /2 attempts/);

    assert.equal((await admin.post(`/api/admin/trash/${del.body.trashId}/restore`)).status, 200);
    const quizzes = (await admin.get('/api/admin/quizzes')).body.quizzes;
    const q = quizzes.find((x: any) => x.id === quizId);
    assert.ok(q);
    assert.equal(q.stats.submittedCount, 2);
    assert.equal(q.questions.length, 3, 'question bank is still attached after restore');
  });

  it('un-resets an attempt, but refuses when the participant has since started a new one', async () => {
    const quizId = await createAndStartQuiz('Trash Quiz C');
    const { attemptId, client } = await submittedAttempt(quizId, 'TR-4', 'TRR-4', '192.168.20.5');

    const reset = await admin.del(`/api/admin/attempts/${attemptId}`);
    assert.equal(reset.status, 200);
    const undo = await admin.post(`/api/admin/trash/${reset.body.trashId}/restore`);
    assert.equal(undo.status, 200);
    assert.equal((await admin.get(`/api/admin/attempts?quizId=${quizId}&search=TR-4`)).body.total, 1);

    // Reset again; this time the participant retakes before the admin changes their mind.
    const reset2 = await admin.del(`/api/admin/attempts/${attemptId}`);
    const fresh = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    const conflict = await admin.post(`/api/admin/trash/${reset2.body.trashId}/restore`);
    assert.equal(conflict.status, 409);
    assert.match(conflict.body.error, /newer attempt/i);
    assert.ok((await trashIds()).some((t) => t.id === reset2.body.trashId), 'failed restore leaves the item in Trash');
  });

  it('reports clear conflicts: duplicate Participant ID and missing parent quiz', async () => {
    const quizId = await createAndStartQuiz('Trash Quiz D');
    const { studentId } = await submittedAttempt(quizId, 'TR-5', 'TRR-5', '192.168.20.6');
    const delStudent = await admin.del(`/api/admin/students/${studentId}`);
    await addParticipant('TR-5', 'OTHER-RECEIPT'); // someone re-registers the same ID
    const dup = await admin.post(`/api/admin/trash/${delStudent.body.trashId}/restore`);
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /same Participant ID/i);

    // Free the ID again, delete the quiz, and try to bring the participant (with attempts) back.
    const clash = (await admin.get('/api/admin/students')).body.students.find((x: any) => x.specialId === 'TR-5');
    await admin.del(`/api/admin/students/${clash.id}`);
    await admin.del(`/api/admin/quizzes/${quizId}`);
    const orphan = await admin.post(`/api/admin/trash/${delStudent.body.trashId}/restore`);
    assert.equal(orphan.status, 409);
    assert.match(orphan.body.error, /no longer exists/i);
  });

  it('permanently deletes on request and records restore/purge in the audit log', async () => {
    const sid = await addParticipant('TR-6', 'TRR-6');
    const del = await admin.del(`/api/admin/students/${sid}`);
    assert.equal((await admin.del(`/api/admin/trash/${del.body.trashId}`)).status, 200);
    assert.ok(!(await trashIds()).some((t) => t.id === del.body.trashId));
    assert.equal((await admin.post(`/api/admin/trash/${del.body.trashId}/restore`)).status, 404);
    assert.equal((await admin.del(`/api/admin/trash/${del.body.trashId}`)).status, 404);
    const actions = new Set((await admin.get('/api/admin/audit-logs?limit=500')).body.logs.map((l: any) => l.action));
    assert.ok(actions.has('TRASH_RESTORED'));
    assert.ok(actions.has('TRASH_PURGED'));
  });

  it('requires admin rights for every trash endpoint', async () => {
    const anon = new Client(server.base, '10.9.9.9');
    assert.equal((await anon.get('/api/admin/trash')).status, 401);
    assert.equal((await anon.post('/api/admin/trash/x/restore')).status, 401);
    assert.equal((await anon.del('/api/admin/trash/x')).status, 401);
  });
});

describe('audit trail', () => {
  it('records administrator actions without sensitive values', async () => {
    const sid = await addParticipant('AUD-1', 'SECRET-RECEIPT-VALUE', { pin: '987654' });
    await admin.put(`/api/admin/students/${sid}`, { name: 'Audited Person', pin: '123456', receiptNumber: 'NEW-SECRET-RECEIPT' });
    const q = await admin.post('/api/admin/quizzes', { title: 'To Delete', subject: 'General', questions: QUESTIONS, questionBankFile: 'todelete.json' });
    assert.equal(q.status, 201);
    const del = await admin.del(`/api/admin/quizzes/${q.body.quiz.id}`);
    assert.equal(del.status, 200);
    const delStudent = await admin.del(`/api/admin/students/${sid}`);
    assert.equal(delStudent.status, 200);

    const logs = await admin.get('/api/admin/audit-logs?limit=500');
    const actions = new Set(logs.body.logs.map((l: any) => l.action));
    for (const expected of [
      'ADMIN_LOGIN',
      'ADMIN_LOGIN_FAILED',
      'PARTICIPANT_CREATED',
      'PARTICIPANT_UPDATED',
      'PARTICIPANT_DELETED',
      'PARTICIPANTS_IMPORTED',
      'QUIZ_CREATED',
      'QUIZ_DELETED',
      'QUIZ_CHANNEL_STARTED',
    ]) {
      assert.ok(actions.has(expected), `missing audit action ${expected}`);
    }
    const dump = JSON.stringify(logs.body);
    assert.ok(!dump.includes('SECRET-RECEIPT-VALUE'));
    assert.ok(!dump.includes('NEW-SECRET-RECEIPT'));
    assert.ok(!dump.includes('987654') && !dump.includes('123456'));
  });
});

describe('custom JSON bank normalization & difficulty grading', () => {
  it('maps easy/medium/hard/challenging, resolves text/letter/1-based answers, and grades accurately with negative marking', async () => {
    const { resolveCorrectOptionIndex, normalizeDifficultyTier } = await import('../server/questionBank.ts');
    const { getQuestionMarks, createDefaultQuizConfig } = await import('../server/quizConfig.ts');

    // Tier aliases
    assert.equal(normalizeDifficultyTier('easy'), 'basic');
    assert.equal(normalizeDifficultyTier('medium'), 'intermediate');
    assert.equal(normalizeDifficultyTier('hard'), 'hard');
    assert.equal(normalizeDifficultyTier('challenging'), 'very_hard');

    // Answer formats
    assert.equal(resolveCorrectOptionIndex({ answer: 'Paris' }, ['Berlin', 'Paris', 'Rome', 'Madrid']), 1);
    assert.equal(resolveCorrectOptionIndex({ correctAnswer: 'c' }, ['A1', 'B1', 'C1', 'D1']), 2);
    assert.equal(resolveCorrectOptionIndex({ answer: 4 }, ['W', 'X', 'Y', 'Z']), 3);
    assert.equal(resolveCorrectOptionIndex({ correctOptionIndex: 2 }, ['W', 'X', 'Y', 'Z']), 2);

    // Difficulty-weighted marks with negative marking ON & unansweredMarks = 0
    const cfg = createDefaultQuizConfig({ showResultsAfterSubmit: true });
    cfg.marking.mode = 'difficulty';
    cfg.marking.negativeMarkingEnabled = true;
    cfg.marking.unansweredMarks = 0;
    cfg.marking.byDifficulty = {
      basic: { positive: 1, negative: 0.25 },
      intermediate: { positive: 2, negative: 0.5 },
      hard: { positive: 3, negative: 1 },
      very_hard: { positive: 4, negative: 1 },
    };

    const sampleQuestions = [
      { id: 'c1', prompt: 'E1', options: ['a', 'b', 'c', 'd'], correctOptionIndex: 1, points: 1, difficulty: 'easy' as const, difficultyTier: 'basic' as const, category: 'G', setId: 's', sourceFile: 's.json' },
      { id: 'c2', prompt: 'M1', options: ['a', 'b', 'c', 'd'], correctOptionIndex: 2, points: 2, difficulty: 'medium' as const, difficultyTier: 'intermediate' as const, category: 'G', setId: 's', sourceFile: 's.json' },
      { id: 'c3', prompt: 'H1', options: ['a', 'b', 'c', 'd'], correctOptionIndex: 3, points: 3, difficulty: 'hard' as const, difficultyTier: 'hard' as const, category: 'G', setId: 's', sourceFile: 's.json' },
      { id: 'c4', prompt: 'C1', options: ['a', 'b', 'c', 'd'], correctOptionIndex: 0, points: 4, difficulty: 'challenging' as const, difficultyTier: 'very_hard' as const, category: 'G', setId: 's', sourceFile: 's.json' },
      { id: 'c5', prompt: 'E2', options: ['a', 'b', 'c', 'd'], correctOptionIndex: 0, points: 1, difficulty: 'easy' as const, difficultyTier: 'basic' as const, category: 'G', setId: 's', sourceFile: 's.json' },
    ];
    // Simulate: c1 correct (+1), c2 correct (+2), c3 WRONG (-1), c4 correct (+4), c5 unanswered (0) => 6
    const simulatedAnswers: Record<string, number | undefined> = { c1: 1, c2: 2, c3: 0, c4: 0 };
    let total = 0;
    for (const q of sampleQuestions) {
      const m = getQuestionMarks(q, cfg.marking);
      const sel = simulatedAnswers[q.id];
      if (typeof sel !== 'number') total += m.unanswered;
      else if (sel === q.correctOptionIndex) total += m.positive;
      else total -= m.negative;
    }
    assert.equal(total, 6);

    // End-to-end HTTP grading through createAndStartQuiz with shuffled options & showResultsAfterSubmit ON
    const bankFile = `custom_score_${Math.random().toString(36).slice(2, 8)}.json`;
    const created = await admin.post('/api/admin/quizzes', {
      title: 'Custom Difficulty Scoring Test',
      subject: 'General',
      durationMinutes: 30,
      questionBankFile: bankFile,
      questions: [
        { id: 'cs1', prompt: 'Q Easy', options: ['1', '2', '3', '4'], correctOptionIndex: 1, points: 1, difficulty: 'easy' },
        { id: 'cs2', prompt: 'Q Med', options: ['w', 'x', 'y', 'z'], correctOptionIndex: 2, points: 2, difficulty: 'medium' },
        { id: 'cs3', prompt: 'Q Hard', options: ['p', 'q', 'r', 's'], correctOptionIndex: 3, points: 3, difficulty: 'hard' },
        { id: 'cs4', prompt: 'Q Chal', options: ['aa', 'bb', 'cc', 'dd'], correctOptionIndex: 0, points: 4, difficulty: 'very_hard' },
      ],
      config: {
        retrieval: {
          mode: 'difficulty_balanced',
          selectedFiles: [bankFile],
          questionCount: 4,
          difficultyCounts: { basic: 1, intermediate: 1, hard: 1, very_hard: 1 },
        },
        marking: cfg.marking,
        features: { shuffleQuestions: true, shuffleOptions: true, displayMarksAfterSubmit: true, cancelOnTabSwitch: false },
        schedule: { startAtUtc: iso(-60_000), globalDeadlineUtc: iso(3_600_000) },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const qid = created.body.quiz.id as string;
    assert.equal((await admin.put(`/api/admin/quizzes/${qid}/start`)).status, 200);
    await addParticipant('SCORE-1', 'SC-1');
    const { client } = await studentLogin('192.168.1.99', 'SCORE-1', 'SC-1');
    const started = await client.post(`/api/student/quizzes/${qid}/start`, { acknowledgedInstructions: true });
    assert.equal(started.status, 201);
    const attId = started.body.attempt.id as string;
    const keyMap: Record<string, string> = { 'Q Easy': '2', 'Q Med': 'y', 'Q Hard': 's', 'Q Chal': 'aa' };
    for (const q of started.body.attempt.questions as Array<{ id: string; prompt: string; options: string[] }>) {
      if (q.prompt === 'Q Hard') continue; // leave blank => 0 (no negative)
      const correctDispIdx = q.options.indexOf(keyMap[q.prompt]);
      assert.ok(correctDispIdx >= 0);
      assert.equal((await client.put(`/api/student/attempts/${attId}/answer`, { questionId: q.id, selectedOptionIndex: correctDispIdx })).status, 200);
    }
    const sub = await client.post(`/api/student/attempts/${attId}/submit`, { reason: 'manual' });
    assert.equal(sub.status, 200);
    assert.equal(sub.body.attempt.score, 7); // +1 easy + 2 medium + 4 very_hard + 0 unanswered hard
    assert.equal(sub.body.attempt.totalPoints, 10);
  });
});

describe('production configuration guard', () => {
  function runProd(env: Record<string, string | undefined>): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve) => {
      const merged: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production', PORT: '0', DB_PATH: ':memory:', DB_DRIVER: 'sqlite', NODE_NO_WARNINGS: '1', ...env };
      // Use empty string instead of delete so dotenv.config() in the child process does not
      // re-populate the value from the committed .env file (dotenv never overrides existing vars).
      for (const [k, v] of Object.entries(env)) if (v === undefined) merged[k] = '';
      const proc = spawn(process.execPath, ['server.ts'], { cwd: path.resolve(import.meta.dirname, '..'), env: merged });
      let out = '';
      proc.stdout.on('data', (d) => (out += d));
      proc.stderr.on('data', (d) => (out += d));
      const killer = setTimeout(() => proc.kill('SIGKILL'), 10_000);
      proc.on('exit', (code) => {
        clearTimeout(killer);
        resolve({ code, out });
      });
    });
  }

  it('refuses to start in production without an administrator passcode', async () => {
    const r = await runProd({ ADMIN_PASSCODE: undefined });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /ADMIN_PASSCODE is not set/);
  });

  it('refuses weak or placeholder passcodes in production', async () => {
    const weak = await runProd({ ADMIN_PASSCODE: 'password' });
    assert.notEqual(weak.code, 0);
    const placeholder = await runProd({ ADMIN_PASSCODE: 'MY_ADMIN_PASSCODE' });
    assert.notEqual(placeholder.code, 0);
  });
});
