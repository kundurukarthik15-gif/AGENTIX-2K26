import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type QuestionDifficulty = 'easy' | 'medium' | 'hard' | 'challenging';
export type DifficultyTier = 'basic' | 'intermediate' | 'hard' | 'very_hard';

export const DIFFICULTY_TIERS: DifficultyTier[] = [
  'basic',
  'intermediate',
  'hard',
  'very_hard',
];

export interface BankQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctOptionIndex: number;
  points: number;
  difficulty: QuestionDifficulty;
  difficultyTier: DifficultyTier;
  category: string;
  setId: string;
  sourceFile: string;
  explanation?: string;
}

export interface QuestionBankFile {
  setId: string;
  title?: string;
  subject?: string;
  category?: string;
  description?: string;
  /** Optional number of questions allocated per participant (null/0 = all questions). */
  allocateCount?: number | null;
  questions: Array<
    Omit<BankQuestion, 'difficultyTier' | 'category' | 'setId' | 'sourceFile'> & {
      difficulty?: string;
      category?: string;
    }
  >;
}

export interface LoadedQuestionBank {
  filename: string;
  filePath: string;
  setId: string;
  title?: string;
  subject?: string;
  category?: string;
  description?: string;
  allocateCount: number | null;
  questions: BankQuestion[];
  questionById: Map<string, BankQuestion>;
  totalPoints: number;
  mtimeMs: number;
}

export interface PoolSummary {
  totalQuestions: number;
  bankVersion: string;
  byDifficulty: Record<DifficultyTier, number>;
  byCategory: Record<string, number>;
  bySet: Array<{ setId: string; title: string; count: number; files: string[] }>;
  byFile: Array<{
    filename: string;
    setId: string;
    title: string;
    subject: string;
    count: number;
    byDifficulty: Record<DifficultyTier, number>;
    categories: string[];
  }>;
}

const DEFAULT_BANKS_DIR = path.resolve(process.cwd(), 'server', 'question-banks');

export function getQuestionBanksDir(): string {
  const custom = process.env.QUESTION_BANKS_DIR?.trim();
  const dir = custom ? path.resolve(process.cwd(), custom) : DEFAULT_BANKS_DIR;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** Directory that ships question banks inside the application (read-only source for seeding). */
export const BUNDLED_BANKS_DIR = path.resolve(import.meta.dirname, 'question-banks');

/**
 * Copies bundled question banks into the active bank directory when it is a different folder (for example
 * a Docker data volume). Files that already exist are NEVER overwritten, so edits made in the admin UI or on
 * disk survive restarts and upgrades. Returns the names of the files that were copied.
 */
export function seedBundledQuestionBanks(bundledDir: string, targetDir: string): string[] {
  if (path.resolve(bundledDir) === path.resolve(targetDir) || !fs.existsSync(bundledDir)) return [];
  fs.mkdirSync(targetDir, { recursive: true });
  const copied: string[] = [];
  for (const entry of fs.readdirSync(bundledDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
    if (!SAFE_BANK_FILENAME_RE.test(entry.name)) continue;
    const dest = path.join(targetDir, entry.name);
    if (fs.existsSync(dest)) continue;
    fs.copyFileSync(path.join(bundledDir, entry.name), dest);
    copied.push(entry.name);
  }
  return copied;
}

const SAFE_BANK_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}\.json$/;

export function sanitizeBankFilename(raw: string): string {
  const trimmed = path.basename(raw.trim());
  const withExt = trimmed.toLowerCase().endsWith('.json') ? trimmed : `${trimmed}.json`;
  const normalized = withExt.replace(/[^a-zA-Z0-9_.-]/g, '_');
  if (!SAFE_BANK_FILENAME_RE.test(normalized)) {
    throw new Error('Invalid question bank filename.');
  }
  return normalized;
}

export function resolveSafeBankPath(filename: string): string {
  const baseDir = getQuestionBanksDir();
  const safeName = sanitizeBankFilename(filename);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Question bank path escapes allowed directory.');
  }
  return resolved;
}

export function normalizeDifficultyTier(raw: unknown): DifficultyTier {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (lower === 'basic' || lower === 'easy' || lower === 'beginner' || lower === 'level_1') {
      return 'basic';
    }
    if (lower === 'intermediate' || lower === 'medium' || lower === 'moderate' || lower === 'level_2') {
      return 'intermediate';
    }
    if (lower === 'hard' || lower === 'difficult' || lower === 'level_3') {
      return 'hard';
    }
    if (
      lower === 'very_hard' ||
      lower === 'veryhard' ||
      lower === 'challenging' ||
      lower === 'expert' ||
      lower === 'advanced' ||
      lower === 'level_4'
    ) {
      return 'very_hard';
    }
  }
  return 'intermediate';
}

