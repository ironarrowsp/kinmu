import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { aggregateMonthlySummary, calculateDayMetrics } from '../shared/domain/calculation.ts';
import {
  attendanceRecordIdSchema,
  auditLogIdSchema,
  isoDateSchema,
  isoTimestampSchema,
  staffIdSchema,
  timeHHMMSchema,
  workStatusSchema,
  type attendanceCorrectionSchema,
  type createStaffSchema,
  type punchRequestSchema,
  type updateSettingsSchema,
  type updateStaffSchema,
} from '../shared/domain/schemas.ts';
import { applyPunch } from '../shared/domain/stateMachine.ts';
import { diffMinutes, fromJstDateAndTime, toJstDate } from '../shared/domain/time.ts';
import {
  EMPLOYMENT_TYPES,
  STAFF_ROLES,
  type AttendanceRecord,
  type AttendanceRecordId,
  type AttendanceRecordWithMetrics,
  type AuditLogEntry,
  type ClinicSettings,
  type CompletedBreak,
  type IsoDate,
  type IsoTimestamp,
  type MonthlyStaffSummary,
  type Staff,
  type StaffId,
  type WorkStatus,
  type YearMonth,
} from '../shared/domain/types.ts';
import { hashPin, verifyPinHash, withTransaction } from './db.ts';

