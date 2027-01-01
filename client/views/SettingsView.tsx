import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  ApiError,
  createStaffRequest,
  fetchAllStaff,
  fetchLocalReservations,
  fetchReservationBlocks,
  fetchSettings,
  syncLocalReservationsApi,
  testApprovalNotificationApi,
  testReservationConnectionApi,
  updateSettingsRequest,
  updateStaffRequest,
} from '../api.ts';
import { ModalDialog } from '../components/ModalDialog.tsx';
import {
  APPROVAL_CHANNEL_LABELS,
  APPROVAL_CHANNEL_MODES,
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  RESERVATION_MODES,
  RESERVATION_MODE_LABELS,
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  type ApprovalChannelMode,
  type ClinicSettings,
  type EmploymentType,
  type IsoDate,
  type ReservationAppointment,
  type ReservationMode,
  type ReservationStaffBlock,
  type Staff,
  type StaffRole,
  type TimeHHMM,
} from '../../shared/domain/types.ts';

interface SettingsViewProps {
  directorCode: string;
  onDirectorCodeUpdated: (nextCode: string) => void;
  onAdminPinUpdated: (nextPin: string | null) => void;
  onUnauthorized: () => void;
  onDataChanged: () => Promise<void>;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

export function SettingsView({
  directorCode,
  onDirectorCodeUpdated,
  onAdminPinUpdated,
  onUnauthorized,
  onDataChanged,
  onNotify,
}: SettingsViewProps) {
  const captionId = useId();
  const [loadedSettings, setLoadedSettings] = useState<ClinicSettings | null>(null);
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  const [allStaff, setAllStaff] = useState<readonly Staff[]>([]);
  const [loading, setLoading] = useState(true);

  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<Staff | null>(null);
  const [staffCode, setStaffCode] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<StaffRole>('hygienist');
  const [employmentType, setEmploymentType] = useState<EmploymentType>('full_time');
  const [scheduledStart, setScheduledStart] = useState('08:45');
  const [scheduledEnd, setScheduledEnd] = useState('18:30');
  const [scheduledBreakMinutes, setScheduledBreakMinutes] = useState('90');
  const [paidLeaveBalance, setPaidLeaveBalance] = useState('10');
  const [pinMode, setPinMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newPin, setNewPin] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [savingStaff, setSavingStaff] = useState(false);

  const [clinicName, setClinicName] = useState('');
  const [morningStart, setMorningStart] = useState<string>('09:00');
  const [morningEnd, setMorningEnd] = useState<string>('13:00');
  const [afternoonStart, setAfternoonStart] = useState<string>('14:30');
  const [afternoonEnd, setAfternoonEnd] = useState<string>('18:30');
  const [overtimeThreshold, setOvertimeThreshold] = useState('480');
  const [paidLeaveNoticeDays, setPaidLeaveNoticeDays] = useState('30');
  const [minStaffPerDay, setMinStaffPerDay] = useState('4');
  const [minRoleDentist, setMinRoleDentist] = useState('1');
  const [minRoleHygienist, setMinRoleHygienist] = useState('1');
  const [minRoleAssistant, setMinRoleAssistant] = useState('1');
  const [minRoleReceptionist, setMinRoleReceptionist] = useState('1');
  const [reservationMode, setReservationMode] = useState<ReservationMode>('mock');
  const [reservationApiUrl, setReservationApiUrl] = useState('');
  const [reservationBlockApiUrl, setReservationBlockApiUrl] = useState('');
  const [qrPunchEnabled, setQrPunchEnabled] = useState(true);
  const [qrTokenTtlSeconds, setQrTokenTtlSeconds] = useState('600');
  const [qrBaseUrl, setQrBaseUrl] = useState('');
  const [breakPunchEnabled, setBreakPunchEnabled] = useState(true);
  const [reservationBlocks, setReservationBlocks] = useState<readonly ReservationStaffBlock[]>([]);
  const [reservationTokenMode, setReservationTokenMode] = useState<'keep' | 'set' | 'clear'>(
    'keep',
  );
  const [newReservationToken, setNewReservationToken] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [approvalChannelMode, setApprovalChannelMode] = useState<ApprovalChannelMode>('mock');
  const [slackWebhookUrl, setSlackWebhookUrl] = useState('');
  const [slackSecretMode, setSlackSecretMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newSlackSecret, setNewSlackSecret] = useState('');
  const [lineTargetId, setLineTargetId] = useState('');
  const [lineTokenMode, setLineTokenMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newLineToken, setNewLineToken] = useState('');
  const [lineSecretMode, setLineSecretMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newLineSecret, setNewLineSecret] = useState('');
  const [testingNotif, setTestingNotif] = useState(false);
  const [notifTestResult, setNotifTestResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  const [localAppointments, setLocalAppointments] = useState<readonly ReservationAppointment[]>([]);
  const [aptDate, setAptDate] = useState('');
  const [aptStart, setAptStart] = useState('10:00');
  const [aptEnd, setAptEnd] = useState('10:30');
  const [aptPatient, setAptPatient] = useState('');
  const [aptStaffCode, setAptStaffCode] = useState('');
  const [aptTreatment, setAptTreatment] = useState('定期検診');
  const [addingApt, setAddingApt] = useState(false);
  const [aptError, setAptError] = useState<string | null>(null);
  const [directorCodeMode, setDirectorCodeMode] = useState<'keep' | 'set'>('keep');
  const [newDirectorCode, setNewDirectorCode] = useState('');
  const [confirmDirectorCode, setConfirmDirectorCode] = useState('');
  const [adminPinMode, setAdminPinMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newAdminPin, setNewAdminPin] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const applySettingsToForm = useCallback((next: ClinicSettings) => {
    setClinicName(next.clinicName);
    setMorningStart(next.morningStart);
    setMorningEnd(next.morningEnd);
    setAfternoonStart(next.afternoonStart);
    setAfternoonEnd(next.afternoonEnd);
    setOvertimeThreshold(String(next.dailyOvertimeThresholdMinutes));
    setPaidLeaveNoticeDays(String(next.paidLeaveNoticeDays));
    setMinStaffPerDay(String(next.minStaffPerDay));
    setMinRoleDentist(String(next.minStaffByRole.dentist));
    setMinRoleHygienist(String(next.minStaffByRole.hygienist));
    setMinRoleAssistant(String(next.minStaffByRole.assistant));
    setMinRoleReceptionist(String(next.minStaffByRole.receptionist));
    setReservationMode(next.reservationMode);
    setReservationApiUrl(next.reservationApiUrl);
    setReservationBlockApiUrl(next.reservationBlockApiUrl);
    setQrPunchEnabled(next.qrPunchEnabled);
    setQrTokenTtlSeconds(String(next.qrTokenTtlSeconds));
    setQrBaseUrl(next.qrBaseUrl);
    setBreakPunchEnabled(next.breakPunchEnabled);
    setApprovalChannelMode(next.approvalChannelMode);
    setSlackWebhookUrl(next.slackWebhookUrl);
    setLineTargetId(next.lineTargetId);
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsLoadError(null);
    try {
      const res = await fetchSettings(directorCode);
      setLoadedSettings(res.settings);
      applySettingsToForm(res.settings);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setSettingsLoadError(
        error instanceof Error ? error.message : '医院設定の取得に失敗しました。',
      );
    }
  }, [directorCode, applySettingsToForm, onUnauthorized]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const loadReservations = useCallback(async () => {
    try {
      const [res, blk] = await Promise.all([
        fetchLocalReservations(directorCode),
        fetchReservationBlocks(),
      ]);
      setLocalAppointments(res.appointments);
      setReservationBlocks(blk.blocks);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      onNotify(
        error instanceof Error ? error.message : '連携予約データの取得に失敗しました。',
        'error',
      );
    }
  }, [directorCode, onUnauthorized, onNotify]);

  useEffect(() => {
    void loadReservations();
  }, [loadReservations]);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAllStaff(directorCode);
      setAllStaff(data.staff);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      onNotify(
        error instanceof Error ? error.message : 'スタッフ一覧の取得に失敗しました。',
        'error',
      );
    } finally {
      setLoading(false);
    }
  }, [directorCode, onUnauthorized, onNotify]);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  const openAddStaff = (): void => {
    setEditingStaff(null);
    setStaffCode('');
    setName('');
    setRole('hygienist');
    setEmploymentType('full_time');
    setScheduledStart('08:45');
    setScheduledEnd('18:30');
    setScheduledBreakMinutes('90');
    setPaidLeaveBalance('10');
    setPinMode('clear');
    setNewPin('');
    setIsActive(true);
    setStaffError(null);
    setStaffModalOpen(true);
  };

