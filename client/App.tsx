import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  fetchBootstrap,
  verifyAdminPinRequest,
  verifyDirectorCodeRequest,
} from './api.ts';
import { ModalDialog } from './components/ModalDialog.tsx';
import { PinPad } from './components/PinPad.tsx';
import { ToastHost, type ToastMessage, type ToastTone } from './components/ToastHost.tsx';
import { initFormValidationAria } from './utils/formAria.ts';
import { AttendanceView } from './views/AttendanceView.tsx';
import { KioskView } from './views/KioskView.tsx';
import { LeaveView } from './views/LeaveView.tsx';
import { MobileQrPunchView } from './views/MobileQrPunchView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { SummaryView } from './views/SummaryView.tsx';
import { toJstYearMonth } from '../shared/domain/time.ts';
import type { BootstrapPayload, YearMonth } from '../shared/domain/types.ts';

type TabKey = 'kiosk' | 'leave' | 'attendance' | 'summary' | 'settings';
type TabAccess = 'public' | 'admin' | 'director';

const NAV_ITEMS: readonly { key: TabKey; label: string; access: TabAccess }[] = [
  { key: 'kiosk', label: '打刻', access: 'public' },
  { key: 'leave', label: '有給・休暇管理', access: 'public' },
  { key: 'attendance', label: '勤怠一覧・修正', access: 'admin' },
  { key: 'summary', label: '月次集計・CSV', access: 'director' },
  { key: 'settings', label: '設定', access: 'director' },
];

export function App() {
  if (window.location.pathname === '/qr') {
    return <MobileQrPunchView />;
  }

  return <ClinicDashboardApp />;
}

