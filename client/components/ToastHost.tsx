import { useEffect, useRef } from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastMessage {
  readonly id: number;
  readonly text: string;
  readonly tone: ToastTone;
}

interface ToastHostProps {
  toasts: readonly ToastMessage[];
  onDismiss: (id: number) => void;
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastMessage;
  onDismiss: (id: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.setAttribute('popover', 'manual');
    if (typeof el.showPopover !== 'function') return;
    if (!el.matches(':popover-open')) {
      el.showPopover();
    }
    return () => {
      if (el.matches(':popover-open')) {
        el.hidePopover();
      }
    };
  }, []);

  return (
    <div ref={ref} className="toast-item" data-tone={toast.tone}>
      <span>{toast.text}</span>
      <button
        type="button"
        className="toast-close"
        aria-label="通知を閉じる"
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}

export function ToastHost({ toasts, onDismiss }: ToastHostProps) {
  const latest = toasts[toasts.length - 1];

  return (
    <>
      <p className="visually-hidden">通知メッセージ</p>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {latest?.text ?? ''}
      </div>
      <div role="region" aria-label="通知" className="toast-region">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </div>
    </>
  );
}
