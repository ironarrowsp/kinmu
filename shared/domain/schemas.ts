import { z } from 'zod';
import {
  isIsoDateString,
  isIsoTimestampString,
  isTimeHHMMString,
  isYearMonthString,
} from './time.ts';
import {
  APPROVAL_CHANNEL_MODES,
  EMPLOYMENT_TYPES,
  LEAVE_TYPES,
  PUNCH_ACTIONS,
  RESERVATION_MODES,
  STAFF_ROLES,
  type ApprovalNotificationId,
  type AttendanceRecordId,
  type AuditLogId,
  type IsoDate,
  type IsoTimestamp,
  type LeaveRequestId,
  type PaidLeaveLedgerId,
  type StaffId,
  type TimeHHMM,
  type YearMonth,
} from './types.ts';

export const staffIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as StaffId);

export const attendanceRecordIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as AttendanceRecordId);

export const auditLogIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as AuditLogId);

export const leaveRequestIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as LeaveRequestId);

export const paidLeaveLedgerIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as PaidLeaveLedgerId);

export const approvalNotificationIdSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((value) => value as ApprovalNotificationId);

const secretActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('keep') }),
  z.object({ kind: z.literal('set'), value: z.string().trim().min(1).max(500) }),
  z.object({ kind: z.literal('clear') }),
]);

export const isoDateSchema = z
  .string()
  .refine(isIsoDateString, '日付は YYYY-MM-DD 形式で指定してください')
  .transform((value) => value as IsoDate);

export const isoTimestampSchema = z
  .string()
  .refine(isIsoTimestampString, '時刻は ISO 8601 形式で指定してください')
  .transform((value) => value as IsoTimestamp);

export const timeHHMMSchema = z
  .string()
  .refine(isTimeHHMMString, '時刻は HH:MM 形式で指定してください')
  .transform((value) => value as TimeHHMM);

export const yearMonthSchema = z
  .string()
  .refine(isYearMonthString, '対象月は YYYY-MM 形式で指定してください')
  .transform((value) => value as YearMonth);

export const pinSchema = z
  .string()
  .regex(/^\d{4}$/, 'PINは4桁の数字で入力してください');

export const completedBreakSchema = z.object({
  startAt: isoTimestampSchema,
  endAt: isoTimestampSchema,
});

export const workStatusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('not_started') }),
  z.object({
    kind: z.literal('working'),
    clockInAt: isoTimestampSchema,
    completedBreaks: z.array(completedBreakSchema),
  }),
  z.object({
    kind: z.literal('on_break'),
    clockInAt: isoTimestampSchema,
    completedBreaks: z.array(completedBreakSchema),
    activeBreakStartAt: isoTimestampSchema,
  }),
  z.object({
    kind: z.literal('clocked_out'),
    clockInAt: isoTimestampSchema,
    clockOutAt: isoTimestampSchema,
    completedBreaks: z.array(completedBreakSchema),
  }),
  z.object({
    kind: z.literal('leave'),
    leaveType: z.enum(LEAVE_TYPES),
    note: z.string().max(200),
  }),
]);

export const punchRequestSchema = z.object({
  staffId: staffIdSchema,
  action: z.enum(PUNCH_ACTIONS),
  pin: pinSchema.optional(),
});

export const qrPunchRequestSchema = z.object({
  token: z.string().min(1, 'QRコードを読み直してください').max(300),
  staffId: staffIdSchema,
  action: z.enum(PUNCH_ACTIONS),
  pin: pinSchema.optional(),
});

export const verifyAdminPinSchema = z.object({
  pin: z.string().min(1).max(16),
});

export const directorCodeSchema = z
  .string()
  .trim()
  .min(4, '院長コードは4文字以上で入力してください')
  .max(32, '院長コードは32文字以内で入力してください')
  .regex(/^\S+$/, '院長コードに空白は使えません');

export const verifyDirectorCodeSchema = z.object({
  code: z.string().min(1, '院長コードを入力してください').max(64),
});

export const correctionBreakRangeSchema = z.object({
  startTime: timeHHMMSchema,
  endTime: timeHHMMSchema,
});

export const attendanceCorrectionSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('work'),
    staffId: staffIdSchema,
    workDate: isoDateSchema,
    clockInTime: timeHHMMSchema,
    clockOutTime: timeHHMMSchema.nullable(),
    breaks: z.array(correctionBreakRangeSchema).max(6),
    note: z.string().max(200).default(''),
    reason: z.string().trim().min(1, '修正理由を入力してください').max(200),
    actor: z.string().trim().min(1).max(60).default('管理者'),
  }),
  z.object({
    mode: z.literal('leave'),
    staffId: staffIdSchema,
    workDate: isoDateSchema,
    leaveType: z.enum(LEAVE_TYPES),
    note: z.string().max(200).default(''),
    reason: z.string().trim().min(1, '修正理由を入力してください').max(200),
    actor: z.string().trim().min(1).max(60).default('管理者'),
  }),
]);

export const createStaffSchema = z.object({
  staffCode: z.string().trim().min(1, 'スタッフ番号を入力してください').max(20),
  name: z.string().trim().min(1, '氏名を入力してください').max(50),
  role: z.enum(STAFF_ROLES),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  scheduledStart: timeHHMMSchema,
  scheduledEnd: timeHHMMSchema,
  scheduledBreakMinutes: z.number().int().min(0).max(240),
  pin: pinSchema.nullable().optional(),
  paidLeaveBalance: z.number().min(0).max(100),
});