function tierToLegacyDifficulty(tier: DifficultyTier): QuestionDifficulty {
  if (tier === 'basic') return 'easy';
  if (tier === 'hard' || tier === 'very_hard') return 'hard';
  return 'medium';
}

/**
 * Resolves a question's correct 0-based option index across standard and custom JSON bank formats:
 * - 0-based `correctOptionIndex` / `correct_option_index`
 * - `answer` / `correctAnswer` / `correct_answer` as exact option text, letter A–D, or 1-based index
 * Returns -1 when no valid match can be determined (callers validate or handle explicitly).
 */
export function resolveCorrectOptionIndex(
  raw: Record<string, unknown>,
  options: string[]
): number {
  if (options.length === 0) return -1;

  // 1. Explicit 0-based index fields
  const idxRaw = raw.correctOptionIndex ?? raw.correct_option_index;
  if (idxRaw !== undefined && idxRaw !== null && String(idxRaw).trim() !== '') {
    const num = Number(idxRaw);
    if (Number.isInteger(num) && num >= 0 && num < options.length) {
      return num;
    }
    if (Number.isInteger(num) && num >= 1 && num <= options.length) {
      return num - 1;
    }
  }

  // 2. Answer value fields (exact text, case-insensitive text, letter A–D, or 1-based index)
  const ansRaw = raw.correctAnswer ?? raw.correct_answer ?? raw.answer;
  if (ansRaw === undefined || ansRaw === null) return -1;

  if (typeof ansRaw === 'number' && Number.isInteger(ansRaw)) {
    if (ansRaw >= 1 && ansRaw <= options.length) return ansRaw - 1;
    if (ansRaw === 0) return 0;
    return -1;
  }

  const ansStr = String(ansRaw).trim();
  if (!ansStr) return -1;

  // Exact match (case-sensitive, then case-insensitive)
  const exactIdx = options.indexOf(ansStr);
  if (exactIdx !== -1) return exactIdx;
  const lowerAns = ansStr.toLowerCase();
  const ciIdx = options.findIndex((o) => o.toLowerCase() === lowerAns);
  if (ciIdx !== -1) return ciIdx;

  // Single letter A–D (or option letter up to options.length)
  if (/^[A-Za-z]$/.test(ansStr)) {
    const letterIdx = ansStr.toUpperCase().charCodeAt(0) - 65;
    if (letterIdx >= 0 && letterIdx < options.length) return letterIdx;
  }

  // Numeric string (1-based index fallback when options aren't literal digits)
  if (/^\d+$/.test(ansStr)) {
    const n = Number(ansStr);
    if (n >= 1 && n <= options.length) return n - 1;
    if (n === 0) return 0;
  }

  return -1;
}

function normalizeQuestion(
  raw: unknown,
  index: number,
  defaults: { category: string; setId: string; sourceFile: string }
): BankQuestion {
  const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = typeof q.id === 'string' && q.id.trim() ? q.id.trim().slice(0, 80) : `q_${index + 1}`;
  const rawPrompt = typeof q.prompt === 'string' ? q.prompt : typeof q.question === 'string' ? q.question : '';
  const prompt = rawPrompt.trim();
  const options = Array.isArray(q.options)
    ? q.options.map((opt) => String(opt ?? '').trim()).filter((opt) => opt.length > 0)
    : [];
  const resolvedCorrect = resolveCorrectOptionIndex(q, options);
  const correctOptionIndex =
    resolvedCorrect >= 0 && resolvedCorrect < options.length ? resolvedCorrect : 0;
  const rawPoints = Number(q.points);
  const points = Number.isFinite(rawPoints) && rawPoints > 0 ? rawPoints : 10;
  const difficultyTier = normalizeDifficultyTier(q.difficultyTier ?? q.difficulty_tier ?? q.difficulty);
  const category =
    typeof q.category === 'string' && q.category.trim()
      ? q.category.trim().slice(0, 80)
      : defaults.category;
  const rawSetId = q.setId ?? q.set_id;
  const setId =
    typeof rawSetId === 'string' && rawSetId.trim() ? rawSetId.trim().slice(0, 80) : defaults.setId;
  const explanation =
    typeof q.explanation === 'string' && q.explanation.trim()
      ? q.explanation.trim()
      : undefined;

  return {
    id,
    prompt,
    options,
    correctOptionIndex,
    points,
    difficulty: tierToLegacyDifficulty(difficultyTier),
    difficultyTier,
    category,
    setId,
    sourceFile: defaults.sourceFile,
    explanation,
  };
}

