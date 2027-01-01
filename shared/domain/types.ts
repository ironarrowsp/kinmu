export type StaffId = string & { readonly __brand: 'StaffId' };
export type AttendanceRecordId = string & { readonly __brand: 'AttendanceRecordId' };
export type AuditLogId = string & { readonly __brand: 'AuditLogId' };
export type LeaveRequestId = string & { readonly __brand: 'LeaveRequestId' };
export type PaidLeaveLedgerId = string & { readonly __brand: 'PaidLeaveLedgerId' };
export type ApprovalNotificationId = string & { readonly __brand: 'ApprovalNotificationId' };
export type IsoDate = string & { readonly __brand: 'IsoDate' };
export type IsoTimestamp = string & { readonly __brand: 'IsoTimestamp' };
export type TimeHHMM = string & { readonly __brand: 'TimeHHMM' };
export type YearMonth = string & { readonly __brand: 'YearMonth' };

export const STAFF_ROLES = ['dentist', 'hygienist', 'assistant', 'receptionist'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  dentist: '歯科医師',
  hygienist: '歯科衛生士',
  assistant: '歯科助手',
  receptionist: '受付・事務',
};

export const EMPLOYMENT_TYPES = ['full_time', 'part_time'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  full_time: '常勤',
  part_time: 'パート',
};

export const LEAVE_TYPES = ['paid_leave', 'half_paid_leave', 'absence', 'clinic_holiday'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  paid_leave: '有給休暇',
  half_paid_leave: '半休',
  absence: '欠勤',
  clinic_holiday: '休診・公休',
};

export const PUNCH_ACTIONS = ['clock_in', 'break_start', 'break_end', 'clock_out'] as const;
export type PunchAction = (typeof PUNCH_ACTIONS)[number];

export const PUNCH_ACTION_LABELS: Record<PunchAction, string> = {
  clock_in: '出勤する',
  break_start: '休憩に入る',
  break_end: '休憩から戻る',
  clock_out: '退勤する',
};

export const ANOMALY_KINDS = [
  'missing_clock_out',
  'unclosed_break',
  'insufficient_break',
  'overtime',
] as const;
export type AnomalyKind = (typeof ANOMALY_KINDS)[number];

export const ANOMALY_LABELS: Record<AnomalyKind, string> = {
  missing_clock_out: '退勤忘れ',
  unclosed_break: '休憩未終了',
  insufficient_break: '休憩不足',
  overtime: '残業あり',
};

export const WORK_STATUS_LABELS: Record<WorkStatus['kind'], string> = {
  not_started: '未出勤',
  working: '出勤中',
  on_break: '休憩中',
  clocked_out: '退勤済',
  leave: '休暇・休診',
};

export interface CompletedBreak {
  readonly startAt: IsoTimestamp;
  readonly endAt: IsoTimestamp;
}

export type WorkStatus =
  | { readonly kind: 'not_started' }
  | {
      readonly kind: 'working';
      readonly clockInAt: IsoTimestamp;
      readonly completedBreaks: readonly CompletedBreak[];
    }
  | {
      readonly kind: 'on_break';
      readonly clockInAt: IsoTimestamp;
      readonly completedBreaks: readonly CompletedBreak[];
      readonly activeBreakStartAt: IsoTimestamp;
    }
  | {
      readonly kind: 'clocked_out';
      readonly clockInAt: IsoTimestamp;
      readonly clockOutAt: IsoTimestamp;
      readonly completedBreaks: readonly CompletedBreak[];
    }
  | {
      readonly kind: 'leave';
      readonly leaveType: LeaveType;
      readonly note: string;
    };

export interface Staff {
  readonly id: StaffId;
  readonly staffCode: string;
  readonly name: string;
  readonly role: StaffRole;
  readonly employmentType: EmploymentType;
  readonly scheduledStart: TimeHHMM;
  readonly scheduledEnd: TimeHHMM;
  readonly scheduledBreakMinutes: number;
  readonly hasPin: boolean;
  readonly paidLeaveBalance: number;
  readonly isActive: boolean;
  readonly sortOrder: number;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}

export const RESERVATION_MODES = ['mock', 'http', 'disabled'] as const;
export type ReservationMode = (typeof RESERVATION_MODES)[number];

export const RESERVATION_MODE_LABELS: Record<ReservationMode, string> = {
  mock: '内蔵デモ予約データ（動作確認用）',
  http: '外部予約管理アプリ（HTTP API連携）',
  disabled: '連携しない',
};

export const APPROVAL_CHANNEL_MODES = ['none', 'mock', 'slack', 'line'] as const;
export type ApprovalChannelMode = (typeof APPROVAL_CHANNEL_MODES)[number];

export const APPROVAL_CHANNEL_LABELS: Record<ApprovalChannelMode, string> = {
  none: '通知しない（アプリ内承認のみ）',
  mock: 'テスト通知（準備前シミュレーション）',
  slack: 'Slack（Block Kit承認ボタン）',
  line: 'LINE Messaging API（Flex承認ボタン）',
};

