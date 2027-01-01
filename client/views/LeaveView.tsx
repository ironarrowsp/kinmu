import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  ApiError,
  cancelLeaveRequestApi,
  checkLeaveRequest,
  createLeaveRequestApi,
  decideLeaveRequestApi,
  fetchLeaveCalendar,
  fetchLeaveRequests,
  fetchPaidLeaveLedger,
  fetchPaidLeaveOverview,
  grantPaidLeaveApi,
  resendLeaveNotificationApi,
  resyncReservationBlockApi,
} from '../api.ts';
import { LeaveCalendar } from '../components/LeaveCalendar.tsx';
import {
  LeaveWarningPanel,
  isBlockingWarning,
} from '../components/LeaveWarningPanel.tsx';
import { ModalDialog } from '../components/ModalDialog.tsx';
import { PinPad } from '../components/PinPad.tsx';
import { addCalendarDays, formatDateShortJa, toJstYearMonth } from '../../shared/domain/time.ts';
import {
  LEAVE_REQUEST_STATUS_LABELS,
  LEAVE_TYPES,
  LEAVE_TYPE_LABELS,
  PAID_LEAVE_LEDGER_LABELS,
  STAFF_ROLE_LABELS,
  type IsoDate,
  type LeaveCalendarEntry,
  type LeavePrecheckResult,
  type LeaveRequestWithContext,
  type LeaveType,
  type PaidLeaveLedgerEntry,
  type PublicClinicSettings,
  type Staff,
  type StaffId,
  type StaffPaidLeaveOverview,
  type YearMonth,
} from '../../shared/domain/types.ts';

interface LeaveViewProps {
  settings: PublicClinicSettings;
  staff: readonly Staff[];
  today: IsoDate;
  adminPin: string | null;
  onRequestAdminUnlock: (onUnlocked: (pin: string) => void) => void;
  onUnauthorized: () => void;
  onDataChanged: () => Promise<void>;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

type SubView = 'calendar' | 'admin';
type StatusFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled';

function formatDateTimeJa(iso: string): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(Date.parse(iso)));
}

function formatTargetDateJa(date: IsoDate, currentYear: string): string {
  const short = formatDateShortJa(date);
  return date.slice(0, 4) === currentYear ? short : `${date.slice(0, 4)}/${short}`;
}

function getNotificationChannelShort(channel: 'mock' | 'slack' | 'line'): string {
  if (channel === 'line') return 'LINE';
  if (channel === 'slack') return 'Slack';
  return 'テスト';
}

function getNotificationChannelFull(channel: 'mock' | 'slack' | 'line'): string {
  if (channel === 'line') return 'LINE Messaging API';
  if (channel === 'slack') return 'Slack';
  return 'テスト通知（準備前シミュレーション）';
}