export function computeQuestionsFingerprint(questions: BankQuestion[]): string {
  const hash = crypto.createHash('sha256');
  const sorted = [...questions].sort((a, b) =>
    `${a.sourceFile}::${a.id}`.localeCompare(`${b.sourceFile}::${b.id}`)
  );
  for (const q of sorted) {
    hash.update(
      JSON.stringify([
        q.sourceFile,
        q.id,
        q.prompt,
        q.options,
        q.correctOptionIndex,
        q.difficultyTier,
        q.category,
        q.setId,
        q.points,
      ])
    );
  }
  return `v_${hash.digest('hex').slice(0, 12)}`;
}

export class QuestionBankStore {
  private cache = new Map<string, LoadedQuestionBank>();

  getBankDir(): string {
    return getQuestionBanksDir();
  }

  /**
   * Lists available JSON question paper set files on disk (server-side only).
   */
  listAvailableBankFiles(): string[] {
    const dir = getQuestionBanksDir();
    return fs
      .readdirSync(dir)
      .filter((name) => SAFE_BANK_FILENAME_RE.test(name))
      .sort();
  }

  /**
   * Loads a paper set directly from its server-side JSON file (cached in memory;
   * automatically reloads if the file's modification time changed on disk).
   */
  load(filename: string): LoadedQuestionBank {
    const safeName = sanitizeBankFilename(filename);
    const filePath = resolveSafeBankPath(safeName);

    if (!fs.existsSync(filePath)) {
      return {
        filename: safeName,
        filePath,
        setId: safeName.replace(/\.json$/i, ''),
        allocateCount: null,
        questions: [],
        questionById: new Map(),
        totalPoints: 0,
        mtimeMs: 0,
      };
    }

    const stat = fs.statSync(filePath);
    const cached = this.cache.get(safeName);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached;
    }

    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(rawText) as Partial<QuestionBankFile> | BankQuestion[];

    const isArrayFormat = Array.isArray(parsed);
    const rawQuestions = isArrayFormat
      ? parsed
      : Array.isArray(parsed?.questions)
        ? parsed.questions
        : [];

    const setId =
      !isArrayFormat && typeof parsed?.setId === 'string' && parsed.setId.trim()
        ? parsed.setId.trim()
        : safeName.replace(/\.json$/i, '');
    const subject = !isArrayFormat && typeof parsed?.subject === 'string' ? parsed.subject.trim() : '';
    const defaultCategory =
      !isArrayFormat && typeof parsed?.category === 'string' && parsed.category.trim()
        ? parsed.category.trim()
        : subject || 'General';

    const questions: BankQuestion[] = [];
    const questionById = new Map<string, BankQuestion>();

    for (let i = 0; i < rawQuestions.length; i += 1) {
      const normalized = normalizeQuestion(rawQuestions[i], i, {
        category: defaultCategory,
        setId,
        sourceFile: safeName,
      });
      if (!normalized.prompt || normalized.options.length < 2) continue;
      if (questionById.has(normalized.id)) continue;
      questions.push(normalized);
      questionById.set(normalized.id, normalized);
    }

    const rawAlloc = !isArrayFormat ? Number(parsed?.allocateCount) : NaN;
    const allocateCount = Number.isInteger(rawAlloc) && rawAlloc > 0 ? rawAlloc : null;

    const loaded: LoadedQuestionBank = {
      filename: safeName,
      filePath,
      setId,
      title: !isArrayFormat && typeof parsed?.title === 'string' ? parsed.title : undefined,
      subject: subject || undefined,
      category: defaultCategory,
      description:
        !isArrayFormat && typeof parsed?.description === 'string' ? parsed.description : undefined,
      allocateCount,
      questions,
      questionById,
      totalPoints: questions.reduce((sum, q) => sum + q.points, 0),
      mtimeMs: stat.mtimeMs,
    };