export const APPROVAL_DELIVERY_STATUSES = ['sent', 'failed'] as const;
export type ApprovalDeliveryStatus = (typeof APPROVAL_DELIVERY_STATUSES)[number];

export interface ApprovalNotification {
  readonly id: ApprovalNotificationId;
  readonly leaveRequestId: LeaveRequestId;
  readonly channel: Exclude<ApprovalChannelMode, 'none'>;
  readonly deliveryStatus: ApprovalDeliveryStatus;
  readonly summaryText: string;
  readonly errorMessage: string | null;
  readonly createdAt: IsoTimestamp;
}

export const LEAVE_REQUEST_STATUS_LABELS: Record<LeaveRequestStatus['kind'], string> = {
  pending: '承認待ち',
  approved: '承認済',
  rejected: '却下',
  cancelled: '取消済',
};

export const PAID_LEAVE_LEDGER_KINDS = ['grant', 'use', 'refund', 'adjust'] as const;
export type PaidLeaveLedgerKind = (typeof PAID_LEAVE_LEDGER_KINDS)[number];

export const PAID_LEAVE_LEDGER_LABELS: Record<PaidLeaveLedgerKind, string> = {
  grant: '付与',
  use: '取得',
  refund: '返還',
  adjust: '調整',
};

export type LeaveRequestStatus =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'approved';
      readonly decidedBy: string;
      readonly decidedAt: IsoTimestamp;
      readonly decisionNote: string;
    }
  | {
      readonly kind: 'rejected';
      readonly decidedBy: string;
      readonly decidedAt: IsoTimestamp;
      readonly decisionNote: string;
    }
  | {
      readonly kind: 'cancelled';
      readonly cancelledAt: IsoTimestamp;
    };

export const RESERVATION_BLOCK_SYNC_STATUSES = ['synced', 'failed', 'local_only'] as const;
export type ReservationBlockSyncStatus = (typeof RESERVATION_BLOCK_SYNC_STATUSES)[number];

export interface ReservationStaffBlock {
  readonly id: string;
  readonly staffId: StaffId;
  readonly staffCode: string;
  readonly staffName: string;
  readonly blockDate: IsoDate;
  readonly leaveType: LeaveType;
  readonly allDay: boolean;
  readonly syncStatus: ReservationBlockSyncStatus;
  readonly syncError: string | null;
  readonly updatedAt: IsoTimestamp;
}

export interface LeaveCalendarEntry {
  readonly date: IsoDate;
  readonly staffId: StaffId;
  readonly staffCode: string;
  readonly staffName: string;
  readonly role: StaffRole;
  readonly leaveType: LeaveType;
  readonly reservationBlocked: boolean;
  readonly syncStatus: ReservationBlockSyncStatus | null;
}

export interface ReservationAppointment {
  readonly id: string;
  readonly appointmentDate: IsoDate;
  readonly startTime: TimeHHMM;
  readonly endTime: TimeHHMM;
  readonly patientName: string;
  readonly staffCode: string;
  readonly staffName: string;
  readonly treatment: string;
}

export type ReservationCheckResult =
  | {
      readonly ok: true;
      readonly source: ReservationMode;
      readonly appointments: readonly ReservationAppointment[];
    }
  | {
      readonly ok: false;
      readonly source: 'http';
      readonly error: string;
    };

export type LeaveWarning =
  | {
      readonly kind: 'insufficient_notice';
      readonly daysInAdvance: number;
      readonly requiredDays: number;
      readonly earliestEligibleDate: IsoDate;
    }
  | {
      readonly kind: 'insufficient_balance';
      readonly requiredDays: number;
      readonly availableBalance: number;
    }
  | {
      readonly kind: 'patient_appointments';
      readonly count: number;
      readonly appointments: readonly ReservationAppointment[];
    }
  | {
      readonly kind: 'reservation_sync_unavailable';
      readonly message: string;
    }
  | {
      readonly kind: 'understaffed_total';
      readonly remainingCount: number;
      readonly minimumRequired: number;
      readonly absentStaffNames: readonly string[];
    }
  | {
      readonly kind: 'understaffed_role';
      readonly role: StaffRole;
      readonly remainingCount: number;
      readonly minimumRequired: number;
    };

export interface LeavePrecheckResult {
  readonly eligible: boolean;
  readonly daysInAdvance: number;
  readonly earliestEligibleDate: IsoDate;
  readonly remainingStaffCount: number;
  readonly totalActiveStaff: number;
  readonly remainingRoleCount: number;
  readonly requiredBalance: number;
  readonly availableBalance: number;
  readonly warnings: readonly LeaveWarning[];
}

export interface LeaveRequest {
  readonly id: LeaveRequestId;
  readonly staffId: StaffId;
  readonly targetDate: IsoDate;
  readonly leaveType: LeaveType;
  readonly reason: string;
  readonly status: LeaveRequestStatus;
  readonly daysInAdvanceAtSubmit: number;
  readonly warningSnapshot: readonly LeaveWarning[];
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}

export interface LeaveRequestWithContext {
  readonly request: LeaveRequest;
  readonly staff: Staff;
  readonly precheck: LeavePrecheckResult;
  readonly latestNotification: ApprovalNotification | null;
  readonly reservationBlock: ReservationStaffBlock | null;
}

