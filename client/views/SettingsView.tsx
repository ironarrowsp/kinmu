import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  ApiError,
  createStaffRequest,
  fetchAllStaff,
  updateSettingsRequest,
  updateStaffRequest,
} from '../api.ts';
import { ModalDialog } from '../components/ModalDialog.tsx';
import {
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  type ClinicSettings,
  type EmploymentType,
  type Staff,
  type StaffRole,
  type TimeHHMM,
} from '../../shared/domain/types.ts';

interface SettingsViewProps {
  settings: ClinicSettings;
  adminPin: string | null;
  onAdminPinUpdated: (nextPin: string | null) => void;
  onUnauthorized: () => void;
  onDataChanged: () => Promise<void>;
  onNotify: (text: string, tone: 'success' | 'error' | 'info') => void;
}

export function SettingsView({
  settings,
  adminPin,
  onAdminPinUpdated,
  onUnauthorized,
  onDataChanged,
  onNotify,
}: SettingsViewProps) {
  const captionId = useId();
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

  const [clinicName, setClinicName] = useState(settings.clinicName);
  const [morningStart, setMorningStart] = useState<string>(settings.morningStart);
  const [morningEnd, setMorningEnd] = useState<string>(settings.morningEnd);
  const [afternoonStart, setAfternoonStart] = useState<string>(settings.afternoonStart);
  const [afternoonEnd, setAfternoonEnd] = useState<string>(settings.afternoonEnd);
  const [overtimeThreshold, setOvertimeThreshold] = useState(
    String(settings.dailyOvertimeThresholdMinutes),
  );
  const [adminPinMode, setAdminPinMode] = useState<'keep' | 'set' | 'clear'>('keep');
  const [newAdminPin, setNewAdminPin] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setClinicName(settings.clinicName);
    setMorningStart(settings.morningStart);
    setMorningEnd(settings.morningEnd);
    setAfternoonStart(settings.afternoonStart);
    setAfternoonEnd(settings.afternoonEnd);
    setOvertimeThreshold(String(settings.dailyOvertimeThresholdMinutes));
  }, [settings]);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAllStaff(adminPin);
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
  }, [adminPin, onUnauthorized, onNotify]);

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
          adminPin,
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
          adminPin,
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
    if (adminPinMode === 'set' && !/^\d{4}$/.test(newAdminPin)) {
      setSettingsError('管理者PINは4桁の数字で入力してください。');
      return;
    }

    setSavingSettings(true);
    setSettingsError(null);
    try {
      const adminPinAction =
        adminPinMode === 'set'
          ? ({ kind: 'set', pin: newAdminPin } as const)
          : adminPinMode === 'clear'
            ? ({ kind: 'clear' } as const)
            : ({ kind: 'keep' } as const);

      await updateSettingsRequest(
        {
          clinicName,
          morningStart: morningStart as TimeHHMM,
          morningEnd: morningEnd as TimeHHMM,
          afternoonStart: afternoonStart as TimeHHMM,
          afternoonEnd: afternoonEnd as TimeHHMM,
          dailyOvertimeThresholdMinutes: Number(overtimeThreshold),
          adminPinAction,
        },
        adminPin,
      );

      if (adminPinAction.kind === 'set') {
        onAdminPinUpdated(adminPinAction.pin);
      } else if (adminPinAction.kind === 'clear') {
        onAdminPinUpdated(null);
      }
      setAdminPinMode('keep');
      setNewAdminPin('');
      await onDataChanged();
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

        <form onSubmit={(event) => void handleSettingsSubmit(event)}>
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

          <div className="form-grid" style={{ marginBottom: '0.9rem' }}>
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

          <div className="status-box" style={{ marginBottom: '1rem' }}>
            <div className="field" style={{ flex: 1, minWidth: '220px' }}>
              <label htmlFor="set-admin-pin-mode">
                管理者PINロック（現在: {settings.adminPinEnabled ? '有効' : '未設定'}）
              </label>
              <span className="hint">
                有効にすると、打刻以外のタブ（勤怠一覧・集計・設定）が4桁PINで保護されます。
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
              <div className="field" style={{ minWidth: '180px' }}>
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

          {settingsError ? (
            <div className="inline-alert" role="alert" style={{ marginBottom: '0.75rem' }}>
              {settingsError}
            </div>
          ) : null}

          <button type="submit" className="btn btn-primary" disabled={savingSettings}>
            {savingSettings ? '保存中...' : '医院設定を保存'}
          </button>
        </form>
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