function ClinicDashboardApp() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('kiosk');
  const [selectedMonth, setSelectedMonth] = useState<YearMonth | null>(null);

  const [unlockedAdminPin, setUnlockedAdminPin] = useState<string | null>(null);
  const [pendingTab, setPendingTab] = useState<TabKey | null>(null);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const pendingActionRef = useRef<((pin: string) => void) | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [unlockedDirectorCode, setUnlockedDirectorCode] = useState<string | null>(null);
  const [pendingDirectorTab, setPendingDirectorTab] = useState<'summary' | 'settings' | null>(null);
  const [directorModalOpen, setDirectorModalOpen] = useState(false);
  const [directorCodeInput, setDirectorCodeInput] = useState('');
  const [directorCodeError, setDirectorCodeError] = useState<string | null>(null);
  const [verifyingDirector, setVerifyingDirector] = useState(false);
  const directorCodeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (directorModalOpen) {
      directorCodeInputRef.current?.focus();
    }
  }, [directorModalOpen]);

  const [toasts, setToasts] = useState<readonly ToastMessage[]>([]);
  const toastIdRef = useRef(1);

  const notify = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = toastIdRef.current;
    toastIdRef.current += 1;
    setToasts((prev) => [...prev, { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      const data = await fetchBootstrap();
      setBootstrap(data);
      setSelectedMonth((prev) => prev ?? toJstYearMonth(data.today));
      setLoadError(null);
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : 'データの読み込みに失敗しました。',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  useEffect(() => initFormValidationAria(), []);

  const didMountTabRef = useRef(false);

  useEffect(() => {
    if (!didMountTabRef.current) {
      didMountTabRef.current = true;
      return;
    }
    window.scrollTo(0, 0);
  }, [activeTab]);

  const handleSelectTab = (tab: TabKey): void => {
    const navItem = NAV_ITEMS.find((item) => item.key === tab);
    if (navItem?.access === 'director' && !unlockedDirectorCode) {
      setPendingDirectorTab(tab as 'summary' | 'settings');
      setDirectorModalOpen(true);
      setDirectorCodeInput('');
      setDirectorCodeError(null);
      return;
    }
    if (
      navItem?.access === 'admin' &&
      bootstrap?.settings.adminPinEnabled &&
      !unlockedAdminPin &&
      !unlockedDirectorCode
    ) {
      pendingActionRef.current = null;
      setPendingTab(tab);
      setPinModalOpen(true);
      setPinInput('');
      setPinError(null);
      return;
    }
    setActiveTab(tab);
  };

  const requestAdminUnlock = useCallback(
    (onUnlocked: (pin: string) => void) => {
      pendingActionRef.current = onUnlocked;
      setPendingTab(null);
      setPinModalOpen(true);
      setPinInput('');
      setPinError(null);
    },
    [],
  );

  const handleUnauthorized = useCallback(() => {
    setUnlockedAdminPin(null);
    setActiveTab('kiosk');
    notify('管理者PINの認証が必要です。', 'error');
  }, [notify]);

  const handleDirectorUnauthorized = useCallback(() => {
    setUnlockedDirectorCode(null);
    setActiveTab('kiosk');
    notify('院長コードの認証が必要です。', 'error');
  }, [notify]);

  const closeDirectorModal = (): void => {
    setDirectorModalOpen(false);
    setPendingDirectorTab(null);
    setDirectorCodeInput('');
    setDirectorCodeError(null);
  };

  const handleDirectorUnlockSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!directorCodeInput.trim()) {
      setDirectorCodeError('院長コードを入力してください。');
      return;
    }
    setVerifyingDirector(true);
    setDirectorCodeError(null);
    try {
      await verifyDirectorCodeRequest(directorCodeInput);
      const verifiedCode = directorCodeInput;
      const nextTab = pendingDirectorTab;
      setUnlockedDirectorCode(verifiedCode);
      closeDirectorModal();
      if (nextTab) {
        setActiveTab(nextTab);
      }
      notify('院長専用モードを解除しました。', 'success');
    } catch (error) {
      setDirectorCodeError(
        error instanceof ApiError ? error.message : '院長コードの確認に失敗しました。',
      );
    } finally {
      setVerifyingDirector(false);
    }
  };

  const closePinModal = (): void => {
    setPinModalOpen(false);
    setPendingTab(null);
    pendingActionRef.current = null;
    setPinInput('');
    setPinError(null);
  };

  const handleUnlockSubmit = async (): Promise<void> => {
    if (pinInput.length !== 4) {
      setPinError('4桁の管理者PINを入力してください。');
      return;
    }
    setVerifying(true);
    setPinError(null);
    try {
      await verifyAdminPinRequest(pinInput);
      const verifiedPin = pinInput;
      const nextTab = pendingTab;
      const callback = pendingActionRef.current;
      setUnlockedAdminPin(verifiedPin);
      closePinModal();
      if (callback) {
        callback(verifiedPin);
      } else if (nextTab) {
        setActiveTab(nextTab);
      }
      notify('管理者モードを解除しました。', 'success');
    } catch (error) {
      setPinError(
        error instanceof ApiError ? error.message : '管理者PINの確認に失敗しました。',
      );
    } finally {
      setVerifying(false);
    }
  };

  if (loading) {
    return (
      <div className="app-shell">
        <main className="main-content">
          <div className="card empty-state">読み込み中...</div>
        </main>
      </div>
    );
  }

  if (loadError || !bootstrap || !selectedMonth) {
    return (
      <div className="app-shell">
        <main className="main-content">
          <div className="card empty-state">
            <p>{loadError ?? 'データを取得できませんでした。'}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setLoading(true);
                void refreshBootstrap();
              }}
            >
              再読み込み
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              歯
            </div>
            <div>
              <h1 className="brand-title">{bootstrap.settings.clinicName}</h1>
              <p className="brand-sub">歯科医院 勤怠管理システム</p>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="メインナビゲーション">
            {NAV_ITEMS.map((item) => {
              const isLocked =
                (item.access === 'director' && !unlockedDirectorCode) ||
                (item.access === 'admin' &&
                  bootstrap.settings.adminPinEnabled &&
                  !unlockedAdminPin &&
                  !unlockedDirectorCode);
              return (
                <button
                  key={item.key}
                  type="button"
                  className="nav-tab"
                  aria-current={activeTab === item.key ? 'page' : undefined}
                  onClick={() => handleSelectTab(item.key)}
                >
                  {item.label}
                  {isLocked ? (
                    <span aria-hidden="true" style={{ fontSize: '0.8em' }}>
                      🔒
                    </span>
                  ) : null}
                </button>
              );
            })}
            {unlockedDirectorCode ? (
              <button
                type="button"
                className="lock-btn"
                onClick={() => {
                  setUnlockedDirectorCode(null);
                  setUnlockedAdminPin(null);
                  setActiveTab('kiosk');
                  notify('院長専用モードをロックしました。', 'info');
                }}
              >
                院長ロック
              </button>
            ) : bootstrap.settings.adminPinEnabled && unlockedAdminPin ? (
              <button
                type="button"
                className="lock-btn"
                onClick={() => {
                  setUnlockedAdminPin(null);
                  setActiveTab('kiosk');
                  notify('管理者モードをロックしました。', 'info');
                }}
              >
                ロックする
              </button>
            ) : null}
          </nav>
        </div>
      </header>

      <main className="main-content">
        {activeTab === 'kiosk' ? (
          <KioskView
            settings={bootstrap.settings}
            staff={bootstrap.staff}
            todayRecords={bootstrap.todayRecords}
            onRefresh={refreshBootstrap}
            onNotify={notify}
          />
        ) : null}

        {activeTab === 'leave' ? (
          <LeaveView
            settings={bootstrap.settings}
            staff={bootstrap.staff}
            today={bootstrap.today}
            adminPin={unlockedAdminPin}
            onRequestAdminUnlock={requestAdminUnlock}
            onUnauthorized={handleUnauthorized}
            onDataChanged={refreshBootstrap}
            onNotify={notify}
          />
        ) : null}

        {activeTab === 'attendance' ? (
          <AttendanceView
            month={selectedMonth}
            onMonthChange={setSelectedMonth}
            staff={bootstrap.staff}
            today={bootstrap.today}
            adminPin={unlockedAdminPin}
            onUnauthorized={handleUnauthorized}
            onDataChanged={refreshBootstrap}
            onNotify={notify}
          />
        ) : null}

        {activeTab === 'summary' && unlockedDirectorCode ? (
          <SummaryView
            month={selectedMonth}
            onMonthChange={setSelectedMonth}
            directorCode={unlockedDirectorCode}
            onUnauthorized={handleDirectorUnauthorized}
            onNotify={notify}
          />
        ) : null}

        {activeTab === 'settings' && unlockedDirectorCode ? (
          <SettingsView
            directorCode={unlockedDirectorCode}
            onDirectorCodeUpdated={(nextCode) => setUnlockedDirectorCode(nextCode)}
            onAdminPinUpdated={(nextPin) => setUnlockedAdminPin(nextPin)}
            onUnauthorized={handleDirectorUnauthorized}
            onDataChanged={refreshBootstrap}
            onNotify={notify}
          />
        ) : null}
      </main>

      <ModalDialog
        open={directorModalOpen}
        title="院長専用アクセス認証"
        onClose={closeDirectorModal}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={closeDirectorModal}
            >
              キャンセル
            </button>
            <button
              type="submit"
              form="director-auth-form"
              className="btn btn-primary"
              disabled={verifyingDirector || !directorCodeInput.trim()}
            >
              {verifyingDirector ? '確認中...' : '解除する'}
            </button>
          </>
        }
      >
        <form
          id="director-auth-form"
          onSubmit={(event) => void handleDirectorUnlockSubmit(event)}
          style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
        >
          <p className="hint" style={{ margin: 0 }}>
            月次集計・設定は院長専用です。院長コードを入力してください。
          </p>
          <div className="field">
            <label htmlFor="director-code-input">院長コード</label>
            <input
              ref={directorCodeInputRef}
              id="director-code-input"
              type="password"
              autoComplete="current-password"
              required
              value={directorCodeInput}
              onChange={(event) => {
                setDirectorCodeInput(event.target.value);
                setDirectorCodeError(null);
              }}
              placeholder="院長コードを入力"
            />
          </div>
          {directorCodeError ? (
            <div className="inline-alert" role="alert">
              {directorCodeError}
            </div>
          ) : null}
        </form>
      </ModalDialog>

      <ModalDialog
        open={pinModalOpen}
        title="管理者PIN認証"
        onClose={closePinModal}
        footer={
          <>
            <button
              type="button"
              className="btn btn-outline"
              onClick={closePinModal}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={verifying || pinInput.length !== 4}
              onClick={() => void handleUnlockSubmit()}
            >
              {verifying ? '確認中...' : '解除する'}
            </button>
          </>
        }
      >
        <p className="hint" style={{ margin: 0, textAlign: 'center' }}>
          管理画面を表示するには4桁の管理者PINを入力してください。
        </p>
        <PinPad value={pinInput} onChange={setPinInput} label="管理者PIN（4桁）" />
        {pinError ? (
          <div className="inline-alert" role="alert">
            {pinError}
          </div>
        ) : null}
      </ModalDialog>

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