export interface PaidLeaveLedgerEntry {
  readonly id: PaidLeaveLedgerId;
  readonly staffId: StaffId;
  readonly entryKind: PaidLeaveLedgerKind;
  readonly deltaDays: number;
  readonly balanceAfter: number;
  readonly targetDate: IsoDate | null;
  readonly note: string;
  readonly actor: string;
  readonly createdAt: IsoTimestamp;
}

export interface StaffPaidLeaveOverview {
  readonly staff: Staff;
  readonly usedDaysInYear: number;
  readonly pendingDays: number;
  readonly availableBalance: number;
  readonly annualObligationTarget: number;
  readonly obligationRemaining: number;
}

export interface ClinicSettings {
  readonly clinicName: string;
  readonly morningStart: TimeHHMM;
  readonly morningEnd: TimeHHMM;
  readonly afternoonStart: TimeHHMM;
  readonly afternoonEnd: TimeHHMM;
  readonly dailyOvertimeThresholdMinutes: number;
  readonly adminPinEnabled: boolean;
  readonly directorCodeIsDefault: boolean;
  readonly paidLeaveNoticeDays: number;
  readonly minStaffPerDay: number;
  readonly minStaffByRole: Record<StaffRole, number>;
  readonly reservationMode: ReservationMode;
  readonly reservationApiUrl: string;
  readonly reservationBlockApiUrl: string;
  readonly reservationApiHasToken: boolean;
  readonly qrPunchEnabled: boolean;
  readonly qrTokenTtlSeconds: number;
  readonly qrBaseUrl: string;
  readonly breakPunchEnabled: boolean;
  readonly approvalChannelMode: ApprovalChannelMode;
  readonly slackWebhookUrl: string;
  readonly slackHasSigningSecret: boolean;
  readonly lineTargetId: string;
  readonly lineHasChannelAccessToken: boolean;
  readonly lineHasChannelSecret: boolean;
  readonly updatedAt: IsoTimestamp;
}

export interface AttendanceRecord {
  readonly id: AttendanceRecordId;
  readonly staffId: StaffId;
  readonly workDate: IsoDate;
  readonly status: WorkStatus;
  readonly note: string;
  readonly updatedAt: IsoTimestamp;
}

export interface AttendanceMetrics {
  readonly totalSpanMinutes: number;
  readonly breakMinutes: number;
  readonly breakCount: number;
  readonly workMinutes: number;
  readonly regularMinutes: number;
  readonly overtimeMinutes: number;
  readonly anomalies: readonly AnomalyKind[];
}

export interface AttendanceRecordWithMetrics {
  readonly record: AttendanceRecord;
  readonly metrics: AttendanceMetrics;
}

export interface AuditLogEntry {
  readonly id: AuditLogId;
  readonly recordId: AttendanceRecordId;
  readonly actor: string;
  readonly reason: string;
  readonly beforeStatus: WorkStatus | null;
  readonly afterStatus: WorkStatus;
  readonly createdAt: IsoTimestamp;
}

export interface MonthlyStaffSummary {
  readonly staff: Staff;
  readonly yearMonth: YearMonth;
  readonly workDays: number;
  readonly totalWorkMinutes: number;
  readonly totalRegularMinutes: number;
  readonly totalOvertimeMinutes: number;
  readonly totalBreakMinutes: number;
  readonly paidLeaveDays: number;
  readonly absenceDays: number;
  readonly anomalyCount: number;
}

export interface PublicClinicSettings {
  readonly clinicName: string;
  readonly morningStart: TimeHHMM;
  readonly morningEnd: TimeHHMM;
  readonly afternoonStart: TimeHHMM;
  readonly afternoonEnd: TimeHHMM;
  readonly adminPinEnabled: boolean;
  readonly paidLeaveNoticeDays: number;
  readonly minStaffPerDay: number;
  readonly qrPunchEnabled: boolean;
  readonly qrTokenTtlSeconds: number;
  readonly qrBaseUrl: string;
  readonly breakPunchEnabled: boolean;
  readonly approvalChannelMode: ApprovalChannelMode;
  readonly updatedAt: IsoTimestamp;
}

export interface BootstrapPayload {
  readonly settings: PublicClinicSettings;
  readonly staff: readonly Staff[];
  readonly today: IsoDate;
  readonly now: IsoTimestamp;
  readonly todayRecords: readonly AttendanceRecordWithMetrics[];
}

export interface QrCurrentPayload {
  readonly enabled: true;
  readonly token: string;
  readonly issuedAt: IsoTimestamp;
  readonly expiresAt: IsoTimestamp;
  readonly ttlSeconds: number;
  readonly baseUrl: string;
  readonly suggestedLanUrl: string | null;
}

export interface QrSessionPayload {
  readonly clinicName: string;
  readonly today: IsoDate;
  readonly expiresAt: IsoTimestamp;
  readonly breakPunchEnabled: boolean;
  readonly staff: readonly Staff[];
  readonly todayRecords: readonly AttendanceRecordWithMetrics[];
}
