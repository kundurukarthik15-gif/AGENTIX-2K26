import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client, adminClient, sleep, startServer, type TestServer } from './helpers.ts';

const BANK_FILE = path.resolve(import.meta.dirname, '..', 'server', 'question-banks', 'agentix_ai_bank.json');
const bank = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8')) as {
  questions: Array<{ id: string; options: string[]; correctOptionIndex: number; difficulty: string }>;
};
const byId = new Map(bank.questions.map((q) => [q.id, q]));
const POINTS: Record<string, number> = { basic: 1, intermediate: 2, hard: 3, very_hard: 4 };

let server: TestServer;
let admin: Client;
let quizId: string;

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

before(async () => {
  server = await startServer({}, { copyBanks: [BANK_FILE] });
  admin = await adminClient(server.base, '10.50.0.1');
  const created = await admin.post('/api/admin/quizzes', {
    title: 'AGENTIX Championship Round',
    subject: 'Artificial Intelligence & Data Science',
    durationMinutes: 45,
    questionBankFile: 'agentix_ai_bank.json',
    config: {
      retrieval: {
        mode: 'difficulty_balanced',
        questionCount: 30,
        difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 5 },
        selectedFiles: ['agentix_ai_bank.json'],
      },
      marking: {
        mode: 'difficulty',
        byDifficulty: {
          basic: { positive: 1, negative: 0 },
          intermediate: { positive: 2, negative: 0 },
          hard: { positive: 3, negative: 0 },
          very_hard: { positive: 4, negative: 0 },
        },
      },
      features: { shuffleQuestions: true, shuffleOptions: true, maxViolations: 5, cancelOnTabSwitch: false },
      schedule: { startAtUtc: iso(-60_000), globalDeadlineUtc: iso(3_600_000) },
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  quizId = created.body.quiz.id;
  const started = await admin.put(`/api/admin/quizzes/${quizId}/start`);
  assert.equal(started.status, 200, JSON.stringify(started.body));
});

after(async () => {
  await server.stop();
});

interface Taker {
  index: number;
  specialId: string;
  client: Client;
  attemptId: string;
  questions: Array<{ id: string; options: string[]; difficultyTier?: string; points: number }>;
  expectedScore: number;
  tierCorrect: Record<string, number>;
}

async function signIn(index: number): Promise<Taker> {
  const specialId = `CH-${String(index).padStart(3, '0')}`;
  const created = await admin.post('/api/admin/students', { specialId, name: `Contestant ${index}`, receiptNumber: `CHR-${index}` });
  assert.equal(created.status, 201);
  const client = new Client(server.base, '10.60.0.1'); // whole class shares one IP
  assert.equal((await client.post('/api/auth/student/login', { specialId, receiptNumber: `CHR-${index}` })).status, 200);
  const start = await client.post(`/api/student/quizzes/${quizId}/start`, { acknowledgedInstructions: true });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  return {
    index,
    specialId,
    client,
    attemptId: start.body.attempt.id,
    questions: start.body.attempt.questions,
    expectedScore: 0,
    tierCorrect: { basic: 0, intermediate: 0, hard: 0, very_hard: 0 },
  };
}

/** Answers every question; `shouldBeCorrect(n, tier)` decides per question. Records what the score must be. */
async function answerAll(t: Taker, shouldBeCorrect: (n: number, tier: string) => boolean) {
  for (let n = 0; n < t.questions.length; n += 1) {
    const q = t.questions[n];
    const source = byId.get(q.id)!;
    const correctText = source.options[source.correctOptionIndex];
    const correctDisplayed = q.options.indexOf(correctText);
    assert.ok(correctDisplayed >= 0);
    const right = shouldBeCorrect(n, source.difficulty);
    const chosen = right ? correctDisplayed : (correctDisplayed + 1) % q.options.length;
    const res = await t.client.put(`/api/student/attempts/${t.attemptId}/answer`, { questionId: q.id, selectedOptionIndex: chosen });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    if (right) {
      t.expectedScore += POINTS[source.difficulty];
      t.tierCorrect[source.difficulty] += 1;
    }
  }
}

const submit = async (t: Taker) => {
  const res = await t.client.post(`/api/student/attempts/${t.attemptId}/submit`, { reason: 'manual' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
};

describe('championship exam: auto selection, auto evaluation, winner and runners-up', () => {
  const takers: Taker[] = [];

  it('delivers a 10/10/5/5 paper of 30 distinct questions to every participant, without leaking answers', async () => {
    for (let i = 0; i < 16; i += 1) takers.push(await signIn(i));
    const signatures = new Set<string>();
    for (const t of takers) {
      assert.equal(t.questions.length, 30);
      assert.equal(new Set(t.questions.map((q) => q.id)).size, 30);
      const per: Record<string, number> = { basic: 0, intermediate: 0, hard: 0, very_hard: 0 };
      for (const q of t.questions) per[byId.get(q.id)!.difficulty] += 1;
      assert.deepEqual(per, { basic: 10, intermediate: 10, hard: 5, very_hard: 5 }, `contestant ${t.index}`);
      assert.equal(
        t.questions.reduce((s, q) => s + q.points, 0),
        65,
        'every participant must have the same maximum marks'
      );
      signatures.add(t.questions.map((q) => q.id).sort().join(','));
    }
    assert.equal(signatures.size, 16, 'participants received identical papers');
    const wire = JSON.stringify(takers.map((t) => t.questions));
    assert.ok(!wire.includes('correctOptionIndex') && !wire.includes('explanation'));
  });

  it('grades everything automatically and ranks winner, first and second runner-up correctly', async () => {
    // 0: perfect and fast.  1: perfect but 2+ seconds slower (tie on score, decided by time).
    // 2: misses exactly one BASIC question (64).  3..15: random-ish performances.
    await answerAll(takers[0], () => true);
    await submit(takers[0]);

    await answerAll(takers[1], () => true);
    await sleep(2300);
    await submit(takers[1]);

    let missed = false;
    await answerAll(takers[2], (_n, tier) => {
      if (!missed && tier === 'basic') {
        missed = true;
        return false;
      }
      return true;
    });
    await submit(takers[2]);

    for (let i = 3; i < takers.length; i += 1) {
      await answerAll(takers[i], (n, tier) => (n * 7 + i * 13 + tier.length) % 10 < 4 + (i % 4));
      if (i === 5) {
        const v = await takers[i].client.post(`/api/student/attempts/${takers[i].attemptId}/violation`, { type: 'TAB_SWITCH', detail: 'test' });
        assert.equal(v.status, 200);
      }
      await submit(takers[i]);
    }

    const board = await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`);
    assert.equal(board.status, 200);
    const rows = board.body.leaderboard as any[];
    assert.equal(rows.length, 16);

    // Server-side auto evaluation equals an independent computation for EVERY participant.
    for (const t of takers) {
      const row = rows.find((r) => r.specialId === t.specialId);
      assert.equal(row.score, t.expectedScore, `${t.specialId} score`);
      assert.equal(row.totalPoints, 65);
      for (const tier of ['basic', 'intermediate', 'hard', 'very_hard']) {
        assert.equal(row.tiers[tier].correct, t.tierCorrect[tier], `${t.specialId} ${tier}`);
        assert.equal(row.tiers[tier].correct + row.tiers[tier].wrong + row.tiers[tier].unanswered, row.tiers[tier].total);
      }
    }

    // Winner and runners-up.
    assert.deepEqual(
      rows.slice(0, 3).map((r) => r.specialId),
      [takers[0].specialId, takers[1].specialId, takers[2].specialId]
    );
    assert.deepEqual(rows.slice(0, 3).map((r) => r.title), ['winner', 'first_runner_up', 'second_runner_up']);
    assert.ok(rows.slice(3).every((r) => r.title === null));
    assert.deepEqual(rows.map((r) => r.rank), rows.map((_, i) => i + 1));

    // Tie on 65 points is broken by time, and the board says so.
    assert.equal(rows[0].score, 65);
    assert.equal(rows[1].score, 65);
    assert.ok(rows[1].elapsedSeconds >= rows[0].elapsedSeconds + 2);
    assert.equal(rows[0].tiedOnScore, true);
    assert.equal(rows[1].tiedOnScore, true);
    assert.equal(rows[1].decidedBy, 'time');
    assert.equal(rows[0].decidedBy, null);

    // Runner-up two lost exactly one basic mark; the breakdown shows where.
    assert.equal(rows[2].score, 64);
    assert.equal(rows[2].decidedBy, 'score');
    assert.equal(rows[2].tiers.basic.correct, 9);
    assert.equal(rows[2].tiers.very_hard.correct, 5);
    assert.equal(rows[2].tiedOnScore, false);

    // Scores never increase down the table.
    for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i - 1].score >= rows[i].score);

    // The participant with a violation is flagged so the admin can review before announcing.
    const flagged = rows.find((r) => r.specialId === takers[5].specialId);
    assert.equal(flagged.flagged, true);
    assert.equal(flagged.violationCount, 1);
    assert.equal(rows[0].flagged, false);
  });

  it('never serves stale standings: new finishers and edits appear immediately despite caching', async () => {
    const before = (await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`)).body.leaderboard as any[];
    assert.equal(before.length, 16);
    // Repeated reads return the same (cached) standings...
    const again = (await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`)).body.leaderboard as any[];
    assert.deepEqual(again.map((r) => r.attemptId), before.map((r) => r.attemptId));

    // ...but renaming a participant shows up on the very next read.
    const roster = (await admin.get('/api/admin/students')).body.students as any[];
    const target = roster.find((r) => r.specialId === takers[3].specialId);
    assert.equal((await admin.put(`/api/admin/students/${target.id}`, { name: 'Renamed Contestant' })).status, 200);
    const renamed = (await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`)).body.leaderboard as any[];
    assert.equal(renamed.find((r) => r.specialId === takers[3].specialId).name, 'Renamed Contestant');

    // A brand-new perfect, fast finisher is ranked straight away, pushing everyone else down.
    const late = await signIn(99);
    await answerAll(late, () => true);
    await submit(late);
    const after = (await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`)).body.leaderboard as any[];
    assert.equal(after.length, 17);
    const lateRow = after.find((r) => r.specialId === late.specialId);
    assert.equal(lateRow.score, 65);
    assert.ok(lateRow.rank <= 2, `a perfect score must rank in the top two, got ${lateRow.rank}`);
    assert.deepEqual(after.map((r) => r.rank), after.map((_, i) => i + 1));
    assert.equal(after.filter((r) => r.title).length, 3);
  });

  it('pages the standings: a limit returns just the top entries but reports the full count', async () => {
    const top = await admin.get(`/api/admin/quizzes/${quizId}/leaderboard?limit=5`);
    assert.equal(top.body.leaderboard.length, 5);
    assert.equal(top.body.totalRanked, 17);
    assert.deepEqual(top.body.leaderboard.map((r: any) => r.rank), [1, 2, 3, 4, 5]);
    assert.equal(top.body.inProgressTotal, 0);
    const all = await admin.get(`/api/admin/quizzes/${quizId}/leaderboard?limit=5000`);
    assert.equal(all.body.leaderboard.length, 17);
    // default is the top 100, which covers this whole class
    const dflt = await admin.get(`/api/admin/quizzes/${quizId}/leaderboard`);
    assert.equal(dflt.body.leaderboard.length, 17);
  });

  it('keeps the standings admin-only', async () => {
    assert.equal((await takers[0].client.get(`/api/admin/quizzes/${quizId}/leaderboard`)).status, 403);
    assert.equal((await takers[0].client.get(`/api/student/quizzes/${quizId}/leaderboard`)).status, 403);
  });

  it('refuses to launch a paper the bank cannot support', async () => {
    const created = await admin.post('/api/admin/quizzes', {
      title: 'Impossible Paper',
      subject: 'General',
      questionBankFile: 'agentix_ai_bank.json',
      config: {
        retrieval: {
          mode: 'difficulty_balanced',
          questionCount: 400,
          difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 200 },
          selectedFiles: ['agentix_ai_bank.json'],
        },
        marking: { mode: 'difficulty' },
        schedule: { startAtUtc: iso(-60_000), globalDeadlineUtc: iso(3_600_000) },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const start = await admin.put(`/api/admin/quizzes/${created.body.quiz.id}/start`);
    assert.equal(start.status, 400);
    assert.match(start.body.error, /Insufficient Very Hard questions/);
  });
});
