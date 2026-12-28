/**
 * Builds the shippable question bank JSON from the human-editable sources in content/questions/*.txt
 *
 *   node scripts/build-question-bank.ts            build + validate  -> server/question-banks/agentix_ai_bank.json
 *   node scripts/build-question-bank.ts --check    validate only (used by the test suite / CI)
 *
 * Source line format (one question per line, '|' separated, the CORRECT answer is always written first;
 * the builder shuffles option positions with a seeded RNG so the key is spread evenly over A-D):
 *
 *   B|Question text?|Correct answer|Wrong 1|Wrong 2|Wrong 3
 *
 * Tier codes: B = basic, I = intermediate, H = hard, V = very hard.
 * File header lines:  "# topic: Machine Learning"  and  "# prefix: ml"  (ids become ml_001, ml_002, ...).
 * IDs come from line order, so ONLY APPEND new questions; never reorder or delete lines after an exam began.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC_DIR = path.join(ROOT, 'content', 'questions');
const OUT_FILE = path.join(ROOT, 'server', 'question-banks', 'agentix_ai_bank.json');
const CHECK_ONLY = process.argv.includes('--check');

export const TIERS = { B: 'basic', I: 'intermediate', H: 'hard', V: 'very_hard' } as const;
export const EXPECTED = { basic: 300, intermediate: 350, hard: 200, very_hard: 150 } as const;
const POINTS = { basic: 1, intermediate: 2, hard: 3, very_hard: 4 } as const;

type Tier = (typeof TIERS)[keyof typeof TIERS];
interface Built {
  id: string;
  prompt: string;
  options: string[];
  correctOptionIndex: number;
  points: number;
  difficulty: Tier;
  category: string;
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildBank(): { questions: Built[]; problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  const questions: Built[] = [];
  const seenPrompts = new Map<string, string>();
  const files = fs.existsSync(SRC_DIR) ? fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.txt')).sort() : [];
  if (files.length === 0) problems.push(`No source files found in ${SRC_DIR}`);

  for (const file of files) {
    const lines = fs.readFileSync(path.join(SRC_DIR, file), 'utf8').split(/\r?\n/);
    let topic = file.replace(/\.txt$/, '');
    let prefix = '';
    let n = 0;
    lines.forEach((raw, idx) => {
      const where = `${file}:${idx + 1}`;
      const line = raw.trim();
      if (!line) return;
      const meta = line.match(/^#\s*(topic|prefix)\s*:\s*(.+)$/i);
      if (meta) {
        if (meta[1].toLowerCase() === 'topic') topic = meta[2].trim();
        else prefix = meta[2].trim();
        return;
      }
      if (line.startsWith('#')) return;
      if (!prefix) {
        problems.push(`${where}: "# prefix:" header must come before the first question`);
        return;
      }
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length !== 6) {
        problems.push(`${where}: expected 6 '|' separated fields (tier|question|correct|w1|w2|w3), found ${parts.length}`);
        return;
      }
      const [code, prompt, correct, ...wrong] = parts;
      const tier = (TIERS as Record<string, Tier>)[code.toUpperCase()];
      if (!tier) {
        problems.push(`${where}: unknown tier "${code}" (use B, I, H or V)`);
        return;
      }
      n += 1;
      const id = `${prefix}_${String(n).padStart(3, '0')}`;
      const all = [correct, ...wrong];
      if (all.some((o) => !o)) problems.push(`${where}: empty option`);
      if (!prompt) problems.push(`${where}: empty question`);
      if (new Set(all.map((o) => o.toLowerCase())).size !== all.length) problems.push(`${where}: duplicate options`);
      if (all.some((o) => /^(all|none) of the above$/i.test(o))) problems.push(`${where}: avoid "all/none of the above"`);
      const key = prompt.toLowerCase().replace(/\s+/g, ' ');
      if (seenPrompts.has(key)) problems.push(`${where}: duplicate question (also at ${seenPrompts.get(key)})`);
      else seenPrompts.set(key, where);

      // seeded shuffle so the correct answer is spread evenly over positions
      const rnd = mulberry32(hashSeed(id));
      const order = [0, 1, 2, 3];
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rnd() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const options = order.map((k) => all[k]);
      questions.push({
        id,
        prompt,
        options,
        correctOptionIndex: order.indexOf(0),
        points: POINTS[tier],
        difficulty: tier,
        category: topic,
      });
    });
  }

  // ---- bank-level validation ----
  const ids = new Set<string>();
  for (const q of questions) {
    if (ids.has(q.id)) problems.push(`duplicate id ${q.id}`);
    ids.add(q.id);
  }
  const counts: Record<string, number> = { basic: 0, intermediate: 0, hard: 0, very_hard: 0 };
  for (const q of questions) counts[q.difficulty] += 1;
  for (const tier of Object.keys(EXPECTED) as Tier[]) {
    if (counts[tier] !== EXPECTED[tier]) problems.push(`tier ${tier}: have ${counts[tier]}, need exactly ${EXPECTED[tier]}`);
  }
  const longest = questions.filter((q) => {
    const lens = q.options.map((o) => o.length);
    const max = Math.max(...lens);
    return lens.filter((l) => l === max).length === 1 && q.options[q.correctOptionIndex].length === max;
  }).length;
  const longestShare = questions.length ? longest / questions.length : 0;
  if (longestShare > 0.4) warnings.push(`correct answer is the single longest option in ${(longestShare * 100).toFixed(0)}% of questions (aim < 40%)`);
  const pos = [0, 0, 0, 0];
  for (const q of questions) pos[q.correctOptionIndex] += 1;
  return { questions, problems, warnings: [...warnings, `answer position spread A/B/C/D = ${pos.join(' / ')}`] };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { questions, problems, warnings } = buildBank();
  const byTopic = new Map<string, number>();
  for (const q of questions) byTopic.set(q.category, (byTopic.get(q.category) || 0) + 1);
  console.log(`Questions: ${questions.length}`);
  for (const [t, c] of byTopic) console.log(`  ${t.padEnd(44)} ${c}`);
  const counts: Record<string, number> = {};
  for (const q of questions) counts[q.difficulty] = (counts[q.difficulty] || 0) + 1;
  console.log('Tiers:', JSON.stringify(counts), '(target', JSON.stringify(EXPECTED) + ')');
  warnings.forEach((w) => console.log('note:', w));
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):`);
    problems.slice(0, 60).forEach((p) => console.error(' -', p));
    process.exit(1);
  }
  if (!CHECK_ONLY) {
    const bank = {
      setId: 'agentix_ai_bank',
      title: 'AGENTIX 2K26 — AI Quiz Championship Question Bank',
      subject: 'Artificial Intelligence & Data Science',
      description: '1,000 MCQs: 300 basic, 350 intermediate, 200 hard, 150 very hard.',
      allocateCount: null,
      questions: questions.map((q) => ({ ...q })),
    };
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify(bank, null, 2) + '\n');
    console.log(`\nWrote ${path.relative(ROOT, OUT_FILE)}`);
  } else {
    console.log('\nValidation passed.');
  }
}
