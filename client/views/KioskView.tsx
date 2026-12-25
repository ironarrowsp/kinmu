import { useEffect, useState } from 'react';
import { ApiError, punchStaff } from '../api.ts';
import { ModalDialog } from '../components/ModalDialog.tsx';
import { PinPad } from '../components/PinPad.tsx';
import { QrPunchCard } from '../components/QrPunchCard.tsx';
import { getAvailableActions } from '../../shared/domain/stateMachine.ts';
import { toJstHHMM } from '../../shared/domain/time.ts';
import {
  EMPLOYMENT_TYPE_LABELS,
  LEAVE_TYPE_LABELS,
  PUNCH_ACTION_LABELS,
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  WORK_STATUS_LABELS,
  type AttendanceRecordWithMetrics,
  type ClinicSettings,
  type PunchAction,
  type Staff,
  type StaffRole,
  type WorkStatus,
} from '../../shared/domain/types.ts';

interface KioskViewProps {
  settings: ClinicSettings;
  staff: readonly Staff[];
  todayRecords: readonly AttendanceRecordWithMetrics[];
  onRefresh: () => Promise<void>;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

const ACTION_BUTTON_CLASS: Record<PunchAction, string> = {
  clock_in: 'btn btn-primary btn-lg',
  break_start: 'btn btn-amber btn-lg',
  break_end: 'btn btn-primary btn-lg',
  clock_out: 'btn btn-secondary btn-lg',
};

function getStatusBadgeLabel(status: WorkStatus): string {
  if (status.kind === 'leave') {
    return LEAVE_TYPE_LABELS[status.leaveType];
  }
  return WORK_STATUS_LABELS[status.kind];
}

function getTimeSummaryText(status: WorkStatus): string {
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
      return status.note || '休暇登録済み';
  }
}