  const openEditStaff = (member: Staff): void => {
    setEditingStaff(member);
    setStaffCode(member.staffCode);
    setName(member.name);
    setRole(member.role);
    setEmploymentType(member.employmentType);
    setScheduledStart(member.scheduledStart);
    setScheduledEnd(member.scheduledEnd);
    setScheduledBreakMinutes(String(member.scheduledBreakMinutes));
    setPaidLeaveBalance(String(member.paidLeaveBalance));
    setPinMode('keep');
    setNewPin('');
    setIsActive(member.isActive);
    setStaffError(null);
    setStaffModalOpen(true);
  };

  const handleStaffSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pinMode === 'set' && !/^\d{4}$/.test(newPin)) {
      setStaffError('PINは4桁の数字で入力してください。');
      return;
    }

    setSavingStaff(true);
    setStaffError(null);
    try {
      const pinValue = pinMode === 'set' ? newPin : pinMode === 'clear' ? null : undefined;
      if (editingStaff) {
        await updateStaffRequest(
          editingStaff.id,
          {
            staffCode,
            name,
            role,
            employmentType,
            scheduledStart: scheduledStart as TimeHHMM,
            scheduledEnd: scheduledEnd as TimeHHMM,
            scheduledBreakMinutes: Number(scheduledBreakMinutes),
            paidLeaveBalance: Number(paidLeaveBalance),
            ...(pinValue !== undefined ? { pin: pinValue } : {}),
            isActive,
          },
          directorCode,
        );
      } else {
        await createStaffRequest(
          {
            staffCode,
            name,
            role,
            employmentType,
            scheduledStart: scheduledStart as TimeHHMM,
            scheduledEnd: scheduledEnd as TimeHHMM,
            scheduledBreakMinutes: Number(scheduledBreakMinutes),
            paidLeaveBalance: Number(paidLeaveBalance),
            pin: pinValue ?? null,
          },
          directorCode,
        );
      }

      setStaffModalOpen(false);
      await Promise.all([loadStaff(), onDataChanged()]);
      onNotify(
        editingStaff ? 'スタッフ情報を更新しました。' : '新しいスタッフを追加しました。',
        'success',
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setStaffError(error instanceof Error ? error.message : '保存に失敗しました。');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleSettingsSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!loadedSettings) return;

    if (directorCodeMode === 'set') {
      const trimmedCode = newDirectorCode.trim();
      if (trimmedCode.length < 4 || trimmedCode.length > 32 || /\s/.test(trimmedCode)) {
        setSettingsError('院長コードは空白なしの4〜32文字で入力してください。');
        return;
      }
      if (trimmedCode !== confirmDirectorCode.trim()) {
        setSettingsError('新しい院長コード（確認）が一致しません。');
        return;
      }
    }

    if (adminPinMode === 'set' && !/^\d{4}$/.test(newAdminPin)) {
      setSettingsError('管理者PINは4桁の数字で入力してください。');
      return;
    }

    setSavingSettings(true);
    setSettingsError(null);
    setSavedNotice(null);
    try {
      const directorCodeAction =
        directorCodeMode === 'set'
          ? ({ kind: 'set', code: newDirectorCode.trim() } as const)
          : ({ kind: 'keep' } as const);

      const adminPinAction =
        adminPinMode === 'set'
          ? ({ kind: 'set', pin: newAdminPin } as const)
          : adminPinMode === 'clear'
            ? ({ kind: 'clear' } as const)
            : ({ kind: 'keep' } as const);

      const reservationApiTokenAction =
        reservationTokenMode === 'set' && newReservationToken.trim()
          ? ({ kind: 'set', token: newReservationToken.trim() } as const)
          : reservationTokenMode === 'clear'
            ? ({ kind: 'clear' } as const)
            : ({ kind: 'keep' } as const);

      const toSecretAction = (mode: 'keep' | 'set' | 'clear', value: string) =>
        mode === 'set' && value.trim()
          ? ({ kind: 'set', value: value.trim() } as const)
          : mode === 'clear'
            ? ({ kind: 'clear' } as const)
            : ({ kind: 'keep' } as const);

      const updated = await updateSettingsRequest(
        {
          clinicName,
          morningStart: morningStart as TimeHHMM,
          morningEnd: morningEnd as TimeHHMM,
          afternoonStart: afternoonStart as TimeHHMM,
          afternoonEnd: afternoonEnd as TimeHHMM,
          dailyOvertimeThresholdMinutes: Number(overtimeThreshold),
          paidLeaveNoticeDays: Number(paidLeaveNoticeDays),
          minStaffPerDay: Number(minStaffPerDay),
          minStaffByRole: {
            dentist: Number(minRoleDentist),
            hygienist: Number(minRoleHygienist),
            assistant: Number(minRoleAssistant),
            receptionist: Number(minRoleReceptionist),
          },
          reservationMode,
          reservationApiUrl,
          reservationBlockApiUrl,
          reservationApiTokenAction,
          qrPunchEnabled,
          qrTokenTtlSeconds: qrPunchEnabled
            ? Number(qrTokenTtlSeconds)
            : loadedSettings.qrTokenTtlSeconds,
          qrBaseUrl: qrPunchEnabled ? qrBaseUrl : loadedSettings.qrBaseUrl,
          breakPunchEnabled,
          approvalChannelMode,
          slackWebhookUrl,
          slackSigningSecretAction: toSecretAction(slackSecretMode, newSlackSecret),
          lineTargetId,
          lineChannelAccessTokenAction: toSecretAction(lineTokenMode, newLineToken),
          lineChannelSecretAction: toSecretAction(lineSecretMode, newLineSecret),
          adminPinAction,
          directorCodeAction,
        },
        directorCode,
      );

      setLoadedSettings(updated.settings);
      applySettingsToForm(updated.settings);
      if (directorCodeAction.kind === 'set') {
        onDirectorCodeUpdated(directorCodeAction.code);
      }
      if (adminPinAction.kind === 'set') {
        onAdminPinUpdated(adminPinAction.pin);
      } else if (adminPinAction.kind === 'clear') {
        onAdminPinUpdated(null);
      }
      setDirectorCodeMode('keep');
      setNewDirectorCode('');
      setConfirmDirectorCode('');
      setAdminPinMode('keep');
      setNewAdminPin('');
      setReservationTokenMode('keep');
      setNewReservationToken('');
      setSlackSecretMode('keep');
      setNewSlackSecret('');
      setLineTokenMode('keep');
      setNewLineToken('');
      setLineSecretMode('keep');
      setNewLineSecret('');
      setConnResult(null);
      setNotifTestResult(null);
      await onDataChanged();
      const savedTime = new Intl.DateTimeFormat('ja-JP', {
        timeZone: 'Asia/Tokyo',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date());
      setSavedNotice(`医院設定を保存しました（${savedTime}）`);
      onNotify('医院設定を保存しました。', 'success');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized();
        return;
      }
      setSettingsError(error instanceof Error ? error.message : '設定の保存に失敗しました。');
    } finally {
      setSavingSettings(false);
    }
  };

  if (settingsLoadError) {
    return (
      <section className="card empty-state" aria-label="設定読み込みエラー">
        <p>{settingsLoadError}</p>
        <button type="button" className="btn btn-primary" onClick={() => void loadSettings()}>
          再読み込み
        </button>
      </section>
    );
  }

  if (!loadedSettings) {
    return (
      <section className="card empty-state" aria-label="設定読み込み中">
        医院設定を読み込み中...
      </section>
    );
  }

  return (
    <div className="settings-stack">
      <section aria-label="スタッフ管理">
        <div className="section-header">
          <div>
            <h2 className="section-title">スタッフ管理</h2>
            <p className="section-desc">
              歯科医師・衛生士・助手・受付の登録、所定時間、打刻用PINを設定します。
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={openAddStaff}>
            ＋ スタッフを追加
          </button>
        </div>

        {loading ? (
          <div className="card empty-state">読み込み中...</div>
        ) : (
          <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
            <table>
              <caption id={captionId}>登録スタッフ一覧（{allStaff.length}名）</caption>
              <thead>
                <tr>
                  <th>スタッフ</th>
                  <th>番号</th>
                  <th>職種</th>
                  <th>雇用形態</th>
                  <th>所定時間</th>
                  <th>PIN</th>
                  <th className="num-cell">有給残</th>
                  <th>状態</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {allStaff.map((member) => (
                  <tr key={member.id}>
                    <th>{member.name}</th>
                    <td data-label="番号">{member.staffCode}</td>
                    <td data-label="職種">
                      <span className="badge badge-role">{STAFF_ROLE_LABELS[member.role]}</span>
                    </td>
                    <td data-label="雇用形態">{EMPLOYMENT_TYPE_LABELS[member.employmentType]}</td>
                    <td data-label="所定時間">
                      {member.scheduledStart}〜{member.scheduledEnd}（休{member.scheduledBreakMinutes}分）
                    </td>
                    <td data-label="PIN">
                      {member.hasPin ? (
                        <span className="badge badge-pin">設定済</span>
                      ) : (
                        <span className="hint">なし</span>
                      )}
                    </td>
                    <td data-label="有給残" className="num-cell">
                      {member.paidLeaveBalance}日
                    </td>
                    <td data-label="状態">
                      <span className={`badge ${member.isActive ? 'badge-working' : 'badge-leave'}`}>
                        {member.isActive ? '在籍' : '退職済'}
                      </span>
                    </td>
                    <td data-label="操作">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => openEditStaff(member)}
                      >
                        編集
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-label="医院基本設定">
        <div className="section-header">
          <div>
            <h2 className="section-title">医院基本設定</h2>
            <p className="section-desc">
              診療時間帯・残業基準・管理者画面ロック用PINを設定します。
            </p>
          </div>
        </div>

        <form
          onChange={() => {
            if (savedNotice) setSavedNotice(null);
          }}
          onSubmit={(event) => void handleSettingsSubmit(event)}
        >
          <fieldset className="settings-group">
            <legend className="settings-group-title">1. 医院基本情報・診療時間</legend>
            <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="set-clinic-name">医院名</label>
                <input
                  id="set-clinic-name"
                  type="text"
                  required
                  maxLength={80}
                  value={clinicName}
                  onChange={(event) => setClinicName(event.target.value)}
                  data-error="set-clinic-err"
                />
                <div id="set-clinic-err" className="error-msg">
                  <span role="img" aria-label="エラー">
                    !
                  </span>
                  医院名を入力してください。
                </div>
              </div>
              <div className="field">
                <label htmlFor="set-ot">法定外残業の基準（分/日）</label>
                <span id="set-ot-hint" className="hint">
                  通常は480分（8時間）
                </span>
                <input
                  id="set-ot"
                  type="number"
                  required
                  min={240}
                  max={720}
                  value={overtimeThreshold}
                  onChange={(event) => setOvertimeThreshold(event.target.value)}
                  aria-describedby="set-ot-hint"
                />
              </div>
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="set-am-start">午前診 開始</label>
                <input
                  id="set-am-start"
                  type="time"
                  required
                  value={morningStart}
                  onChange={(event) => setMorningStart(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-am-end">午前診 終了</label>
                <input
                  id="set-am-end"
                  type="time"
                  required
                  value={morningEnd}
                  onChange={(event) => setMorningEnd(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-pm-start">午後診 開始</label>
                <input
                  id="set-pm-start"
                  type="time"
                  required
                  value={afternoonStart}
                  onChange={(event) => setAfternoonStart(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-pm-end">午後診 終了</label>
                <input
                  id="set-pm-end"
                  type="time"
                  required
                  value={afternoonEnd}
                  onChange={(event) => setAfternoonEnd(event.target.value)}
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">2. 打刻設定・動的QRコード</legend>
            <div className="field" style={{ marginBottom: '0.75rem' }}>
              <label htmlFor="set-punch-mode">打刻モード</label>
              <span className="hint">
                「出勤・退勤のみ」にすると、打刻画面・スマホQR画面から休憩ボタンを非表示にし、休憩不足アラートも出しません。
              </span>
              <select
                id="set-punch-mode"
                value={breakPunchEnabled ? 'with_break' : 'clock_only'}
                onChange={(event) => setBreakPunchEnabled(event.target.value === 'with_break')}
              >
                <option value="with_break">出勤・休憩・退勤（通常）</option>
                <option value="clock_only">出勤・退勤の打刻のみ（休憩を含まない）</option>
              </select>
            </div>
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={qrPunchEnabled}
                onChange={(event) => setQrPunchEnabled(event.target.checked)}
              />
              動的QRコード打刻を有効にする（個人スマホのカメラで読み取り打刻）
            </label>
            {qrPunchEnabled ? (
              <div className="form-grid" style={{ marginTop: '0.75rem' }}>
                <div className="field">
                  <label htmlFor="set-qr-ttl">QRコード更新間隔（秒）</label>
                  <span className="hint">15〜3600秒（標準600秒 / 10分）</span>
                  <input
                    id="set-qr-ttl"
                    type="number"
                    required
                    min={15}
                    max={3600}
                    value={qrTokenTtlSeconds}
                    onChange={(event) => setQrTokenTtlSeconds(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set-qr-base">スマホ接続用ベースURL（任意）</label>
                  <span className="hint">例: http://192.168.1.50:3001（空欄時はアクセス元URL）</span>
                  <input
                    id="set-qr-base"
                    type="url"
                    value={qrBaseUrl}
                    onChange={(event) => setQrBaseUrl(event.target.value)}
                    placeholder="http://192.168.1.50:3001"
                  />
                </div>
              </div>
            ) : null}
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">3. 有給休暇・最低出勤人員基準</legend>
            <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="set-notice-days">有給休暇の事前通告日数（日）</label>
                <span id="set-notice-hint" className="hint">
                  デフォルトは30日前まで
                </span>
                <input
                  id="set-notice-days"
                  type="number"
                  required
                  min={0}
                  max={180}
                  value={paidLeaveNoticeDays}
                  onChange={(event) => setPaidLeaveNoticeDays(event.target.value)}
                  aria-describedby="set-notice-hint"
                />
              </div>
              <div className="field">
                <label htmlFor="set-min-staff">1日あたり最低出勤スタッフ総数</label>
                <span id="set-min-staff-hint" className="hint">
                  下回ると有給申請時に警告を表示
                </span>
                <input
                  id="set-min-staff"
                  type="number"
                  required
                  min={0}
                  max={100}
                  value={minStaffPerDay}
                  onChange={(event) => setMinStaffPerDay(event.target.value)}
                  aria-describedby="set-min-staff-hint"
                />
              </div>
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="set-min-dentist">最低 歯科医師（名）</label>
                <input
                  id="set-min-dentist"
                  type="number"
                  required
                  min={0}
                  max={50}
                  value={minRoleDentist}
                  onChange={(event) => setMinRoleDentist(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-min-hygienist">最低 歯科衛生士（名）</label>
                <input
                  id="set-min-hygienist"
                  type="number"
                  required
                  min={0}
                  max={50}
                  value={minRoleHygienist}
                  onChange={(event) => setMinRoleHygienist(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-min-assistant">最低 歯科助手（名）</label>
                <input
                  id="set-min-assistant"
                  type="number"
                  required
                  min={0}
                  max={50}
                  value={minRoleAssistant}
                  onChange={(event) => setMinRoleAssistant(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="set-min-receptionist">最低 受付・事務（名）</label>
                <input
                  id="set-min-receptionist"
                  type="number"
                  required
                  min={0}
                  max={50}
                  value={minRoleReceptionist}
                  onChange={(event) => setMinRoleReceptionist(event.target.value)}
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">4. 予約管理アプリ連携</legend>
            <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="set-res-mode">連携モード</label>
                <select
                  id="set-res-mode"
                  value={reservationMode}
                  onChange={(event) => setReservationMode(event.target.value as ReservationMode)}
                >
                  {RESERVATION_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {RESERVATION_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </div>
              {reservationMode === 'http' ? (
                <>
                  <div className="field">
                    <label htmlFor="set-res-url">外部予約API URL</label>
                    <span className="hint">
                      例: http://localhost:4000/api/appointments
                    </span>
                    <input
                      id="set-res-url"
                      type="url"
                      value={reservationApiUrl}
                      onChange={(event) => setReservationApiUrl(event.target.value)}
                      placeholder="http://localhost:4000/api/appointments"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-res-block-url">予約不可（ブロック）通知API URL</label>
                    <span className="hint">
                      承認時に POST block / 取消時に POST unblock を送信
                    </span>
                    <input
                      id="set-res-block-url"
                      type="url"
                      value={reservationBlockApiUrl}
                      onChange={(event) => setReservationBlockApiUrl(event.target.value)}
                      placeholder="http://localhost:4000/api/staff-blocks"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-res-tok-mode">
                      認証トークン（現在: {loadedSettings.reservationApiHasToken ? '設定済' : '未設定'}）
                    </label>
                    <select
                      id="set-res-tok-mode"
                      value={reservationTokenMode}
                      onChange={(event) =>
                        setReservationTokenMode(event.target.value as 'keep' | 'set' | 'clear')
                      }
                    >
                      <option value="keep">現在の設定を維持</option>
                      <option value="set">新しいトークンを設定</option>
                      <option value="clear">トークンを解除</option>
                    </select>
                  </div>
                  {reservationTokenMode === 'set' ? (
                    <div className="field">
                      <label htmlFor="set-res-tok">Bearer トークン</label>
                      <input
                        id="set-res-tok"
                        type="password"
                        value={newReservationToken}
                        onChange={(event) => setNewReservationToken(event.target.value)}
                        placeholder="APIトークン"
                      />
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>

            <div className="action-group">
              <button
                type="button"
                className="btn btn-outline"
                disabled={testingConn}
                onClick={async () => {
                  setTestingConn(true);
                  setConnResult(null);
                  try {
                    const res = await testReservationConnectionApi(directorCode);
                    setConnResult({ ok: res.ok, message: res.message });
                  } catch (error) {
                    if (error instanceof ApiError && error.status === 401) {
                      onUnauthorized();
                      return;
                    }
                    setConnResult({
                      ok: false,
                      message: error instanceof Error ? error.message : '接続テストに失敗しました。',
                    });
                  } finally {
                    setTestingConn(false);
                  }
                }}
              >
                {testingConn ? 'テスト中...' : '予約連携を接続テスト'}
              </button>
              <span className="hint">設定を変更した場合は先に保存してからテストしてください。</span>
            </div>

            {connResult ? (
              <div
                className={connResult.ok ? 'inline-success' : 'inline-alert'}
                role="status"
                style={{ marginTop: '0.75rem' }}
              >
                {connResult.message}
              </div>
            ) : null}
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">5. LINE / Slack 承認通知連携</legend>
            <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
              <div className="field">
                <label htmlFor="set-notif-mode">通知チャネル</label>
                <select
                  id="set-notif-mode"
                  value={approvalChannelMode}
                  onChange={(event) =>
                    setApprovalChannelMode(event.target.value as ApprovalChannelMode)
                  }
                >
                  {APPROVAL_CHANNEL_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {APPROVAL_CHANNEL_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </div>

              {approvalChannelMode === 'slack' ? (
                <>
                  <div className="field">
                    <label htmlFor="set-slack-url">Slack Incoming Webhook URL</label>
                    <input
                      id="set-slack-url"
                      type="url"
                      value={slackWebhookUrl}
                      onChange={(event) => setSlackWebhookUrl(event.target.value)}
                      placeholder="https://hooks.slack.com/services/..."
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-slack-sec-mode">
                      Signing Secret（現在: {loadedSettings.slackHasSigningSecret ? '設定済' : '未設定'}）
                    </label>
                    <select
                      id="set-slack-sec-mode"
                      value={slackSecretMode}
                      onChange={(event) =>
                        setSlackSecretMode(event.target.value as 'keep' | 'set' | 'clear')
                      }
                    >
                      <option value="keep">現在の設定を維持</option>
                      <option value="set">新しい値を設定</option>
                      <option value="clear">解除</option>
                    </select>
                  </div>
                  {slackSecretMode === 'set' ? (
                    <div className="field">
                      <label htmlFor="set-slack-sec">Signing Secret</label>
                      <input
                        id="set-slack-sec"
                        type="password"
                        value={newSlackSecret}
                        onChange={(event) => setNewSlackSecret(event.target.value)}
                      />
                    </div>
                  ) : null}
                  <div className="hint" style={{ gridColumn: '1 / -1' }}>
                    Slack Interactivity Request URL:{' '}
                    <code>{`${window.location.origin}/api/webhooks/slack/actions`}</code>
                  </div>
                </>
              ) : null}

              {approvalChannelMode === 'line' ? (
                <>
                  <div className="field">
                    <label htmlFor="set-line-target">通知先ID（User / Group ID）</label>
                    <input
                      id="set-line-target"
                      type="text"
                      value={lineTargetId}
                      onChange={(event) => setLineTargetId(event.target.value)}
                      placeholder="Uxxxx / Cxxxx"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-line-tok-mode">
                      Channel Access Token（{loadedSettings.lineHasChannelAccessToken ? '設定済' : '未設定'}）
                    </label>
                    <select
                      id="set-line-tok-mode"
                      value={lineTokenMode}
                      onChange={(event) =>
                        setLineTokenMode(event.target.value as 'keep' | 'set' | 'clear')
                      }
                    >
                      <option value="keep">現在の設定を維持</option>
                      <option value="set">新しい値を設定</option>
                      <option value="clear">解除</option>
                    </select>
                  </div>
                  {lineTokenMode === 'set' ? (
                    <div className="field">
                      <label htmlFor="set-line-tok">Channel Access Token</label>
                      <input
                        id="set-line-tok"
                        type="password"
                        value={newLineToken}
                        onChange={(event) => setNewLineToken(event.target.value)}
                      />
                    </div>
                  ) : null}
                  <div className="field">
                    <label htmlFor="set-line-sec-mode">
                      Channel Secret（{loadedSettings.lineHasChannelSecret ? '設定済' : '未設定'}）
                    </label>
                    <select
                      id="set-line-sec-mode"
                      value={lineSecretMode}
                      onChange={(event) =>
                        setLineSecretMode(event.target.value as 'keep' | 'set' | 'clear')
                      }
                    >
                      <option value="keep">現在の設定を維持</option>
                      <option value="set">新しい値を設定</option>
                      <option value="clear">解除</option>
                    </select>
                  </div>
                  {lineSecretMode === 'set' ? (
                    <div className="field">
                      <label htmlFor="set-line-sec">Channel Secret</label>
                      <input
                        id="set-line-sec"
                        type="password"
                        value={newLineSecret}
                        onChange={(event) => setNewLineSecret(event.target.value)}
                      />
                    </div>
                  ) : null}
                  <div className="hint" style={{ gridColumn: '1 / -1' }}>
                    LINE Messaging API Webhook URL:{' '}
                    <code>{`${window.location.origin}/api/webhooks/line`}</code>
                  </div>
                </>
              ) : null}
            </div>

            <div className="action-group">
              <button
                type="button"
                className="btn btn-outline"
                disabled={testingNotif}
                onClick={async () => {
                  setTestingNotif(true);
                  setNotifTestResult(null);
                  try {
                    const res = await testApprovalNotificationApi(directorCode);
                    setNotifTestResult({ ok: res.ok, message: res.message });
                  } catch (error) {
                    if (error instanceof ApiError && error.status === 401) {
                      onUnauthorized();
                      return;
                    }
                    setNotifTestResult({
                      ok: false,
                      message: error instanceof Error ? error.message : 'テスト通知に失敗しました。',
                    });
                  } finally {
                    setTestingNotif(false);
                  }
                }}
              >
                {testingNotif ? '送信中...' : 'テスト通知を送信'}
              </button>
              <span className="hint">LINE / Slack 準備前は「テスト通知」モードのまま承認フローを確認できます。</span>
            </div>

            {notifTestResult ? (
              <div
                className={notifTestResult.ok ? 'inline-success' : 'inline-alert'}
                role="status"
                style={{ marginTop: '0.75rem' }}
              >
                {notifTestResult.message}
              </div>
            ) : null}
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">
              6. 院長コード（月次集計・設定の専用ロック）
            </legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="set-director-code-mode">
                  院長コード（常に有効）
                </label>
                <span className="hint">
                  月次集計・CSV出力および設定画面の表示・変更に毎回必要です。解除（無効化）はできません。
                </span>
                {loadedSettings.directorCodeIsDefault ? (
                  <div className="inline-alert" role="status" style={{ marginTop: '0.25rem' }}>
                    初期コードのままです（変更推奨）
                  </div>
                ) : null}
                <select
                  id="set-director-code-mode"
                  value={directorCodeMode}
                  onChange={(event) => {
                    setDirectorCodeMode(event.target.value as 'keep' | 'set');
                    setNewDirectorCode('');
                    setConfirmDirectorCode('');
                  }}
                >
                  <option value="keep">現在の院長コードを維持</option>
                  <option value="set">新しい院長コードに変更</option>
                </select>
              </div>
              {directorCodeMode === 'set' ? (
                <>
                  <div className="field">
                    <label htmlFor="set-director-code">新しい院長コード</label>
                    <input
                      id="set-director-code"
                      type="password"
                      autoComplete="new-password"
                      minLength={4}
                      maxLength={32}
                      required
                      value={newDirectorCode}
                      onChange={(event) => setNewDirectorCode(event.target.value)}
                      placeholder="空白なしの4〜32文字"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="set-director-code-confirm">新しい院長コード（確認）</label>
                    <input
                      id="set-director-code-confirm"
                      type="password"
                      autoComplete="new-password"
                      minLength={4}
                      maxLength={32}
                      required
                      value={confirmDirectorCode}
                      onChange={(event) => setConfirmDirectorCode(event.target.value)}
                      placeholder="もう一度入力してください"
                    />
                  </div>
                </>
              ) : null}
            </div>
          </fieldset>

          <fieldset className="settings-group">
            <legend className="settings-group-title">7. 管理者PINロック</legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="set-admin-pin-mode">
                  管理者PINロック（現在: {loadedSettings.adminPinEnabled ? '有効' : '未設定'}）
                </label>
                <span className="hint">
                  有効にすると、勤怠一覧・修正および有給・休暇管理の承認操作が4桁PINで保護されます（月次集計・設定は常に院長コードで保護されます）。
                </span>
                <select
                  id="set-admin-pin-mode"
                  value={adminPinMode}
                  onChange={(event) =>
                    setAdminPinMode(event.target.value as 'keep' | 'set' | 'clear')
                  }
                >
                  <option value="keep">現在の設定を維持</option>
                  <option value="set">新しい4桁PINを設定</option>
                  <option value="clear">PINロックを解除</option>
                </select>
              </div>
              {adminPinMode === 'set' ? (
                <div className="field">
                  <label htmlFor="set-admin-pin">新しい管理者PIN</label>
                  <input
                    id="set-admin-pin"
                    type="password"
                    inputMode="numeric"
                    pattern="\d{4}"
                    maxLength={4}
                    required
                    value={newAdminPin}
                    onChange={(event) => setNewAdminPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="例: 2468"
                    data-error="set-admin-pin-err"
                  />
                  <div id="set-admin-pin-err" className="error-msg">
                    <span role="img" aria-label="エラー">
                      !
                    </span>
                    4桁の数字を入力してください。
                  </div>
                </div>
              ) : null}
            </div>
          </fieldset>

          {settingsError ? (
            <div className="inline-alert" role="alert" style={{ marginBottom: '0.75rem' }}>
              {settingsError}
            </div>
          ) : null}

          <div className="settings-save-bar">
            <button type="submit" className="btn btn-primary" disabled={savingSettings}>
              {savingSettings ? '保存中...' : '医院設定を保存'}
            </button>
            {savedNotice ? (
              <span className="badge badge-working" role="status">
                {savedNotice}
              </span>
            ) : (
              <span className="hint">変更内容は保存ボタンを押すと反映されます。</span>
            )}
          </div>
        </form>

        <details style={{ marginTop: '1.25rem' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            予約管理アプリ連携のAPI仕様・デモ予約データの追加
          </summary>
          <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            <div className="inline-info">
              <div>
                <strong>予約照会:</strong>{' '}
                <code>GET ?date=YYYY-MM-DD&amp;staffCode=...&amp;staffName=...</code>
              </div>
              <div>
                <strong>予約不可（ブロック）Pull参照:</strong>{' '}
                <code>GET /api/integrations/reservations/blocks?month=YYYY-MM</code> および{' '}
                <code>GET /api/integrations/reservations/availability?date=YYYY-MM-DD&amp;staffCode=H001</code>
              </div>
              <div>
                <strong>予約不可 Push通知:</strong> 休暇承認時に設定URLへ{' '}
                <code>{`POST { "action": "block" | "unblock", "staffCode", "date", "leaveType", "allDay" }`}</code>
              </div>
            </div>
            {reservationBlocks.length > 0 ? (
              <div>
                <div className="hint" style={{ fontWeight: 700, marginBottom: '0.35rem' }}>
                  現在の予約不可ブロック一覧（{reservationBlocks.length}件）
                </div>
                <ul className="audit-list">
                  {reservationBlocks.map((block) => (
                    <li key={block.id} className="audit-item">
                      {block.blockDate} / {block.staffName}（{block.staffCode}） — 予約不可
                      （同期状態: {block.syncStatus}）
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (!aptDate || !aptPatient || !aptStaffCode) return;
                const target = allStaff.find((s) => s.staffCode === aptStaffCode);
                setAddingApt(true);
                setAptError(null);
                try {
                  await syncLocalReservationsApi(
                    [
                      {
                        id: `manual-${Date.now()}`,
                        appointmentDate: aptDate as IsoDate,
                        startTime: aptStart as TimeHHMM,
                        endTime: aptEnd as TimeHHMM,
                        patientName: aptPatient,
                        staffCode: aptStaffCode,
                        staffName: target?.name ?? '',
                        treatment: aptTreatment || '診療',
                      },
                    ],
                    directorCode,
                  );
                  setAptPatient('');
                  await loadReservations();
                  onNotify('連携予約データを追加しました。', 'success');
                } catch (error) {
                  if (error instanceof ApiError && error.status === 401) {
                    onUnauthorized();
                    return;
                  }
                  const message =
                    error instanceof Error ? error.message : '追加に失敗しました。';
                  setAptError(message);
                  onNotify(message, 'error');
                } finally {
                  setAddingApt(false);
                }
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="apt-date">予約日</label>
                  <input
                    id="apt-date"
                    type="date"
                    required
                    value={aptDate}
                    onChange={(event) => setAptDate(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="apt-staff">担当スタッフ</label>
                  <select
                    id="apt-staff"
                    required
                    value={aptStaffCode}
                    onChange={(event) => setAptStaffCode(event.target.value)}
                  >
                    <option value="">選択してください</option>
                    {allStaff.map((member) => (
                      <option key={member.id} value={member.staffCode}>
                        {member.staffCode} / {member.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="apt-patient">患者名</label>
                  <input
                    id="apt-patient"
                    type="text"
                    required
                    value={aptPatient}
                    onChange={(event) => setAptPatient(event.target.value)}
                    placeholder="例: 佐々木 健太"
                  />
                </div>
                <div className="field">
                  <label htmlFor="apt-start">開始〜終了</label>
                  <div className="action-group" style={{ flexWrap: 'nowrap' }}>
                    <input
                      id="apt-start"
                      type="time"
                      required
                      value={aptStart}
                      onChange={(event) => setAptStart(event.target.value)}
                      style={{ flex: 1 }}
                    />
                    <span>〜</span>
                    <input
                      type="time"
                      aria-label="予約終了時刻"
                      required
                      value={aptEnd}
                      onChange={(event) => setAptEnd(event.target.value)}
                      style={{ flex: 1 }}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="apt-treatment">診療内容</label>
                  <input
                    id="apt-treatment"
                    type="text"
                    value={aptTreatment}
                    onChange={(event) => setAptTreatment(event.target.value)}
                  />
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-outline btn-sm"
                style={{ marginTop: '0.6rem' }}
                disabled={addingApt}
              >
                {addingApt ? '追加中...' : 'デモ/同期予約を追加'}
              </button>
              {aptError ? (
                <div className="inline-alert" role="alert" style={{ marginTop: '0.6rem' }}>
                  {aptError}
                </div>
              ) : null}
            </form>
            {localAppointments.length > 0 ? (
              <ul className="audit-list">
                {localAppointments.map((apt) => (
                  <li key={apt.id} className="audit-item">
                    {apt.appointmentDate} {apt.startTime}〜{apt.endTime} / {apt.staffName}（
                    {apt.staffCode}） / {apt.patientName} 様（{apt.treatment}）
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint" style={{ margin: 0 }}>
                登録済みのデモ・同期予約はありません。
              </p>
            )}
          </div>
        </details>
      </section>

      <ModalDialog
        open={staffModalOpen}
        title={editingStaff ? `${editingStaff.name} さんの編集` : 'スタッフの新規追加'}
        onClose={() => setStaffModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setStaffModalOpen(false)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="staff-form"
              className="btn btn-primary"
              disabled={savingStaff}
            >
              {savingStaff ? '保存中...' : '保存する'}
            </button>
          </>
        }
      >
        <form id="staff-form" onSubmit={(event) => void handleStaffSubmit(event)}>
          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="st-code">スタッフ番号</label>
              <input
                id="st-code"
                type="text"
                required
                maxLength={20}
                value={staffCode}
                onChange={(event) => setStaffCode(event.target.value)}
                placeholder="例: H003"
                data-error="st-code-err"
              />
              <div id="st-code-err" className="error-msg">
                <span role="img" aria-label="エラー">
                  !
                </span>
                スタッフ番号を入力してください。
              </div>
            </div>
            <div className="field">
              <label htmlFor="st-name">氏名</label>
              <input
                id="st-name"
                type="text"
                required
                maxLength={50}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例: 山本 花子"
                data-error="st-name-err"
              />
              <div id="st-name-err" className="error-msg">
                <span role="img" aria-label="エラー">
                  !
                </span>
                氏名を入力してください。
              </div>
            </div>
          </div>

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="st-role">職種</label>
              <select
                id="st-role"
                value={role}
                onChange={(event) => setRole(event.target.value as StaffRole)}
              >
                {STAFF_ROLES.map((item) => (
                  <option key={item} value={item}>
                    {STAFF_ROLE_LABELS[item]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="st-emp">雇用形態</label>
              <select
                id="st-emp"
                value={employmentType}
                onChange={(event) => setEmploymentType(event.target.value as EmploymentType)}
              >
                {EMPLOYMENT_TYPES.map((item) => (
                  <option key={item} value={item}>
                    {EMPLOYMENT_TYPE_LABELS[item]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="st-start">所定始業</label>
              <input
                id="st-start"
                type="time"
                required
                value={scheduledStart}
                onChange={(event) => setScheduledStart(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="st-end">所定終業</label>
              <input
                id="st-end"
                type="time"
                required
                value={scheduledEnd}
                onChange={(event) => setScheduledEnd(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="st-break">所定休憩（分）</label>
              <input
                id="st-break"
                type="number"
                required
                min={0}
                max={240}
                value={scheduledBreakMinutes}
                onChange={(event) => setScheduledBreakMinutes(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="st-leave">有給残日数</label>
              <input
                id="st-leave"
                type="number"
                required
                min={0}
                max={100}
                step={0.5}
                value={paidLeaveBalance}
                onChange={(event) => setPaidLeaveBalance(event.target.value)}
              />
            </div>
          </div>

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
            <div className="field">
              <label htmlFor="st-pin-mode">打刻用4桁PIN</label>
              <select
                id="st-pin-mode"
                value={pinMode}
                onChange={(event) => setPinMode(event.target.value as 'keep' | 'set' | 'clear')}
              >
                {editingStaff ? <option value="keep">現在の設定を維持</option> : null}
                <option value="clear">PINなし（1タップ打刻）</option>
                <option value="set">4桁PINを設定</option>
              </select>
            </div>
            {pinMode === 'set' ? (
              <div className="field">
                <label htmlFor="st-pin">PIN（4桁数字）</label>
                <input
                  id="st-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  required
                  value={newPin}
                  onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="1234"
                />
              </div>
            ) : null}
          </div>

          {editingStaff ? (
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(event) => setIsActive(event.target.checked)}
              />
              在籍中（打刻画面に表示する）
            </label>
          ) : null}

          {staffError ? (
            <div className="inline-alert" role="alert" style={{ marginTop: '0.75rem' }}>
              {staffError}
            </div>
          ) : null}
        </form>
      </ModalDialog>
    </div>
  );
}
