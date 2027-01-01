import { describe, expect, it } from 'vitest';
import {
  computeLineSignature,
  computeSlackSignature,
  verifyLineSignature,
  verifySlackSignature,
} from '../server/notificationAdapter.ts';
import { generateQrSecret, issueQrToken, verifyQrToken } from '../server/qrToken.ts';
import { aggregateMonthlySummary, calculateDayMetrics } from '../shared/domain/calculation.ts';
import { buildDailyDetailCsv, buildMonthlySummaryCsv } from '../shared/domain/csv.ts';
import { evaluateLeaveRequest } from '../shared/domain/leaveWarnings.ts';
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
  directorCodeIsDefault: false,
  paidLeaveNoticeDays: 30,
  minStaffPerDay: 4,
  minStaffByRole: { dentist: 1, hygienist: 1, assistant: 1, receptionist: 1 },
  reservationMode: 'mock',
  reservationApiUrl: '',
  reservationBlockApiUrl: '',
  reservationApiHasToken: false,
  qrPunchEnabled: true,
  qrTokenTtlSeconds: 60,
  qrBaseUrl: '',
  breakPunchEnabled: true,
  approvalChannelMode: 'mock',
  slackWebhookUrl: '',
  slackHasSigningSecret: false,
  lineTargetId: '',
  lineHasChannelAccessToken: false,
  lineHasChannelSecret: false,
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

  it('hides break_start when breakPunchEnabled is false while allowing break_end to finish active breaks', () => {
    const day = '2026-12-24' as IsoDate;
    const working: WorkStatus = {
      kind: 'working',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      completedBreaks: [],
    };
    expect(getAvailableActions(working, { breakPunchEnabled: false })).toEqual(['clock_out']);

    const onBreak: WorkStatus = {
      kind: 'on_break',
      clockInAt: fromJstDateAndTime(day, '09:00' as TimeHHMM),
      completedBreaks: [],
      activeBreakStartAt: fromJstDateAndTime(day, '13:00' as TimeHHMM),
    };
    expect(getAvailableActions(onBreak, { breakPunchEnabled: false })).toEqual(['break_end']);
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

    const noBreakModeMetrics = calculateDayMetrics(
      over8h,
      { ...baseSettings, breakPunchEnabled: false },
      '2026-12-24' as IsoDate,
      fromJstDateAndTime('2026-12-24' as IsoDate, '09:00' as TimeHHMM),
    );
    expect(noBreakModeMetrics.anomalies).not.toContain('insufficient_break');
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

describe('leaveWarnings', () => {
  const hygienist: Staff = { ...makeStaff('s-h1', '高橋 美咲', 'H001'), role: 'hygienist' };
  const activeStaff: Staff[] = [
    { ...makeStaff('s-d1', '佐藤 健一', 'D001'), role: 'dentist' },
    hygienist,
    { ...makeStaff('s-h2', '鈴木 愛', 'H002'), role: 'hygienist' },
    { ...makeStaff('s-a1', '田中 優子', 'A001'), role: 'assistant' },
    { ...makeStaff('s-r1', '渡辺 真由美', 'R001'), role: 'receptionist' },
  ];

  it('blocks paid leave requested less than 30 days ahead and allows 30+ days', () => {
    const today = '2026-12-24' as IsoDate;
    const h1 = hygienist;

    const day29 = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-01-22' as IsoDate,
      leaveType: 'paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 10,
      reservationResult: { ok: true, source: 'mock', appointments: [] },
    });
    expect(day29.daysInAdvance).toBe(29);
    expect(day29.eligible).toBe(false);
    expect(day29.warnings.map((w) => w.kind)).toContain('insufficient_notice');

    const day30 = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-01-23' as IsoDate,
      leaveType: 'paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 10,
      reservationResult: { ok: true, source: 'mock', appointments: [] },
    });
    expect(day30.daysInAdvance).toBe(30);
    expect(day30.eligible).toBe(true);
    expect(day30.warnings.map((w) => w.kind)).not.toContain('insufficient_notice');

    const absenceSoon = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2026-12-25' as IsoDate,
      leaveType: 'absence',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 0,
      reservationResult: { ok: true, source: 'mock', appointments: [] },
    });
    expect(absenceSoon.eligible).toBe(true);
  });

  it('blocks when paid leave balance is insufficient for full or half leave', () => {
    const today = '2026-12-24' as IsoDate;
    const h1 = hygienist;

    const fullDenied = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-02-01' as IsoDate,
      leaveType: 'paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 0.5,
      reservationResult: { ok: true, source: 'mock', appointments: [] },
    });
    expect(fullDenied.eligible).toBe(false);
    expect(fullDenied.warnings.map((w) => w.kind)).toContain('insufficient_balance');

    const halfAllowed = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-02-01' as IsoDate,
      leaveType: 'half_paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 0.5,
      reservationResult: { ok: true, source: 'mock', appointments: [] },
    });
    expect(halfAllowed.eligible).toBe(true);
  });

  it('warns on patient appointments, sync failure, total shortage, and role shortage', () => {
    const today = '2026-12-24' as IsoDate;
    const h1 = hygienist;

    const combined = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-01-25' as IsoDate,
      leaveType: 'paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(['s-h2' as StaffId, 's-a1' as StaffId]),
      availablePaidLeaveBalance: 10,
      reservationResult: {
        ok: true,
        source: 'mock',
        appointments: [
          {
            id: 'apt-1',
            appointmentDate: '2027-01-25' as IsoDate,
            startTime: '10:00' as TimeHHMM,
            endTime: '10:45' as TimeHHMM,
            patientName: '山田 太郎',
            staffCode: 'H001',
            staffName: '高橋 美咲',
            treatment: '定期検診',
          },
        ],
      },
    });
    expect(combined.eligible).toBe(true);
    expect(combined.remainingStaffCount).toBe(2);
    expect(combined.remainingRoleCount).toBe(0);
    expect(combined.warnings.map((w) => w.kind)).toEqual([
      'patient_appointments',
      'understaffed_total',
      'understaffed_role',
    ]);

    const syncFailed = evaluateLeaveRequest({
      staff: h1,
      targetDate: '2027-01-25' as IsoDate,
      leaveType: 'paid_leave',
      today,
      settings: baseSettings,
      activeStaff,
      absentStaffIdsOnDate: new Set(),
      availablePaidLeaveBalance: 10,
      reservationResult: { ok: false, source: 'http', error: 'タイムアウトしました' },
    });
    expect(syncFailed.warnings.map((w) => w.kind)).toContain('reservation_sync_unavailable');
  });
});

