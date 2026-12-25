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
  return (
    <div className="toast-item" data-tone={toast.tone}>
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
  const regionRef = useRef<HTMLDivElement>(null);
  const prevLatestIdRef = useRef<number | null>(null);
  const latest = toasts[toasts.length - 1];
  const latestId = latest?.id ?? null;

  useEffect(() => {
    const el = regionRef.current;
    if (!el || typeof el.showPopover !== 'function') return;
    if (latestId === null) {
      prevLatestIdRef.current = null;
      if (el.matches(':popover-open')) {
        el.hidePopover();
      }
      return;
    }
    if (latestId !== prevLatestIdRef.current || !el.matches(':popover-open')) {
      prevLatestIdRef.current = latestId;
      if (el.matches(':popover-open')) {
        el.hidePopover();
      }
      el.showPopover();
    }
  }, [latestId]);

  useEffect(() => {
    const el = regionRef.current;
    return () => {
      if (el && typeof el.hidePopover === 'function' && el.matches(':popover-open')) {
        el.hidePopover();
      }
    };
  }, []);

  return (
    <>
      <p className="visually-hidden">通知メッセージ</p>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {latest?.text ?? ''}
      </div>
      <div
        ref={regionRef}
        role="region"
        aria-label="通知"
        popover="manual"
        className="toast-region"
        data-open={toasts.length > 0 ? 'true' : 'false'}
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </div>
    </>
  );
}
