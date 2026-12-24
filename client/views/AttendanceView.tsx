import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  ApiError,
  checkLeaveRequest,
  fetchAttendance,
  fetchAuditLogs,
  submitCorrection,
} from '../api.ts';
import { LeaveWarningPanel } from '../components/LeaveWarningPanel.tsx';
import { ModalDialog } from '../components/ModalDialog.tsx';
import { isActionableAnomaly } from '../../shared/domain/calculation.ts';
import {
  formatDateShortJa,
  formatMinutesClock,
  formatYearMonthJa,
  shiftYearMonth,
  toJstHHMM,
} from '../../shared/domain/time.ts';
import {
  ANOMALY_LABELS,
  LEAVE_TYPES,
  LEAVE_TYPE_LABELS,
  WORK_STATUS_LABELS,
  type AttendanceRecordWithMetrics,
  type AuditLogEntry,
  type IsoDate,
  type LeavePrecheckResult,
  type LeaveType,
  type Staff,
  type StaffId,
  type TimeHHMM,
  type WorkStatus,
  type YearMonth,
} from '../../shared/domain/types.ts';

interface AttendanceViewProps {
  month: YearMonth;
  onMonthChange: (month: YearMonth) => void;
  staff: readonly Staff[];
  today: IsoDate;
  adminPin: string | null;
  onUnauthorized: () => void;
  onDataChanged: () => Promise<void>;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

interface BreakDraft {
  startTime: string;
  endTime: string;
}

function summarizeStatus(status: WorkStatus | null): string {
  if (!status) return '記録なし';
  switch (status.kind) {
    case 'not_started':
      return '未出勤';
    case 'working':
      return `出勤中（${toJstHHMM(status.clockInAt)}〜）`;
    case 'on_break':
      return `休憩中（${toJstHHMM(status.clockInAt)}〜 / 休憩開始 ${toJstHHMM(status.activeBreakStartAt)}）`;
    case 'clocked_out':
      return `退勤済（${toJstHHMM(status.clockInAt)}〜${toJstHHMM(status.clockOutAt)}）`;
    case 'leave':
      return `${LEAVE_TYPE_LABELS[status.leaveType]}${status.note ? `（${status.note}）` : ''}`;
  }
}

function formatAuditTimestamp(iso: string): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(Date.parse(iso)));
}