export function KioskView({
  settings,
  staff,
  todayRecords,
  onRefresh,
  onNotify,
}: KioskViewProps) {
  const [clockDate, setClockDate] = useState(() => new Date());
  const [roleFilter, setRoleFilter] = useState<StaffRole | 'all'>('all');
  const [selectedStaff, setSelectedStaff] = useState<Staff | null>(null);
  const [pin, setPin] = useState('');
  const [punchError, setPunchError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setClockDate(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const recordByStaff = new Map(todayRecords.map((item) => [item.record.staffId, item]));

  const counts = {
    working: 0,
    on_break: 0,
    clocked_out: 0,
    not_started: 0,
  };
  for (const member of staff) {
    const kind = recordByStaff.get(member.id)?.record.status.kind ?? 'not_started';
    if (kind === 'working') counts.working += 1;
    else if (kind === 'on_break') counts.on_break += 1;
    else if (kind === 'clocked_out') counts.clocked_out += 1;
    else counts.not_started += 1;
  }

  const filteredStaff =
    roleFilter === 'all' ? staff : staff.filter((member) => member.role === roleFilter);

  const selectedEntry = selectedStaff ? recordByStaff.get(selectedStaff.id) : undefined;
  const selectedStatus: WorkStatus = selectedEntry?.record.status ?? { kind: 'not_started' };
  const availableActions = getAvailableActions(selectedStatus, {
    breakPunchEnabled: settings.breakPunchEnabled,
  });
  const showBreakCounter = settings.breakPunchEnabled || counts.on_break > 0;

  const dateText = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(clockDate);

  const timeText = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(clockDate);

  const openStaffModal = (member: Staff): void => {
    setSelectedStaff(member);
    setPin('');
    setPunchError(null);
  };

  const closeStaffModal = (): void => {
    setSelectedStaff(null);
    setPin('');
    setPunchError(null);
  };

  const handlePunch = async (action: PunchAction): Promise<void> => {
    if (!selectedStaff) return;
    if (selectedStaff.hasPin && pin.length !== 4) {
      setPunchError('4桁のPINコードを入力してください。');
      return;
    }

    setSubmitting(true);
    setPunchError(null);
    try {
      await punchStaff({
        staffId: selectedStaff.id,
        action,
        pin: selectedStaff.hasPin ? pin : undefined,
      });
      const staffName = selectedStaff.name;
      await onRefresh();
      closeStaffModal();
      onNotify(`${staffName}さんの「${PUNCH_ACTION_LABELS[action]}」を記録しました。`, 'success');
    } catch (error) {
      if (error instanceof ApiError) {
        setPunchError(error.message);
      } else {
        setPunchError('打刻の記録に失敗しました。もう一度お試しください。');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-label="タイムカード打刻">
      <div className="hero-card">
        <div>
          <p className="hero-clinic">
            {settings.clinicName}（午前 {settings.morningStart}〜{settings.morningEnd} / 午後{' '}
            {settings.afternoonStart}〜{settings.afternoonEnd}）
          </p>
          <p className="hero-date">{dateText}</p>
          <p className="hero-clock" aria-live="off">
            {timeText}
          </p>
        </div>
        <div
          className="hero-stats"
          aria-label="本日の出勤状況"
          data-cols={showBreakCounter ? '4' : '3'}
        >
          <div className="hero-stat">
            <span className="hero-stat-label">出勤中</span>
            <span className="hero-stat-value">{counts.working}</span>
          </div>
          {showBreakCounter ? (
            <div className="hero-stat">
              <span className="hero-stat-label">休憩中</span>
              <span className="hero-stat-value">{counts.on_break}</span>
            </div>
          ) : null}
          <div className="hero-stat">
            <span className="hero-stat-label">退勤済</span>
            <span className="hero-stat-value">{counts.clocked_out}</span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat-label">未出勤/休</span>
            <span className="hero-stat-value">{counts.not_started}</span>
          </div>
        </div>
      </div>

      {settings.qrPunchEnabled ? (
        <QrPunchCard
          ttlSeconds={settings.qrTokenTtlSeconds}
          baseUrl={settings.qrBaseUrl}
          breakPunchEnabled={settings.breakPunchEnabled}
        />
      ) : null}

      <div className="toolbar">
        <div className="filter-chips" role="group" aria-label="職種で絞り込み">
          <button
            type="button"
            className="chip"
            aria-pressed={roleFilter === 'all'}
            onClick={() => setRoleFilter('all')}
          >
            すべて ({staff.length})
          </button>
          {STAFF_ROLES.map((role) => (
            <button
              key={role}
              type="button"
              className="chip"
              aria-pressed={roleFilter === role}
              onClick={() => setRoleFilter(role)}
            >
              {STAFF_ROLE_LABELS[role]}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => void onRefresh()}>
          最新状態に更新
        </button>
      </div>

      {filteredStaff.length === 0 ? (
        <div className="card empty-state">該当するスタッフが登録されていません。</div>
      ) : (
        <div className="staff-grid">
          {filteredStaff.map((member) => {
            const entry = recordByStaff.get(member.id);
            const status: WorkStatus = entry?.record.status ?? { kind: 'not_started' };
            return (
              <button
                key={member.id}
                type="button"
                className="staff-card"
                data-status={status.kind}
                onClick={() => openStaffModal(member)}
              >
                <div className="staff-card-top">
                  <div>
                    <h2 className="staff-name">{member.name}</h2>
                    <div className="staff-meta">
                      <span className="badge badge-role">{STAFF_ROLE_LABELS[member.role]}</span>
                      <span>{EMPLOYMENT_TYPE_LABELS[member.employmentType]}</span>
                      {member.hasPin ? <span className="badge badge-pin">PIN保護</span> : null}
                    </div>
                  </div>
                  <span className={`badge badge-${status.kind}`}>
                    {getStatusBadgeLabel(status)}
                  </span>
                </div>
                <div className="staff-time-row">
                  <span>{getTimeSummaryText(status)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <ModalDialog
        open={selectedStaff !== null}
        title={selectedStaff ? `${selectedStaff.name} さんの打刻` : '打刻'}
        onClose={closeStaffModal}
      >
        {selectedStaff ? (
          <>
            <div className="status-box">
              <div>
                <div className="hint">現在の状態</div>
                <span className={`badge badge-${selectedStatus.kind}`}>
                  {getStatusBadgeLabel(selectedStatus)}
                </span>
              </div>
              <div className="status-box-end">
                <div className="hint">本日の記録</div>
                <strong>{getTimeSummaryText(selectedStatus)}</strong>
              </div>
            </div>

            {selectedStaff.hasPin && availableActions.length > 0 ? (
              <PinPad value={pin} onChange={setPin} />
            ) : null}

            {punchError ? (
              <div className="inline-alert" role="alert">
                {punchError}
              </div>
            ) : null}

            {availableActions.length === 0 ? (
              <div className="inline-info">
                本日の打刻は完了しています（または休暇・休診登録済み）。修正が必要な場合は管理者へご連絡ください。
              </div>
            ) : (
              <div className="punch-actions">
                {availableActions.map((action) => (
                  <button
                    key={action}
                    type="button"
                    className={ACTION_BUTTON_CLASS[action]}
                    disabled={submitting || (selectedStaff.hasPin && pin.length !== 4)}
                    onClick={() => void handlePunch(action)}
                  >
                    {PUNCH_ACTION_LABELS[action]}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : null}
      </ModalDialog>
    </section>
  );
}
