import { describe, expect, it } from 'vitest';
import { aggregateMonthlySummary, calculateDayMetrics } from '../shared/domain/calculation.ts';
import { buildDailyDetailCsv, buildMonthlySummaryCsv } from '../shared/domain/csv.ts';
import { applyPunch, getAvailableActions } from '../shared/domain/stateMachine.ts';
import { fromJstDateAndTime } from '../shared/domain/time.ts';
import type {
  AttendanceRecord,
  AttendanceRecordId,
  ClinicSettings,
  IsoDate,
  IsoTimestamp,
  Staff,
  StaffId,
  TimeHHMM,
  WorkStatus,
  YearMonth,
} from '../shared/domain/types.ts';

const baseSettings: ClinicSettings = {
  clinicName: 'さくら歯科クリニック',
  morningStart: '09:00' as TimeHHMM,
  morningEnd: '13:00' as TimeHHMM,
  afternoonStart: '14:30' as TimeHHMM,
  afternoonEnd: '18:30' as TimeHHMM,
  dailyOvertimeThresholdMinutes: 480,
  adminPinEnabled: false,
  updatedAt: '2026-12-01T00:00:00.000Z' as IsoTimestamp,
};

function makeStaff(id: string, name: string, code: string): Staff {
  return {
    id: id as StaffId,
    staffCode: code,
    name,
    role: 'hygienist',
    employmentType: 'full_time',
    scheduledStart: '08:45' as TimeHHMM,
    scheduledEnd: '18:30' as TimeHHMM,
    scheduledBreakMinutes: 90,
    hasPin: false,
    paidLeaveBalance: 10,
    isActive: true,
    sortOrder: 1,
    createdAt: '2026-04-01T00:00:00.000Z' as IsoTimestamp,
    updatedAt: '2026-04-01T00:00:00.000Z' as IsoTimestamp,
  };
}

function makeRecord(workDate: string, status: WorkStatus, note = ''): AttendanceRecord {
  return {
    id: `rec-${workDate}` as AttendanceRecordId,
    staffId: 'staff-1' as StaffId,
    workDate: workDate as IsoDate,
    status,
    note,
    updatedAt: '2026-12-24T00:00:00.000Z' as IsoTimestamp,
  };
}