export function AttendanceView({
  month,
  onMonthChange,
  staff,
  today,
  adminPin,
  onUnauthorized,
  onDataChanged,
  onNotify,
}: AttendanceViewProps) {
  const captionId = useId();
  const [items, setItems] = useState<readonly AttendanceRecordWithMetrics[]>([]);
  const [staffFilter, setStaffFilter] = useState<string>('');
  const [alertsOnly, setAlertsOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [mode, setMode] = useState<'work' | 'leave'>('work');
  const [formStaffId, setFormStaffId] = useState<string>('');
  const [formDate, setFormDate] = useState<string>(today);
  const [clockInTime, setClockInTime] = useState<string>('08:45');
  const [clockOutTime, setClockOutTime] = useState<string>('18:30');
  const [breaks, setBreaks] = useState<BreakDraft[]>([{ startTime: '13:00', endTime: '14:30' }]);
  const [leaveType, setLeaveType] = useState<LeaveType>('paid_leave');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [actor, setActor] = useState('院長');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [auditLogs, setAuditLogs] = useState<readonly AuditLogEntry[]>([]);
  const [leavePrecheck, setLeavePrecheck] = useState<LeavePrecheckResult | null>(null);
  const [leavePrecheckError, setLeavePrecheckError] = useState<string | null>(null);

  useEffect(() => {
    if (!modalOpen || mode !== 'leave' || !formStaffId || !formDate) {
      setLeavePrecheck(null);
      setLeavePrecheckError(null);
      return;
    }
    let active = true;
    setLeavePrecheckError(null);
    checkLeaveRequest({
      staffId: formStaffId as StaffId,
      date: formDate as IsoDate,
      leaveType,
    })
      .then((res) => {
        if (active) setLeavePrecheck(res.precheck);
      })
      .catch((error) => {
        if (active) {
          setLeavePrecheck(null);
          setLeavePrecheckError(
            error instanceof Error ? error.message : '予約・人員チェックに失敗しました。',
          );
        }
      });
    return () => {
      active = false;
    };
  }, [modalOpen, mode, formStaffId, formDate, leaveType]);

  const loadAttendance = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchAttendance(month, staffFilter || undefined, adminPin);
      setItems(data.items);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setLoadError(error instanceof Error ? error.message : '勤怠一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  }, [month, staffFilter, adminPin, onUnauthorized]);

  useEffect(() => {
    void loadAttendance();
  }, [loadAttendance]);

  const staffMap = new Map(staff.map((member) => [member.id, member]));
  const visibleItems = alertsOnly
    ? items.filter((item) => item.metrics.anomalies.some(isActionableAnomaly))
    : items;

  const openEditModal = async (entry: AttendanceRecordWithMetrics): Promise<void> => {
    const { record } = entry;
    setFormStaffId(record.staffId);
    setFormDate(record.workDate);
    setNote(record.note);
    setReason('');
    setFormError(null);
    setAuditLogs([]);

    if (record.status.kind === 'leave') {
      setMode('leave');
      setLeaveType(record.status.leaveType);
      setClockInTime('08:45');
      setClockOutTime('18:30');
      setBreaks([{ startTime: '13:00', endTime: '14:30' }]);
    } else if (record.status.kind === 'not_started') {
      setMode('work');
      setClockInTime('08:45');
      setClockOutTime('18:30');
      setBreaks([{ startTime: '13:00', endTime: '14:30' }]);
    } else {
      setMode('work');
      setClockInTime(toJstHHMM(record.status.clockInAt));
      setClockOutTime(
        record.status.kind === 'clocked_out' ? toJstHHMM(record.status.clockOutAt) : '',
      );
      setBreaks(
        record.status.completedBreaks.map((item) => ({
          startTime: toJstHHMM(item.startAt),
          endTime: toJstHHMM(item.endAt),
        })),
      );
    }

    setModalOpen(true);
    try {
      const logData = await fetchAuditLogs(record.id, adminPin);
      setAuditLogs(logData.logs);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setModalOpen(false);
        onUnauthorized();
        return;
      }
      setFormError(
        error instanceof Error ? error.message : '修正履歴の取得に失敗しました。',
      );
    }
  };

  const openNewModal = (): void => {
    const defaultStaff = staff[0];
    setMode('work');
    setFormStaffId(defaultStaff?.id ?? '');
    setFormDate(today);
    setClockInTime(defaultStaff?.scheduledStart ?? '08:45');
    setClockOutTime(defaultStaff?.scheduledEnd ?? '18:30');
    setBreaks(
      defaultStaff && defaultStaff.scheduledBreakMinutes > 0
        ? [{ startTime: '13:00', endTime: '14:30' }]
        : [],
    );
    setLeaveType('paid_leave');
    setNote('');
    setReason('');
    setFormError(null);
    setAuditLogs([]);
    setModalOpen(true);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!formStaffId) {
      setFormError('スタッフを選択してください。');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (mode === 'leave') {
        await submitCorrection(
          {
            mode: 'leave',
            staffId: formStaffId as StaffId,
            workDate: formDate as IsoDate,
            leaveType,
            note,
            reason,
            actor: actor.trim() || '院長',
          },
          adminPin,
        );
      } else {
        await submitCorrection(
          {
            mode: 'work',
            staffId: formStaffId as StaffId,
            workDate: formDate as IsoDate,
            clockInTime: clockInTime as TimeHHMM,
            clockOutTime: clockOutTime ? (clockOutTime as TimeHHMM) : null,
            breaks: breaks.map((item) => ({
              startTime: item.startTime as TimeHHMM,
              endTime: item.endTime as TimeHHMM,
            })),
            note,
            reason,
            actor: actor.trim() || '院長',
          },
          adminPin,
        );
      }

      setModalOpen(false);
      await Promise.all([loadAttendance(), onDataChanged()]);
      onNotify('勤怠記録を更新し、修正履歴に保存しました。', 'success');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setFormError(error instanceof Error ? error.message : '修正の保存に失敗しました。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="勤怠一覧と修正">
      <div className="section-header">
        <div>
          <h2 className="section-title">勤怠一覧・修正</h2>
          <p className="section-desc">
            打刻漏れ・中抜け休憩の修正や有給登録を行い、すべての変更理由を履歴に保存します。
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openNewModal}>
          ＋ 勤怠・休暇を登録
        </button>
      </div>

      <div className="toolbar">
        <div className="action-group">
          <div className="month-switcher">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              aria-label="前月"
              onClick={() => onMonthChange(shiftYearMonth(month, -1))}
            >
              ‹
            </button>
            <span className="month-label">{formatYearMonthJa(month)}</span>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              aria-label="翌月"
              onClick={() => onMonthChange(shiftYearMonth(month, 1))}
            >
              ›
            </button>
          </div>

          <select
            aria-label="スタッフで絞り込み"
            value={staffFilter}
            onChange={(event) => setStaffFilter(event.target.value)}
            style={{
              minHeight: '44px',
              padding: '0.4rem 0.75rem',
              borderRadius: '8px',
              border: '1px solid var(--border-strong)',
              background: 'var(--surface)',
            }}
          >
            <option value="">全スタッフ</option>
            {staff.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </div>

        <label className="toggle-label">
          <input
            type="checkbox"
            checked={alertsOnly}
            onChange={(event) => setAlertsOnly(event.target.checked)}
          />
          要確認のみ表示
        </label>
      </div>

      {loadError ? (
        <div className="inline-alert" role="alert">
          {loadError}
        </div>
      ) : loading ? (
        <div className="card empty-state">読み込み中...</div>
      ) : visibleItems.length === 0 ? (
        <div className="card empty-state">該当する勤怠記録はありません。</div>
      ) : (
        <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
          <table>
            <caption id={captionId}>
              {formatYearMonthJa(month)} の勤怠明細（{visibleItems.length}件）
            </caption>
            <thead>
              <tr>
                <th>日付 / スタッフ</th>
                <th>状態</th>
                <th>出勤</th>
                <th>休憩</th>
                <th>退勤</th>
                <th className="num-cell">実労働</th>
                <th className="num-cell">残業</th>
                <th>アラート</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((entry) => {
                const { record, metrics } = entry;
                const member = staffMap.get(record.staffId);
                const hasActionable = metrics.anomalies.some(isActionableAnomaly);
                const { status } = record;
                return (
                  <tr key={record.id} data-alert={hasActionable ? 'true' : 'false'}>
                    <th>
                      <div>{formatDateShortJa(record.workDate)}</div>
                      <div className="hint">{member?.name ?? record.staffId}</div>
                    </th>
                    <td data-label="状態">
                      <span className={`badge badge-${status.kind}`}>
                        {status.kind === 'leave'
                          ? LEAVE_TYPE_LABELS[status.leaveType]
                          : WORK_STATUS_LABELS[status.kind]}
                      </span>
                    </td>
                    <td data-label="出勤">
                      {status.kind === 'not_started' || status.kind === 'leave'
                        ? '-'
                        : toJstHHMM(status.clockInAt)}
                    </td>
                    <td data-label="休憩">
                      {metrics.breakMinutes > 0
                        ? `${metrics.breakMinutes}分 (${metrics.breakCount}回)`
                        : '-'}
                    </td>
                    <td data-label="退勤">
                      {status.kind === 'clocked_out' ? toJstHHMM(status.clockOutAt) : '-'}
                    </td>
                    <td data-label="実労働" className="num-cell">
                      {metrics.workMinutes > 0 ? formatMinutesClock(metrics.workMinutes) : '-'}
                    </td>
                    <td data-label="残業" className="num-cell">
                      {metrics.overtimeMinutes > 0
                        ? formatMinutesClock(metrics.overtimeMinutes)
                        : '-'}
                    </td>
                    <td data-label="アラート">
                      <div className="anomaly-list">
                        {metrics.anomalies.length === 0 ? (
                          <span className="hint">なし</span>
                        ) : (
                          metrics.anomalies.map((kind) => (
                            <span
                              key={kind}
                              className={`badge ${
                                isActionableAnomaly(kind) ? 'badge-danger' : 'badge-warning'
                              }`}
                            >
                              {ANOMALY_LABELS[kind]}
                            </span>
                          ))
                        )}
                      </div>
                    </td>
                    <td data-label="操作">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => void openEditModal(entry)}
                      >
                        修正・履歴
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ModalDialog
        open={modalOpen}
        title="勤怠の修正・休暇登録"
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setModalOpen(false)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="correction-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? '保存中...' : '修正を保存'}
            </button>
          </>
        }
      >
        <div className="segmented" role="group" aria-label="登録種別">
          <button
            type="button"
            aria-pressed={mode === 'work'}
            onClick={() => setMode('work')}
          >
            勤務打刻を修正
          </button>
          <button
            type="button"
            aria-pressed={mode === 'leave'}
            onClick={() => setMode('leave')}
          >
            休暇・休診を登録
          </button>
        </div>

        <form id="correction-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="corr-staff">スタッフ</label>
              <select
                id="corr-staff"
                required
                value={formStaffId}
                onChange={(event) => setFormStaffId(event.target.value)}
                data-error="corr-staff-err"
              >
                <option value="">選択してください</option>
                {staff.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
              <div id="corr-staff-err" className="error-msg">
                <span role="img" aria-label="エラー">
                  !
                </span>
                スタッフを選択してください。
              </div>
            </div>

            <div className="field">
              <label htmlFor="corr-date">対象日</label>
              <input
                id="corr-date"
                type="date"
                required
                value={formDate}
                onChange={(event) => setFormDate(event.target.value)}
                data-error="corr-date-err"
              />
              <div id="corr-date-err" className="error-msg">
                <span role="img" aria-label="エラー">
                  !
                </span>
                対象日を入力してください。
              </div>
            </div>
          </div>

          {mode === 'work' ? (
            <>
              <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
                <div className="field">
                  <label htmlFor="corr-in">出勤時刻</label>
                  <span id="corr-in-hint" className="hint">
                    例: 08:45
                  </span>
                  <input
                    id="corr-in"
                    type="time"
                    required
                    value={clockInTime}
                    onChange={(event) => setClockInTime(event.target.value)}
                    aria-describedby="corr-in-hint"
                    data-error="corr-in-err"
                  />
                  <div id="corr-in-err" className="error-msg">
                    <span role="img" aria-label="エラー">
                      !
                    </span>
                    出勤時刻を入力してください。
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="corr-out">退勤時刻</label>
                  <span id="corr-out-hint" className="hint">
                    勤務中の場合は空欄
                  </span>
                  <input
                    id="corr-out"
                    type="time"
                    value={clockOutTime}
                    onChange={(event) => setClockOutTime(event.target.value)}
                    aria-describedby="corr-out-hint"
                  />
                </div>
              </div>

              <div className="field" style={{ marginBottom: '0.9rem' }}>
                <div className="section-header" style={{ marginBottom: '0.35rem' }}>
                  <label>休憩区間（中抜け対応）</label>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() =>
                      setBreaks((prev) => [...prev, { startTime: '13:00', endTime: '14:30' }])
                    }
                  >
                    ＋ 休憩を追加
                  </button>
                </div>
                {breaks.length === 0 ? (
                  <p className="hint" style={{ margin: 0 }}>
                    休憩なし
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {breaks.map((range, index) => (
                      <div key={index} className="break-row">
                        <input
                          type="time"
                          aria-label={`休憩${index + 1} 開始`}
                          required
                          value={range.startTime}
                          onChange={(event) =>
                            setBreaks((prev) =>
                              prev.map((item, idx) =>
                                idx === index ? { ...item, startTime: event.target.value } : item,
                              ),
                            )
                          }
                        />
                        <span>〜</span>
                        <input
                          type="time"
                          aria-label={`休憩${index + 1} 終了`}
                          required
                          value={range.endTime}
                          onChange={(event) =>
                            setBreaks((prev) =>
                              prev.map((item, idx) =>
                                idx === index ? { ...item, endTime: event.target.value } : item,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => setBreaks((prev) => prev.filter((_, idx) => idx !== index))}
                        >
                          削除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="corr-leave">休暇種別</label>
                <select
                  id="corr-leave"
                  value={leaveType}
                  onChange={(event) => setLeaveType(event.target.value as LeaveType)}
                >
                  {LEAVE_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {LEAVE_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
              </div>
              {leavePrecheckError ? (
                <div className="inline-alert" role="alert">
                  {leavePrecheckError}
                </div>
              ) : leavePrecheck && leavePrecheck.warnings.length > 0 ? (
                <LeaveWarningPanel warnings={leavePrecheck.warnings} />
              ) : null}
            </div>
          )}

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="corr-note">備考</label>
              <input
                id="corr-note"
                type="text"
                maxLength={200}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="急患対応・通院など"
              />
            </div>
            <div className="field">
              <label htmlFor="corr-actor">修正者</label>
              <input
                id="corr-actor"
                type="text"
                maxLength={60}
                required
                value={actor}
                onChange={(event) => setActor(event.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="corr-reason">修正理由（必須）</label>
            <span id="corr-reason-hint" className="hint">
              監査履歴として保存されます（例: 退勤打刻忘れのため修正）
            </span>
            <textarea
              id="corr-reason"
              required
              maxLength={200}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              aria-describedby="corr-reason-hint"
              data-error="corr-reason-err"
            />
            <div id="corr-reason-err" className="error-msg">
              <span role="img" aria-label="エラー">
                !
              </span>
              修正理由を入力してください。
            </div>
          </div>

          {formError ? (
            <div className="inline-alert" role="alert" style={{ marginTop: '0.75rem' }}>
              {formError}
            </div>
          ) : null}
        </form>

        {auditLogs.length > 0 ? (
          <div>
            <h2 className="dialog-title" style={{ fontSize: '0.95rem', marginBottom: '0.5rem' }}>
              修正履歴（{auditLogs.length}件）
            </h2>
            <ul className="audit-list">
              {auditLogs.map((log) => (
                <li key={log.id} className="audit-item">
                  <div className="audit-meta">
                    <span>
                      {formatAuditTimestamp(log.createdAt)} / {log.actor}
                    </span>
                    <span>理由: {log.reason}</span>
                  </div>
                  <div>
                    {summarizeStatus(log.beforeStatus)} → {summarizeStatus(log.afterStatus)}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </ModalDialog>
    </section>
  );
}