export function LeaveView({
  settings,
  staff,
  today,
  adminPin,
  onRequestAdminUnlock,
  onUnauthorized,
  onDataChanged,
  onNotify,
}: LeaveViewProps) {
  const reqCaptionId = useId();
  const balCaptionId = useId();
  const currentYear = today.slice(0, 4);
  const earliestPaidDate = addCalendarDays(today, settings.paidLeaveNoticeDays);

  const [subView, setSubView] = useState<SubView>('calendar');
  const [calendarMonth, setCalendarMonth] = useState<YearMonth>(() => toJstYearMonth(today));
  const [calendarEntries, setCalendarEntries] = useState<readonly LeaveCalendarEntry[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [requests, setRequests] = useState<readonly LeaveRequestWithContext[]>([]);
  const [overview, setOverview] = useState<readonly StaffPaidLeaveOverview[]>([]);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const [applyOpen, setApplyOpen] = useState(false);
  const [applyStaffId, setApplyStaffId] = useState<string>('');
  const [applyDate, setApplyDate] = useState<string>(addCalendarDays(today, 32));
  const [applyLeaveType, setApplyLeaveType] = useState<LeaveType>('paid_leave');
  const [applyPin, setApplyPin] = useState('');
  const [warningConfirmed, setWarningConfirmed] = useState(false);
  const [precheck, setPrecheck] = useState<LeavePrecheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [precheckError, setPrecheckError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [decidingItem, setDecidingItem] = useState<LeaveRequestWithContext | null>(null);
  const [decisionMode, setDecisionMode] = useState<'approve' | 'reject'>('approve');
  const [decisionActor, setDecisionActor] = useState('院長');
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);

  const [grantTarget, setGrantTarget] = useState<Staff | null>(null);
  const [grantDelta, setGrantDelta] = useState('10');
  const [grantNote, setGrantNote] = useState('年次有給休暇付与');
  const [grantActor, setGrantActor] = useState('院長');
  const [grantError, setGrantError] = useState<string | null>(null);
  const [granting, setGranting] = useState(false);

  const [ledgerTarget, setLedgerTarget] = useState<Staff | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<readonly PaidLeaveLedgerEntry[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const [notifItem, setNotifItem] = useState<LeaveRequestWithContext | null>(null);
  const [resendingNotif, setResendingNotif] = useState(false);

  const loadCalendar = useCallback(async () => {
    setCalendarLoading(true);
    setCalendarError(null);
    try {
      const data = await fetchLeaveCalendar(calendarMonth);
      setCalendarEntries(data.entries);
    } catch (error) {
      setCalendarError(
        error instanceof Error ? error.message : '休暇カレンダーの取得に失敗しました。',
      );
    } finally {
      setCalendarLoading(false);
    }
  }, [calendarMonth]);

  const loadAdminData = useCallback(
    async (pinOverride?: string | null) => {
      const pinToUse = pinOverride !== undefined ? pinOverride : adminPin;
      if (settings.adminPinEnabled && !pinToUse) return;
      setAdminLoading(true);
      setAdminError(null);
      try {
        const [reqData, ovData] = await Promise.all([
          fetchLeaveRequests('all', pinToUse),
          fetchPaidLeaveOverview(currentYear, pinToUse),
        ]);
        setRequests(reqData.items);
        setOverview(ovData.items);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setSubView('calendar');
          onUnauthorized();
          return;
        }
        setAdminError(error instanceof Error ? error.message : '有給データの取得に失敗しました。');
      } finally {
        setAdminLoading(false);
      }
    },
    [adminPin, settings.adminPinEnabled, currentYear, onUnauthorized],
  );

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  useEffect(() => {
    if (subView === 'admin') {
      void loadAdminData();
    }
  }, [subView, loadAdminData]);

  useEffect(() => {
    if (!applyOpen || !applyStaffId || !applyDate) return;
    let active = true;
    setChecking(true);
    setPrecheckError(null);
    setWarningConfirmed(false);
    checkLeaveRequest({
      staffId: applyStaffId as StaffId,
      date: applyDate as IsoDate,
      leaveType: applyLeaveType,
    })
      .then((res) => {
        if (active) setPrecheck(res.precheck);
      })
      .catch((error) => {
        if (active) {
          setPrecheck(null);
          setPrecheckError(
            error instanceof Error ? error.message : '事前チェックの取得に失敗しました。',
          );
        }
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [applyOpen, applyStaffId, applyDate, applyLeaveType]);

  const applyStaff = staff.find((s) => s.id === applyStaffId) ?? null;
  const nonBlockingWarnings = (precheck?.warnings ?? []).filter((w) => !isBlockingWarning(w));
  const needsWarningAck = nonBlockingWarnings.length > 0 && Boolean(precheck?.eligible);
  const pendingCount = requests.filter((item) => item.request.status.kind === 'pending').length;
  const visibleRequests =
    statusFilter === 'all'
      ? requests
      : requests.filter((item) => item.request.status.kind === statusFilter);

  const ensureAdmin = (action: (pin: string | null) => void): void => {
    if (settings.adminPinEnabled && !adminPin) {
      onRequestAdminUnlock((pin) => action(pin));
      return;
    }
    action(adminPin);
  };

  const handleOpenAdminView = (): void => {
    ensureAdmin((pin) => {
      setSubView('admin');
      void loadAdminData(pin);
    });
  };

  const openApplyModal = (preset?: { staff?: Staff; date?: IsoDate }): void => {
    const initialStaff = preset?.staff ?? staff[0];
    setApplyStaffId(initialStaff?.id ?? '');
    setApplyDate(
      preset?.date ?? addCalendarDays(today, Math.max(settings.paidLeaveNoticeDays + 2, 32)),
    );
    setApplyLeaveType('paid_leave');
    setApplyPin('');
    setApplyError(null);
    setWarningConfirmed(false);
    setPrecheck(null);
    setPrecheckError(null);
    setApplyOpen(true);
  };

  const handleApplySubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!applyStaffId || !precheck?.eligible) return;
    if (needsWarningAck && !warningConfirmed) {
      setApplyError('警告内容の確認チェックを入れてください。');
      return;
    }
    if (applyStaff?.hasPin && applyPin.length !== 4) {
      setApplyError('4桁のPINコードを入力してください。');
      return;
    }

    setSubmitting(true);
    setApplyError(null);
    try {
      await createLeaveRequestApi({
        staffId: applyStaffId as StaffId,
        targetDate: applyDate as IsoDate,
        leaveType: applyLeaveType,
        pin: applyStaff?.hasPin ? applyPin : undefined,
      });
      setApplyOpen(false);
      if (subView === 'admin') {
        await loadAdminData();
      }
      await onDataChanged();
      onNotify(
        '休暇申請を管理者へ送信しました。承認されるとカレンダーと予約管理に反映されます。',
        'success',
      );
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : '申請の送信に失敗しました。');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecideSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!decidingItem) return;

    setDeciding(true);
    setDecisionError(null);
    try {
      const updated = await decideLeaveRequestApi(
        decidingItem.request.id,
        {
          decision: decisionMode,
          actor: decisionActor.trim() || '院長',
          decisionNote,
        },
        adminPin,
      );
      setDecidingItem(null);
      await Promise.all([loadAdminData(), loadCalendar(), onDataChanged()]);
      if (decisionMode === 'approve') {
        const blockMsg =
          updated.reservationBlock?.syncStatus === 'failed'
            ? '（予約ブロック外部同期に失敗しました。一覧から再送できます）'
            : '・予約不可を反映しました。';
        onNotify(`休暇申請を承認し、カレンダー・勤怠表${blockMsg}`, 'success');
      } else {
        onNotify('休暇申請を却下しました。', 'success');
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setDecidingItem(null);
        setSubView('calendar');
        onUnauthorized();
        return;
      }
      setDecisionError(error instanceof Error ? error.message : '処理に失敗しました。');
    } finally {
      setDeciding(false);
    }
  };

  const handleCancel = (item: LeaveRequestWithContext): void => {
    ensureAdmin(async (pin) => {
      try {
        await cancelLeaveRequestApi(item.request.id, undefined, pin);
        await Promise.all([loadAdminData(pin), loadCalendar(), onDataChanged()]);
        onNotify(
          item.request.status.kind === 'approved'
            ? '承認済休暇を取り消し、有給残日数と予約枠を戻しました。'
            : '申請を取り消しました。',
          'info',
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setSubView('calendar');
          onUnauthorized();
          return;
        }
        onNotify(error instanceof Error ? error.message : '取消に失敗しました。', 'error');
      }
    });
  };

  const handleResyncBlock = (blockId: string): void => {
    ensureAdmin(async (pin) => {
      try {
        const { block } = await resyncReservationBlockApi(blockId, pin);
        await Promise.all([loadAdminData(pin), loadCalendar()]);
        onNotify(
          block.syncStatus === 'synced'
            ? '予約管理アプリへ予約不可を再送信しました。'
            : block.syncError ?? '再送信に失敗しました。',
          block.syncStatus === 'synced' ? 'success' : 'error',
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setSubView('calendar');
          onUnauthorized();
          return;
        }
        onNotify(error instanceof Error ? error.message : '再送信に失敗しました。', 'error');
      }
    });
  };

  const openLedgerModal = (member: Staff): void => {
    ensureAdmin((pin) => {
      setLedgerTarget(member);
      setLedgerEntries([]);
      setLedgerLoading(true);
      fetchPaidLeaveLedger(member.id, pin)
        .then((res) => setLedgerEntries(res.entries))
        .catch((error) => {
          if (error instanceof ApiError && error.status === 401) {
            setLedgerTarget(null);
            onUnauthorized();
            return;
          }
          onNotify(error instanceof Error ? error.message : '履歴取得に失敗しました。', 'error');
        })
        .finally(() => setLedgerLoading(false));
    });
  };

  const handleGrantSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!grantTarget) return;
    setGranting(true);
    setGrantError(null);
    try {
      await grantPaidLeaveApi(
        grantTarget.id,
        {
          deltaDays: Number(grantDelta),
          note: grantNote,
          actor: grantActor.trim() || '院長',
        },
        adminPin,
      );
      setGrantTarget(null);
      await Promise.all([loadAdminData(), onDataChanged()]);
      onNotify(`${grantTarget.name} さんの有給残日数を更新しました。`, 'success');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setGrantTarget(null);
        onUnauthorized();
        return;
      }
      setGrantError(error instanceof Error ? error.message : '付与処理に失敗しました。');
    } finally {
      setGranting(false);
    }
  };

  const handleResendNotification = (item: LeaveRequestWithContext): void => {
    ensureAdmin(async (pin) => {
      setResendingNotif(true);
      try {
        const { notification } = await resendLeaveNotificationApi(item.request.id, pin);
        await loadAdminData(pin);
        setNotifItem((prev) => (prev ? { ...prev, latestNotification: notification } : null));
        onNotify('LINE / Slack 通知を再送信しました。', 'success');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          setNotifItem(null);
          onUnauthorized();
          return;
        }
        onNotify(error instanceof Error ? error.message : '通知送信に失敗しました。', 'error');
      } finally {
        setResendingNotif(false);
      }
    });
  };

  const notificationChannelLabel =
    settings.approvalChannelMode === 'line'
      ? 'LINE'
      : settings.approvalChannelMode === 'slack'
        ? 'Slack'
        : settings.approvalChannelMode === 'mock'
          ? 'テスト通知（準備前シミュレーション）'
          : 'オフ';

  return (
    <div className="settings-stack">
      <div className="section-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="section-title">有給・休暇カレンダー</h2>
          <p className="section-desc">
            申請は管理者のみに送信され、承認された休暇結果だけがカレンダーと予約管理へ反映されます。
            有給休暇は{settings.paidLeaveNoticeDays}日以上前（本日申請なら{' '}
            <strong>{earliestPaidDate}</strong> 以降）に申請してください。
          </p>
        </div>

        <div className="action-group">
          <div className="segmented" role="group" aria-label="表示切替">
            <button
              type="button"
              aria-pressed={subView === 'calendar'}
              onClick={() => setSubView('calendar')}
            >
              カレンダー・申請
            </button>
            <button
              type="button"
              aria-pressed={subView === 'admin'}
              onClick={handleOpenAdminView}
            >
              管理者承認・台帳{settings.adminPinEnabled && !adminPin ? ' 🔒' : ''}
            </button>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => openApplyModal()}>
            ＋ 有給・休暇を申請
          </button>
        </div>
      </div>

      {subView === 'calendar' ? (
        calendarError ? (
          <div className="inline-alert" role="alert">
            {calendarError}
          </div>
        ) : (
          <LeaveCalendar
            month={calendarMonth}
            today={today}
            entries={calendarEntries}
            loading={calendarLoading}
            onMonthChange={setCalendarMonth}
            onSelectDate={(date) => openApplyModal({ date })}
          />
        )
      ) : (
        <>
          <section aria-label="管理者専用 休暇申請と承認">
            <div className="toolbar">
              <div className="filter-chips" role="group" aria-label="申請状態で絞り込み">
                {(
                  [
                    ['all', 'すべて'],
                    ['pending', `承認待ち (${pendingCount})`],
                    ['approved', '承認済'],
                    ['rejected', '却下'],
                    ['cancelled', '取消済'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className="chip"
                    aria-pressed={statusFilter === value}
                    onClick={() => setStatusFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="hint">
                管理者専用表示 / 最低出勤基準: 全体 {settings.minStaffPerDay}名 / 通知:{' '}
                {notificationChannelLabel}
              </div>
            </div>

            {adminError ? (
              <div className="inline-alert" role="alert">
                {adminError}
              </div>
            ) : adminLoading ? (
              <div className="card empty-state">読み込み中...</div>
            ) : visibleRequests.length === 0 ? (
              <div className="card empty-state">該当する有給・休暇申請はありません。</div>
            ) : (
              <div tabIndex={0} role="region" aria-labelledby={reqCaptionId} className="table-wrapper">
                <table>
                  <caption id={reqCaptionId}>
                    管理者専用 申請・承認一覧（{visibleRequests.length}件）
                  </caption>
                  <thead>
                    <tr>
                      <th>取得日 / スタッフ</th>
                      <th>種別</th>
                      <th>状態</th>
                      <th>警告・確認事項</th>
                      <th>通知 / 予約反映</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRequests.map((item) => {
                      const { request, staff: member, precheck: itemPrecheck } = item;
                      const hasWarning = itemPrecheck.warnings.length > 0;
                      return (
                        <tr
                          key={request.id}
                          data-alert={
                            request.status.kind === 'pending' && hasWarning ? 'true' : 'false'
                          }
                        >
                          <th>
                            <div>{formatTargetDateJa(request.targetDate, currentYear)}</div>
                            <div className="hint">
                              {member.name}（{STAFF_ROLE_LABELS[member.role]}）
                            </div>
                          </th>
                          <td data-label="種別">{LEAVE_TYPE_LABELS[request.leaveType]}</td>
                          <td data-label="状態">
                            <div className="stacked-cell-value">
                              <span
                                className={`badge ${
                                  request.status.kind === 'approved'
                                    ? 'badge-working'
                                    : request.status.kind === 'pending'
                                      ? 'badge-warning'
                                      : request.status.kind === 'rejected'
                                        ? 'badge-danger'
                                        : 'badge-leave'
                                }`}
                              >
                                {LEAVE_REQUEST_STATUS_LABELS[request.status.kind]}
                              </span>
                              {(request.status.kind === 'approved' ||
                                request.status.kind === 'rejected') &&
                              request.status.decisionNote ? (
                                <div className="hint">メモ: {request.status.decisionNote}</div>
                              ) : null}
                            </div>
                          </td>
                          <td data-label="警告・確認事項" className="warning-cell">
                            {request.status.kind === 'pending' ? (
                              itemPrecheck.warnings.length > 0 ? (
                                <LeaveWarningPanel warnings={itemPrecheck.warnings} compact />
                              ) : (
                                <span className="hint">
                                  問題なし（残{itemPrecheck.remainingStaffCount}名）
                                </span>
                              )
                            ) : request.warningSnapshot.length > 0 ? (
                              <LeaveWarningPanel warnings={request.warningSnapshot} compact />
                            ) : (
                              <span className="hint">なし</span>
                            )}
                          </td>
                          <td data-label="通知 / 予約反映">
                            <div className="anomaly-list">
                              {item.latestNotification ? (
                                <span
                                  className={`badge ${
                                    item.latestNotification.deliveryStatus === 'sent'
                                      ? 'badge-clocked_out'
                                      : 'badge-danger'
                                  }`}
                                >
                                  {getNotificationChannelShort(item.latestNotification.channel)}
                                  {item.latestNotification.deliveryStatus === 'sent'
                                    ? '通知済'
                                    : '送信失敗'}
                                </span>
                              ) : (
                                <span className="hint">未送信</span>
                              )}
                              {item.reservationBlock ? (
                                <span
                                  className={`badge ${
                                    item.reservationBlock.syncStatus === 'failed'
                                      ? 'badge-danger'
                                      : 'badge-working'
                                  }`}
                                >
                                  {item.reservationBlock.syncStatus === 'synced'
                                    ? '予約不可反映済'
                                    : item.reservationBlock.syncStatus === 'failed'
                                      ? '予約同期失敗'
                                      : '予約不可(ローカル)'}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td data-label="操作">
                            <div className="action-group">
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                onClick={() => setNotifItem(item)}
                              >
                                通知内容
                              </button>
                              {item.reservationBlock?.syncStatus === 'failed' ? (
                                <button
                                  type="button"
                                  className="btn btn-outline btn-sm"
                                  onClick={() => handleResyncBlock(item.reservationBlock!.id)}
                                >
                                  予約再同期
                                </button>
                              ) : null}
                              {request.status.kind === 'pending' ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={() =>
                                      ensureAdmin(() => {
                                        setDecidingItem(item);
                                        setDecisionMode('approve');
                                        setDecisionNote('');
                                        setDecisionError(null);
                                      })
                                    }
                                  >
                                    承認
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-outline btn-sm"
                                    onClick={() =>
                                      ensureAdmin(() => {
                                        setDecidingItem(item);
                                        setDecisionMode('reject');
                                        setDecisionNote('');
                                        setDecisionError(null);
                                      })
                                    }
                                  >
                                    却下
                                  </button>
                                </>
                              ) : null}
                              {request.status.kind === 'pending' ||
                              request.status.kind === 'approved' ? (
                                <button
                                  type="button"
                                  className="btn btn-outline btn-sm"
                                  onClick={() => handleCancel(item)}
                                >
                                  取消
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-label="有給残日数と年5日取得義務">
            <div className="section-header">
              <div>
                <h2 className="section-title">有給残日数・年5日取得進捗（{currentYear}年）</h2>
                <p className="section-desc">
                  付与・取得・取消返還の履歴を台帳で管理し、年間5日取得義務の残日数を確認できます。
                </p>
              </div>
            </div>

            <div tabIndex={0} role="region" aria-labelledby={balCaptionId} className="table-wrapper">
              <table>
                <caption id={balCaptionId}>スタッフ別 有給管理台帳サマリー</caption>
                <thead>
                  <tr>
                    <th>スタッフ</th>
                    <th className="num-cell">保有残日数</th>
                    <th className="num-cell">申請中</th>
                    <th className="num-cell">利用可能残</th>
                    <th className="num-cell">{currentYear}年 取得済</th>
                    <th className="num-cell">年5日義務 残り</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.map((row) => (
                    <tr key={row.staff.id}>
                      <th>
                        <div>{row.staff.name}</div>
                        <div className="hint">{STAFF_ROLE_LABELS[row.staff.role]}</div>
                      </th>
                      <td data-label="保有残日数" className="num-cell">
                        <strong>{row.staff.paidLeaveBalance}日</strong>
                      </td>
                      <td data-label="申請中" className="num-cell">
                        {row.pendingDays}日
                      </td>
                      <td data-label="利用可能残" className="num-cell">
                        {row.availableBalance}日
                      </td>
                      <td data-label={`${currentYear}年 取得済`} className="num-cell">
                        {row.usedDaysInYear}日
                      </td>
                      <td data-label="年5日義務 残り" className="num-cell">
                        {row.obligationRemaining > 0 ? (
                          <span className="badge badge-warning">あと{row.obligationRemaining}日</span>
                        ) : (
                          <span className="badge badge-working">達成</span>
                        )}
                      </td>
                      <td data-label="操作">
                        <div className="action-group">
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => openApplyModal({ staff: row.staff })}
                          >
                            申請
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() =>
                              ensureAdmin(() => {
                                setGrantTarget(row.staff);
                                setGrantDelta('10');
                                setGrantNote('年次有給休暇付与');
                                setGrantError(null);
                              })
                            }
                          >
                            付与・調整
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => openLedgerModal(row.staff)}
                          >
                            台帳
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <ModalDialog
        open={applyOpen}
        title="有給・休暇申請"
        onClose={() => setApplyOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setApplyOpen(false)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="leave-apply-form"
              className="btn btn-primary"
              disabled={
                submitting ||
                checking ||
                !precheck?.eligible ||
                (needsWarningAck && !warningConfirmed)
              }
            >
              {submitting ? '送信中...' : '申請を送信'}
            </button>
          </>
        }
      >
        <form id="leave-apply-form" onSubmit={(event) => void handleApplySubmit(event)}>
          <div className="inline-info" style={{ marginBottom: '0.9rem' }}>
            申請内容は管理者のみに通知されます。承認された結果だけがカレンダーと予約管理（予約不可枠）へ反映されます。
          </div>

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="lv-staff">申請者</label>
              <select
                id="lv-staff"
                required
                value={applyStaffId}
                onChange={(event) => setApplyStaffId(event.target.value)}
              >
                {staff.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}（{STAFF_ROLE_LABELS[member.role]}）
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="lv-type">休暇種別</label>
              <select
                id="lv-type"
                value={applyLeaveType}
                onChange={(event) => setApplyLeaveType(event.target.value as LeaveType)}
              >
                {LEAVE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {LEAVE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field" style={{ marginBottom: '0.9rem' }}>
            <label htmlFor="lv-date">希望日</label>
            <span id="lv-date-hint" className="hint">
              {applyLeaveType === 'paid_leave' || applyLeaveType === 'half_paid_leave'
                ? `有給休暇は${settings.paidLeaveNoticeDays}日以上前（${earliestPaidDate}以降）のみ申請できます`
                : '希望日を選択してください'}
            </span>
            <input
              id="lv-date"
              type="date"
              required
              value={applyDate}
              onChange={(event) => setApplyDate(event.target.value)}
              aria-describedby="lv-date-hint"
            />
          </div>

          {checking ? (
            <div className="inline-info" style={{ marginBottom: '0.9rem' }}>
              予約管理アプリと当日の出勤人員を確認しています...
            </div>
          ) : precheckError ? (
            <div className="inline-alert" role="alert" style={{ marginBottom: '0.9rem' }}>
              {precheckError}
            </div>
          ) : precheck ? (
            <div style={{ marginBottom: '0.9rem' }}>
              <div className="status-box" style={{ marginBottom: '0.6rem' }}>
                <span className="hint">
                  事前通告: <strong>{precheck.daysInAdvance}日前</strong>
                </span>
                <span className="hint">
                  当日出勤予定: <strong>{precheck.remainingStaffCount}名</strong> / 全
                  {precheck.totalActiveStaff}名
                </span>
                <span className="hint">
                  利用可能有給残: <strong>{precheck.availableBalance}日</strong>
                </span>
              </div>
              {precheck.warnings.length > 0 ? (
                <LeaveWarningPanel warnings={precheck.warnings} />
              ) : (
                <div className="inline-success">
                  担当患者の予約や人員不足の警告はありません。申請できます。
                </div>
              )}
              {needsWarningAck ? (
                <label className="toggle-label" style={{ marginTop: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={warningConfirmed}
                    onChange={(event) => setWarningConfirmed(event.target.checked)}
                  />
                  警告内容を確認し、予約変更・引き継ぎを相談のうえ申請します
                </label>
              ) : null}
            </div>
          ) : null}

          {applyStaff?.hasPin ? (
            <div style={{ marginBottom: '0.9rem' }}>
              <PinPad value={applyPin} onChange={setApplyPin} label="申請者の4桁PINを入力" />
            </div>
          ) : null}

          {applyError ? (
            <div className="inline-alert" role="alert">
              {applyError}
            </div>
          ) : null}
        </form>
      </ModalDialog>

      <ModalDialog
        open={decidingItem !== null}
        title={decisionMode === 'approve' ? '休暇申請の承認' : '休暇申請の却下'}
        onClose={() => setDecidingItem(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setDecidingItem(null)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="leave-decide-form"
              className={decisionMode === 'approve' ? 'btn btn-primary' : 'btn btn-danger'}
              disabled={deciding}
            >
              {deciding
                ? '処理中...'
                : decisionMode === 'approve'
                  ? '承認してカレンダー・予約へ反映'
                  : '却下する'}
            </button>
          </>
        }
      >
        {decidingItem ? (
          <form id="leave-decide-form" onSubmit={(event) => void handleDecideSubmit(event)}>
            <div className="status-box" style={{ marginBottom: '0.9rem' }}>
              <div>
                <strong>{decidingItem.staff.name}</strong>
                <div className="hint">
                  {formatDateShortJa(decidingItem.request.targetDate)} /{' '}
                  {LEAVE_TYPE_LABELS[decidingItem.request.leaveType]}
                </div>
              </div>
              {decisionMode === 'approve' ? (
                <span className="badge badge-working">承認後は予約不可になります</span>
              ) : null}
            </div>

            {decisionMode === 'approve' && decidingItem.precheck.warnings.length > 0 ? (
              <div style={{ marginBottom: '0.9rem' }}>
                <LeaveWarningPanel warnings={decidingItem.precheck.warnings} />
              </div>
            ) : null}

            <div className="field" style={{ marginBottom: '0.9rem' }}>
              <label htmlFor="dec-actor">承認者</label>
              <input
                id="dec-actor"
                type="text"
                required
                value={decisionActor}
                onChange={(event) => setDecisionActor(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="dec-note">管理者メモ（任意）</label>
              <textarea
                id="dec-note"
                maxLength={200}
                value={decisionNote}
                onChange={(event) => setDecisionNote(event.target.value)}
                placeholder="患者予約は翌週へ振替済など"
              />
            </div>

            {decisionError ? (
              <div className="inline-alert" role="alert" style={{ marginTop: '0.75rem' }}>
                {decisionError}
              </div>
            ) : null}
          </form>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={grantTarget !== null}
        title={grantTarget ? `${grantTarget.name} さんの有給付与・調整` : '有給付与・調整'}
        onClose={() => setGrantTarget(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setGrantTarget(null)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="grant-form"
              className="btn btn-primary"
              disabled={granting}
            >
              {granting ? '更新中...' : '台帳に記録する'}
            </button>
          </>
        }
      >
        {grantTarget ? (
          <form id="grant-form" onSubmit={(event) => void handleGrantSubmit(event)}>
            <div className="inline-info" style={{ marginBottom: '0.9rem' }}>
              現在の残日数: <strong>{grantTarget.paidLeaveBalance}日</strong>
            </div>
            <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="gr-delta">増減日数（マイナスで減算）</label>
                <input
                  id="gr-delta"
                  type="number"
                  step="0.5"
                  min="-40"
                  max="40"
                  required
                  value={grantDelta}
                  onChange={(event) => setGrantDelta(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="gr-actor">記録者</label>
                <input
                  id="gr-actor"
                  type="text"
                  required
                  value={grantActor}
                  onChange={(event) => setGrantActor(event.target.value)}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="gr-note">理由</label>
              <input
                id="gr-note"
                type="text"
                required
                maxLength={200}
                value={grantNote}
                onChange={(event) => setGrantNote(event.target.value)}
              />
            </div>
            {grantError ? (
              <div className="inline-alert" role="alert" style={{ marginTop: '0.75rem' }}>
                {grantError}
              </div>
            ) : null}
          </form>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={notifItem !== null}
        title="LINE / Slack 承認通知プレビュー"
        onClose={() => setNotifItem(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setNotifItem(null)}
            >
              閉じる
            </button>
            {notifItem && settings.approvalChannelMode !== 'none' ? (
              <button
                type="button"
                className="btn btn-outline"
                disabled={resendingNotif}
                onClick={() => handleResendNotification(notifItem)}
              >
                {resendingNotif ? '送信中...' : '再通知を送る'}
              </button>
            ) : null}
          </>
        }
      >
        {notifItem ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            {notifItem.latestNotification ? (
              <>
                <div className="status-box">
                  <span
                    className={`badge ${
                      notifItem.latestNotification.deliveryStatus === 'sent'
                        ? 'badge-clocked_out'
                        : 'badge-danger'
                    }`}
                  >
                    {getNotificationChannelFull(notifItem.latestNotification.channel)}
                  </span>
                  <span className="hint">
                    {formatDateTimeJa(notifItem.latestNotification.createdAt)}
                  </span>
                </div>
                {notifItem.latestNotification.errorMessage ? (
                  <div className="inline-alert">{notifItem.latestNotification.errorMessage}</div>
                ) : null}
                <pre
                  style={{
                    margin: 0,
                    padding: '0.9rem',
                    borderRadius: '10px',
                    background: '#f8fafc',
                    border: '1px solid var(--border)',
                    whiteSpace: 'pre-wrap',
                    fontSize: '0.88rem',
                    lineHeight: 1.6,
                  }}
                >
                  {notifItem.latestNotification.summaryText}
                </pre>
              </>
            ) : (
              <div className="inline-info">
                この申請はまだ通知が送信されていません。LINE / Slack を設定して「再通知を送る」で送信できます。
              </div>
            )}

            {notifItem.request.status.kind === 'pending' ? (
              <div className="action-group">
                {(['approve', 'reject'] as const).map((simMode) => (
                  <button
                    key={simMode}
                    type="button"
                    className={simMode === 'approve' ? 'btn btn-primary' : 'btn btn-outline'}
                    onClick={() =>
                      ensureAdmin(() => {
                        const target = notifItem;
                        setNotifItem(null);
                        setDecidingItem(target);
                        setDecisionMode(simMode);
                        setDecisionNote(
                          simMode === 'approve' ? 'チャット確認後に承認' : 'チャット確認後に却下',
                        );
                        setDecisionError(null);
                      })
                    }
                  >
                    {simMode === 'approve' ? '承認する（シミュレート）' : '却下する（シミュレート）'}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={ledgerTarget !== null}
        title={ledgerTarget ? `${ledgerTarget.name} さんの有給台帳` : '有給台帳'}
        onClose={() => setLedgerTarget(null)}
      >
        {ledgerLoading ? (
          <div className="empty-state">読み込み中...</div>
        ) : ledgerEntries.length === 0 ? (
          <div className="empty-state">履歴はありません。</div>
        ) : (
          <ul className="audit-list">
            {ledgerEntries.map((entry) => (
              <li key={entry.id} className="audit-item">
                <div className="audit-meta">
                  <span>
                    {formatDateTimeJa(entry.createdAt)} / {entry.actor}
                  </span>
                  <span className="badge badge-role">
                    {PAID_LEAVE_LEDGER_LABELS[entry.entryKind]}
                  </span>
                </div>
                <div>
                  <strong>
                    {entry.deltaDays > 0 ? `+${entry.deltaDays}` : entry.deltaDays}日
                  </strong>{' '}
                  （残 {entry.balanceAfter}日） — {entry.note}
                  {entry.targetDate ? ` [${entry.targetDate}]` : ''}
                </div>
              </li>
            ))}
          </ul>
        )}
      </ModalDialog>
    </div>
  );
}