export const updateStaffSchema = z.object({
  staffCode: z.string().trim().min(1).max(20).optional(),
  name: z.string().trim().min(1).max(50).optional(),
  role: z.enum(STAFF_ROLES).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  scheduledStart: timeHHMMSchema.optional(),
  scheduledEnd: timeHHMMSchema.optional(),
  scheduledBreakMinutes: z.number().int().min(0).max(240).optional(),
  pin: pinSchema.nullable().optional(),
  paidLeaveBalance: z.number().min(0).max(100).optional(),
  isActive: z.boolean().optional(),
});

export const minStaffByRoleSchema = z.object({
  dentist: z.number().int().min(0).max(50),
  hygienist: z.number().int().min(0).max(50),
  assistant: z.number().int().min(0).max(50),
  receptionist: z.number().int().min(0).max(50),
});

export const leaveRequestStatusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pending') }),
  z.object({
    kind: z.literal('approved'),
    decidedBy: z.string(),
    decidedAt: isoTimestampSchema,
    decisionNote: z.string(),
  }),
  z.object({
    kind: z.literal('rejected'),
    decidedBy: z.string(),
    decidedAt: isoTimestampSchema,
    decisionNote: z.string(),
  }),
  z.object({
    kind: z.literal('cancelled'),
    cancelledAt: isoTimestampSchema,
  }),
]);

export const reservationAppointmentSchema = z.object({
  id: z.string().min(1).max(80),
  appointmentDate: isoDateSchema,
  startTime: timeHHMMSchema,
  endTime: timeHHMMSchema,
  patientName: z.string().trim().min(1).max(80),
  staffCode: z.string().trim().max(40).default(''),
  staffName: z.string().trim().max(80).default(''),
  treatment: z.string().trim().max(120).default('診療'),
});

export const leaveWarningSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('insufficient_notice'),
    daysInAdvance: z.number(),
    requiredDays: z.number(),
    earliestEligibleDate: isoDateSchema,
  }),
  z.object({
    kind: z.literal('insufficient_balance'),
    requiredDays: z.number(),
    availableBalance: z.number(),
  }),
  z.object({
    kind: z.literal('patient_appointments'),
    count: z.number(),
    appointments: z.array(reservationAppointmentSchema),
  }),
  z.object({
    kind: z.literal('reservation_sync_unavailable'),
    message: z.string(),
  }),
  z.object({
    kind: z.literal('understaffed_total'),
    remainingCount: z.number(),
    minimumRequired: z.number(),
    absentStaffNames: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('understaffed_role'),
    role: z.enum(STAFF_ROLES),
    remainingCount: z.number(),
    minimumRequired: z.number(),
  }),
]);

export const createLeaveRequestSchema = z.object({
  staffId: staffIdSchema,
  targetDate: isoDateSchema,
  leaveType: z.enum(LEAVE_TYPES),
  reason: z.string().trim().max(200).optional().default(''),
  pin: pinSchema.optional(),
});

export const decideLeaveRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  actor: z.string().trim().min(1).max(60).default('院長'),
  decisionNote: z.string().trim().max(200).default(''),
});

export const cancelLeaveRequestSchema = z.object({
  pin: pinSchema.optional(),
});

export const grantPaidLeaveSchema = z.object({
  deltaDays: z
    .number()
    .refine((value) => value !== 0 && Math.abs(value) <= 40, '付与・調整日数は -40〜40（0以外）で指定してください'),
  note: z.string().trim().min(1, '付与・調整理由を入力してください').max(200),
  actor: z.string().trim().min(1).max(60).default('院長'),
});

export const syncReservationsSchema = z.object({
  appointments: z.array(reservationAppointmentSchema).max(500),
});

export const updateSettingsSchema = z.object({
  clinicName: z.string().trim().min(1, '医院名を入力してください').max(80),
  morningStart: timeHHMMSchema,
  morningEnd: timeHHMMSchema,
  afternoonStart: timeHHMMSchema,
  afternoonEnd: timeHHMMSchema,
  dailyOvertimeThresholdMinutes: z.number().int().min(240).max(720),
  paidLeaveNoticeDays: z.number().int().min(0).max(180).default(30),
  minStaffPerDay: z.number().int().min(0).max(100).default(4),
  minStaffByRole: minStaffByRoleSchema.default({
    dentist: 1,
    hygienist: 1,
    assistant: 1,
    receptionist: 1,
  }),
  reservationMode: z.enum(RESERVATION_MODES).default('mock'),
  reservationApiUrl: z.string().trim().max(500).default(''),
  reservationBlockApiUrl: z.string().trim().max(500).default(''),
  reservationApiTokenAction: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('keep') }),
      z.object({ kind: z.literal('set'), token: z.string().trim().min(1).max(500) }),
      z.object({ kind: z.literal('clear') }),
    ])
    .default({ kind: 'keep' }),
  qrPunchEnabled: z.boolean().default(true),
  qrTokenTtlSeconds: z.number().int().min(15).max(3600).default(600),
  qrBaseUrl: z.string().trim().max(500).default(''),
  breakPunchEnabled: z.boolean().default(true),
  approvalChannelMode: z.enum(APPROVAL_CHANNEL_MODES).default('mock'),
  slackWebhookUrl: z.string().trim().max(500).default(''),
  slackSigningSecretAction: secretActionSchema.default({ kind: 'keep' }),
  lineTargetId: z.string().trim().max(128).default(''),
  lineChannelAccessTokenAction: secretActionSchema.default({ kind: 'keep' }),
  lineChannelSecretAction: secretActionSchema.default({ kind: 'keep' }),
  adminPinAction: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('keep') }),
    z.object({ kind: z.literal('set'), pin: pinSchema }),
    z.object({ kind: z.literal('clear') }),
  ]),
  directorCodeAction: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('keep') }),
      z.object({ kind: z.literal('set'), code: directorCodeSchema }),
    ])
    .default({ kind: 'keep' }),
});
