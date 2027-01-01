import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { aggregateMonthlySummary, calculateDayMetrics } from '../shared/domain/calculation.ts';
import {
  evaluateLeaveRequest,
  getPaidLeaveDayCost,
  isPaidLeaveType,
} from '../shared/domain/leaveWarnings.ts';
import {
  approvalNotificationIdSchema,
  attendanceRecordIdSchema,
  auditLogIdSchema,
  isoDateSchema,
  isoTimestampSchema,
  leaveRequestIdSchema,
  leaveRequestStatusSchema,
  leaveWarningSchema,
  minStaffByRoleSchema,
  paidLeaveLedgerIdSchema,
  staffIdSchema,
  timeHHMMSchema,
  workStatusSchema,
  type attendanceCorrectionSchema,
  type createLeaveRequestSchema,
  type createStaffSchema,
  type decideLeaveRequestSchema,
  type grantPaidLeaveSchema,
  type punchRequestSchema,
  type qrPunchRequestSchema,
  type syncReservationsSchema,
  type updateSettingsSchema,
  type updateStaffSchema,
} from '../shared/domain/schemas.ts';
import { applyPunch } from '../shared/domain/stateMachine.ts';
import { diffMinutes, fromJstDateAndTime, toJstDate } from '../shared/domain/time.ts';
import {
  APPROVAL_CHANNEL_MODES,
  APPROVAL_DELIVERY_STATUSES,
  EMPLOYMENT_TYPES,
  LEAVE_TYPES,
  PAID_LEAVE_LEDGER_KINDS,
  RESERVATION_BLOCK_SYNC_STATUSES,
  RESERVATION_MODES,
  STAFF_ROLES,
  type ApprovalNotification,
  type AttendanceRecord,
  type AttendanceRecordId,
  type AttendanceRecordWithMetrics,
  type AuditLogEntry,
  type ClinicSettings,
  type CompletedBreak,
  type IsoDate,
  type IsoTimestamp,
  type LeaveCalendarEntry,
  type LeavePrecheckResult,
  type LeaveRequest,
  type LeaveRequestId,
  type LeaveRequestWithContext,
  type LeaveType,
  type MonthlyStaffSummary,
  type PaidLeaveLedgerEntry,
  type PublicClinicSettings,
  type QrCurrentPayload,
  type QrSessionPayload,
  type ReservationAppointment,
  type ReservationBlockSyncStatus,
  type ReservationStaffBlock,
  type Staff,
  type StaffId,
  type StaffPaidLeaveOverview,
  type WorkStatus,
  type YearMonth,
} from '../shared/domain/types.ts';
import { hashPin, verifyPinHash, withTransaction } from './db.ts';
import {
  sendLeaveApprovalNotification,
  type NotificationSecrets,
} from './notificationAdapter.ts';
import {
  detectLanOrigin,
  issueQrToken,
  verifyQrToken,
} from './qrToken.ts';
import {
  fetchStaffAppointmentsForDate,
  mapLocalReservationRow,
  pushStaffBlockToReservationApp,
} from './reservationAdapter.ts';

export type DomainErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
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
  director_code_hash: z.string(),
  director_code_is_default: z.number(),
  paid_leave_notice_days: z.number(),
  min_staff_per_day: z.number(),
  min_staff_by_role_json: z.string(),
  reservation_mode: z.enum(RESERVATION_MODES),
  reservation_api_url: z.string(),
  reservation_block_api_url: z.string(),
  reservation_api_token: z.string().nullable(),
  qr_punch_enabled: z.number(),
  qr_token_ttl_seconds: z.number(),
  qr_base_url: z.string(),
  qr_secret: z.string(),
  break_punch_enabled: z.number(),
  approval_channel_mode: z.enum(APPROVAL_CHANNEL_MODES),
  slack_webhook_url: z.string(),
  slack_signing_secret: z.string().nullable(),
  line_target_id: z.string(),
  line_channel_access_token: z.string().nullable(),
  line_channel_secret: z.string().nullable(),
  updated_at: isoTimestampSchema,
});

const approvalNotificationRowSchema = z.object({
  id: approvalNotificationIdSchema,
  leave_request_id: leaveRequestIdSchema,
  channel: z.enum(['mock', 'slack', 'line']),
  delivery_status: z.enum(APPROVAL_DELIVERY_STATUSES),
  summary_text: z.string(),
  error_message: z.string().nullable(),
  created_at: isoTimestampSchema,
});

const reservationBlockRowSchema = z.object({
  id: z.string(),
  staff_id: staffIdSchema,
  staff_code: z.string(),
  staff_name: z.string(),
  block_date: isoDateSchema,
  leave_type: z.enum(LEAVE_TYPES),
  all_day: z.number(),
  sync_status: z.enum(RESERVATION_BLOCK_SYNC_STATUSES),
  sync_error: z.string().nullable(),
  updated_at: isoTimestampSchema,
});

function mapReservationBlockRow(row: unknown): ReservationStaffBlock {
  const parsed = reservationBlockRowSchema.parse(row);
  return {
    id: parsed.id,
    staffId: parsed.staff_id,
    staffCode: parsed.staff_code,
    staffName: parsed.staff_name,
    blockDate: parsed.block_date,
    leaveType: parsed.leave_type,
    allDay: parsed.all_day === 1,
    syncStatus: parsed.sync_status,
    syncError: parsed.sync_error,
    updatedAt: parsed.updated_at,
  };
}

