import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fromJstDateAndTime, getJstWeekdayIndex, toJstDate } from '../shared/domain/time.ts';
import type { IsoDate, IsoTimestamp, TimeHHMM, WorkStatus } from '../shared/domain/types.ts';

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
  `);

  return db;
}

function shiftIsoDate(date: IsoDate, deltaDays: number): IsoDate {
  const ms = Date.parse(`${date}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10) as IsoDate;
}

function getRecentWeekdays(today: IsoDate, count: number): readonly IsoDate[] {
  const result: IsoDate[] = [];
  let cursor = shiftIsoDate(today, -1);
  while (result.length < count) {
    const dayOfWeek = getJstWeekdayIndex(cursor);
    if (dayOfWeek !== 0) {
      result.push(cursor);
    }
    cursor = shiftIsoDate(cursor, -1);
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
        daily_overtime_threshold_minutes, admin_pin_hash, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run('さくら歯科クリニック', '09:00', '13:00', '14:30', '18:30', 480, now);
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
