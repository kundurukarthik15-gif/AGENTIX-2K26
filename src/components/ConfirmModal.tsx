import { X } from 'lucide-react';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border-strong bg-surface shadow-2xl shadow-black/60">
        <div className={destructive ? 'h-[2px] bg-critical' : 'accent-rule'} />
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <h3 id="confirm-modal-title" className="font-display text-lg font-bold text-ink">
              {title}
            </h3>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink transition-colors"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-2.5 text-sm leading-relaxed text-ink-secondary">{description}</p>
          <div className="mt-6 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="rounded-lg border border-border-strong bg-surface-elevated px-4 py-2 text-sm font-medium text-ink hover:bg-surface-muted transition-colors whitespace-nowrap shrink-0"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                destructive
                  ? 'bg-red-600 text-white hover:bg-red-500 border border-red-400/40'
                  : 'btn-electric'
              }`}
            >
              {busy ? 'Working...' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