const leaveRequestRowSchema = z.object({
  id: leaveRequestIdSchema,
  staff_id: staffIdSchema,
  target_date: isoDateSchema,
  leave_type: z.enum(LEAVE_TYPES),
  reason: z.string(),
  status_json: z.string(),
  status_kind: z.enum(['pending', 'approved', 'rejected', 'cancelled']),
  days_in_advance_at_submit: z.number(),
  warning_snapshot_json: z.string(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
});

const paidLeaveLedgerRowSchema = z.object({
  id: paidLeaveLedgerIdSchema,
  staff_id: staffIdSchema,
  entry_kind: z.enum(PAID_LEAVE_LEDGER_KINDS),
  delta_days: z.number(),
  balance_after: z.number(),
  target_date: isoDateSchema.nullable(),
  note: z.string(),
  actor: z.string(),
  created_at: isoTimestampSchema,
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
  directorCodeHash: string;
  reservationApiToken: string | null;
  qrSecret: string;
  notificationSecrets: NotificationSecrets;
} {
  const row = db.prepare('SELECT * FROM clinic_settings WHERE id = 1').get();
  if (!row) {
    throw new DomainError('NOT_FOUND', 404, '医院設定が見つかりません。');
  }
  const parsed = settingsRowSchema.parse(row);
  const roleJson: unknown = JSON.parse(parsed.min_staff_by_role_json);
  const minStaffByRole = minStaffByRoleSchema.parse(roleJson);
  return {
    settings: {
      clinicName: parsed.clinic_name,
      morningStart: parsed.morning_start,
      morningEnd: parsed.morning_end,
      afternoonStart: parsed.afternoon_start,
      afternoonEnd: parsed.afternoon_end,
      dailyOvertimeThresholdMinutes: parsed.daily_overtime_threshold_minutes,
      adminPinEnabled: parsed.admin_pin_hash !== null,
      directorCodeIsDefault: parsed.director_code_is_default === 1,
      paidLeaveNoticeDays: parsed.paid_leave_notice_days,
      minStaffPerDay: parsed.min_staff_per_day,
      minStaffByRole,
      reservationMode: parsed.reservation_mode,
      reservationApiUrl: parsed.reservation_api_url,
      reservationBlockApiUrl: parsed.reservation_block_api_url,
      reservationApiHasToken: parsed.reservation_api_token !== null,
      qrPunchEnabled: parsed.qr_punch_enabled === 1,
      qrTokenTtlSeconds: parsed.qr_token_ttl_seconds,
      qrBaseUrl: parsed.qr_base_url,
      breakPunchEnabled: parsed.break_punch_enabled === 1,
      approvalChannelMode: parsed.approval_channel_mode,
      slackWebhookUrl: parsed.slack_webhook_url,
      slackHasSigningSecret: parsed.slack_signing_secret !== null,
      lineTargetId: parsed.line_target_id,
      lineHasChannelAccessToken: parsed.line_channel_access_token !== null,
      lineHasChannelSecret: parsed.line_channel_secret !== null,
      updatedAt: parsed.updated_at,
    },
    adminPinHash: parsed.admin_pin_hash,
    directorCodeHash: parsed.director_code_hash,
    reservationApiToken: parsed.reservation_api_token,
    qrSecret: parsed.qr_secret,
    notificationSecrets: {
      slackSigningSecret: parsed.slack_signing_secret,
      lineChannelAccessToken: parsed.line_channel_access_token,
      lineChannelSecret: parsed.line_channel_secret,
    },
  };
}

export function getSettings(db: DatabaseSync): ClinicSettings {
  return getSettingsInternal(db).settings;
}

export function getPublicSettings(db: DatabaseSync): PublicClinicSettings {
  const settings = getSettings(db);
  return {
    clinicName: settings.clinicName,
    morningStart: settings.morningStart,
    morningEnd: settings.morningEnd,
    afternoonStart: settings.afternoonStart,
    afternoonEnd: settings.afternoonEnd,
    adminPinEnabled: settings.adminPinEnabled,
    paidLeaveNoticeDays: settings.paidLeaveNoticeDays,
    minStaffPerDay: settings.minStaffPerDay,
    qrPunchEnabled: settings.qrPunchEnabled,
    qrTokenTtlSeconds: settings.qrTokenTtlSeconds,
    qrBaseUrl: settings.qrBaseUrl,
    breakPunchEnabled: settings.breakPunchEnabled,
    approvalChannelMode: settings.approvalChannelMode,
    updatedAt: settings.updatedAt,
  };
}

export function getSettingsWithSecrets(db: DatabaseSync): {
  settings: ClinicSettings;
  reservationApiToken: string | null;
  notificationSecrets: NotificationSecrets;
} {
  const internal = getSettingsInternal(db);
  return {
    settings: internal.settings,
    reservationApiToken: internal.reservationApiToken,
    notificationSecrets: internal.notificationSecrets,
  };
}

function applySecretAction(
  current: string | null,
  action: { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'clear' },
): string | null {
  if (action.kind === 'set') return action.value;
  if (action.kind === 'clear') return null;
  return current;
}

function assertHttpUrlIfPresent(rawUrl: string, label: string): void {
  if (rawUrl.length === 0) return;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      `${label}は http:// または https:// で指定してください。`,
    );
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      `${label}は http:// または https:// で指定してください。`,
    );
  }
}

export function verifyAdminPin(db: DatabaseSync, pin: string): boolean {
  const { adminPinHash } = getSettingsInternal(db);
  if (adminPinHash === null) return true;
  if (!pin) return false;
  return verifyPinHash(pin, adminPinHash);
}

export function verifyDirectorCode(db: DatabaseSync, code: string): boolean {
  const { directorCodeHash } = getSettingsInternal(db);
  if (!code || !directorCodeHash) return false;
  return verifyPinHash(code, directorCodeHash);
}

export function requireDirectorAccess(
  db: DatabaseSync,
  headerCode: string | undefined,
): void {
  if (!headerCode || !verifyDirectorCode(db, headerCode)) {
    throw new DomainError('UNAUTHORIZED', 401, '院長コードの認証が必要です。');
  }
}

