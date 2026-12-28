import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  FileText,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, type QuestionBankDifficultyStats, type QuestionBankMetadata, type QuestionBankPreview } from '../../lib/api';

type RoundLabel = 'round_1' | 'round_2';

const ROUND_LABELS: Record<RoundLabel, string> = {
  round_1: 'Round 1',
  round_2: 'Round 2',
};

const DIFFICULTY_COLORS: Record<string, string> = {
  easy: 'text-emerald-400',
  medium: 'text-cyan',
  hard: 'text-amber-300',
  challenging: 'text-rose-400',
};

interface QuestionBankManagerProps {
  onClose: () => void;
  onBankSaved: () => Promise<void>;
}

export function QuestionBankManager({ onClose, onBankSaved }: QuestionBankManagerProps) {
  const [banks, setBanks] = useState<QuestionBankMetadata[]>([]);
  const [preview, setPreview] = useState<QuestionBankPreview | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [selectedRound, setSelectedRound] = useState<RoundLabel | null>(null);
  const [replaceMode, setReplaceMode] = useState(false);
  const [targetBankForReplace, setTargetBankForReplace] = useState<QuestionBankMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBanks = useCallback(async () => {
    setError(null);
    try {
      const res = await api.getQuestionBanks();
      setBanks(res.banks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load question banks.');
    }
  }, []);

  useEffect(() => {
    void loadBanks();
  }, [loadBanks]);

  const handleFileSelect = (file: File) => {
    setUploadFile(file);
    setPreview(null);
    setError(null);
    setNotice(null);
  };

  const fileToBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => {
        const result = reader.result as string;
        resolve(result.includes(',') ? result.slice(result.indexOf(',') + 1) : result);
      };
      reader.onerror = (err) => reject(err);
    });

  const handlePreview = async () => {
    if (!uploadFile) return;
    setLoading(true);
    setError(null);
    try {
      const contentBase64 = await fileToBase64(uploadFile);
      const res = await api.previewQuestionBank(uploadFile.name, contentBase64);
      setPreview(res);
      if (!res.valid) {
        setError(res.errors.join('; '));
      } else {
        setNotice(`Preview ready: ${res.questionCount} questions validated.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!preview || !uploadFile) return;
    if (!preview.valid) return;
    if (!selectedRound) {
      setError('Please select a competition round (Round 1 or Round 2).');
      return;
    }
    const existingBank = banks.find((b) => b.filename === uploadFile.name);
    if (existingBank && !replaceMode) {
      setTargetBankForReplace(existingBank);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const contentBase64 = await fileToBase64(uploadFile);
      await api.saveQuestionBank({
        filename: uploadFile.name,
        contentBase64,
        roundId: undefined,
        roundLabel: selectedRound,
        replace: replaceMode || !!existingBank,
      });
      setNotice(`Question bank "${uploadFile.name}" saved successfully.`);
      setUploadFile(null);
      setPreview(null);
      setSelectedRound(null);
      setReplaceMode(false);
      setTargetBankForReplace(null);
      await loadBanks();
      await onBankSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save question bank.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReplace = async () => {
    if (!targetBankForReplace) return;
    setReplaceMode(true);
    setTargetBankForReplace(null);
    await handleSave();
  };

  const handleDelete = async (bankId: string) => {
    if (!window.confirm('Delete this question bank and all its questions? This cannot be undone.')) return;
    setDeleting(bankId);
    setError(null);
    try {
      await api.deleteQuestionBank(bankId);
      await loadBanks();
      setNotice('Question bank deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete question bank.');
    } finally {
      setDeleting(null);
    }
  };

  const handleAssignRound = async (bank: QuestionBankMetadata) => {
    const round = window.prompt('Assign to which round? (round_1 or round_2)', bank.allocatedRound || 'round_1');
    if (!round || !(['round_1', 'round_2'] as string[]).includes(round)) return;
    setLoading(true);
    setError(null);
    try {
      await api.assignBankToRound({ bankId: bank.id, roundId: bank.id, roundLabel: round as RoundLabel });
      await loadBanks();
      setNotice(`Bank assigned to ${round}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign round.');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = () => {
    setUploadFile(null);
    setPreview(null);
    setError(null);
    setNotice(null);
    setSelectedRound(null);
    setReplaceMode(false);
    setTargetBankForReplace(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const difficultyStats = preview?.difficultyStats ?? { easy: 0, medium: 0, hard: 0, challenging: 0 };
  const totalQuestions = Object.values(difficultyStats).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary hover:text-cyan transition-colors mb-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Quiz Channels</span>
          </button>
          <h2 className="font-display text-2xl font-bold text-ink">Question Bank Manager</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Upload, validate, and assign JSON question banks to competition rounds.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
        >
          Done
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-critical-soft px-4 py-3 text-sm text-critical">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-nominal-soft px-4 py-3 text-sm text-nominal">
          {notice}
        </div>
      )}

      {/* Upload Section */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex items-center gap-2.5 border-b border-border-hairline pb-3">
          <Upload className="h-4 w-4 text-cyan" />
          <h3 className="font-display text-base font-bold text-ink">Upload Question Bank</h3>
        </div>

        <div className="border-2 border-dashed border-border-strong rounded-xl bg-[#070C18]/40 p-8 text-center hover:border-cyan/40 transition-colors">
          <label
            className="flex flex-col items-center gap-3 cursor-pointer"
            onClick={() => fileInputRef.current?.click()}
          >
            <FileText className="h-10 w-10 text-ink-muted" />
            <p className="text-sm font-semibold text-ink">Upload JSON question bank</p>
            <p className="text-xs text-ink-muted">
              Supports arrays or objects with a <code className="font-mono text-xs text-cyan">questions</code> property.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileSelect(file);
              }}
            />
          </label>
          {uploadFile && (
            <div className="text-left w-full">
              <p className="text-xs font-mono text-ink-secondary truncate">{uploadFile.name}</p>
              <button
                type="button"
                onClick={() => {
                  setUploadFile(null);
                  setPreview(null);
                  fileInputRef.current!.value = '';
                }}
                className="text-[10px] text-red-400 hover:underline underline-offset-4"
              >
                Remove file
              </button>
            </div>
          )}
        </div>

        {uploadFile && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <button
              type="button"
              onClick={handlePreview}
              disabled={loading}
              className="btn-electric flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{loading ? 'Previewing...' : 'Preview & Validate'}</span>
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="flex items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface-elevated px-4 py-2.5 text-xs font-semibold text-ink-secondary hover:text-cyan transition-colors whitespace-nowrap shrink-0"
            >
              <X className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          </div>
        )}
      </section>

      {/* Round Selection */}
      {preview && (
        <section className="rounded-2xl card-dark p-6 space-y-5">
          <div className="flex items-center gap-2.5 border-b border-border-hairline pb-3">
            <ShieldAlert className="h-4 w-4 text-cyan" />
            <h3 className="font-display text-base font-bold text-ink">Assign Competition Round</h3>
          </div>
          <p className="text-sm text-ink-secondary">
            Select which competition round this question bank belongs to.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <button
              key="round_1"
              type="button"
              onClick={() => setSelectedRound('round_1')}
              className={`flex flex-col items-center gap-1.5 rounded-xl border px-4 py-4 text-xs font-semibold transition-colors ${selectedRound === 'round_1' ? 'border-cyan/40 bg-[#0B1B33] text-cyan' : 'border-border-hairline bg-[#070C18] text-ink-secondary hover:border-cyan/60 hover:text-cyan'}`}
            >
              <div className="text-2xl font-mono">Round 1</div>
              <div className="text-[10px] font-mono text-ink-muted">round_1</div>
            </button>
            <button
              key="round_2"
              type="button"
              onClick={() => setSelectedRound('round_2')}
              className={`flex flex-col items-center gap-1.5 rounded-xl border px-4 py-4 text-xs font-semibold transition-colors ${selectedRound === 'round_2' ? 'border-cyan/40 bg-[#0B1B33] text-cyan' : 'border-border-hairline bg-[#070C18] text-ink-secondary hover:border-cyan/60 hover:text-cyan'}`}
            >
              <div className="text-2xl font-mono">Round 2</div>
              <div className="text-[10px] font-mono text-ink-muted">round_2</div>
            </button>
          </div>
          {targetBankForReplace && (
            <div className="rounded-lg border border-amber-400/40 bg-warning-soft p-4">
              <p className="text-sm text-amber-200">
                A bank named "{targetBankForReplace.filename}" already exists.
              </p>
              <button
                type="button"
                onClick={handleConfirmReplace}
                className="mt-2 text-[11px] font-semibold text-amber-400 hover:underline"
              >
                Confirm replace existing bank
              </button>
            </div>
          )}
        </section>
      )}
      
      {/* Preview Section */}
      {preview && (
        <section className="rounded-2xl card-dark p-6 space-y-5">
          <div className="flex items-center gap-2.5 border-b border-border-hairline pb-3">
            <FileText className="h-4 w-4 text-cyan" />
            <h3 className="font-display text-base font-bold text-ink">Preview ({preview.questionCount} questions)</h3>
          </div>
          <div className="flex flex-wrap gap-3 text-xs font-mono tabular-nums">
            <span className="px-2 py-1 rounded bg-[#070C18] border border-transparent text-emerald-400">
              Easy: {difficultyStats.easy}
            </span>
            <span className="px-2 py-1 rounded bg-[#070C18] border border-transparent text-cyan">
              Medium: {difficultyStats.medium}
            </span>
            <span className="px-2 py-1 rounded bg-[#070C18] border border-transparent text-amber-300">
              Hard: {difficultyStats.hard}
            </span>
            <span className="px-2 py-1 rounded bg-[#070C18] border border-transparent text-rose-400">
              Challenging: {difficultyStats.challenging}
            </span>
            <span className="ml-auto text-ink-muted">Total: {totalQuestions}</span>
          </div>

          {preview.errors.length > 0 && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-critical-soft p-4">
              <h4 className="text-xs font-bold text-critical">Validation Errors</h4>
              <ul className="mt-1 text-xs text-critical list-disc list-inside">
                {preview.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-border-hairline">
                  <th className="pb-2 text-[10px] font-semibold text-ink-muted">ID</th>
                  <th className="pb-2 text-[10px] font-semibold text-ink-muted">Difficulty</th>
                  <th className="pb-2 text-[10px] font-semibold text-ink-muted">Question</th>
                  <th className="pb-2 text-[10px] font-semibold text-ink-muted">Options</th>
                  <th className="pb-2 text-[10px] font-semibold text-ink-muted">Answer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline">
                {preview.questions.map((q, i) => (
                  <tr key={q.id} className="text-xs">
                    <td className="py-2 font-mono text-ink-muted">{q.id}</td>
                    <td className="py-2">
                      <span className={`px-1.5 py-0.5 rounded ${DIFFICULTY_COLORS[q.difficulty]}`}>
                        {q.difficulty}
                      </span>
                    </td>
                    <td className="py-2 text-ink truncate max-w-[300px]">{q.prompt}</td>
                    <td className="py-2 text-ink-muted">
                      {q.options.map((opt, oi) => (
                        <span key={oi} className="block">
                          {String.fromCharCode(65 + oi)}. {opt}
                          {oi === q.correctOptionIndex && <span className="text-emerald-400 font-bold"> ✓</span>}
                        </span>
                      ))}
                    </td>
                    <td className="py-2 text-ink-muted">{q.options[q.correctOptionIndex]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalQuestions > 20 && (
            <p className="text-xs text-ink-muted">
              Showing first {Math.min(totalQuestions, 20)} of {totalQuestions} questions.
            </p>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={handleReset}
              className="flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink-secondary hover:text-cyan transition-colors whitespace-nowrap shrink-0"
            >
              <X className="h-3.5 w-3.5" />
              <span>Reset Preview</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !preview.valid || !selectedRound}
              className={`btn-electric flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 ${
                saving || !preview.valid || !selectedRound ? 'opacity-50' : ''
              }`}
            >
              <Save className="h-3.5 w-3.5" />
              <span>
                {saving ? 'Saving...' : replaceMode ? 'Replace & Save' : 'Save Bank'}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* Existing Banks */}
      <section className="rounded-2xl card-dark p-6 space-y-5">
        <div className="flex items-center justify-between border-b border-border-hairline pb-3">
          <div className="flex items-center gap-2.5">
            <h3 className="font-display text-base font-bold text-ink">Stored Question Banks ({banks.length})</h3>
          </div>
          <button
            type="button"
            onClick={loadBanks}
            className="flex items-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1.5 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>

        {banks.length === 0 ? (
          <p className="p-6 text-sm text-ink-muted text-center">No question banks stored yet.</p>
        ) : (
          <div className="divide-y divide-border-hairline">
            {banks.map((bank) => (
              <div key={bank.id} className="p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between hover:bg-surface-elevated/40 transition-colors">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-semibold text-ink">{bank.title}</h4>
                    <span className="text-xs font-mono text-ink-muted">{bank.filename}</span>
                    {bank.allocatedRound && (
                      <span className="inline-flex items-center gap-1 rounded border border-cyan/40 bg-[#0B1B33] px-2 py-0.5 text-[10px] font-semibold text-cyan">
                        {ROUND_LABELS[bank.allocatedRound as RoundLabel]}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-ink-muted">
                    {bank.questionCount} questions ·
                    Easy {bank.difficultyStats?.easy ?? 0} ·
                    Medium {bank.difficultyStats?.medium ?? 0} ·
                    Hard {bank.difficultyStats?.hard ?? 0} ·
                    Challenging {bank.difficultyStats?.challenging ?? 0}
                  </p>
                  <p className="text-xs text-ink-muted">
                    Version: <span className="font-mono text-cyan">{bank.version}</span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleAssignRound(bank)}
                    disabled={loading}
                    className="rounded-lg border border-border-strong bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink hover:border-cyan/60 hover:text-cyan transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    Change Round
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(bank.id)}
                    disabled={deleting === bank.id}
                    className="rounded-lg border border-red-500/40 bg-[#070C18] px-3 py-1.5 text-xs font-semibold text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {deleting === bank.id ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

    </div>
  );
}