describe('stateMachine', () => {
  it('supports clock_in, two breaks, and clock_out', () => {
    const day = '2026-12-24' as IsoDate;
    let status: WorkStatus = { kind: 'not_started' };
    expect(getAvailableActions(status)).toEqual(['clock_in']);

    const t1 = applyPunch(status, 'clock_in', fromJstDateAndTime(day, '08:45' as TimeHHMM));
    expect(t1.ok).toBe(true);
    if (!t1.ok) return;
    status = t1.status;
    expect(getAvailableActions(status)).toEqual(['break_start', 'clock_out']);

    const t2 = applyPunch(status, 'break_start', fromJstDateAndTime(day, '13:00' as TimeHHMM));
    expect(t2.ok).toBe(true);
    if (!t2.ok) return;
    status = t2.status;
    expect(getAvailableActions(status)).toEqual(['break_end']);

    const t3 = applyPunch(status, 'break_end', fromJstDateAndTime(day, '14:30' as TimeHHMM));
    expect(t3.ok).toBe(true);
    if (!t3.ok) return;
    status = t3.status;

    const t4 = applyPunch(status, 'break_start', fromJstDateAndTime(day, '16:00' as TimeHHMM));
    expect(t4.ok).toBe(true);
    if (!t4.ok) return;
    const t5 = applyPunch(t4.status, 'break_end', fromJstDateAndTime(day, '16:15' as TimeHHMM));
    expect(t5.ok).toBe(true);
    if (!t5.ok) return;

    const t6 = applyPunch(t5.status, 'clock_out', fromJstDateAndTime(day, '18:30' as TimeHHMM));
    expect(t6.ok).toBe(true);
    if (!t6.ok) return;
    expect(t6.status.kind).toBe('clocked_out');
    if (t6.status.kind === 'clocked_out') {
      expect(t6.status.completedBreaks).toHaveLength(2);
    }
    expect(getAvailableActions(t6.status)).toEqual([]);
  });

  it('rejects invalid transitions and backwards timestamps', () => {
    const day = '2026-12-24' as IsoDate;
    const notStarted: WorkStatus = { kind: 'not_started' };
    expect(
      applyPunch(notStarted, 'clock_out', fromJstDateAndTime(day, '18:00' as TimeHHMM)).ok,
    ).toBe(false);

    const onBreak: WorkStatus = {
      kind: 'on_break',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      completedBreaks: [],
      activeBreakStartAt: fromJstDateAndTime(day, '13:00' as TimeHHMM),
    };
    const clockOutWhileBreak = applyPunch(
      onBreak,
      'clock_out',
      fromJstDateAndTime(day, '18:00' as TimeHHMM),
    );
    expect(clockOutWhileBreak.ok).toBe(false);
    if (!clockOutWhileBreak.ok) {
      expect(clockOutWhileBreak.code).toBe('INVALID_TRANSITION');
    }

    const backwardsBreakEnd = applyPunch(
      onBreak,
      'break_end',
      fromJstDateAndTime(day, '12:50' as TimeHHMM),
    );
    expect(backwardsBreakEnd.ok).toBe(false);
    if (!backwardsBreakEnd.ok) {
      expect(backwardsBreakEnd.code).toBe('TIME_ORDER_INVALID');
    }

    const clockedOut: WorkStatus = {
      kind: 'clocked_out',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      clockOutAt: fromJstDateAndTime(day, '18:00' as TimeHHMM),
      completedBreaks: [],
    };
    expect(
      applyPunch(clockedOut, 'clock_in', fromJstDateAndTime(day, '19:00' as TimeHHMM)).ok,
    ).toBe(false);

    const leave: WorkStatus = { kind: 'leave', leaveType: 'paid_leave', note: '私用' };
    expect(applyPunch(leave, 'clock_in', fromJstDateAndTime(day, '09:00' as TimeHHMM)).ok).toBe(
      false,
    );
  });
});