    this.cache.set(safeName, loaded);
    return loaded;
  }

  /**
   * Loads all valid question bank files currently present on disk.
   */
  loadAll(): LoadedQuestionBank[] {
    return this.listAvailableBankFiles().map((file) => this.load(file));
  }

  /**
   * Returns aggregate metadata for the server-side question pool (counts, categories,
   * sets, files, difficulty distribution, and version fingerprint). Never exposes
   * question prompts or correct answers.
   */
  getPoolSummary(): PoolSummary {
    const banks = this.loadAll();
    const byDifficulty: Record<DifficultyTier, number> = {
      basic: 0,
      intermediate: 0,
      hard: 0,
      very_hard: 0,
    };
    const byCategory: Record<string, number> = {};
    const setMap = new Map<string, { setId: string; title: string; count: number; files: Set<string> }>();
    const allQuestions: BankQuestion[] = [];
    const byFile: PoolSummary['byFile'] = [];

    for (const bank of banks) {
      const fileDiff: Record<DifficultyTier, number> = {
        basic: 0,
        intermediate: 0,
        hard: 0,
        very_hard: 0,
      };
      const fileCats = new Set<string>();
      for (const q of bank.questions) {
        allQuestions.push(q);
        byDifficulty[q.difficultyTier] += 1;
        fileDiff[q.difficultyTier] += 1;
        byCategory[q.category] = (byCategory[q.category] || 0) + 1;
        fileCats.add(q.category);

        const setKey = q.setId || bank.setId;
        const entry = setMap.get(setKey) || {
          setId: setKey,
          title: bank.title || setKey,
          count: 0,
          files: new Set<string>(),
        };
        entry.count += 1;
        entry.files.add(bank.filename);
        setMap.set(setKey, entry);
      }
      byFile.push({
        filename: bank.filename,
        setId: bank.setId,
        title: bank.title || bank.filename.replace(/\.json$/i, ''),
        subject: bank.subject || bank.category || 'General',
        count: bank.questions.length,
        byDifficulty: fileDiff,
        categories: Array.from(fileCats).sort(),
      });
    }

    return {
      totalQuestions: allQuestions.length,
      bankVersion: computeQuestionsFingerprint(allQuestions),
      byDifficulty,
      byCategory,
      bySet: Array.from(setMap.values())
        .map((s) => ({
          setId: s.setId,
          title: s.title,
          count: s.count,
          files: Array.from(s.files).sort(),
        }))
        .sort((a, b) => a.setId.localeCompare(b.setId)),
      byFile,
    };
  }

  /**
   * Resolves a single question by ID, checking the preferred source file first and
   * falling back across all banks on disk if needed.
   */
  findQuestion(questionId: string, preferredFile?: string | null): BankQuestion | null {
    if (preferredFile) {
      try {
        const bank = this.load(preferredFile);
        const found = bank.questionById.get(questionId);
        if (found) return found;
      } catch {
        // Fallback below
      }
    }
    for (const file of this.listAvailableBankFiles()) {
      const bank = this.load(file);
      const found = bank.questionById.get(questionId);
      if (found) return found;
    }
    return null;
  }

  exists(filename: string): boolean {
    try {
      return fs.existsSync(resolveSafeBankPath(filename));
    } catch {
      return false;
    }
  }

  /**
   * Atomically writes a question bank file on disk and refreshes the cache.
   */
  save(filename: string, payload: QuestionBankFile): LoadedQuestionBank {
    const safeName = sanitizeBankFilename(filename);
    const filePath = resolveSafeBankPath(safeName);
    const tempPath = `${filePath}.tmp`;

    const setId = payload.setId || safeName.replace(/\.json$/i, '');
    const defaultCategory = payload.category || payload.subject || 'General';
    const normalizedQuestions = payload.questions.map((q, idx) => {
      const norm = normalizeQuestion(q, idx, {
        category: defaultCategory,
        setId,
        sourceFile: safeName,
      });
      return {
        id: norm.id,
        prompt: norm.prompt,
        options: norm.options,
        correctOptionIndex: norm.correctOptionIndex,
        points: norm.points,
        difficulty: norm.difficultyTier,
        category: norm.category,
        explanation: norm.explanation,
      };
    });

    const serializable = {
      setId,
      title: payload.title,
      subject: payload.subject,
      category: defaultCategory,
      description: payload.description,
      allocateCount:
        typeof payload.allocateCount === 'number' && payload.allocateCount > 0
          ? Math.floor(payload.allocateCount)
          : null,
      questions: normalizedQuestions,
    };

    fs.writeFileSync(tempPath, JSON.stringify(serializable, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
    this.cache.delete(safeName);
    return this.load(safeName);
  }

  delete(filename: string): boolean {
    try {
      const safeName = sanitizeBankFilename(filename);
      const filePath = resolveSafeBankPath(safeName);
      this.cache.delete(safeName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}
