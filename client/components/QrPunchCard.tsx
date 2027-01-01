import QRCode from 'qrcode';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchCurrentQr } from '../api.ts';
import type { QrCurrentPayload } from '../../shared/domain/types.ts';

interface QrPunchCardProps {
  ttlSeconds: number;
  baseUrl: string;
  breakPunchEnabled: boolean;
}

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname;
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function formatRemainingDuration(totalSeconds: number): string {
  const safeSec = Math.max(0, Math.floor(totalSeconds));
  if (safeSec < 60) {
    return `${safeSec}秒`;
  }
  const minutes = Math.floor(safeSec / 60);
  const seconds = safeSec % 60;
  return `${minutes}分${String(seconds).padStart(2, '0')}秒`;
}

export function QrPunchCard({ ttlSeconds, baseUrl, breakPunchEnabled }: QrPunchCardProps) {
  const [payload, setPayload] = useState<QrCurrentPayload | null>(null);
  const [expiresAtLocalMs, setExpiresAtLocalMs] = useState<number | null>(null);
  const [imageUrl, setImageUrl] = useState<string>('');
  const [remainingSec, setRemainingSec] = useState<number>(ttlSeconds);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [isPaused, setIsPaused] = useState<boolean>(() => document.hidden);
  const requestIdRef = useRef(0);
  const expiresAtRef = useRef<number | null>(null);

  const loadQr = useCallback(async () => {
    const currentReqId = requestIdRef.current + 1;
    requestIdRef.current = currentReqId;
    setRefreshing(true);
    setErrorText(null);
    try {
      const next = await fetchCurrentQr();
      const configuredBase = (next.baseUrl || baseUrl || '').replace(/\/+$/, '');
      const origin = configuredBase || window.location.origin;
      const punchUrl = `${origin}/qr?token=${encodeURIComponent(next.token)}`;
      const dataUrl = await QRCode.toDataURL(punchUrl, {
        width: 240,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      if (requestIdRef.current !== currentReqId) return;
      const durationMs = Math.max(1000, Date.parse(next.expiresAt) - Date.parse(next.issuedAt));
      const nextExpiresAt = Date.now() + durationMs;
      expiresAtRef.current = nextExpiresAt;
      setPayload(next);
      setExpiresAtLocalMs(nextExpiresAt);
      setImageUrl(dataUrl);
      setRemainingSec(Math.ceil(durationMs / 1000));
    } catch (error) {
      if (requestIdRef.current !== currentReqId) return;
      expiresAtRef.current = null;
      setPayload(null);
      setExpiresAtLocalMs(null);
      setImageUrl('');
      setErrorText(
        error instanceof Error ? error.message : 'QRコードの生成に失敗しました。',
      );
    } finally {
      if (requestIdRef.current === currentReqId) {
        setRefreshing(false);
      }
    }
  }, [baseUrl]);

  useEffect(() => {
    const handleVisibilityChange = (): void => {
      const hidden = document.hidden;
      setIsPaused(hidden);
      if (hidden) return;
      const exp = expiresAtRef.current;
      if (!exp || exp - Date.now() < 5000) {
        void loadQr();
      } else {
        setRemainingSec(Math.max(0, Math.ceil((exp - Date.now()) / 1000)));
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadQr]);

  useEffect(() => {
    if (!document.hidden) {
      void loadQr();
    }
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadQr, ttlSeconds]);

  useEffect(() => {
    if (!expiresAtLocalMs || refreshing || isPaused) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      const left = Math.max(0, Math.ceil((expiresAtLocalMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        void loadQr();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAtLocalMs, refreshing, isPaused, loadQr]);

  const effectiveOrigin = (payload?.baseUrl || baseUrl || window.location.origin).replace(
    /\/+$/,
    '',
  );
  const previewHref = payload ? `/qr?token=${encodeURIComponent(payload.token)}` : '#';
  const progressPercent = payload
    ? Math.max(0, Math.min(100, (remainingSec / Math.max(1, payload.ttlSeconds)) * 100))
    : 0;

  return (
    <div className="qr-panel" aria-label="スマホ動的QR打刻">
      <div className="qr-image-box">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt="スマホ打刻用動的QRコード"
            className="qr-image"
            width={168}
            height={168}
          />
        ) : (
          <div className="qr-placeholder">{errorText ? 'エラー' : '生成中...'}</div>
        )}
      </div>

      <div className="qr-info">
        <div className="qr-header-row">
          <h2 className="qr-title">スマホ動的QR打刻</h2>
          <span className={`badge ${isPaused ? 'badge-leave' : 'badge-working'}`}>
            {isPaused ? '自動更新を一時停止中' : `残り ${formatRemainingDuration(remainingSec)}で自動更新`}
          </span>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          スタッフ個人のスマホ（iPhone / Android）のカメラで読み取ると、マスク着用のまま非接触で
          {breakPunchEnabled ? '出勤・休憩・退勤' : '出勤・退勤'}を打刻できます。
        </p>

        <div className="qr-progress-track" aria-hidden="true">
          <div className="qr-progress-bar" style={{ width: `${progressPercent}%` }} />
        </div>

        {errorText ? (
          <div className="inline-alert" role="alert">
            {errorText}
          </div>
        ) : null}

        {isLocalhostUrl(effectiveOrigin) && payload?.suggestedLanUrl ? (
          <div className="hint">
            スマホから読み取る場合は、「設定」のQR接続用ベースURLに{' '}
            <code>{payload.suggestedLanUrl}</code> を入力してください。
          </div>
        ) : null}

        <div className="action-group">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={refreshing}
            onClick={() => void loadQr()}
          >
            {refreshing ? '更新中...' : '今すぐ更新'}
          </button>
          {payload ? (
            <a href={previewHref} className="btn btn-outline btn-sm" style={{ textDecoration: 'none' }}>
              スマホ打刻画面を開く
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}