describe('calculation', () => {
  it('computes work, break, and overtime across multiple breaks', () => {
    const day = '2026-12-23' as IsoDate;
    const record = makeRecord(day, {
      kind: 'clocked_out',
      clockInAt: fromJstDateAndTime(day, '08:30' as TimeHHMM),
      clockOutAt: fromJstDateAndTime(day, '19:30' as TimeHHMM),
      completedBreaks: [
        {
          startAt: fromJstDateAndTime(day, '13:00' as TimeHHMM),
          endAt: fromJstDateAndTime(day, '14:30' as TimeHHMM),
        },
        {
          startAt: fromJstDateAndTime(day, '17:00' as TimeHHMM),
          endAt: fromJstDateAndTime(day, '17:30' as TimeHHMM),
        },
      ],
    });
    const metrics = calculateDayMetrics(
      record,
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(metrics.totalSpanMinutes).toBe(660);
    expect(metrics.breakMinutes).toBe(120);
    expect(metrics.breakCount).toBe(2);
    expect(metrics.workMinutes).toBe(540);
    expect(metrics.regularMinutes).toBe(480);
    expect(metrics.overtimeMinutes).toBe(60);
    expect(metrics.anomalies).toEqual(['overtime']);
  });

  it('flags Labor Standards Act insufficient break for >6h and >8h shifts', () => {
    const day = '2026-12-23' as IsoDate;
    const over6h = makeRecord(day, {
      kind: 'clocked_out',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      clockOutAt: fromJstDateAndTime(day, '15:40' as TimeHHMM),
      completedBreaks: [
        {
          startAt: fromJstDateAndTime(day, '12:00' as TimeHHMM),
          endAt: fromJstDateAndTime(day, '12:30' as TimeHHMM),
        },
      ],
    });
    const m6 = calculateDayMetrics(
      over6h,
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(m6.workMinutes).toBe(370);
    expect(m6.breakMinutes).toBe(30);
    expect(m6.anomalies).toContain('insufficient_break');

    const over8h = makeRecord(day, {
      kind: 'clocked_out',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      clockOutAt: fromJstDateAndTime(day, '18:00' as TimeHHMM),
      completedBreaks: [
        {
          startAt: fromJstDateAndTime(day, '13:00' as TimeHHMM),
          endAt: fromJstDateAndTime(day, '13:45' as TimeHHMM),
        },
      ],
    });
    const m8 = calculateDayMetrics(
      over8h,
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(m8.workMinutes).toBe(495);
    expect(m8.breakMinutes).toBe(45);
    expect(m8.anomalies).toContain('insufficient_break');
  });

  it('detects missing clock out and unclosed break on past days without inflating hours', () => {
    const yesterday = '2026-12-23' as IsoDate;
    const today = '2026-12-24' as IsoDate;
    const now = fromJstDateAndTime(today, '10:00' as TimeHHMM);

    const workingYesterday = makeRecord(yesterday, {
      kind: 'working',
      clockInAt: fromJstDateAndTime(yesterday, '09:00' as TimeHHMM),
      completedBreaks: [],
    });
    const m1 = calculateDayMetrics(workingYesterday, baseSettings, today, now);
    expect(m1.anomalies).toEqual(['missing_clock_out']);
    expect(m1.workMinutes).toBe(0);

    const breakYesterday = makeRecord(yesterday, {
      kind: 'on_break',
      clockInAt: fromJstDateAndTime(yesterday, '09:00' as TimeHHMM),
      completedBreaks: [],
      activeBreakStartAt: fromJstDateAndTime(yesterday, '13:00' as TimeHHMM),
    });
    const m2 = calculateDayMetrics(breakYesterday, baseSettings, today, now);
    expect(m2.anomalies).toEqual(['unclosed_break']);
    expect(m2.workMinutes).toBe(0);
  });

  it('aggregates monthly summaries including half paid leave', () => {
    const staff = makeStaff('staff-1', '高橋 美咲', 'D002');
    const records: AttendanceRecord[] = [
      makeRecord('2026-12-21', {
        kind: 'clocked_out',
        clockInAt: fromJstDateAndTime('2026-12-21' as IsoDate, '09:00' as TimeHHMM),
        clockOutAt: fromJstDateAndTime('2026-12-21' as IsoDate, '18:30' as TimeHHMM),
        completedBreaks: [
          {
            startAt: fromJstDateAndTime('2026-12-21' as IsoDate, '13:00' as TimeHHMM),
            endAt: fromJstDateAndTime('2026-12-21' as IsoDate, '14:30' as TimeHHMM),
          },
        ],
      }),
      makeRecord('2026-12-22', { kind: 'leave', leaveType: 'paid_leave', note: '' }),
      makeRecord('2026-12-23', { kind: 'leave', leaveType: 'half_paid_leave', note: '午前休' }),
    ];
    const [summary] = aggregateMonthlySummary(
      [staff],
      records,
      '2026-12' as YearMonth,
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(summary?.workDays).toBe(1);
    expect(summary?.totalWorkMinutes).toBe(480);
    expect(summary?.paidLeaveDays).toBe(1.5);
    expect(summary?.anomalyCount).toBe(0);
  });
});

describe('csv', () => {
  it('prepends UTF-8 BOM and escapes commas, quotes, and newlines', () => {
    const staff = makeStaff('staff-1', '高橋, "美咲"', 'D002');
    const record = makeRecord(
      '2026-12-23',
      { kind: 'leave', leaveType: 'paid_leave', note: '通院\n午後連絡あり' },
    );
    const summaries = aggregateMonthlySummary(
      [staff],
      [record],
      '2026-12' as YearMonth,
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    const summaryCsv = buildMonthlySummaryCsv(summaries, '2026-12' as YearMonth);
    expect(summaryCsv.charCodeAt(0)).toBe(0xfeff);
    expect(summaryCsv).toContain('"高橋, ""美咲"""');

    const dailyCsv = buildDailyDetailCsv(
      [record],
      new Map([[staff.id, staff]]),
      baseSettings,
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(dailyCsv.charCodeAt(0)).toBe(0xfeff);
    expect(dailyCsv).toContain('"通院\n午後連絡あり"');
  });
});