export type DomainErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'CONFLICT';

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;

  constructor(code: DomainErrorCode, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const settingsRowSchema = z.object({
  clinic_name: z.string(),
  morning_start: timeHHMMSchema,
  morning_end: timeHHMMSchema,
  afternoon_start: timeHHMMSchema,
  afternoon_end: timeHHMMSchema,
  daily_overtime_threshold_minutes: z.number(),
  admin_pin_hash: z.string().nullable(),
  updated_at: isoTimestampSchema,
});

const staffRowSchema = z.object({
  id: staffIdSchema,
  staff_code: z.string(),
  name: z.string(),
  role: z.enum(STAFF_ROLES),
  employment_type: z.enum(EMPLOYMENT_TYPES),
  scheduled_start: timeHHMMSchema,
  scheduled_end: timeHHMMSchema,
  scheduled_break_minutes: z.number(),
  pin_hash: z.string().nullable(),
  paid_leave_balance: z.number(),
  is_active: z.number(),
  sort_order: z.number(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
});

const attendanceRowSchema = z.object({
  id: attendanceRecordIdSchema,
  staff_id: staffIdSchema,
  work_date: isoDateSchema,
  status_json: z.string(),
  note: z.string(),
  updated_at: isoTimestampSchema,
});

const auditLogRowSchema = z.object({
  id: auditLogIdSchema,
  record_id: attendanceRecordIdSchema,
  actor: z.string(),
  reason: z.string(),
  before_status_json: z.string().nullable(),
  after_status_json: z.string(),
  created_at: isoTimestampSchema,
});

function parseStatusJson(raw: string): WorkStatus {
  const parsed: unknown = JSON.parse(raw);
  return workStatusSchema.parse(parsed);
}

function mapStaffRow(row: unknown): { staff: Staff; pinHash: string | null } {
  const parsed = staffRowSchema.parse(row);
  return {
    staff: {
      id: parsed.id,
      staffCode: parsed.staff_code,
      name: parsed.name,
      role: parsed.role,
      employmentType: parsed.employment_type,
      scheduledStart: parsed.scheduled_start,
      scheduledEnd: parsed.scheduled_end,
      scheduledBreakMinutes: parsed.scheduled_break_minutes,
      hasPin: parsed.pin_hash !== null,
      paidLeaveBalance: parsed.paid_leave_balance,
      isActive: parsed.is_active === 1,
      sortOrder: parsed.sort_order,
      createdAt: parsed.created_at,
      updatedAt: parsed.updated_at,
    },
    pinHash: parsed.pin_hash,
  };
}

function mapAttendanceRow(row: unknown): AttendanceRecord {
  const parsed = attendanceRowSchema.parse(row);
  return {
    id: parsed.id,
    staffId: parsed.staff_id,
    workDate: parsed.work_date,
    status: parseStatusJson(parsed.status_json),
    note: parsed.note,
    updatedAt: parsed.updated_at,
  };
}

function getSettingsInternal(db: DatabaseSync): {
  settings: ClinicSettings;
  adminPinHash: string | null;
} {
  const row = db.prepare('SELECT * FROM clinic_settings WHERE id = 1').get();
  if (!row) {
    throw new DomainError('NOT_FOUND', 404, '医院設定が見つかりません。');
  }
  const parsed = settingsRowSchema.parse(row);
  return {
    settings: {
      clinicName: parsed.clinic_name,
      morningStart: parsed.morning_start,
      morningEnd: parsed.morning_end,
      afternoonStart: parsed.afternoon_start,
      afternoonEnd: parsed.afternoon_end,
      dailyOvertimeThresholdMinutes: parsed.daily_overtime_threshold_minutes,
      adminPinEnabled: parsed.admin_pin_hash !== null,
      updatedAt: parsed.updated_at,
    },
    adminPinHash: parsed.admin_pin_hash,
  };
}

export function getSettings(db: DatabaseSync): ClinicSettings {
  return getSettingsInternal(db).settings;
}

export function verifyAdminPin(db: DatabaseSync, pin: string): boolean {
  const { adminPinHash } = getSettingsInternal(db);
  if (adminPinHash === null) return true;
  if (!pin) return false;
  return verifyPinHash(pin, adminPinHash);
}

export function requireAdminAccess(db: DatabaseSync, headerPin: string | undefined): void {
  const { adminPinHash } = getSettingsInternal(db);
  if (adminPinHash === null) return;
  if (!headerPin || !verifyPinHash(headerPin, adminPinHash)) {
    throw new DomainError('UNAUTHORIZED', 401, '管理者PINの認証が必要です。');
  }
}

export function updateSettings(
  db: DatabaseSync,
  input: z.infer<typeof updateSettingsSchema>,
  now: IsoTimestamp,
): ClinicSettings {
  return withTransaction(db, () => {
    const current = getSettingsInternal(db);
    let nextPinHash = current.adminPinHash;
    if (input.adminPinAction.kind === 'set') {
      nextPinHash = hashPin(input.adminPinAction.pin);
    } else if (input.adminPinAction.kind === 'clear') {
      nextPinHash = null;
    }

    db.prepare(
      `UPDATE clinic_settings
       SET clinic_name = ?,
           morning_start = ?,
           morning_end = ?,
           afternoon_start = ?,
           afternoon_end = ?,
           daily_overtime_threshold_minutes = ?,
           admin_pin_hash = ?,
           updated_at = ?
       WHERE id = 1`,
    ).run(
      input.clinicName,
      input.morningStart,
      input.morningEnd,
      input.afternoonStart,
      input.afternoonEnd,
      input.dailyOvertimeThresholdMinutes,
      nextPinHash,
      now,
    );

    return getSettings(db);
  });
}

export function listStaff(db: DatabaseSync, options?: { activeOnly?: boolean }): readonly Staff[] {
  const query = options?.activeOnly
    ? 'SELECT * FROM staff WHERE is_active = 1 ORDER BY sort_order ASC, staff_code ASC'
    : 'SELECT * FROM staff ORDER BY is_active DESC, sort_order ASC, staff_code ASC';
  const rows = db.prepare(query).all();
  return rows.map((row) => mapStaffRow(row).staff);
}

function getStaffInternal(
  db: DatabaseSync,
  staffId: StaffId,
): { staff: Staff; pinHash: string | null } {
  const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(staffId);
  if (!row) {
    throw new DomainError('NOT_FOUND', 404, 'スタッフが見つかりません。');
  }
  return mapStaffRow(row);
}

export function createStaff(
  db: DatabaseSync,
  input: z.infer<typeof createStaffSchema>,
  now: IsoTimestamp,
): Staff {
  return withTransaction(db, () => {
    const duplicate = db
      .prepare('SELECT id FROM staff WHERE staff_code = ?')
      .get(input.staffCode);
    if (duplicate) {
      throw new DomainError('CONFLICT', 409, '同じスタッフ番号がすでに登録されています。');
    }

    const maxOrderRow = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM staff').get();
    const nextOrder =
      maxOrderRow && typeof maxOrderRow.max_order === 'number' ? maxOrderRow.max_order + 1 : 1;

    const id = `staff-${randomUUID()}` as StaffId;
    const pinHash = input.pin ? hashPin(input.pin) : null;

    db.prepare(
      `INSERT INTO staff (
        id, staff_code, name, role, employment_type,
        scheduled_start, scheduled_end, scheduled_break_minutes,
        pin_hash, paid_leave_balance, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).run(
      id,
      input.staffCode,
      input.name,
      input.role,
      input.employmentType,
      input.scheduledStart,
      input.scheduledEnd,
      input.scheduledBreakMinutes,
      pinHash,
      input.paidLeaveBalance,
      nextOrder,
      now,
      now,
    );

    return getStaffInternal(db, id).staff;
  });
}

export function updateStaff(
  db: DatabaseSync,
  staffId: StaffId,
  input: z.infer<typeof updateStaffSchema>,
  now: IsoTimestamp,
): Staff {
  return withTransaction(db, () => {
    const current = getStaffInternal(db, staffId);
    const nextCode = input.staffCode ?? current.staff.staffCode;
    if (nextCode !== current.staff.staffCode) {
      const duplicate = db
        .prepare('SELECT id FROM staff WHERE staff_code = ? AND id != ?')
        .get(nextCode, staffId);
      if (duplicate) {
        throw new DomainError('CONFLICT', 409, '同じスタッフ番号がすでに登録されています。');
      }
    }

    let nextPinHash = current.pinHash;
    if (input.pin === null) {
      nextPinHash = null;
    } else if (typeof input.pin === 'string') {
      nextPinHash = hashPin(input.pin);
    }

    db.prepare(
      `UPDATE staff
       SET staff_code = ?,
           name = ?,
           role = ?,
           employment_type = ?,
           scheduled_start = ?,
           scheduled_end = ?,
           scheduled_break_minutes = ?,
           pin_hash = ?,
           paid_leave_balance = ?,
           is_active = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      nextCode,
      input.name ?? current.staff.name,
      input.role ?? current.staff.role,
      input.employmentType ?? current.staff.employmentType,
      input.scheduledStart ?? current.staff.scheduledStart,
      input.scheduledEnd ?? current.staff.scheduledEnd,
      input.scheduledBreakMinutes ?? current.staff.scheduledBreakMinutes,
      nextPinHash,
      input.paidLeaveBalance ?? current.staff.paidLeaveBalance,
      (input.isActive ?? current.staff.isActive) ? 1 : 0,
      now,
      staffId,
    );

    return getStaffInternal(db, staffId).staff;
  });
}

export function getRecordsForDate(
  db: DatabaseSync,
  workDate: IsoDate,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): readonly AttendanceRecordWithMetrics[] {
  const rows = db
    .prepare('SELECT * FROM attendance_records WHERE work_date = ? ORDER BY staff_id ASC')
    .all(workDate);
  return rows.map((row) => {
    const record = mapAttendanceRow(row);
    return {
      record,
      metrics: calculateDayMetrics(record, settings, referenceDate, now),
    };
  });
}

export function listAttendanceByMonth(
  db: DatabaseSync,
  month: YearMonth,
  staffId: StaffId | undefined,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): readonly AttendanceRecordWithMetrics[] {
  const pattern = `${month}-%`;
  const rows = staffId
    ? db
        .prepare(
          'SELECT * FROM attendance_records WHERE work_date LIKE ? AND staff_id = ? ORDER BY work_date DESC, staff_id ASC',
        )
        .all(pattern, staffId)
    : db
        .prepare(
          'SELECT * FROM attendance_records WHERE work_date LIKE ? ORDER BY work_date DESC, staff_id ASC',
        )
        .all(pattern);

  return rows.map((row) => {
    const record = mapAttendanceRow(row);
    return {
      record,
      metrics: calculateDayMetrics(record, settings, referenceDate, now),
    };
  });
}

export function getRawRecordsByMonth(
  db: DatabaseSync,
  month: YearMonth,
): readonly AttendanceRecord[] {
  const rows = db
    .prepare('SELECT * FROM attendance_records WHERE work_date LIKE ? ORDER BY work_date ASC, staff_id ASC')
    .all(`${month}-%`);
  return rows.map(mapAttendanceRow);
}

export function punchAttendance(
  db: DatabaseSync,
  input: z.infer<typeof punchRequestSchema>,
  now: IsoTimestamp,
): AttendanceRecordWithMetrics {
  return withTransaction(db, () => {
    const { staff, pinHash } = getStaffInternal(db, input.staffId);
    if (!staff.isActive) {
      throw new DomainError('CONFLICT', 409, '退職・無効化されたスタッフは打刻できません。');
    }
    if (pinHash !== null) {
      if (!input.pin || !verifyPinHash(input.pin, pinHash)) {
        throw new DomainError('UNAUTHORIZED', 401, 'PINコードが正しくありません。');
      }
    }

    const workDate = toJstDate(now);
    const existingRow = db
      .prepare('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ?')
      .get(staff.id, workDate);
    const existingRecord = existingRow ? mapAttendanceRow(existingRow) : null;
    const currentStatus: WorkStatus = existingRecord?.status ?? { kind: 'not_started' };

    const transition = applyPunch(currentStatus, input.action, now);
    if (!transition.ok) {
      throw new DomainError('CONFLICT', 409, transition.message);
    }

    const recordId = (existingRecord?.id ?? `rec-${randomUUID()}`) as AttendanceRecordId;
    const note = existingRecord?.note ?? '';

    if (existingRecord) {
      db.prepare(
        'UPDATE attendance_records SET status_json = ?, updated_at = ? WHERE id = ?',
      ).run(JSON.stringify(transition.status), now, recordId);
    } else {
      db.prepare(
        `INSERT INTO attendance_records (id, staff_id, work_date, status_json, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(recordId, staff.id, workDate, JSON.stringify(transition.status), note, now);
    }

    const updatedRecord: AttendanceRecord = {
      id: recordId,
      staffId: staff.id,
      workDate,
      status: transition.status,
      note,
      updatedAt: now,
    };
    const settings = getSettings(db);
    return {
      record: updatedRecord,
      metrics: calculateDayMetrics(updatedRecord, settings, workDate, now),
    };
  });
}

function buildCorrectedWorkStatus(
  input: Extract<z.infer<typeof attendanceCorrectionSchema>, { mode: 'work' }>,
): WorkStatus {
  const clockInAt = fromJstDateAndTime(input.workDate, input.clockInTime);
  const clockOutAt = input.clockOutTime
    ? fromJstDateAndTime(input.workDate, input.clockOutTime)
    : null;

  if (clockOutAt !== null && diffMinutes(clockInAt, clockOutAt) <= 0) {
    throw new DomainError('VALIDATION_ERROR', 400, '退勤時刻は出勤時刻より後に設定してください。');
  }

  const breakRanges: CompletedBreak[] = input.breaks.map((range) => ({
    startAt: fromJstDateAndTime(input.workDate, range.startTime),
    endAt: fromJstDateAndTime(input.workDate, range.endTime),
  }));

  breakRanges.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));

  for (let i = 0; i < breakRanges.length; i += 1) {
    const current = breakRanges[i];
    if (!current) continue;
    if (diffMinutes(current.startAt, current.endAt) <= 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        '休憩終了時刻は休憩開始時刻より後に設定してください。',
      );
    }
    if (diffMinutes(clockInAt, current.startAt) < 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        '休憩時刻は出勤時刻以降に設定してください。',
      );
    }
    if (clockOutAt !== null && diffMinutes(current.endAt, clockOutAt) < 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        '休憩時刻は退勤時刻以前に設定してください。',
      );
    }
    const prev = breakRanges[i - 1];
    if (prev && diffMinutes(prev.endAt, current.startAt) < 0) {
      throw new DomainError('VALIDATION_ERROR', 400, '休憩時間帯が重複しています。');
    }
  }

  if (clockOutAt === null) {
    return {
      kind: 'working',
      clockInAt,
      completedBreaks: breakRanges,
    };
  }

  return {
    kind: 'clocked_out',
    clockInAt,
    clockOutAt,
    completedBreaks: breakRanges,
  };
}

export function correctAttendance(
  db: DatabaseSync,
  input: z.infer<typeof attendanceCorrectionSchema>,
  now: IsoTimestamp,
): AttendanceRecordWithMetrics {
  return withTransaction(db, () => {
    getStaffInternal(db, input.staffId);

    const nextStatus: WorkStatus =
      input.mode === 'leave'
        ? { kind: 'leave', leaveType: input.leaveType, note: input.note }
        : buildCorrectedWorkStatus(input);

    const existingRow = db
      .prepare('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ?')
      .get(input.staffId, input.workDate);
    const existingRecord = existingRow ? mapAttendanceRow(existingRow) : null;
    const recordId = (existingRecord?.id ?? `rec-${randomUUID()}`) as AttendanceRecordId;
    const beforeStatusJson = existingRecord ? JSON.stringify(existingRecord.status) : null;
    const afterStatusJson = JSON.stringify(nextStatus);

    if (existingRecord) {
      db.prepare(
        'UPDATE attendance_records SET status_json = ?, note = ?, updated_at = ? WHERE id = ?',
      ).run(afterStatusJson, input.note, now, recordId);
    } else {
      db.prepare(
        `INSERT INTO attendance_records (id, staff_id, work_date, status_json, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(recordId, input.staffId, input.workDate, afterStatusJson, input.note, now);
    }

    db.prepare(
      `INSERT INTO audit_logs (
        id, record_id, actor, reason, before_status_json, after_status_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `aud-${randomUUID()}`,
      recordId,
      input.actor,
      input.reason,
      beforeStatusJson,
      afterStatusJson,
      now,
    );

    const updatedRecord: AttendanceRecord = {
      id: recordId,
      staffId: input.staffId,
      workDate: input.workDate,
      status: nextStatus,
      note: input.note,
      updatedAt: now,
    };
    const settings = getSettings(db);
    return {
      record: updatedRecord,
      metrics: calculateDayMetrics(updatedRecord, settings, toJstDate(now), now),
    };
  });
}

export function listAuditLogs(
  db: DatabaseSync,
  recordId: AttendanceRecordId,
): readonly AuditLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM audit_logs WHERE record_id = ? ORDER BY created_at DESC')
    .all(recordId);
  return rows.map((row) => {
    const parsed = auditLogRowSchema.parse(row);
    return {
      id: parsed.id,
      recordId: parsed.record_id,
      actor: parsed.actor,
      reason: parsed.reason,
      beforeStatus: parsed.before_status_json ? parseStatusJson(parsed.before_status_json) : null,
      afterStatus: parseStatusJson(parsed.after_status_json),
      createdAt: parsed.created_at,
    };
  });
}

export function getMonthlySummaries(
  db: DatabaseSync,
  month: YearMonth,
  settings: ClinicSettings,
  referenceDate: IsoDate,
  now: IsoTimestamp,
): readonly MonthlyStaffSummary[] {
  const staffList = listStaff(db);
  const records = getRawRecordsByMonth(db, month);
  return aggregateMonthlySummary(staffList, records, month, settings, referenceDate, now);
}
