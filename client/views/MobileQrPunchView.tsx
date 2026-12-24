import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchQrSession, punchWithQrApi } from '../api.ts';
import { PinPad } from '../components/PinPad.tsx';
import { getAvailableActions } from '../../shared/domain/stateMachine.ts';
import { toJstHHMM } from '../../shared/domain/time.ts';
import {
  LEAVE_TYPE_LABELS,
  PUNCH_ACTION_LABELS,
  STAFF_ROLE_LABELS,
  WORK_STATUS_LABELS,
  type PunchAction,
  type QrSessionPayload,
  type WorkStatus,
} from '../../shared/domain/types.ts';

const SAVED_STAFF_KEY = 'kinmu_mobile_staff_id';

const ACTION_BUTTON_CLASS: Record<PunchAction, string> = {
  clock_in: 'btn btn-primary btn-lg',
  break_start: 'btn btn-amber btn-lg',
  break_end: 'btn btn-primary btn-lg',
  clock_out: 'btn btn-secondary btn-lg',
};

function getStatusLabel(status: WorkStatus): string {
  return status.kind === 'leave'
    ? LEAVE_TYPE_LABELS[status.leaveType]
    : WORK_STATUS_LABELS[status.kind];
}

function getTimeText(status: WorkStatus): string {
  switch (status.kind) {
    case 'not_started':
      return '本日の打刻はまだありません';
    case 'working':
      return `出勤 ${toJstHHMM(status.clockInAt)}`;
    case 'on_break':
      return `出勤 ${toJstHHMM(status.clockInAt)}・休憩 ${toJstHHMM(status.activeBreakStartAt)}`;
    case 'clocked_out':
      return `${toJstHHMM(status.clockInAt)} 〜 ${toJstHHMM(status.clockOutAt)}`;
    case 'leave':
      return '本日は休暇登録済み';
  }
}

export function MobileQrPunchView() {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const [session, setSession] = useState<QrSessionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [selectedStaffId, setSelectedStaffId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(SAVED_STAFF_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    if (!token) {
      setErrorText('QRコードが指定されていません。院内タブレットのQRコードを読み取ってください。');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const data = await fetchQrSession(token);
      setSession(data);
    } catch (error) {
      setErrorText(
        error instanceof ApiError
          ? error.message
          : 'QRセッションの確認に失敗しました。',
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const selectedStaff = session?.staff.find((member) => member.id === selectedStaffId) ?? null;
  const recordEntry = selectedStaff
    ? session?.todayRecords.find((item) => item.record.staffId === selectedStaff.id)
    : undefined;
  const currentStatus: WorkStatus = recordEntry?.record.status ?? { kind: 'not_started' };
  const actions = getAvailableActions(currentStatus, {
    breakPunchEnabled: session?.breakPunchEnabled ?? true,
  });

  const handleSelectStaff = (staffId: string): void => {
    setSelectedStaffId(staffId);
    setPin('');
    setErrorText(null);
    setCompletedMessage(null);
    try {
      if (staffId) {
        window.localStorage.setItem(SAVED_STAFF_KEY, staffId);
      } else {
        window.localStorage.removeItem(SAVED_STAFF_KEY);
      }
    } catch (storageError) {
      if (!(storageError instanceof DOMException)) {
        throw storageError;
      }
    }
  };

  const handlePunch = async (action: PunchAction): Promise<void> => {
    if (!selectedStaff) return;
    if (selectedStaff.hasPin && pin.length !== 4) {
      setErrorText('4桁のPINコードを入力してください。');
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      const updated = await punchWithQrApi({
        token,
        staffId: selectedStaff.id,
        action,
        pin: selectedStaff.hasPin ? pin : undefined,
      });
      setSession((prev) => {
        if (!prev) return prev;
        const others = prev.todayRecords.filter((r) => r.record.staffId !== selectedStaff.id);
        return { ...prev, todayRecords: [...others, updated] };
      });
      setPin('');
      setCompletedMessage(
        `${selectedStaff.name}さんの「${PUNCH_ACTION_LABELS[action]}」を記録しました。`,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        await loadSession();
      }
      setErrorText(
        error instanceof ApiError ? error.message : '打刻に失敗しました。',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mobile-punch-shell">
      <div className="card mobile-punch-card">
        <div className="brand" style={{ marginBottom: '1rem' }}>
          <div className="brand-mark" aria-hidden="true">
            歯
          </div>
          <div>
            <h1 className="brand-title">{session?.clinicName ?? '歯科医院 勤怠管理'}</h1>
            <p className="brand-sub">スマホ動的QR打刻</p>
          </div>
        </div>

        {loading ? (
          <div className="empty-state">QRコードを確認しています...</div>
        ) : !session ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div className="inline-alert" role="alert">
              {errorText ?? 'QRコードが無効です。'}
            </div>
            <a href="/" className="btn btn-outline" style={{ textDecoration: 'none' }}>
              タブレット打刻画面へ戻る
            </a>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {completedMessage ? (
              <div className="inline-success" role="status">
                {completedMessage}
              </div>
            ) : null}

            {errorText ? (
              <div className="inline-alert" role="alert">
                {errorText}
              </div>
            ) : null}

            {!selectedStaff ? (
              <>
                <p className="hint" style={{ margin: 0 }}>
                  あなたの名前を選択してください（このスマホに記憶されます）。
                </p>
                <div className="mobile-staff-list">
                  {session.staff.map((member) => (
                    <button
                      key={member.id}
                      type="button"
                      className="btn btn-outline btn-lg"
                      style={{ justifyContent: 'space-between' }}
                      onClick={() => handleSelectStaff(member.id)}
                    >
                      <span>{member.name}</span>
                      <span className="badge badge-role">{STAFF_ROLE_LABELS[member.role]}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="status-box">
                  <div>
                    <strong style={{ fontSize: '1.1rem' }}>{selectedStaff.name}</strong>
                    <div className="hint">{STAFF_ROLE_LABELS[selectedStaff.role]}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => handleSelectStaff('')}
                  >
                    変更
                  </button>
                </div>

                <div className="status-box">
                  <span className={`badge badge-${currentStatus.kind}`}>
                    {getStatusLabel(currentStatus)}
                  </span>
                  <span className="hint">{getTimeText(currentStatus)}</span>
                </div>

                {selectedStaff.hasPin && actions.length > 0 ? (
                  <PinPad value={pin} onChange={setPin} />
                ) : null}

                {actions.length === 0 ? (
                  <div className="inline-info">
                    本日の打刻は完了しています（または休暇登録済み）。
                  </div>
                ) : (
                  <div className="punch-actions" style={{ gridTemplateColumns: '1fr' }}>
                    {actions.map((action) => (
                      <button
                        key={action}
                        type="button"
                        className={ACTION_BUTTON_CLASS[action]}
                        disabled={submitting || (selectedStaff.hasPin && pin.length !== 4)}
                        onClick={() => void handlePunch(action)}
                      >
                        {submitting ? '送信中...' : PUNCH_ACTION_LABELS[action]}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}

            <a
              href="/"
              className="btn btn-outline btn-sm"
              style={{ textDecoration: 'none', marginTop: '0.5rem' }}
            >
              タブレット打刻画面へ戻る
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
