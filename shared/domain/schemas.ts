import { z } from 'zod';
import {
  isIsoDateString,
  isIsoTimestampString,
  isTimeHHMMString,
  isYearMonthString,
} from './time.ts';
import {
  EMPLOYMENT_TYPES,
  LEAVE_TYPES,
  PUNCH_ACTIONS,
  STAFF_ROLES,
  type AttendanceRecordId,
  type AuditLogId,
  type IsoDate,
  type IsoTimestamp,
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

export const verifyAdminPinSchema = z.object({
  pin: z.string().min(1).max(16),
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

export const updateSettingsSchema = z.object({
  clinicName: z.string().trim().min(1, '医院名を入力してください').max(80),
  morningStart: timeHHMMSchema,
  morningEnd: timeHHMMSchema,
  afternoonStart: timeHHMMSchema,
  afternoonEnd: timeHHMMSchema,
  dailyOvertimeThresholdMinutes: z.number().int().min(240).max(720),
  adminPinAction: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('keep') }),
    z.object({ kind: z.literal('set'), pin: pinSchema }),
    z.object({ kind: z.literal('clear') }),
  ]),
});
