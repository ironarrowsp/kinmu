import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addCalendarDays,
  fromJstDateAndTime,
  getJstWeekdayIndex,
  toJstDate,
} from '../shared/domain/time.ts';
import { generateQrSecret } from './qrToken.ts';
import type {
  IsoDate,
  IsoTimestamp,
  LeaveRequestStatus,
  TimeHHMM,
  WorkStatus,
} from '../shared/domain/types.ts';

export const DEFAULT_DIRECTOR_CODE = '1234';

function getInitialDirectorCode(): string {
  const fromEnv = process.env.KINMU_DIRECTOR_CODE?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : DEFAULT_DIRECTOR_CODE;
}

export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin: string, stored: string): boolean {
  const parts = stored.split(':');
  const salt = parts[0];
  const expectedHex = parts[1];
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(pin, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch (rollbackError) {
      if (
        !(rollbackError instanceof Error) ||
        !rollbackError.message.includes('no transaction is active')
      ) {
        throw rollbackError;
      }
    }
    throw error;
  }
}

export function createDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      clinic_name TEXT NOT NULL,
      morning_start TEXT NOT NULL,
      morning_end TEXT NOT NULL,
      afternoon_start TEXT NOT NULL,
      afternoon_end TEXT NOT NULL,
      daily_overtime_threshold_minutes INTEGER NOT NULL,
      admin_pin_hash TEXT,
      director_code_hash TEXT NOT NULL DEFAULT '',
      director_code_is_default INTEGER NOT NULL DEFAULT 1 CHECK (director_code_is_default IN (0, 1)),
      paid_leave_notice_days INTEGER NOT NULL DEFAULT 30,
      min_staff_per_day INTEGER NOT NULL DEFAULT 4,
      min_staff_by_role_json TEXT NOT NULL DEFAULT '{"dentist":1,"hygienist":1,"assistant":1,"receptionist":1}',
      reservation_mode TEXT NOT NULL DEFAULT 'mock' CHECK (reservation_mode IN ('mock', 'http', 'disabled')),
      reservation_api_url TEXT NOT NULL DEFAULT '',
      reservation_block_api_url TEXT NOT NULL DEFAULT '',
      reservation_api_token TEXT,
      qr_punch_enabled INTEGER NOT NULL DEFAULT 1 CHECK (qr_punch_enabled IN (0, 1)),
      qr_token_ttl_seconds INTEGER NOT NULL DEFAULT 600,
      qr_base_url TEXT NOT NULL DEFAULT '',
      qr_secret TEXT NOT NULL DEFAULT '',
      break_punch_enabled INTEGER NOT NULL DEFAULT 1 CHECK (break_punch_enabled IN (0, 1)),
      approval_channel_mode TEXT NOT NULL DEFAULT 'mock' CHECK (approval_channel_mode IN ('none', 'mock', 'slack', 'line')),
      slack_webhook_url TEXT NOT NULL DEFAULT '',
      slack_signing_secret TEXT,
      line_target_id TEXT NOT NULL DEFAULT '',
      line_channel_access_token TEXT,
      line_channel_secret TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff (
      id TEXT PRIMARY KEY,
      staff_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('dentist', 'hygienist', 'assistant', 'receptionist')),
      employment_type TEXT NOT NULL CHECK (employment_type IN ('full_time', 'part_time')),
      scheduled_start TEXT NOT NULL,
      scheduled_end TEXT NOT NULL,
      scheduled_break_minutes INTEGER NOT NULL,
      pin_hash TEXT,
      paid_leave_balance REAL NOT NULL DEFAULT 10,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id),
      work_date TEXT NOT NULL,
      status_json TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(staff_id, work_date)
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_work_date
      ON attendance_records(work_date);

    CREATE INDEX IF NOT EXISTS idx_attendance_staff_date
      ON attendance_records(staff_id, work_date);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL REFERENCES attendance_records(id),
      actor TEXT NOT NULL,
      reason TEXT NOT NULL,
      before_status_json TEXT,
      after_status_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_record_id
      ON audit_logs(record_id, created_at);

    CREATE TABLE IF NOT EXISTS leave_requests (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id),
      target_date TEXT NOT NULL,
      leave_type TEXT NOT NULL CHECK (leave_type IN ('paid_leave', 'half_paid_leave', 'absence', 'clinic_holiday')),
      reason TEXT NOT NULL,
      status_json TEXT NOT NULL,
      status_kind TEXT NOT NULL CHECK (status_kind IN ('pending', 'approved', 'rejected', 'cancelled')),
      days_in_advance_at_submit INTEGER NOT NULL,
      warning_snapshot_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_leave_requests_date
      ON leave_requests(target_date, status_kind);

    CREATE INDEX IF NOT EXISTS idx_leave_requests_staff
      ON leave_requests(staff_id, created_at);

    CREATE TABLE IF NOT EXISTS paid_leave_ledger (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id),
      entry_kind TEXT NOT NULL CHECK (entry_kind IN ('grant', 'use', 'refund', 'adjust')),
      delta_days REAL NOT NULL,
      balance_after REAL NOT NULL,
      target_date TEXT,
      note TEXT NOT NULL,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_paid_leave_ledger_staff
      ON paid_leave_ledger(staff_id, created_at);

    CREATE TABLE IF NOT EXISTS reservation_appointments (
      id TEXT PRIMARY KEY,
      appointment_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      patient_name TEXT NOT NULL,
      staff_code TEXT NOT NULL DEFAULT '',
      staff_name TEXT NOT NULL DEFAULT '',
      treatment TEXT NOT NULL DEFAULT '診療',
      source TEXT NOT NULL DEFAULT 'mock',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reservation_date
      ON reservation_appointments(appointment_date);

    CREATE TABLE IF NOT EXISTS approval_notifications (
      id TEXT PRIMARY KEY,
      leave_request_id TEXT NOT NULL REFERENCES leave_requests(id),
      channel TEXT NOT NULL CHECK (channel IN ('mock', 'slack', 'line')),
      delivery_status TEXT NOT NULL CHECK (delivery_status IN ('sent', 'failed')),
      summary_text TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_approval_notifications_request
      ON approval_notifications(leave_request_id, created_at);

    CREATE TABLE IF NOT EXISTS reservation_staff_blocks (
      id TEXT PRIMARY KEY,
      staff_id TEXT NOT NULL REFERENCES staff(id),
      staff_code TEXT NOT NULL,
      staff_name TEXT NOT NULL,
      block_date TEXT NOT NULL,
      leave_type TEXT NOT NULL CHECK (leave_type IN ('paid_leave', 'half_paid_leave', 'absence', 'clinic_holiday')),
      all_day INTEGER NOT NULL DEFAULT 1 CHECK (all_day IN (0, 1)),
      source_request_id TEXT,
      sync_status TEXT NOT NULL DEFAULT 'local_only' CHECK (sync_status IN ('synced', 'failed', 'local_only')),
      sync_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(staff_id, block_date)
    );

    CREATE INDEX IF NOT EXISTS idx_reservation_blocks_date
      ON reservation_staff_blocks(block_date);
  `);

  migrateClinicSettingsColumns(db);

  return db;
}

function migrateClinicSettingsColumns(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(clinic_settings)').all();
  const names = new Set(
    columns
      .map((col) => (typeof col.name === 'string' ? col.name : ''))
      .filter((name) => name.length > 0),
  );

  const additions: readonly { name: string; sql: string }[] = [
    {
      name: 'paid_leave_notice_days',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN paid_leave_notice_days INTEGER NOT NULL DEFAULT 30',
    },
    {
      name: 'min_staff_per_day',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN min_staff_per_day INTEGER NOT NULL DEFAULT 4',
    },
    {
      name: 'min_staff_by_role_json',
      sql: `ALTER TABLE clinic_settings ADD COLUMN min_staff_by_role_json TEXT NOT NULL DEFAULT '{"dentist":1,"hygienist":1,"assistant":1,"receptionist":1}'`,
    },
    {
      name: 'reservation_mode',
      sql: `ALTER TABLE clinic_settings ADD COLUMN reservation_mode TEXT NOT NULL DEFAULT 'mock'`,
    },
    {
      name: 'reservation_api_url',
      sql: `ALTER TABLE clinic_settings ADD COLUMN reservation_api_url TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'reservation_block_api_url',
      sql: `ALTER TABLE clinic_settings ADD COLUMN reservation_block_api_url TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'reservation_api_token',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN reservation_api_token TEXT',
    },
    {
      name: 'qr_punch_enabled',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN qr_punch_enabled INTEGER NOT NULL DEFAULT 1',
    },
    {
      name: 'qr_token_ttl_seconds',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN qr_token_ttl_seconds INTEGER NOT NULL DEFAULT 600',
    },
    {
      name: 'qr_base_url',
      sql: `ALTER TABLE clinic_settings ADD COLUMN qr_base_url TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'qr_secret',
      sql: `ALTER TABLE clinic_settings ADD COLUMN qr_secret TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'break_punch_enabled',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN break_punch_enabled INTEGER NOT NULL DEFAULT 1',
    },
    {
      name: 'approval_channel_mode',
      sql: `ALTER TABLE clinic_settings ADD COLUMN approval_channel_mode TEXT NOT NULL DEFAULT 'mock'`,
    },
    {
      name: 'slack_webhook_url',
      sql: `ALTER TABLE clinic_settings ADD COLUMN slack_webhook_url TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'slack_signing_secret',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN slack_signing_secret TEXT',
    },
    {
      name: 'line_target_id',
      sql: `ALTER TABLE clinic_settings ADD COLUMN line_target_id TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'line_channel_access_token',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN line_channel_access_token TEXT',
    },
    {
      name: 'line_channel_secret',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN line_channel_secret TEXT',
    },
    {
      name: 'director_code_hash',
      sql: `ALTER TABLE clinic_settings ADD COLUMN director_code_hash TEXT NOT NULL DEFAULT ''`,
    },
    {
      name: 'director_code_is_default',
      sql: 'ALTER TABLE clinic_settings ADD COLUMN director_code_is_default INTEGER NOT NULL DEFAULT 1 CHECK (director_code_is_default IN (0, 1))',
    },
  ];

  for (const addition of additions) {
    if (!names.has(addition.name)) {
      db.exec(addition.sql);
    }
  }

  db.prepare(`UPDATE clinic_settings SET qr_secret = ? WHERE qr_secret = ''`).run(
    generateQrSecret(),
  );
  db.prepare(
    `UPDATE clinic_settings SET director_code_hash = ?, director_code_is_default = 1 WHERE director_code_hash = ''`,
  ).run(hashPin(getInitialDirectorCode()));
}

function getRecentWeekdays(today: IsoDate, count: number): readonly IsoDate[] {
  const result: IsoDate[] = [];
  let cursor = addCalendarDays(today, -1);
  while (result.length < count) {
    const dayOfWeek = getJstWeekdayIndex(cursor);
    if (dayOfWeek !== 0) {
      result.push(cursor);
    }
    cursor = addCalendarDays(cursor, -1);
  }
  return result.reverse();
}

export function seedDemoDataIfEmpty(db: DatabaseSync, now: IsoTimestamp): void {
  const settingsCountRow = db.prepare('SELECT COUNT(*) AS count FROM clinic_settings').get();
  const settingsCount =
    settingsCountRow && typeof settingsCountRow.count === 'number' ? settingsCountRow.count : 0;
  if (settingsCount === 0) {
    db.prepare(
      `INSERT INTO clinic_settings (
        id, clinic_name, morning_start, morning_end, afternoon_start, afternoon_end,
        daily_overtime_threshold_minutes, admin_pin_hash, director_code_hash, director_code_is_default,
        qr_secret, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
    ).run(
      'さくら歯科クリニック',
      '09:00',
      '13:00',
      '14:30',
      '18:30',
      480,
      hashPin(getInitialDirectorCode()),
      generateQrSecret(),
      now,
    );
  }

  const staffCountRow = db.prepare('SELECT COUNT(*) AS count FROM staff').get();
  const staffCount =
    staffCountRow && typeof staffCountRow.count === 'number' ? staffCountRow.count : 0;
  if (staffCount > 0) return;

  const demoStaff = [
    {
      id: 'staff-sato',
      code: 'D001',
      name: '佐藤 健一',
      role: 'dentist',
      employmentType: 'full_time',
      start: '08:30',
      end: '18:45',
      breakMinutes: 90,
      balance: 15,
      sortOrder: 1,
    },
    {
      id: 'staff-takahashi',
      code: 'H001',
      name: '高橋 美咲',
      role: 'hygienist',
      employmentType: 'full_time',
      start: '08:45',
      end: '18:30',
      breakMinutes: 90,
      balance: 12,
      sortOrder: 2,
    },
    {
      id: 'staff-suzuki',
      code: 'H002',
      name: '鈴木 愛',
      role: 'hygienist',
      employmentType: 'part_time',
      start: '09:00',
      end: '13:30',
      breakMinutes: 0,
      balance: 5,
      sortOrder: 3,
    },
    {
      id: 'staff-tanaka',
      code: 'A001',
      name: '田中 優子',
      role: 'assistant',
      employmentType: 'full_time',
      start: '08:45',
      end: '18:30',
      breakMinutes: 90,
      balance: 9,
      sortOrder: 4,
    },
    {
      id: 'staff-ito',
      code: 'A002',
      name: '伊藤 翔太',
      role: 'assistant',
      employmentType: 'part_time',
      start: '14:00',
      end: '19:00',
      breakMinutes: 0,
      balance: 4,
      sortOrder: 5,
    },
    {
      id: 'staff-watanabe',
      code: 'R001',
      name: '渡辺 真由美',
      role: 'receptionist',
      employmentType: 'full_time',
      start: '08:30',
      end: '18:30',
      breakMinutes: 90,
      balance: 11,
      sortOrder: 6,
    },
  ] as const;

  const insertStaff = db.prepare(
    `INSERT INTO staff (
      id, staff_code, name, role, employment_type,
      scheduled_start, scheduled_end, scheduled_break_minutes,
      pin_hash, paid_leave_balance, is_active, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?)`,
  );

  const insertRecord = db.prepare(
    `INSERT INTO attendance_records (id, staff_id, work_date, status_json, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  const today = toJstDate(now);
  const pastDays = getRecentWeekdays(today, 5);
  const currentMonth = today.slice(0, 7);

  withTransaction(db, () => {
    for (const member of demoStaff) {
      insertStaff.run(
        member.id,
        member.code,
        member.name,
        member.role,
        member.employmentType,
        member.start,
        member.end,
        member.breakMinutes,
        member.balance,
        member.sortOrder,
        now,
        now,
      );
    }

    for (let dayIndex = 0; dayIndex < pastDays.length; dayIndex += 1) {
      const workDate = pastDays[dayIndex];
      if (!workDate || !workDate.startsWith(currentMonth)) continue;
      const isMostRecentPastDay = dayIndex === pastDays.length - 1;

      for (const member of demoStaff) {
        const recordId = `rec-${member.id}-${workDate}`;
        let status: WorkStatus;
        let note = '';

        if (member.id === 'staff-tanaka' && isMostRecentPastDay) {
          status = {
            kind: 'working',
            clockInAt: fromJstDateAndTime(workDate, '08:42' as TimeHHMM),
            completedBreaks: [
              {
                startAt: fromJstDateAndTime(workDate, '13:02' as TimeHHMM),
                endAt: fromJstDateAndTime(workDate, '14:28' as TimeHHMM),
              },
            ],
          };
          note = '退勤打刻漏れの可能性あり';
        } else if (member.id === 'staff-takahashi' && dayIndex === 1) {
          status = {
            kind: 'leave',
            leaveType: 'paid_leave',
            note: '私用のため有給',
          };
          note = '私用のため有給';
        } else if (member.employmentType === 'part_time' && member.id === 'staff-suzuki') {
          status = {
            kind: 'clocked_out',
            clockInAt: fromJstDateAndTime(workDate, '08:55' as TimeHHMM),
            clockOutAt: fromJstDateAndTime(workDate, '13:35' as TimeHHMM),
            completedBreaks: [],
          };
        } else if (member.employmentType === 'part_time' && member.id === 'staff-ito') {
          status = {
            kind: 'clocked_out',
            clockInAt: fromJstDateAndTime(workDate, '13:55' as TimeHHMM),
            clockOutAt: fromJstDateAndTime(workDate, '19:05' as TimeHHMM),
            completedBreaks: [],
          };
        } else {
          const clockOutTime =
            member.id === 'staff-sato' && dayIndex === 2
              ? ('19:45' as TimeHHMM)
              : ('18:35' as TimeHHMM);
          status = {
            kind: 'clocked_out',
            clockInAt: fromJstDateAndTime(workDate, member.start as TimeHHMM),
            clockOutAt: fromJstDateAndTime(workDate, clockOutTime),
            completedBreaks: [
              {
                startAt: fromJstDateAndTime(workDate, '13:00' as TimeHHMM),
                endAt: fromJstDateAndTime(workDate, '14:30' as TimeHHMM),
              },
            ],
          };
          if (member.id === 'staff-sato' && dayIndex === 2) {
            note = '急患対応のため残業';
          }
        }

        insertRecord.run(recordId, member.id, workDate, JSON.stringify(status), note, now);
      }
    }

    const todayClockIn = (hhmm: string): IsoTimestamp => {
      const candidate = fromJstDateAndTime(today, hhmm as TimeHHMM);
      if (Date.parse(candidate) > Date.parse(now)) {
        return new Date(Date.parse(now) - 25 * 60_000).toISOString() as IsoTimestamp;
      }
      return candidate;
    };

    const todayBreakStart = new Date(Date.parse(now) - 10 * 60_000).toISOString() as IsoTimestamp;

    insertRecord.run(
      `rec-staff-sato-${today}`,
      'staff-sato',
      today,
      JSON.stringify({
        kind: 'working',
        clockInAt: todayClockIn('08:25'),
        completedBreaks: [],
      } satisfies WorkStatus),
      '',
      now,
    );

    insertRecord.run(
      `rec-staff-watanabe-${today}`,
      'staff-watanabe',
      today,
      JSON.stringify({
        kind: 'on_break',
        clockInAt: new Date(Date.parse(now) - 90 * 60_000).toISOString() as IsoTimestamp,
        completedBreaks: [],
        activeBreakStartAt: todayBreakStart,
      } satisfies WorkStatus),
      '',
      now,
    );
  });
}

export function seedLeaveAndReservationsIfEmpty(db: DatabaseSync, now: IsoTimestamp): void {
  const today = toJstDate(now);
  const demoDate = addCalendarDays(today, 32);
  const secondDemoDate = addCalendarDays(today, 33);

  const ledgerCountRow = db.prepare('SELECT COUNT(*) AS count FROM paid_leave_ledger').get();
  const ledgerCount =
    ledgerCountRow && typeof ledgerCountRow.count === 'number' ? ledgerCountRow.count : 0;

  if (ledgerCount === 0) {
    const staffRows = db.prepare('SELECT id, paid_leave_balance FROM staff').all();
    const insertLedger = db.prepare(
      `INSERT INTO paid_leave_ledger (
        id, staff_id, entry_kind, delta_days, balance_after, target_date, note, actor, created_at
      ) VALUES (?, ?, 'grant', ?, ?, NULL, ?, 'システム', ?)`,
    );
    withTransaction(db, () => {
      for (const row of staffRows) {
        if (typeof row.id === 'string' && typeof row.paid_leave_balance === 'number') {
          insertLedger.run(
            `led-init-${row.id}`,
            row.id,
            row.paid_leave_balance,
            row.paid_leave_balance,
            '初期有給残日数',
            now,
          );
        }
      }
    });
  }

  const reservationCountRow = db
    .prepare('SELECT COUNT(*) AS count FROM reservation_appointments')
    .get();
  const reservationCount =
    reservationCountRow && typeof reservationCountRow.count === 'number'
      ? reservationCountRow.count
      : 0;

  if (reservationCount === 0) {
    const insertRes = db.prepare(
      `INSERT INTO reservation_appointments (
        id, appointment_date, start_time, end_time, patient_name, staff_code, staff_name, treatment, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mock', ?)`,
    );
    const demoAppointments = [
      {
        id: 'demo-apt-1',
        date: demoDate,
        start: '10:00',
        end: '10:45',
        patient: '山田 太郎',
        staffCode: 'H001',
        staffName: '高橋 美咲',
        treatment: '定期検診・クリーニング',
      },
      {
        id: 'demo-apt-2',
        date: demoDate,
        start: '15:00',
        end: '15:45',
        patient: '小林 花子',
        staffCode: 'H001',
        staffName: '高橋 美咲',
        treatment: '歯周病メンテナンス',
      },
      {
        id: 'demo-apt-3',
        date: demoDate,
        start: '11:00',
        end: '11:30',
        patient: '中村 健',
        staffCode: 'D001',
        staffName: '佐藤 健一',
        treatment: 'クラウンセット',
      },
      {
        id: 'demo-apt-4',
        date: demoDate,
        start: '16:00',
        end: '16:30',
        patient: '加藤 結衣',
        staffCode: 'A001',
        staffName: '田中 優子',
        treatment: 'インプラント準備',
      },
      {
        id: 'demo-apt-5',
        date: secondDemoDate,
        start: '09:30',
        end: '10:00',
        patient: '松本 誠',
        staffCode: 'R001',
        staffName: '渡辺 真由美',
        treatment: '初診カウンセリング',
      },
    ] as const;

    withTransaction(db, () => {
      for (const apt of demoAppointments) {
        insertRes.run(
          apt.id,
          apt.date,
          apt.start,
          apt.end,
          apt.patient,
          apt.staffCode,
          apt.staffName,
          apt.treatment,
          now,
        );
      }
    });
  }

  const leaveCountRow = db.prepare('SELECT COUNT(*) AS count FROM leave_requests').get();
  const leaveCount =
    leaveCountRow && typeof leaveCountRow.count === 'number' ? leaveCountRow.count : 0;

  if (leaveCount === 0) {
    const suzukiExists = db.prepare('SELECT id FROM staff WHERE id = ?').get('staff-suzuki');
    const itoExists = db.prepare('SELECT id FROM staff WHERE id = ?').get('staff-ito');
    if (suzukiExists && itoExists) {
      const insertLeave = db.prepare(
        `INSERT INTO leave_requests (
          id, staff_id, target_date, leave_type, reason, status_json, status_kind,
          days_in_advance_at_submit, warning_snapshot_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
      );
      const approvedStatus: LeaveRequestStatus = {
        kind: 'approved',
        decidedBy: '院長',
        decidedAt: now,
        decisionNote: '了承しました',
      };
      const pendingStatus: LeaveRequestStatus = { kind: 'pending' };

      withTransaction(db, () => {
        insertLeave.run(
          'lreq-demo-suzuki',
          'staff-suzuki',
          demoDate,
          'paid_leave',
          '',
          JSON.stringify(approvedStatus),
          'approved',
          32,
          now,
          now,
        );
        insertLeave.run(
          'lreq-demo-ito',
          'staff-ito',
          demoDate,
          'paid_leave',
          '',
          JSON.stringify(pendingStatus),
          'pending',
          32,
          now,
          now,
        );
      });
    }
  }

  const blockCountRow = db
    .prepare('SELECT COUNT(*) AS count FROM reservation_staff_blocks')
    .get();
  const blockCount =
    blockCountRow && typeof blockCountRow.count === 'number' ? blockCountRow.count : 0;

  if (blockCount === 0) {
    const suzukiApproved = db
      .prepare(
        `SELECT r.target_date, r.leave_type, s.id AS staff_id, s.staff_code, s.name AS staff_name
         FROM leave_requests r
         JOIN staff s ON s.id = r.staff_id
         WHERE r.status_kind = 'approved'`,
      )
      .all();
    const insertBlock = db.prepare(
      `INSERT OR IGNORE INTO reservation_staff_blocks (
        id, staff_id, staff_code, staff_name, block_date, leave_type, all_day,
        source_request_id, sync_status, sync_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, 'synced', NULL, ?, ?)`,
    );
    withTransaction(db, () => {
      for (const row of suzukiApproved) {
        if (
          typeof row.staff_id === 'string' &&
          typeof row.staff_code === 'string' &&
          typeof row.staff_name === 'string' &&
          typeof row.target_date === 'string' &&
          typeof row.leave_type === 'string'
        ) {
          insertBlock.run(
            `blk-${row.staff_id}-${row.target_date}`,
            row.staff_id,
            row.staff_code,
            row.staff_name,
            row.target_date,
            row.leave_type,
            now,
            now,
          );
        }
      }
    });
  }
}
