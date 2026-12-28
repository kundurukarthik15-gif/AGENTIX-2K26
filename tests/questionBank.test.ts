import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildBank, EXPECTED } from '../scripts/build-question-bank.ts';
import os from 'node:os';
import { BUNDLED_BANKS_DIR, QuestionBankStore, DIFFICULTY_TIERS, seedBundledQuestionBanks } from '../server/questionBank.ts';
import {
  STANDARD_CHAMPIONSHIP_FORMAT,
  computeMarkingBounds,
  createDefaultQuizConfig,
  expectedQuestionCount,
  normalizeQuizConfig,
  selectQuestionsForAttempt,
  validateChannelConfig,
} from '../server/quizConfig.ts';

const BANK_DIR = path.resolve(import.meta.dirname, '..', 'server', 'question-banks');
const BANK_FILE = path.join(BANK_DIR, 'agentix_ai_bank.json');

function championshipConfig(overrides: Record<string, unknown> = {}) {
  const base = createDefaultQuizConfig({ questionBankFile: 'agentix_ai_bank.json' });
  return normalizeQuizConfig(
    {
      retrieval: {
        mode: 'difficulty_balanced',
        questionCount: STANDARD_CHAMPIONSHIP_FORMAT.questionCount,
        difficultyCounts: STANDARD_CHAMPIONSHIP_FORMAT.difficultyCounts,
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
      ...overrides,
    },
    base
  );
}

describe('the shipped 1,000-question championship bank', () => {
  let banks: ReturnType<QuestionBankStore['loadAll']>;
  before(() => {
    process.env.QUESTION_BANKS_DIR = BANK_DIR;
    banks = new QuestionBankStore().loadAll().filter((b) => b.filename === 'agentix_ai_bank.json');
  });

  it('is exactly 300 basic, 350 intermediate, 200 hard and 150 very hard questions', () => {
    assert.equal(banks.length, 1);
    const counts: Record<string, number> = { basic: 0, intermediate: 0, hard: 0, very_hard: 0 };
    for (const q of banks[0].questions) counts[q.difficultyTier] += 1;
    assert.deepEqual(counts, EXPECTED);
    assert.equal(banks[0].questions.length, 1000);
  });

  it('passes every structural check and the committed JSON is not stale versus content/questions', () => {
    const built = buildBank();
    assert.deepEqual(built.problems, []);
    const onDisk = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8'));
    assert.deepEqual(
      onDisk.questions.map((q: any) => [q.id, q.prompt, q.options, q.correctOptionIndex, q.difficulty]),
      built.questions.map((q) => [q.id, q.prompt, q.options, q.correctOptionIndex, q.difficulty]),
      'run "node scripts/build-question-bank.ts" and commit the regenerated JSON'
    );
  });

  it('has well-formed, unambiguous questions', () => {
    const seen = new Set<string>();
    for (const q of banks[0].questions) {
      assert.equal(q.options.length, 4, q.id);
      assert.ok(q.correctOptionIndex >= 0 && q.correctOptionIndex < 4, q.id);
      assert.equal(new Set(q.options.map((o) => o.toLowerCase())).size, 4, `${q.id} has duplicate options`);
      assert.ok(!seen.has(q.prompt.toLowerCase()), `duplicate prompt ${q.id}`);
      seen.add(q.prompt.toLowerCase());
    }
  });

  it('does not let a test-taker win by always picking the longest option, or any fixed position', () => {
    const qs = banks[0].questions;
    const longest = qs.filter((q) => {
      const lens = q.options.map((o) => o.length);
      const c = lens[q.correctOptionIndex];
      return c > Math.max(...lens.filter((_, i) => i !== q.correctOptionIndex));
    }).length;
    assert.ok(longest / qs.length < 0.42, `longest-option strategy scores ${(100 * longest) / qs.length}%`);
    const positions = [0, 0, 0, 0];
    for (const q of qs) positions[q.correctOptionIndex] += 1;
    for (const n of positions) assert.ok(n > 200 && n < 300, `answer position spread ${positions.join('/')}`);
  });

  it('gives every participant exactly 30 questions: 10 basic, 10 intermediate, 5 hard, 5 very hard, with no repeats', () => {
    const config = championshipConfig();
    for (let i = 0; i < 300; i += 1) {
      const picked = selectQuestionsForAttempt(config, banks);
      assert.equal(picked.length, 30);
      assert.equal(new Set(picked.map((q) => q.id)).size, 30, 'a question was repeated within one paper');
      const per: Record<string, number> = { basic: 0, intermediate: 0, hard: 0, very_hard: 0 };
      for (const q of picked) per[q.difficultyTier] += 1;
      assert.deepEqual(per, { basic: 10, intermediate: 10, hard: 5, very_hard: 5 });
    }
  });

  it('draws different papers for different participants and eventually uses the whole bank', () => {
    const config = championshipConfig();
    const signatures = new Set<string>();
    const used = new Set<string>();
    for (let i = 0; i < 600; i += 1) {
      const picked = selectQuestionsForAttempt(config, banks);
      signatures.add(
        picked
          .map((q) => q.id)
          .sort()
          .join(',')
      );
      picked.forEach((q) => used.add(q.id));
    }
    assert.equal(signatures.size, 600, 'two participants received an identical paper');
    // 600 papers x 30 = 18,000 draws; the chance any given question is never drawn is negligible.
    assert.ok(used.size > 985, `only ${used.size} of 1000 questions were ever used`);
  });

  it('draws each tier uniformly (no question is favoured)', () => {
    const config = championshipConfig();
    const hits = new Map<string, number>();
    const rounds = 3000;
    for (let i = 0; i < rounds; i += 1) {
      for (const q of selectQuestionsForAttempt(config, banks)) hits.set(q.id, (hits.get(q.id) || 0) + 1);
    }
    for (const tier of DIFFICULTY_TIERS) {
      const poolIds = banks[0].questions.filter((q) => q.difficultyTier === tier).map((q) => q.id);
      const perPaper = STANDARD_CHAMPIONSHIP_FORMAT.difficultyCounts[tier];
      const expected = (rounds * perPaper) / poolIds.length;
      const counts = poolIds.map((id) => hits.get(id) || 0);
      const min = Math.min(...counts);
      const max = Math.max(...counts);
      // Allow ~5 standard deviations of binomial noise.
      const sd = Math.sqrt(expected * (1 - perPaper / poolIds.length));
      assert.ok(min > expected - 5 * sd && max < expected + 5 * sd, `${tier}: min ${min} max ${max} expected ${expected.toFixed(1)}`);
    }
  });

  it('orders a paper easy-to-hard when question shuffling is off, and mixes tiers when it is on', () => {
    const rank: Record<string, number> = { basic: 0, intermediate: 1, hard: 2, very_hard: 3 };
    const ordered = championshipConfig({ features: { shuffleQuestions: false } });
    const sequence = selectQuestionsForAttempt(ordered, banks).map((q) => rank[q.difficultyTier]);
    assert.deepEqual(sequence, [...sequence].sort((a, b) => a - b));
    const mixed = championshipConfig({ features: { shuffleQuestions: true } });
    let sawMixing = false;
    for (let i = 0; i < 20 && !sawMixing; i += 1) {
      const seq = selectQuestionsForAttempt(mixed, banks).map((q) => rank[q.difficultyTier]);
      sawMixing = seq.join() !== [...seq].sort((a, b) => a - b).join();
    }
    assert.ok(sawMixing);
  });

  it('gives every participant the same maximum marks (10x1 + 10x2 + 5x3 + 5x4 = 65)', () => {
    const config = championshipConfig();
    assert.equal(computeMarkingBounds(config).maxMarks, 65);
    assert.equal(expectedQuestionCount(config, 1000), 30);
  });

  it('refuses to start a paper when a tier has too few questions', () => {
    const tooMany = championshipConfig({
      retrieval: {
        mode: 'difficulty_balanced',
        difficultyCounts: { basic: 10, intermediate: 10, hard: 5, very_hard: 151 },
        selectedFiles: ['agentix_ai_bank.json'],
      },
    });
    const result = validateChannelConfig(tooMany, banks);
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.errors.some((e) => /Insufficient Very Hard.*requested 151, available 150/.test(e)), result.errors.join(' | '));
  });

  it('requires balanced selection for difficulty-weighted marking so papers stay comparable', () => {
    const bad = championshipConfig({ retrieval: { mode: 'entire_bank', questionCount: 30 } });
    const result = validateChannelConfig(bad, banks);
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.errors.some((e) => /Difficulty-based marking requires/.test(e)));
  });
});

describe('seeding the bundled bank into a data volume', () => {
  it('copies missing banks once and never overwrites files that already exist', () => {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-seed-'));
    const first = seedBundledQuestionBanks(BUNDLED_BANKS_DIR, target);
    assert.ok(first.includes('agentix_ai_bank.json'));
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(target, 'agentix_ai_bank.json'), 'utf8')).questions.length,
      1000
    );

    // An admin edits the seeded file; a restart must keep the edit.
    const edited = path.join(target, 'agentix_ai_bank.json');
    fs.writeFileSync(edited, JSON.stringify({ setId: 'agentix_ai_bank', questions: [] }));
    assert.deepEqual(seedBundledQuestionBanks(BUNDLED_BANKS_DIR, target), []);
    assert.equal(JSON.parse(fs.readFileSync(edited, 'utf8')).questions.length, 0);

    // Seeding into the bundled folder itself is a no-op.
    assert.deepEqual(seedBundledQuestionBanks(BUNDLED_BANKS_DIR, BUNDLED_BANKS_DIR), []);
    fs.rmSync(target, { recursive: true, force: true });
  });
});
