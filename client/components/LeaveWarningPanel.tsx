import {
  STAFF_ROLE_LABELS,
  type LeaveWarning,
} from '../../shared/domain/types.ts';

interface LeaveWarningPanelProps {
  warnings: readonly LeaveWarning[];
  compact?: boolean;
}

export function isBlockingWarning(warning: LeaveWarning): boolean {
  return warning.kind === 'insufficient_notice' || warning.kind === 'insufficient_balance';
}

export function warningShortLabel(warning: LeaveWarning): string {
  switch (warning.kind) {
    case 'insufficient_notice':
      return `${warning.requiredDays}日ルール違反`;
    case 'insufficient_balance':
      return '残日数不足';
    case 'patient_appointments':
      return `担当予約 ${warning.count}件`;
    case 'reservation_sync_unavailable':
      return '予約連携エラー';
    case 'understaffed_total':
      return `人員不足 (残${warning.remainingCount}名)`;
    case 'understaffed_role':
      return `${STAFF_ROLE_LABELS[warning.role]}不足 (残${warning.remainingCount}名)`;
  }
}

export function LeaveWarningPanel({ warnings, compact = false }: LeaveWarningPanelProps) {
  if (warnings.length === 0) {
    return null;
  }

  if (compact) {
    return (
      <div className="anomaly-list">
        {warnings.map((warning, idx) => (
          <span
            key={`${warning.kind}-${idx}`}
            className={`badge ${isBlockingWarning(warning) ? 'badge-danger' : 'badge-warning'}`}
          >
            {warningShortLabel(warning)}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="warning-stack" role="status" aria-live="polite">
      {warnings.map((warning, idx) => {
        if (warning.kind === 'insufficient_notice') {
          return (
            <div key={`notice-${idx}`} className="inline-alert">
              <strong>事前通告ルール違反（申請不可）</strong>
              <p className="warning-detail">
                有給休暇は{warning.requiredDays}日以上前に申請が必要です（現在:{' '}
                {warning.daysInAdvance >= 0
                  ? `${warning.daysInAdvance}日前`
                  : '過去日'}
                ）。最短申請可能日: {warning.earliestEligibleDate}
              </p>
            </div>
          );
        }
        if (warning.kind === 'insufficient_balance') {
          return (
            <div key={`balance-${idx}`} className="inline-alert">
              <strong>有給残日数不足（申請不可）</strong>
              <p className="warning-detail">
                必要日数 {warning.requiredDays}日 に対し、利用可能な残日数は{' '}
                {warning.availableBalance}日 です（承認待ち申請分を差し引き済み）。
              </p>
            </div>
          );
        }
        if (warning.kind === 'patient_appointments') {
          return (
            <div key={`apt-${idx}`} className="inline-warning">
              <strong>担当患者の予約が {warning.count}件 入っています</strong>
              <ul className="warning-apt-list">
                {warning.appointments.map((apt) => (
                  <li key={apt.id}>
                    {apt.startTime}〜{apt.endTime} {apt.patientName} 様（{apt.treatment}）
                  </li>
                ))}
              </ul>
            </div>
          );
        }
        if (warning.kind === 'reservation_sync_unavailable') {
          return (
            <div key={`sync-${idx}`} className="inline-warning">
              <strong>予約管理アプリから予約を確認できませんでした</strong>
              <p className="warning-detail">{warning.message}</p>
            </div>
          );
        }
        if (warning.kind === 'understaffed_total') {
          return (
            <div key={`total-${idx}`} className="inline-warning">
              <strong>
                スタッフ極端不足の警告（出勤予定 {warning.remainingCount}名 / 最低基準{' '}
                {warning.minimumRequired}名）
              </strong>
              <p className="warning-detail">
                {warning.absentStaffNames.length > 0
                  ? `同日の休暇予定・申請中: ${warning.absentStaffNames.join('、')}`
                  : '他のスタッフ配置を確認してください。'}
              </p>
            </div>
          );
        }
        return (
          <div key={`role-${idx}`} className="inline-warning">
            <strong>
              {STAFF_ROLE_LABELS[warning.role]}が不足します（残り {warning.remainingCount}名 /
              最低基準 {warning.minimumRequired}名）
            </strong>
            <p className="warning-detail">
              当日のシフト・引き継ぎ体制を管理者と確認してください。
            </p>
          </div>
        );
      })}
    </div>
  );
}