export function requireAdminAccess(
  db: DatabaseSync,
  headerPin: string | undefined,
  headerDirectorCode?: string | undefined,
): void {
  const { adminPinHash, directorCodeHash } = getSettingsInternal(db);
  if (adminPinHash === null) return;
  if (headerPin && verifyPinHash(headerPin, adminPinHash)) return;
  if (headerDirectorCode && directorCodeHash && verifyPinHash(headerDirectorCode, directorCodeHash)) {
    return;
  }
  throw new DomainError('UNAUTHORIZED', 401, '管理者PINの認証が必要です。');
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

    let nextDirectorCodeHash = current.directorCodeHash;
    let nextDirectorCodeIsDefault = current.settings.directorCodeIsDefault ? 1 : 0;
    if (input.directorCodeAction.kind === 'set') {
      nextDirectorCodeHash = hashPin(input.directorCodeAction.code);
      nextDirectorCodeIsDefault = 0;
    }

    let nextApiToken = current.reservationApiToken;
    if (input.reservationApiTokenAction.kind === 'set') {
      nextApiToken = input.reservationApiTokenAction.token;
    } else if (input.reservationApiTokenAction.kind === 'clear') {
      nextApiToken = null;
    }

    if (input.reservationMode === 'http') {
      assertHttpUrlIfPresent(input.reservationApiUrl, '外部予約アプリAPIのURL');
      assertHttpUrlIfPresent(input.reservationBlockApiUrl, '予約ブロックAPIのURL');
    }
    if (input.approvalChannelMode === 'slack') {
      assertHttpUrlIfPresent(input.slackWebhookUrl, 'Slack Incoming Webhook URL');
    }
    assertHttpUrlIfPresent(input.qrBaseUrl, 'QRコード接続用ベースURL');
    const normalizedQrBaseUrl = input.qrBaseUrl
      ? new URL(input.qrBaseUrl).origin
      : '';

    const nextSlackSecret = applySecretAction(
      current.notificationSecrets.slackSigningSecret,
      input.slackSigningSecretAction,
    );
    const nextLineToken = applySecretAction(
      current.notificationSecrets.lineChannelAccessToken,
      input.lineChannelAccessTokenAction,
    );
    const nextLineSecret = applySecretAction(
      current.notificationSecrets.lineChannelSecret,
      input.lineChannelSecretAction,
    );

    db.prepare(
      `UPDATE clinic_settings
       SET clinic_name = ?,
           morning_start = ?,
           morning_end = ?,
           afternoon_start = ?,
           afternoon_end = ?,
           daily_overtime_threshold_minutes = ?,
           admin_pin_hash = ?,
           director_code_hash = ?,
           director_code_is_default = ?,
           paid_leave_notice_days = ?,
           min_staff_per_day = ?,
           min_staff_by_role_json = ?,
           reservation_mode = ?,
           reservation_api_url = ?,
           reservation_block_api_url = ?,
           reservation_api_token = ?,
           qr_punch_enabled = ?,
           qr_token_ttl_seconds = ?,
           qr_base_url = ?,
           break_punch_enabled = ?,
           approval_channel_mode = ?,
           slack_webhook_url = ?,
           slack_signing_secret = ?,
           line_target_id = ?,
           line_channel_access_token = ?,
           line_channel_secret = ?,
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
      nextDirectorCodeHash,
      nextDirectorCodeIsDefault,
      input.paidLeaveNoticeDays,
      input.minStaffPerDay,
      JSON.stringify(input.minStaffByRole),
      input.reservationMode,
      input.reservationApiUrl,
      input.reservationBlockApiUrl,
      nextApiToken,
      input.qrPunchEnabled ? 1 : 0,
      input.qrTokenTtlSeconds,
      normalizedQrBaseUrl,
      input.breakPunchEnabled ? 1 : 0,
      input.approvalChannelMode,
      input.slackWebhookUrl,
      nextSlackSecret,
      input.lineTargetId,
      nextLineToken,
      nextLineSecret,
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

    const settings = getSettings(db);
    if (!settings.breakPunchEnabled && input.action === 'break_start') {
      throw new DomainError(
        'FORBIDDEN',
        403,
        '現在の打刻設定では休憩打刻は無効になっています。',
      );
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
    return {
      record: updatedRecord,
      metrics: calculateDayMetrics(updatedRecord, settings, workDate, now),
    };
  });
}

function assertQrEnabledAndVerify(
  db: DatabaseSync,
  token: string,
  now: IsoTimestamp,
): { settings: ClinicSettings; expiresAt: IsoTimestamp } {
  const { settings, qrSecret } = getSettingsInternal(db);
  if (!settings.qrPunchEnabled) {
    throw new DomainError(
      'FORBIDDEN',
      403,
      '現在、動的QRコード打刻は管理者設定によりオフになっています。',
    );
  }
  const verified = verifyQrToken({
    secret: qrSecret,
    token,
    nowMs: Date.parse(now),
  });
  if (!verified.ok) {
    throw new DomainError('UNAUTHORIZED', 401, verified.message);
  }
  return { settings, expiresAt: verified.expiresAt };
}

export function issueCurrentQr(
  db: DatabaseSync,
  now: IsoTimestamp,
  fallbackPort: number,
): QrCurrentPayload {
  const { settings, qrSecret } = getSettingsInternal(db);
  if (!settings.qrPunchEnabled) {
    throw new DomainError(
      'FORBIDDEN',
      403,
      '現在、動的QRコード打刻は管理者設定によりオフになっています。',
    );
  }
  const issued = issueQrToken({
    secret: qrSecret,
    nowMs: Date.parse(now),
    ttlSeconds: settings.qrTokenTtlSeconds,
  });
  return {
    enabled: true,
    token: issued.token,
    issuedAt: issued.issuedAt,
    expiresAt: issued.expiresAt,
    ttlSeconds: settings.qrTokenTtlSeconds,
    baseUrl: settings.qrBaseUrl,
    suggestedLanUrl: detectLanOrigin(fallbackPort),
  };
}

export function verifyQrSession(
  db: DatabaseSync,
  token: string,
  now: IsoTimestamp,
): QrSessionPayload {
  const { settings, expiresAt } = assertQrEnabledAndVerify(db, token, now);
  const today = toJstDate(now);
  const staff = listStaff(db, { activeOnly: true });
  const todayRecords = getRecordsForDate(db, today, settings, today, now);
  return {
    clinicName: settings.clinicName,
    today,
    expiresAt,
    breakPunchEnabled: settings.breakPunchEnabled,
    staff,
    todayRecords,
  };
}

export function punchWithQr(
  db: DatabaseSync,
  input: z.infer<typeof qrPunchRequestSchema>,
  now: IsoTimestamp,
): AttendanceRecordWithMetrics {
  assertQrEnabledAndVerify(db, input.token, now);
  return punchAttendance(
    db,
    {
      staffId: input.staffId,
      action: input.action,
      pin: input.pin,
    },
    now,
  );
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

export async function correctAttendance(
  db: DatabaseSync,
  input: z.infer<typeof attendanceCorrectionSchema>,
  now: IsoTimestamp,
): Promise<AttendanceRecordWithMetrics> {
  const result = withTransaction(db, () => {
    const { staff } = getStaffInternal(db, input.staffId);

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

    let removedBlock = false;
    if (input.mode === 'leave') {
      upsertReservationBlockRow(db, {
        staff,
        date: input.workDate,
        leaveType: input.leaveType,
        sourceRequestId: null,
        syncStatus: 'local_only',
        syncError: null,
        now,
      });
    } else {
      const deleted = db
        .prepare('DELETE FROM reservation_staff_blocks WHERE staff_id = ? AND block_date = ?')
        .run(input.staffId, input.workDate);
      removedBlock = Number(deleted.changes) > 0;
    }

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
      staff,
      removedBlock,
      recordWithMetrics: {
        record: updatedRecord,
        metrics: calculateDayMetrics(updatedRecord, settings, toJstDate(now), now),
      },
    };
  });

  if (input.mode === 'leave') {
    const { settings, reservationApiToken } = getSettingsInternal(db);
    const sync = await pushStaffBlockToReservationApp({
      settings,
      apiToken: reservationApiToken,
      action: 'block',
      staff: result.staff,
      date: input.workDate,
      leaveType: input.leaveType,
    });
    updateReservationBlockSync(db, result.staff.id, input.workDate, sync.syncStatus, sync.syncError, now);
  } else if (result.removedBlock) {
    const { settings, reservationApiToken } = getSettingsInternal(db);
    const sync = await pushStaffBlockToReservationApp({
      settings,
      apiToken: reservationApiToken,
      action: 'unblock',
      staff: result.staff,
      date: input.workDate,
      leaveType: 'paid_leave',
    });
    if (sync.syncStatus === 'failed') {
      process.stderr.write(`Reservation unblock failed for ${result.staff.staffCode} ${input.workDate}: ${sync.syncError}\n`);
    }
  }

  return result.recordWithMetrics;
}

function upsertReservationBlockRow(
  db: DatabaseSync,
  params: {
    staff: Staff;
    date: IsoDate;
    leaveType: LeaveType;
    sourceRequestId: LeaveRequestId | null;
    syncStatus: ReservationBlockSyncStatus;
    syncError: string | null;
    now: IsoTimestamp;
  },
): void {
  const id = `blk-${params.staff.id}-${params.date}`;
  db.prepare(
    `INSERT INTO reservation_staff_blocks (
      id, staff_id, staff_code, staff_name, block_date, leave_type, all_day,
      source_request_id, sync_status, sync_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(staff_id, block_date) DO UPDATE SET
      staff_code = excluded.staff_code,
      staff_name = excluded.staff_name,
      leave_type = excluded.leave_type,
      all_day = excluded.all_day,
      source_request_id = excluded.source_request_id,
      sync_status = excluded.sync_status,
      sync_error = excluded.sync_error,
      updated_at = excluded.updated_at`,
  ).run(
    id,
    params.staff.id,
    params.staff.staffCode,
    params.staff.name,
    params.date,
    params.leaveType,
    params.leaveType === 'half_paid_leave' ? 0 : 1,
    params.sourceRequestId,
    params.syncStatus,
    params.syncError,
    params.now,
    params.now,
  );
}

function updateReservationBlockSync(
  db: DatabaseSync,
  staffId: StaffId,
  date: IsoDate,
  syncStatus: ReservationBlockSyncStatus,
  syncError: string | null,
  now: IsoTimestamp,
): void {
  db.prepare(
    `UPDATE reservation_staff_blocks
     SET sync_status = ?, sync_error = ?, updated_at = ?
     WHERE staff_id = ? AND block_date = ?`,
  ).run(syncStatus, syncError, now, staffId, date);
}

function getReservationBlocksMap(db: DatabaseSync): Map<string, ReservationStaffBlock> {
  const rows = db.prepare('SELECT * FROM reservation_staff_blocks').all();
  const map = new Map<string, ReservationStaffBlock>();
  for (const row of rows) {
    const block = mapReservationBlockRow(row);
    map.set(`${block.staffId}:${block.blockDate}`, block);
  }
  return map;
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

function mapLeaveRequestRow(row: unknown): LeaveRequest {
  const parsed = leaveRequestRowSchema.parse(row);
  const statusParsed: unknown = JSON.parse(parsed.status_json);
  const warningsParsed: unknown = JSON.parse(parsed.warning_snapshot_json);
  return {
    id: parsed.id,
    staffId: parsed.staff_id,
    targetDate: parsed.target_date,
    leaveType: parsed.leave_type,
    reason: parsed.reason,
    status: leaveRequestStatusSchema.parse(statusParsed),
    daysInAdvanceAtSubmit: parsed.days_in_advance_at_submit,
    warningSnapshot: z.array(leaveWarningSchema).parse(warningsParsed),
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  };
}

function getLeaveRequestInternal(db: DatabaseSync, requestId: LeaveRequestId): LeaveRequest {
  const row = db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(requestId);
  if (!row) {
    throw new DomainError('NOT_FOUND', 404, '休暇申請が見つかりません。');
  }
  return mapLeaveRequestRow(row);
}

function getAbsentStaffIdsOnDate(
  db: DatabaseSync,
  date: IsoDate,
  excludeRequestId?: LeaveRequestId,
): Set<StaffId> {
  const absent = new Set<StaffId>();

  const requestRows = excludeRequestId
    ? db
        .prepare(
          `SELECT staff_id FROM leave_requests
           WHERE target_date = ? AND status_kind IN ('pending', 'approved') AND id != ?`,
        )
        .all(date, excludeRequestId)
    : db
        .prepare(
          `SELECT staff_id FROM leave_requests
           WHERE target_date = ? AND status_kind IN ('pending', 'approved')`,
        )
        .all(date);

  for (const row of requestRows) {
    if (typeof row.staff_id === 'string') {
      absent.add(row.staff_id as StaffId);
    }
  }

  const attendanceRows = db
    .prepare('SELECT staff_id, status_json FROM attendance_records WHERE work_date = ?')
    .all(date);
  for (const row of attendanceRows) {
    if (typeof row.staff_id !== 'string' || typeof row.status_json !== 'string') continue;
    const status = parseStatusJson(row.status_json);
    if (status.kind === 'leave') {
      absent.add(row.staff_id as StaffId);
    }
  }

  return absent;
}

function getPendingPaidLeaveDays(
  db: DatabaseSync,
  staffId: StaffId,
  excludeRequestId?: LeaveRequestId,
): number {
  const rows = excludeRequestId
    ? db
        .prepare(
          `SELECT leave_type FROM leave_requests
           WHERE staff_id = ? AND status_kind = 'pending' AND id != ?`,
        )
        .all(staffId, excludeRequestId)
    : db
        .prepare(
          `SELECT leave_type FROM leave_requests
           WHERE staff_id = ? AND status_kind = 'pending'`,
        )
        .all(staffId);

  let total = 0;
  for (const row of rows) {
    if (typeof row.leave_type === 'string') {
      const parsed = z.enum(LEAVE_TYPES).safeParse(row.leave_type);
      if (parsed.success) {
        total += getPaidLeaveDayCost(parsed.data);
      }
    }
  }
  return total;
}

export async function precheckLeaveRequest(
  db: DatabaseSync,
  params: {
    staffId: StaffId;
    targetDate: IsoDate;
    leaveType: LeaveType;
    today: IsoDate;
    excludeRequestId?: LeaveRequestId;
  },
): Promise<LeavePrecheckResult> {
  const { settings, reservationApiToken } = getSettingsInternal(db);
  const { staff } = getStaffInternal(db, params.staffId);
  const activeStaff = listStaff(db, { activeOnly: true });
  const absentStaffIdsOnDate = getAbsentStaffIdsOnDate(
    db,
    params.targetDate,
    params.excludeRequestId,
  );
  const pendingDays = getPendingPaidLeaveDays(db, params.staffId, params.excludeRequestId);
  const availablePaidLeaveBalance = Math.max(0, staff.paidLeaveBalance - pendingDays);

  const reservationResult = await fetchStaffAppointmentsForDate({
    db,
    settings,
    apiToken: reservationApiToken,
    staff,
    date: params.targetDate,
  });

  return evaluateLeaveRequest({
    staff,
    targetDate: params.targetDate,
    leaveType: params.leaveType,
    today: params.today,
    settings,
    activeStaff,
    absentStaffIdsOnDate,
    availablePaidLeaveBalance,
    reservationResult,
  });
}

function getLatestNotificationsMap(
  db: DatabaseSync,
): Map<string, ApprovalNotification> {
  const rows = db
    .prepare(
      `SELECT id, leave_request_id, channel, delivery_status, summary_text, error_message, created_at
       FROM approval_notifications
       ORDER BY created_at DESC`,
    )
    .all();
  const latestByRequest = new Map<string, ApprovalNotification>();
  for (const row of rows) {
    const parsed = approvalNotificationRowSchema.parse(row);
    if (latestByRequest.has(parsed.leave_request_id)) continue;
    latestByRequest.set(parsed.leave_request_id, {
      id: parsed.id,
      leaveRequestId: parsed.leave_request_id,
      channel: parsed.channel,
      deliveryStatus: parsed.delivery_status,
      summaryText: parsed.summary_text,
      errorMessage: parsed.error_message,
      createdAt: parsed.created_at,
    });
  }
  return latestByRequest;
}

function getLatestNotificationForRequest(
  db: DatabaseSync,
  requestId: LeaveRequestId,
): ApprovalNotification | null {
  const row = db
    .prepare(
      `SELECT id, leave_request_id, channel, delivery_status, summary_text, error_message, created_at
       FROM approval_notifications
       WHERE leave_request_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .get(requestId);
  if (!row) return null;
  const parsed = approvalNotificationRowSchema.parse(row);
  return {
    id: parsed.id,
    leaveRequestId: parsed.leave_request_id,
    channel: parsed.channel,
    deliveryStatus: parsed.delivery_status,
    summaryText: parsed.summary_text,
    errorMessage: parsed.error_message,
    createdAt: parsed.created_at,
  };
}

export async function listLeaveRequests(
  db: DatabaseSync,
  options: {
    statusFilter?: 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled';
    today: IsoDate;
  },
): Promise<readonly LeaveRequestWithContext[]> {
  const statusFilter = options.statusFilter ?? 'all';
  const rows =
    statusFilter === 'all'
      ? db
          .prepare('SELECT * FROM leave_requests ORDER BY target_date ASC, created_at DESC')
          .all()
      : db
          .prepare(
            'SELECT * FROM leave_requests WHERE status_kind = ? ORDER BY target_date ASC, created_at DESC',
          )
          .all(statusFilter);

  const staffMap = new Map(listStaff(db).map((member) => [member.id, member]));
  const activeStaff = listStaff(db, { activeOnly: true });
  const { settings, reservationApiToken } = getSettingsInternal(db);
  const latestNotifications = getLatestNotificationsMap(db);
  const blocksMap = getReservationBlocksMap(db);

  const results: LeaveRequestWithContext[] = [];
  for (const row of rows) {
    const request = mapLeaveRequestRow(row);
    const staff = staffMap.get(request.staffId);
    if (!staff) continue;

    const absentStaffIdsOnDate = getAbsentStaffIdsOnDate(db, request.targetDate, request.id);
    const pendingDays = getPendingPaidLeaveDays(db, request.staffId, request.id);
    const availablePaidLeaveBalance =
      request.status.kind === 'approved'
        ? staff.paidLeaveBalance
        : Math.max(0, staff.paidLeaveBalance - pendingDays);

    const reservationResult = await fetchStaffAppointmentsForDate({
      db,
      settings,
      apiToken: reservationApiToken,
      staff,
      date: request.targetDate,
    });

    const precheck = evaluateLeaveRequest({
      staff,
      targetDate: request.targetDate,
      leaveType: request.leaveType,
      today: options.today,
      settings,
      activeStaff,
      absentStaffIdsOnDate,
      availablePaidLeaveBalance,
      reservationResult,
    });

    const latestNotification = latestNotifications.get(request.id) ?? null;
    const reservationBlock = blocksMap.get(`${request.staffId}:${request.targetDate}`) ?? null;
    results.push({ request, staff, precheck, latestNotification, reservationBlock });
  }

  return results;
}

export async function createLeaveRequest(
  db: DatabaseSync,
  input: z.infer<typeof createLeaveRequestSchema>,
  today: IsoDate,
  now: IsoTimestamp,
  lineApiBaseUrl?: string,
): Promise<LeaveRequestWithContext> {
  const { staff, pinHash } = getStaffInternal(db, input.staffId);
  if (!staff.isActive) {
    throw new DomainError('CONFLICT', 409, '退職・無効化されたスタッフは申請できません。');
  }
  if (pinHash !== null) {
    if (!input.pin || !verifyPinHash(input.pin, pinHash)) {
      throw new DomainError('UNAUTHORIZED', 401, 'PINコードが正しくありません。');
    }
  }

  const precheck = await precheckLeaveRequest(db, {
    staffId: input.staffId,
    targetDate: input.targetDate,
    leaveType: input.leaveType,
    today,
  });

  if (!precheck.eligible) {
    const noticeWarning = precheck.warnings.find((w) => w.kind === 'insufficient_notice');
    if (noticeWarning && noticeWarning.kind === 'insufficient_notice') {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        `有給休暇は${noticeWarning.requiredDays}日以上前に申請してください（最短申請可能日: ${noticeWarning.earliestEligibleDate}）。`,
      );
    }
    const balanceWarning = precheck.warnings.find((w) => w.kind === 'insufficient_balance');
    if (balanceWarning && balanceWarning.kind === 'insufficient_balance') {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        `有給残日数が不足しています（必要: ${balanceWarning.requiredDays}日 / 利用可能: ${balanceWarning.availableBalance}日）。`,
      );
    }
    throw new DomainError('VALIDATION_ERROR', 400, '過去日の休暇申請はできません。');
  }

  const requestId = `lreq-${randomUUID()}` as LeaveRequestId;

  withTransaction(db, () => {
    const duplicate = db
      .prepare(
        `SELECT id FROM leave_requests
         WHERE staff_id = ? AND target_date = ? AND status_kind IN ('pending', 'approved')`,
      )
      .get(input.staffId, input.targetDate);
    if (duplicate) {
      throw new DomainError('CONFLICT', 409, '同じ日付の休暇申請がすでに存在します。');
    }

    db.prepare(
      `INSERT INTO leave_requests (
        id, staff_id, target_date, leave_type, reason, status_json, status_kind,
        days_in_advance_at_submit, warning_snapshot_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    ).run(
      requestId,
      input.staffId,
      input.targetDate,
      input.leaveType,
      input.reason,
      JSON.stringify({ kind: 'pending' }),
      precheck.daysInAdvance,
      JSON.stringify(precheck.warnings),
      now,
      now,
    );
  });

  const request = getLeaveRequestInternal(db, requestId);
  const { settings, notificationSecrets } = getSettingsInternal(db);
  const latestNotification = await sendLeaveApprovalNotification({
    db,
    settings,
    secrets: notificationSecrets,
    request,
    staff,
    precheck,
    now,
    lineApiBaseUrl,
  });
  return { request, staff, precheck, latestNotification, reservationBlock: null };
}

export async function resendLeaveNotification(
  db: DatabaseSync,
  requestId: LeaveRequestId,
  today: IsoDate,
  now: IsoTimestamp,
  lineApiBaseUrl?: string,
): Promise<ApprovalNotification> {
  const request = getLeaveRequestInternal(db, requestId);
  const { staff } = getStaffInternal(db, request.staffId);
  const { settings, notificationSecrets } = getSettingsInternal(db);
  if (settings.approvalChannelMode === 'none') {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      '通知連携がオフになっています。設定画面でテスト通知 / Slack / LINE を選択してください。',
    );
  }
  const precheck = await precheckLeaveRequest(db, {
    staffId: request.staffId,
    targetDate: request.targetDate,
    leaveType: request.leaveType,
    today,
    excludeRequestId: request.id,
  });
  const notification = await sendLeaveApprovalNotification({
    db,
    settings,
    secrets: notificationSecrets,
    request,
    staff,
    precheck,
    now,
    lineApiBaseUrl,
  });
  if (!notification) {
    throw new DomainError('VALIDATION_ERROR', 400, '通知の送信設定が有効になっていません。');
  }
  return notification;
}

export async function decideLeaveRequest(
  db: DatabaseSync,
  requestId: LeaveRequestId,
  input: z.infer<typeof decideLeaveRequestSchema>,
  today: IsoDate,
  now: IsoTimestamp,
): Promise<LeaveRequestWithContext> {
  const existing = getLeaveRequestInternal(db, requestId);
  if (existing.status.kind !== 'pending') {
    throw new DomainError('CONFLICT', 409, 'この申請はすでに処理されています。');
  }

  const precheck =
    input.decision === 'approve'
      ? await precheckLeaveRequest(db, {
          staffId: existing.staffId,
          targetDate: existing.targetDate,
          leaveType: existing.leaveType,
          today,
          excludeRequestId: requestId,
        })
      : {
          eligible: false,
          daysInAdvance: existing.daysInAdvanceAtSubmit,
          earliestEligibleDate: existing.targetDate,
          remainingStaffCount: 0,
          totalActiveStaff: 0,
          remainingRoleCount: 0,
          requiredBalance: 0,
          availableBalance: 0,
          warnings: existing.warningSnapshot,
        };

  const updatedStaff = withTransaction(db, () => {
    const current = getLeaveRequestInternal(db, requestId);
    if (current.status.kind !== 'pending') {
      throw new DomainError('CONFLICT', 409, 'この申請はすでに処理されています。');
    }

    const { staff } = getStaffInternal(db, current.staffId);

    if (input.decision === 'reject') {
      const rejectedStatus = {
        kind: 'rejected' as const,
        decidedBy: input.actor,
        decidedAt: now,
        decisionNote: input.decisionNote,
      };
      db.prepare(
        `UPDATE leave_requests
         SET status_json = ?, status_kind = 'rejected', updated_at = ?
         WHERE id = ?`,
      ).run(JSON.stringify(rejectedStatus), now, requestId);
      return staff;
    }

    const cost = getPaidLeaveDayCost(current.leaveType);
    let nextBalance = staff.paidLeaveBalance;
    if (cost > 0) {
      if (staff.paidLeaveBalance < cost) {
        throw new DomainError(
          'CONFLICT',
          409,
          `有給残日数が不足しています（必要: ${cost}日 / 残: ${staff.paidLeaveBalance}日）。`,
        );
      }
      nextBalance = Math.round((staff.paidLeaveBalance - cost) * 10) / 10;
      db.prepare('UPDATE staff SET paid_leave_balance = ?, updated_at = ? WHERE id = ?').run(
        nextBalance,
        now,
        staff.id,
      );
      db.prepare(
        `INSERT INTO paid_leave_ledger (
          id, staff_id, entry_kind, delta_days, balance_after, target_date, note, actor, created_at
        ) VALUES (?, ?, 'use', ?, ?, ?, ?, ?, ?)`,
      ).run(
        `led-${randomUUID()}`,
        staff.id,
        -cost,
        nextBalance,
        current.targetDate,
        current.reason ? `休暇申請承認: ${current.reason}` : '休暇申請承認',
        input.actor,
        now,
      );
    }

    const leaveStatus: WorkStatus = {
      kind: 'leave',
      leaveType: current.leaveType,
      note: current.reason,
    };
    const existingAttendanceRow = db
      .prepare('SELECT * FROM attendance_records WHERE staff_id = ? AND work_date = ?')
      .get(staff.id, current.targetDate);
    const existingAttendance = existingAttendanceRow
      ? mapAttendanceRow(existingAttendanceRow)
      : null;
    const recordId = (existingAttendance?.id ?? `rec-${randomUUID()}`) as AttendanceRecordId;
    const beforeJson = existingAttendance ? JSON.stringify(existingAttendance.status) : null;
    const afterJson = JSON.stringify(leaveStatus);

    if (existingAttendance) {
      db.prepare(
        'UPDATE attendance_records SET status_json = ?, note = ?, updated_at = ? WHERE id = ?',
      ).run(afterJson, current.reason, now, recordId);
    } else {
      db.prepare(
        `INSERT INTO attendance_records (id, staff_id, work_date, status_json, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(recordId, staff.id, current.targetDate, afterJson, current.reason, now);
    }

    db.prepare(
      `INSERT INTO audit_logs (
        id, record_id, actor, reason, before_status_json, after_status_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `aud-${randomUUID()}`,
      recordId,
      input.actor,
      current.reason ? `有給・休暇申請の承認（${current.reason}）` : '有給・休暇申請の承認',
      beforeJson,
      afterJson,
      now,
    );

    upsertReservationBlockRow(db, {
      staff,
      date: current.targetDate,
      leaveType: current.leaveType,
      sourceRequestId: requestId,
      syncStatus: 'local_only',
      syncError: null,
      now,
    });

    const approvedStatus = {
      kind: 'approved' as const,
      decidedBy: input.actor,
      decidedAt: now,
      decisionNote: input.decisionNote,
    };
    db.prepare(
      `UPDATE leave_requests
       SET status_json = ?, status_kind = 'approved', warning_snapshot_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(approvedStatus), JSON.stringify(precheck.warnings), now, requestId);

    return getStaffInternal(db, staff.id).staff;
  });

  if (input.decision === 'approve') {
    const { settings, reservationApiToken } = getSettingsInternal(db);
    const sync = await pushStaffBlockToReservationApp({
      settings,
      apiToken: reservationApiToken,
      action: 'block',
      staff: updatedStaff,
      date: existing.targetDate,
      leaveType: existing.leaveType,
    });
    updateReservationBlockSync(
      db,
      updatedStaff.id,
      existing.targetDate,
      sync.syncStatus,
      sync.syncError,
      now,
    );
  }

  const request = getLeaveRequestInternal(db, requestId);
  const latestNotification = getLatestNotificationForRequest(db, requestId);
  const blockRow = db
    .prepare('SELECT * FROM reservation_staff_blocks WHERE staff_id = ? AND block_date = ?')
    .get(updatedStaff.id, existing.targetDate);
  const reservationBlock = blockRow ? mapReservationBlockRow(blockRow) : null;
  return { request, staff: updatedStaff, precheck, latestNotification, reservationBlock };
}

export async function cancelLeaveRequest(
  db: DatabaseSync,
  requestId: LeaveRequestId,
  options: {
    adminAuthorized: boolean;
    staffPin: string | undefined;
    today: IsoDate;
    now: IsoTimestamp;
  },
): Promise<LeaveRequest> {
  const outcome = withTransaction(db, () => {
    const current = getLeaveRequestInternal(db, requestId);
    if (current.status.kind !== 'pending' && current.status.kind !== 'approved') {
      throw new DomainError('CONFLICT', 409, 'この申請は取り消せません。');
    }

    const { staff, pinHash } = getStaffInternal(db, current.staffId);
    if (!options.adminAuthorized) {
      if (current.status.kind === 'approved') {
        throw new DomainError('UNAUTHORIZED', 401, '承認済の休暇を取り消すには管理者認証が必要です。');
      }
      if (pinHash !== null && (!options.staffPin || !verifyPinHash(options.staffPin, pinHash))) {
        throw new DomainError('UNAUTHORIZED', 401, 'PINコードが正しくありません。');
      }
    }

    const wasApproved = current.status.kind === 'approved';
    if (wasApproved && isPaidLeaveType(current.leaveType)) {
      const refund = getPaidLeaveDayCost(current.leaveType);
      const nextBalance = Math.round((staff.paidLeaveBalance + refund) * 10) / 10;
      db.prepare('UPDATE staff SET paid_leave_balance = ?, updated_at = ? WHERE id = ?').run(
        nextBalance,
        options.now,
        staff.id,
      );
      db.prepare(
        `INSERT INTO paid_leave_ledger (
          id, staff_id, entry_kind, delta_days, balance_after, target_date, note, actor, created_at
        ) VALUES (?, ?, 'refund', ?, ?, ?, ?, ?, ?)`,
      ).run(
        `led-${randomUUID()}`,
        staff.id,
        refund,
        nextBalance,
        current.targetDate,
        '承認済休暇の取消による返還',
        options.adminAuthorized ? '管理者' : staff.name,
        options.now,
      );
    }

    if (wasApproved) {
      db.prepare('DELETE FROM reservation_staff_blocks WHERE staff_id = ? AND block_date = ?').run(
        staff.id,
        current.targetDate,
      );
    }

    if (wasApproved && current.targetDate >= options.today) {
      const existingAttendanceRow = db
        .prepare('SELECT id, status_json FROM attendance_records WHERE staff_id = ? AND work_date = ?')
        .get(staff.id, current.targetDate);
      if (
        existingAttendanceRow &&
        typeof existingAttendanceRow.id === 'string' &&
        typeof existingAttendanceRow.status_json === 'string'
      ) {
        const st = parseStatusJson(existingAttendanceRow.status_json);
        if (st.kind === 'leave') {
          db.prepare('DELETE FROM audit_logs WHERE record_id = ?').run(existingAttendanceRow.id);
          db.prepare('DELETE FROM attendance_records WHERE id = ?').run(existingAttendanceRow.id);
        }
      }
    }

    const cancelledStatus = {
      kind: 'cancelled' as const,
      cancelledAt: options.now,
    };
    db.prepare(
      `UPDATE leave_requests
       SET status_json = ?, status_kind = 'cancelled', updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(cancelledStatus), options.now, requestId);

    return {
      request: getLeaveRequestInternal(db, requestId),
      wasApproved,
      staff,
    };
  });

  if (outcome.wasApproved) {
    const { settings, reservationApiToken } = getSettingsInternal(db);
    const sync = await pushStaffBlockToReservationApp({
      settings,
      apiToken: reservationApiToken,
      action: 'unblock',
      staff: outcome.staff,
      date: outcome.request.targetDate,
      leaveType: outcome.request.leaveType,
    });
    if (sync.syncStatus === 'failed') {
      process.stderr.write(
        `Reservation unblock failed for ${outcome.staff.staffCode} ${outcome.request.targetDate}: ${sync.syncError}\n`,
      );
    }
  }

  return outcome.request;
}

export function grantPaidLeave(
  db: DatabaseSync,
  staffId: StaffId,
  input: z.infer<typeof grantPaidLeaveSchema>,
  now: IsoTimestamp,
): { staff: Staff; entry: PaidLeaveLedgerEntry } {
  return withTransaction(db, () => {
    const { staff } = getStaffInternal(db, staffId);
    const nextBalance = Math.round((staff.paidLeaveBalance + input.deltaDays) * 10) / 10;
    if (nextBalance < 0) {
      throw new DomainError('VALIDATION_ERROR', 400, '有給残日数は0未満にできません。');
    }

    db.prepare('UPDATE staff SET paid_leave_balance = ?, updated_at = ? WHERE id = ?').run(
      nextBalance,
      now,
      staffId,
    );

    const entryKind = input.deltaDays > 0 ? 'grant' : 'adjust';
    const ledgerId = `led-${randomUUID()}`;
    db.prepare(
      `INSERT INTO paid_leave_ledger (
        id, staff_id, entry_kind, delta_days, balance_after, target_date, note, actor, created_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(ledgerId, staffId, entryKind, input.deltaDays, nextBalance, input.note, input.actor, now);

    const row = db.prepare('SELECT * FROM paid_leave_ledger WHERE id = ?').get(ledgerId);
    const parsed = paidLeaveLedgerRowSchema.parse(row);
    const entry: PaidLeaveLedgerEntry = {
      id: parsed.id,
      staffId: parsed.staff_id,
      entryKind: parsed.entry_kind,
      deltaDays: parsed.delta_days,
      balanceAfter: parsed.balance_after,
      targetDate: parsed.target_date,
      note: parsed.note,
      actor: parsed.actor,
      createdAt: parsed.created_at,
    };

    return { staff: getStaffInternal(db, staffId).staff, entry };
  });
}

export function listPaidLeaveLedger(
  db: DatabaseSync,
  staffId: StaffId,
): readonly PaidLeaveLedgerEntry[] {
  getStaffInternal(db, staffId);
  const rows = db
    .prepare('SELECT * FROM paid_leave_ledger WHERE staff_id = ? ORDER BY created_at DESC')
    .all(staffId);
  return rows.map((row) => {
    const parsed = paidLeaveLedgerRowSchema.parse(row);
    return {
      id: parsed.id,
      staffId: parsed.staff_id,
      entryKind: parsed.entry_kind,
      deltaDays: parsed.delta_days,
      balanceAfter: parsed.balance_after,
      targetDate: parsed.target_date,
      note: parsed.note,
      actor: parsed.actor,
      createdAt: parsed.created_at,
    };
  });
}

export function listPaidLeaveOverview(
  db: DatabaseSync,
  year: string,
): readonly StaffPaidLeaveOverview[] {
  const staffList = listStaff(db, { activeOnly: true });
  const attendanceRows = db
    .prepare('SELECT staff_id, status_json FROM attendance_records WHERE work_date LIKE ?')
    .all(`${year}-%`);

  const usedByStaff = new Map<string, number>();
  for (const row of attendanceRows) {
    if (typeof row.staff_id !== 'string' || typeof row.status_json !== 'string') continue;
    const status = parseStatusJson(row.status_json);
    if (status.kind === 'leave') {
      const cost = getPaidLeaveDayCost(status.leaveType);
      if (cost > 0) {
        usedByStaff.set(row.staff_id, (usedByStaff.get(row.staff_id) ?? 0) + cost);
      }
    }
  }

  return staffList.map((staff) => {
    const usedDaysInYear = Math.round((usedByStaff.get(staff.id) ?? 0) * 10) / 10;
    const pendingDays = Math.round(getPendingPaidLeaveDays(db, staff.id) * 10) / 10;
    const availableBalance = Math.max(0, Math.round((staff.paidLeaveBalance - pendingDays) * 10) / 10);
    const annualObligationTarget = 5;
    const obligationRemaining = Math.max(
      0,
      Math.round((annualObligationTarget - usedDaysInYear) * 10) / 10,
    );
    return {
      staff,
      usedDaysInYear,
      pendingDays,
      availableBalance,
      annualObligationTarget,
      obligationRemaining,
    };
  });
}

export function listLocalReservations(db: DatabaseSync): readonly ReservationAppointment[] {
  const rows = db
    .prepare(
      `SELECT id, appointment_date, start_time, end_time, patient_name, staff_code, staff_name, treatment
       FROM reservation_appointments
       ORDER BY appointment_date ASC, start_time ASC`,
    )
    .all();
  return rows.map(mapLocalReservationRow);
}

export function listLeaveCalendar(
  db: DatabaseSync,
  month: YearMonth,
): readonly LeaveCalendarEntry[] {
  const staffMap = new Map(listStaff(db).map((member) => [member.id, member]));
  const blocksMap = getReservationBlocksMap(db);
  const byKey = new Map<string, LeaveCalendarEntry>();

  const requestRows = db
    .prepare(
      `SELECT staff_id, target_date, leave_type
       FROM leave_requests
       WHERE status_kind = 'approved' AND target_date LIKE ?
       ORDER BY target_date ASC`,
    )
    .all(`${month}-%`);

  for (const row of requestRows) {
    if (
      typeof row.staff_id !== 'string' ||
      typeof row.target_date !== 'string' ||
      typeof row.leave_type !== 'string'
    ) {
      continue;
    }
    const staff = staffMap.get(row.staff_id as StaffId);
    const leaveParsed = z.enum(LEAVE_TYPES).safeParse(row.leave_type);
    if (!staff || !leaveParsed.success) continue;
    const key = `${staff.id}:${row.target_date}`;
    const block = blocksMap.get(key) ?? null;
    byKey.set(key, {
      date: row.target_date as IsoDate,
      staffId: staff.id,
      staffCode: staff.staffCode,
      staffName: staff.name,
      role: staff.role,
      leaveType: leaveParsed.data,
      reservationBlocked: block !== null,
      syncStatus: block?.syncStatus ?? null,
    });
  }

  const attendanceRows = db
    .prepare(
      `SELECT staff_id, work_date, status_json
       FROM attendance_records
       WHERE work_date LIKE ?
       ORDER BY work_date ASC`,
    )
    .all(`${month}-%`);

  for (const row of attendanceRows) {
    if (
      typeof row.staff_id !== 'string' ||
      typeof row.work_date !== 'string' ||
      typeof row.status_json !== 'string'
    ) {
      continue;
    }
    const status = parseStatusJson(row.status_json);
    if (status.kind !== 'leave') continue;
    const staff = staffMap.get(row.staff_id as StaffId);
    if (!staff) continue;
    const key = `${staff.id}:${row.work_date}`;
    if (byKey.has(key)) continue;
    const block = blocksMap.get(key) ?? null;
    byKey.set(key, {
      date: row.work_date as IsoDate,
      staffId: staff.id,
      staffCode: staff.staffCode,
      staffName: staff.name,
      role: staff.role,
      leaveType: status.leaveType,
      reservationBlocked: block !== null,
      syncStatus: block?.syncStatus ?? null,
    });
  }

  return Array.from(byKey.values()).sort((a, b) =>
    a.date === b.date ? a.staffCode.localeCompare(b.staffCode) : a.date.localeCompare(b.date),
  );
}

export function listReservationBlocks(
  db: DatabaseSync,
  filter?: { month?: YearMonth; date?: IsoDate; staffCode?: string },
): readonly ReservationStaffBlock[] {
  const rows = db
    .prepare('SELECT * FROM reservation_staff_blocks ORDER BY block_date ASC, staff_code ASC')
    .all();
  return rows.map(mapReservationBlockRow).filter((block) => {
    if (filter?.month && !block.blockDate.startsWith(`${filter.month}-`)) return false;
    if (filter?.date && block.blockDate !== filter.date) return false;
    if (filter?.staffCode && block.staffCode !== filter.staffCode) return false;
    return true;
  });
}

export function checkStaffBookable(
  db: DatabaseSync,
  date: IsoDate,
  staffCode: string,
): { bookable: boolean; reason: string | null; block: ReservationStaffBlock | null } {
  const row = db
    .prepare('SELECT * FROM reservation_staff_blocks WHERE block_date = ? AND staff_code = ?')
    .get(date, staffCode);
  if (!row) {
    return { bookable: true, reason: null, block: null };
  }
  const block = mapReservationBlockRow(row);
  return {
    bookable: false,
    reason: `${block.staffName}（${block.staffCode}）は${block.blockDate}が休暇のため予約できません。`,
    block,
  };
}

export async function retryReservationBlockSync(
  db: DatabaseSync,
  blockId: string,
  now: IsoTimestamp,
): Promise<ReservationStaffBlock> {
  const row = db.prepare('SELECT * FROM reservation_staff_blocks WHERE id = ?').get(blockId);
  if (!row) {
    throw new DomainError('NOT_FOUND', 404, '予約不可ブロックが見つかりません。');
  }
  const block = mapReservationBlockRow(row);
  const { settings, reservationApiToken } = getSettingsInternal(db);
  const sync = await pushStaffBlockToReservationApp({
    settings,
    apiToken: reservationApiToken,
    action: 'block',
    staff: { staffCode: block.staffCode, name: block.staffName },
    date: block.blockDate,
    leaveType: block.leaveType,
  });
  updateReservationBlockSync(
    db,
    block.staffId,
    block.blockDate,
    sync.syncStatus,
    sync.syncError,
    now,
  );
  const updated = db.prepare('SELECT * FROM reservation_staff_blocks WHERE id = ?').get(blockId);
  return mapReservationBlockRow(updated);
}

export function syncLocalReservations(
  db: DatabaseSync,
  input: z.infer<typeof syncReservationsSchema>,
  now: IsoTimestamp,
): number {
  return withTransaction(db, () => {
    for (const apt of input.appointments) {
      if (apt.staffCode) {
        const check = checkStaffBookable(db, apt.appointmentDate, apt.staffCode);
        if (!check.bookable) {
          throw new DomainError(
            'CONFLICT',
            409,
            check.reason ?? '休暇中のスタッフへの予約は登録できません。',
          );
        }
      }
    }

    const upsert = db.prepare(
      `INSERT INTO reservation_appointments (
        id, appointment_date, start_time, end_time, patient_name, staff_code, staff_name, treatment, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sync', ?)
      ON CONFLICT(id) DO UPDATE SET
        appointment_date = excluded.appointment_date,
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        patient_name = excluded.patient_name,
        staff_code = excluded.staff_code,
        staff_name = excluded.staff_name,
        treatment = excluded.treatment,
        source = 'sync',
        updated_at = excluded.updated_at`,
    );
    for (const apt of input.appointments) {
      upsert.run(
        apt.id,
        apt.appointmentDate,
        apt.startTime,
        apt.endTime,
        apt.patientName,
        apt.staffCode,
        apt.staffName,
        apt.treatment,
        now,
      );
    }
    return input.appointments.length;
  });
}