describe('notification signatures', () => {
  it('verifies Slack signatures and rejects tampered or stale requests', () => {
    const secret = 'slack-secret-xyz';
    const rawBody = 'payload=%7B%22actions%22%3A%5B%5D%7D';
    const ts = '1798070000';
    const validSig = computeSlackSignature(secret, ts, rawBody);

    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: validSig,
        rawBody,
        nowMs: 1798070050 * 1000,
      }),
    ).toBe(true);

    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: validSig,
        rawBody: `${rawBody}tampered`,
        nowMs: 1798070050 * 1000,
      }),
    ).toBe(false);

    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestampHeader: ts,
        signatureHeader: validSig,
        rawBody,
        nowMs: 1798071000 * 1000,
      }),
    ).toBe(false);
  });

  it('verifies LINE signatures and rejects tampered payloads', () => {
    const secret = 'line-channel-secret';
    const rawBody = JSON.stringify({ events: [] });
    const validSig = computeLineSignature(secret, rawBody);

    expect(
      verifyLineSignature({ channelSecret: secret, signatureHeader: validSig, rawBody }),
    ).toBe(true);
    expect(
      verifyLineSignature({
        channelSecret: secret,
        signatureHeader: validSig,
        rawBody: '{"events":[1]}',
      }),
    ).toBe(false);
  });
});

describe('qrToken', () => {
  it('issues and verifies signed QR tokens with grace period and expiry rejection', () => {
    const secret = generateQrSecret();
    const baseMs = Date.parse('2026-12-24T01:00:00.000Z');
    const issued = issueQrToken({ secret, nowMs: baseMs, ttlSeconds: 60 });

    expect(
      verifyQrToken({ secret, token: issued.token, nowMs: baseMs + 30_000 }).ok,
    ).toBe(true);

    expect(
      verifyQrToken({ secret, token: issued.token, nowMs: baseMs + 70_000 }).ok,
    ).toBe(true);

    const expired = verifyQrToken({
      secret,
      token: issued.token,
      nowMs: baseMs + 90_000,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe('QR_EXPIRED');

    const tampered = verifyQrToken({
      secret,
      token: `${issued.token}x`,
      nowMs: baseMs + 5_000,
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.code).toBe('QR_INVALID');
  });
});
