export type StaffId = string & { readonly __brand: 'StaffId' };
export type AttendanceRecordId = string & { readonly __brand: 'AttendanceRecordId' };
export type AuditLogId = string & { readonly __brand: 'AuditLogId' };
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

export interface ClinicSettings {
  readonly clinicName: string;
  readonly morningStart: TimeHHMM;
  readonly morningEnd: TimeHHMM;
  readonly afternoonStart: TimeHHMM;
  readonly afternoonEnd: TimeHHMM;
  readonly dailyOvertimeThresholdMinutes: number;
  readonly adminPinEnabled: boolean;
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

export interface BootstrapPayload {
  readonly settings: ClinicSettings;
  readonly staff: readonly Staff[];
  readonly today: IsoDate;
  readonly now: IsoTimestamp;
  readonly todayRecords: readonly AttendanceRecordWithMetrics[];
}
