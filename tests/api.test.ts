import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServerApp } from '../server/app.ts';
import {
  createDatabase,
  DEFAULT_DIRECTOR_CODE,
  seedDemoDataIfEmpty,
  seedLeaveAndReservationsIfEmpty,
} from '../server/db.ts';
import { computeLineSignature, computeSlackSignature } from '../server/notificationAdapter.ts';
import type {
  AttendanceRecordWithMetrics,
  AuditLogEntry,
  BootstrapPayload,
  IsoTimestamp,
  LeaveCalendarEntry,
  LeavePrecheckResult,
  LeaveRequestWithContext,
  MonthlyStaffSummary,
  PaidLeaveLedgerEntry,
  QrCurrentPayload,
  QrSessionPayload,
  Staff,
} from '../shared/domain/types.ts';

let db: DatabaseSync;
let baseUrl: string;
let currentNow: IsoTimestamp;
let closeServer: () => Promise<void>;

async function startTestServer(): Promise<void> {
  currentNow = '2026-12-24T00:00:00.000Z' as IsoTimestamp;
  db = createDatabase(':memory:');
  seedDemoDataIfEmpty(db, currentNow);
  seedLeaveAndReservationsIfEmpty(db, currentNow);
  const server = createServerApp({ db, clock: () => currentNow });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => {
        db.close();
        if (err) reject(err);
        else resolve();
      });
    });
}

describe('API integration', () => {
  beforeEach(async () => {
    await startTestServer();
  });

  afterEach(async () => {
    await closeServer();
  });

  it('handles full punch lifecycle and rejects duplicate clock in', async () => {
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as BootstrapPayload;
    expect(boot.settings.clinicName).toBe('さくら歯科クリニック');
    expect(boot.staff).toHaveLength(6);

    const punchInRes = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'clock_in' }),
    });
    expect(punchInRes.status).toBe(200);
    const punchIn = (await punchInRes.json()) as AttendanceRecordWithMetrics;
    expect(punchIn.record.status.kind).toBe('working');

    const dupRes = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'clock_in' }),
    });
    expect(dupRes.status).toBe(409);

    currentNow = '2026-12-24T04:00:00.000Z' as IsoTimestamp;
    const breakStart = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'break_start' }),
    });
    expect(breakStart.status).toBe(200);

    currentNow = '2026-12-24T05:30:00.000Z' as IsoTimestamp;
    const breakEnd = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'break_end' }),
    });
    expect(breakEnd.status).toBe(200);

    currentNow = '2026-12-24T09:30:00.000Z' as IsoTimestamp;
    const punchOutRes = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'clock_out' }),
    });
    expect(punchOutRes.status).toBe(200);
    const punchOut = (await punchOutRes.json()) as AttendanceRecordWithMetrics;
    expect(punchOut.metrics.workMinutes).toBe(480);
    expect(punchOut.metrics.breakMinutes).toBe(90);
    expect(punchOut.metrics.overtimeMinutes).toBe(0);
  });

  it('enforces staff PIN without leaking it in responses', async () => {
    const createRes = await fetch(`${baseUrl}/api/staff`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        staffCode: 'H099',
        name: '木村 さくら',
        role: 'hygienist',
        employmentType: 'part_time',
        scheduledStart: '09:00',
        scheduledEnd: '13:00',
        scheduledBreakMinutes: 0,
        pin: '1234',
        paidLeaveBalance: 5,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { staff: Staff };
    expect(createdBody.staff.hasPin).toBe(true);
    expect('pin' in createdBody.staff).toBe(false);

    const noPin = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: createdBody.staff.id, action: 'clock_in' }),
    });
    expect(noPin.status).toBe(401);

    const wrongPin = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: createdBody.staff.id, action: 'clock_in', pin: '9999' }),
    });
    expect(wrongPin.status).toBe(401);

    const validPin = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: createdBody.staff.id, action: 'clock_in', pin: '1234' }),
    });
    expect(validPin.status).toBe(200);
  });

  it('records audit logs on correction, updates summary, and exports BOM CSV', async () => {
    const correctRes = await fetch(`${baseUrl}/api/attendance/correct`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'work',
        staffId: 'staff-tanaka',
        workDate: '2026-12-23',
        clockInTime: '08:45',
        clockOutTime: '18:30',
        breaks: [{ startTime: '13:00', endTime: '14:30' }],
        note: '退勤修正',
        reason: '退勤打刻忘れのため修正',
        actor: '院長',
      }),
    });
    expect(correctRes.status).toBe(200);
    const corrected = (await correctRes.json()) as AttendanceRecordWithMetrics;
    expect(corrected.metrics.workMinutes).toBe(495);
    expect(corrected.metrics.overtimeMinutes).toBe(15);

    const auditRes = await fetch(`${baseUrl}/api/attendance/${corrected.record.id}/audit`);
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { logs: AuditLogEntry[] };
    expect(auditBody.logs).toHaveLength(1);
    expect(auditBody.logs[0]?.reason).toBe('退勤打刻忘れのため修正');
    expect(auditBody.logs[0]?.beforeStatus?.kind).toBe('working');
    expect(auditBody.logs[0]?.afterStatus.kind).toBe('clocked_out');

    const leaveRes = await fetch(`${baseUrl}/api/attendance/correct`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'leave',
        staffId: 'staff-suzuki',
        workDate: '2026-12-24',
        leaveType: 'paid_leave',
        note: '通院',
        reason: '有給申請承認',
        actor: '院長',
      }),
    });
    expect(leaveRes.status).toBe(200);

    const summaryRes = await fetch(`${baseUrl}/api/summary?month=2026-12`, {
      headers: { 'X-Director-Code': DEFAULT_DIRECTOR_CODE },
    });
    expect(summaryRes.status).toBe(200);
    const summaryBody = (await summaryRes.json()) as { summaries: MonthlyStaffSummary[] };
    const suzuki = summaryBody.summaries.find((item) => item.staff.id === 'staff-suzuki');
    expect(suzuki?.paidLeaveDays).toBe(1);

    const csvRes = await fetch(`${baseUrl}/api/export/csv?month=2026-12&type=summary`, {
      headers: { 'X-Director-Code': DEFAULT_DIRECTOR_CODE },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes);
    expect(csvText.charCodeAt(0)).toBe(0xfeff);
    expect(csvText).toContain('佐藤 健一');
    expect(csvText).toContain('スタッフ番号');
  });

  it('protects admin endpoints when admin PIN is enabled', async () => {
    const setPinRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        clinicName: 'さくら歯科クリニック',
        morningStart: '09:00',
        morningEnd: '13:00',
        afternoonStart: '14:30',
        afternoonEnd: '18:30',
        dailyOvertimeThresholdMinutes: 480,
        adminPinAction: { kind: 'set', pin: '2468' },
      }),
    });
    expect(setPinRes.status).toBe(200);

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    const boot = (await bootRes.json()) as BootstrapPayload;
    expect(boot.settings.adminPinEnabled).toBe(true);

    const deniedRes = await fetch(`${baseUrl}/api/attendance?month=2026-12`);
    expect(deniedRes.status).toBe(401);

    const verifyBad = await fetch(`${baseUrl}/api/admin/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    expect(verifyBad.status).toBe(401);

    const verifyOk = await fetch(`${baseUrl}/api/admin/verify-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '2468' }),
    });
    expect(verifyOk.status).toBe(200);

    const allowedRes = await fetch(`${baseUrl}/api/attendance?month=2026-12`, {
      headers: { 'X-Admin-Pin': '2468' },
    });
    expect(allowedRes.status).toBe(200);

    const summaryDeniedWithAdminPin = await fetch(`${baseUrl}/api/summary?month=2026-12`, {
      headers: { 'X-Admin-Pin': '2468' },
    });
    expect(summaryDeniedWithAdminPin.status).toBe(401);

    expect((await fetch(`${baseUrl}/api/leave-requests`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/paid-leave/overview`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/leave-calendar?month=2027-01`)).status).toBe(200);
  });

  it('always requires director code for summary, settings, and staff management', async () => {
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
    const bootRaw = (await bootRes.json()) as { settings: Record<string, unknown> };
    expect('reservationApiUrl' in bootRaw.settings).toBe(false);
    expect('slackWebhookUrl' in bootRaw.settings).toBe(false);
    expect('lineTargetId' in bootRaw.settings).toBe(false);
    expect('dailyOvertimeThresholdMinutes' in bootRaw.settings).toBe(false);
    expect('directorCodeIsDefault' in bootRaw.settings).toBe(false);

    const protectedGets = [
      '/api/summary?month=2026-12',
      '/api/export/csv?month=2026-12&type=summary',
      '/api/settings',
      '/api/staff',
      '/api/integrations/reservations',
    ];
    for (const path of protectedGets) {
      expect((await fetch(`${baseUrl}${path}`)).status).toBe(401);
      expect(
        (
          await fetch(`${baseUrl}${path}`, {
            headers: { 'X-Director-Code': 'wrong-code' },
          })
        ).status,
      ).toBe(401);
    }

    const putSettingsDenied = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(putSettingsDenied.status).toBe(401);

    const postStaffDenied = await fetch(`${baseUrl}/api/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(postStaffDenied.status).toBe(401);

    const verifyBad = await fetch(`${baseUrl}/api/director/verify-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '9999' }),
    });
    expect(verifyBad.status).toBe(401);

    const verifyOk = await fetch(`${baseUrl}/api/director/verify-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: DEFAULT_DIRECTOR_CODE }),
    });
    expect(verifyOk.status).toBe(200);

    const initialSettingsRes = await fetch(`${baseUrl}/api/settings`, {
      headers: { 'X-Director-Code': DEFAULT_DIRECTOR_CODE },
    });
    expect(initialSettingsRes.status).toBe(200);
    const initialSettingsBody = (await initialSettingsRes.json()) as {
      settings: { directorCodeIsDefault: boolean };
    };
    expect(initialSettingsBody.settings.directorCodeIsDefault).toBe(true);

    const changeCodeRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        clinicName: 'さくら歯科クリニック',
        morningStart: '09:00',
        morningEnd: '13:00',
        afternoonStart: '14:30',
        afternoonEnd: '18:30',
        dailyOvertimeThresholdMinutes: 480,
        adminPinAction: { kind: 'keep' },
        directorCodeAction: { kind: 'set', code: 'incho2026' },
      }),
    });
    expect(changeCodeRes.status).toBe(200);
    const changedBody = (await changeCodeRes.json()) as {
      settings: { directorCodeIsDefault: boolean };
    };
    expect(changedBody.settings.directorCodeIsDefault).toBe(false);

    expect(
      (
        await fetch(`${baseUrl}/api/summary?month=2026-12`, {
          headers: { 'X-Director-Code': DEFAULT_DIRECTOR_CODE },
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await fetch(`${baseUrl}/api/summary?month=2026-12`, {
          headers: { 'X-Director-Code': 'incho2026' },
        })
      ).status,
    ).toBe(200);
  });

  it('enforces 30-day paid leave notice, detects patient/shortage warnings, and updates ledger', async () => {
    const tooSoonRes = await fetch(`${baseUrl}/api/leave-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        staffId: 'staff-takahashi',
        targetDate: '2027-01-10',
        leaveType: 'paid_leave',
        reason: '私用',
      }),
    });
    expect(tooSoonRes.status).toBe(400);

    const checkRes = await fetch(
      `${baseUrl}/api/leave-requests/check?staffId=staff-takahashi&date=2027-01-25&leaveType=paid_leave`,
    );
    expect(checkRes.status).toBe(200);
    const { precheck } = (await checkRes.json()) as { precheck: LeavePrecheckResult };
    expect(precheck.eligible).toBe(true);
    expect(precheck.warnings.map((w) => w.kind)).toContain('patient_appointments');
    expect(precheck.warnings.map((w) => w.kind)).toContain('understaffed_total');
    expect(precheck.warnings.map((w) => w.kind)).toContain('understaffed_role');

    const createRes = await fetch(`${baseUrl}/api/leave-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        staffId: 'staff-takahashi',
        targetDate: '2027-01-25',
        leaveType: 'paid_leave',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as LeaveRequestWithContext;
    expect(created.request.status.kind).toBe('pending');
    expect(created.request.reason).toBe('');
    expect(created.request.warningSnapshot.length).toBeGreaterThanOrEqual(2);

    const pendingCalendarRes = await fetch(`${baseUrl}/api/leave-calendar?month=2027-01`);
    const pendingCalendar = (await pendingCalendarRes.json()) as { entries: LeaveCalendarEntry[] };
    expect(pendingCalendar.entries.some((e) => e.staffId === 'staff-takahashi')).toBe(false);
    expect(pendingCalendar.entries.some((e) => e.staffId === 'staff-suzuki')).toBe(true);

    const approveRes = await fetch(
      `${baseUrl}/api/leave-requests/${created.request.id}/decide`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', actor: '院長', decisionNote: '患者変更後OK' }),
      },
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as LeaveRequestWithContext;
    expect(approved.request.status.kind).toBe('approved');
    expect(approved.staff.paidLeaveBalance).toBe(11);
    expect(approved.reservationBlock?.blockDate).toBe('2027-01-25');

    const approvedCalendarRes = await fetch(`${baseUrl}/api/leave-calendar?month=2027-01`);
    const approvedCalendar = (await approvedCalendarRes.json()) as { entries: LeaveCalendarEntry[] };
    expect(
      approvedCalendar.entries.some(
        (e) => e.staffId === 'staff-takahashi' && e.date === '2027-01-25' && e.reservationBlocked,
      ),
    ).toBe(true);

    const availBlocked = (await (
      await fetch(`${baseUrl}/api/integrations/reservations/availability?date=2027-01-25&staffCode=H001`)
    ).json()) as { bookable: boolean };
    expect(availBlocked.bookable).toBe(false);

    const blockedSyncRes = await fetch(`${baseUrl}/api/integrations/reservations/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        appointments: [
          {
            id: 'apt-should-fail',
            appointmentDate: '2027-01-25',
            startTime: '11:00',
            endTime: '11:30',
            patientName: '予約不可テスト',
            staffCode: 'H001',
            staffName: '高橋 美咲',
            treatment: '定期検診',
          },
        ],
      }),
    });
    expect(blockedSyncRes.status).toBe(409);

    const attendanceRes = await fetch(
      `${baseUrl}/api/attendance?month=2027-01&staffId=staff-takahashi`,
    );
    const attendanceBody = (await attendanceRes.json()) as {
      items: AttendanceRecordWithMetrics[];
    };
    expect(attendanceBody.items.some((item) => item.record.workDate === '2027-01-25' && item.record.status.kind === 'leave')).toBe(true);

    const cancelRes = await fetch(
      `${baseUrl}/api/leave-requests/${created.request.id}/cancel`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(cancelRes.status).toBe(200);

    const availAfterCancel = (await (
      await fetch(`${baseUrl}/api/integrations/reservations/availability?date=2027-01-25&staffCode=H001`)
    ).json()) as { bookable: boolean };
    expect(availAfterCancel.bookable).toBe(true);

    const ledgerRes = await fetch(`${baseUrl}/api/staff/staff-takahashi/paid-leave/ledger`);
    const ledgerBody = (await ledgerRes.json()) as { entries: PaidLeaveLedgerEntry[] };
    expect(ledgerBody.entries.some((entry) => entry.entryKind === 'use' && entry.deltaDays === -1)).toBe(true);
    expect(ledgerBody.entries.some((entry) => entry.entryKind === 'refund' && entry.deltaDays === 1)).toBe(true);

    const afterCancelBoot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as BootstrapPayload;
    const takahashi = afterCancelBoot.staff.find((s) => s.id === 'staff-takahashi');
    expect(takahashi?.paidLeaveBalance).toBe(12);
  });

  it('connects to an external HTTP reservation app and degrades gracefully on failure', async () => {
    let lastAuthHeader: string | undefined;
    const mockReservationServer = createServer((req, res) => {
      lastAuthHeader = req.headers.authorization;
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.searchParams.get('date') === '2027-02-05') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            appointments: [
              {
                id: 'ext-1',
                date: '2027-02-05',
                start_time: '14:00',
                end_time: '14:45',
                patient_name: '外部テスト患者',
                staff_code: 'D001',
                staff_name: '佐藤 健一',
                menu: '抜歯',
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ appointments: [] }));
    });
    await new Promise<void>((resolve) => mockReservationServer.listen(0, resolve));
    const extPort = (mockReservationServer.address() as AddressInfo).port;

    try {
      const updateRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Director-Code': DEFAULT_DIRECTOR_CODE,
        },
        body: JSON.stringify({
          clinicName: 'さくら歯科クリニック',
          morningStart: '09:00',
          morningEnd: '13:00',
          afternoonStart: '14:30',
          afternoonEnd: '18:30',
          dailyOvertimeThresholdMinutes: 480,
          paidLeaveNoticeDays: 30,
          minStaffPerDay: 4,
          minStaffByRole: { dentist: 1, hygienist: 1, assistant: 1, receptionist: 1 },
          reservationMode: 'http',
          reservationApiUrl: `http://127.0.0.1:${extPort}/appointments`,
          reservationApiTokenAction: { kind: 'set', token: 'secret-token-123' },
          adminPinAction: { kind: 'keep' },
        }),
      });
      expect(updateRes.status).toBe(200);

      const testRes = await fetch(`${baseUrl}/api/integrations/reservations/test`, {
        method: 'POST',
        headers: { 'X-Director-Code': DEFAULT_DIRECTOR_CODE },
      });
      const testBody = (await testRes.json()) as { ok: boolean; source: string };
      expect(testBody.ok).toBe(true);
      expect(testBody.source).toBe('http');
      expect(lastAuthHeader).toBe('Bearer secret-token-123');

      const checkRes = await fetch(
        `${baseUrl}/api/leave-requests/check?staffId=staff-sato&date=2027-02-05&leaveType=paid_leave`,
      );
      const { precheck } = (await checkRes.json()) as { precheck: LeavePrecheckResult };
      const aptWarning = precheck.warnings.find((w) => w.kind === 'patient_appointments');
      expect(aptWarning?.kind).toBe('patient_appointments');
      if (aptWarning?.kind === 'patient_appointments') {
        expect(aptWarning.appointments[0]?.patientName).toBe('外部テスト患者');
      }
    } finally {
      await new Promise<void>((resolve) => mockReservationServer.close(() => resolve()));
    }

    const fallbackCheck = await fetch(
      `${baseUrl}/api/leave-requests/check?staffId=staff-sato&date=2027-02-05&leaveType=paid_leave`,
    );
    const { precheck: fallbackPrecheck } = (await fallbackCheck.json()) as {
      precheck: LeavePrecheckResult;
    };
    expect(fallbackPrecheck.warnings.map((w) => w.kind)).toContain(
      'reservation_sync_unavailable',
    );
  });

  it('migrates legacy clinic_settings table safely without losing existing rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kinmu-mig-'));
    const dbPath = join(dir, 'legacy.sqlite');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE clinic_settings (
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
        INSERT INTO clinic_settings VALUES (1, '旧テスト歯科', '09:00', '12:30', '14:00', '18:00', 480, NULL, '2026-12-01T00:00:00.000Z');
      `);
      legacy.close();

      const migrated = createDatabase(dbPath);
      try {
        const row = migrated.prepare('SELECT clinic_name, paid_leave_notice_days, min_staff_per_day, reservation_mode FROM clinic_settings WHERE id = 1').get();
        expect(row?.clinic_name).toBe('旧テスト歯科');
        expect(row?.paid_leave_notice_days).toBe(30);
        expect(row?.min_staff_per_day).toBe(4);
        expect(row?.reservation_mode).toBe('mock');
        const notifRow = migrated
          .prepare('SELECT approval_channel_mode, qr_punch_enabled, qr_token_ttl_seconds, break_punch_enabled, director_code_hash, director_code_is_default FROM clinic_settings WHERE id = 1')
          .get();
        expect(notifRow?.approval_channel_mode).toBe('mock');
        expect(notifRow?.qr_punch_enabled).toBe(1);
        expect(notifRow?.qr_token_ttl_seconds).toBe(600);
        expect(notifRow?.break_punch_enabled).toBe(1);
        expect(typeof notifRow?.director_code_hash).toBe('string');
        expect((notifRow?.director_code_hash as string).length).toBeGreaterThan(0);
        expect(notifRow?.director_code_is_default).toBe(1);
      } finally {
        migrated.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends Slack notification and approves leave request via signed Slack webhook', async () => {
    let capturedSlackBody = '';
    const mockSlack = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        capturedSlackBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => mockSlack.listen(0, resolve));
    const slackPort = (mockSlack.address() as AddressInfo).port;
    const signingSecret = 'test-slack-signing-secret';

    try {
      const settingsRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Director-Code': DEFAULT_DIRECTOR_CODE,
        },
        body: JSON.stringify({
          clinicName: 'さくら歯科クリニック',
          morningStart: '09:00',
          morningEnd: '13:00',
          afternoonStart: '14:30',
          afternoonEnd: '18:30',
          dailyOvertimeThresholdMinutes: 480,
          paidLeaveNoticeDays: 30,
          minStaffPerDay: 4,
          minStaffByRole: { dentist: 1, hygienist: 1, assistant: 1, receptionist: 1 },
          reservationMode: 'mock',
          reservationApiUrl: '',
          reservationApiTokenAction: { kind: 'keep' },
          approvalChannelMode: 'slack',
          slackWebhookUrl: `http://127.0.0.1:${slackPort}/webhook`,
          slackSigningSecretAction: { kind: 'set', value: signingSecret },
          lineTargetId: '',
          lineChannelAccessTokenAction: { kind: 'keep' },
          lineChannelSecretAction: { kind: 'keep' },
          adminPinAction: { kind: 'keep' },
        }),
      });
      expect(settingsRes.status).toBe(200);

      const createRes = await fetch(`${baseUrl}/api/leave-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staffId: 'staff-takahashi',
          targetDate: '2027-01-25',
          leaveType: 'paid_leave',
          reason: 'Slackテスト申請',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as LeaveRequestWithContext;
      expect(created.latestNotification?.channel).toBe('slack');
      expect(created.latestNotification?.deliveryStatus).toBe('sent');
      expect(capturedSlackBody).toContain('山田 太郎');
      expect(capturedSlackBody).toContain('kinmu_leave_approve');

      const slackActionPayload = JSON.stringify({
        user: { username: 'director' },
        actions: [{ action_id: 'kinmu_leave_approve', value: created.request.id }],
      });
      const formBody = new URLSearchParams({ payload: slackActionPayload }).toString();
      const ts = String(Math.floor(Date.parse(currentNow) / 1000));

      const badSigRes = await fetch(`${baseUrl}/api/webhooks/slack/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': ts,
          'X-Slack-Signature': 'v0=invalid',
        },
        body: formBody,
      });
      expect(badSigRes.status).toBe(401);

      const validSig = computeSlackSignature(signingSecret, ts, formBody);
      const okRes = await fetch(`${baseUrl}/api/webhooks/slack/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': ts,
          'X-Slack-Signature': validSig,
        },
        body: formBody,
      });
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as { text: string };
      expect(okBody.text).toContain('承認しました');

      const bootAfter = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as BootstrapPayload;
      const takahashi = bootAfter.staff.find((s) => s.id === 'staff-takahashi');
      expect(takahashi?.paidLeaveBalance).toBe(11);
    } finally {
      await new Promise<void>((resolve) => mockSlack.close(() => resolve()));
    }
  });

  it('sends LINE push flex message and processes signed postback webhook with reply', async () => {
    const receivedPaths: string[] = [];
    const receivedBodies: string[] = [];
    const mockLine = createServer((req, res) => {
      receivedPaths.push(req.url ?? '');
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        receivedBodies.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => mockLine.listen(0, resolve));
    const linePort = (mockLine.address() as AddressInfo).port;

    const lineDb = createDatabase(':memory:');
    seedDemoDataIfEmpty(lineDb, currentNow);
    seedLeaveAndReservationsIfEmpty(lineDb, currentNow);
    const lineServer = createServerApp({
      db: lineDb,
      clock: () => currentNow,
      lineApiBaseUrl: `http://127.0.0.1:${linePort}`,
    });
    await new Promise<void>((resolve) => lineServer.listen(0, resolve));
    const appPort = (lineServer.address() as AddressInfo).port;
    const appUrl = `http://127.0.0.1:${appPort}`;
    const channelSecret = 'test-line-secret';

    try {
      await fetch(`${appUrl}/api/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Director-Code': DEFAULT_DIRECTOR_CODE,
        },
        body: JSON.stringify({
          clinicName: 'さくら歯科クリニック',
          morningStart: '09:00',
          morningEnd: '13:00',
          afternoonStart: '14:30',
          afternoonEnd: '18:30',
          dailyOvertimeThresholdMinutes: 480,
          paidLeaveNoticeDays: 30,
          minStaffPerDay: 4,
          minStaffByRole: { dentist: 1, hygienist: 1, assistant: 1, receptionist: 1 },
          reservationMode: 'mock',
          reservationApiUrl: '',
          reservationApiTokenAction: { kind: 'keep' },
          approvalChannelMode: 'line',
          slackWebhookUrl: '',
          slackSigningSecretAction: { kind: 'keep' },
          lineTargetId: 'Cgroup123456',
          lineChannelAccessTokenAction: { kind: 'set', value: 'line-token-abc' },
          lineChannelSecretAction: { kind: 'set', value: channelSecret },
          adminPinAction: { kind: 'keep' },
        }),
      });

      const createRes = await fetch(`${appUrl}/api/leave-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          staffId: 'staff-takahashi',
          targetDate: '2027-01-25',
          leaveType: 'paid_leave',
          reason: 'LINEテスト申請',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as LeaveRequestWithContext;
      expect(created.latestNotification?.channel).toBe('line');
      expect(created.latestNotification?.deliveryStatus).toBe('sent');
      expect(receivedPaths).toContain('/v2/bot/message/push');
      expect(receivedBodies[0]).toContain('Cgroup123456');

      const webhookBody = JSON.stringify({
        events: [
          {
            type: 'postback',
            replyToken: 'reply-token-xyz',
            postback: { data: `action=reject&requestId=${created.request.id}` },
          },
        ],
      });
      const lineSig = computeLineSignature(channelSecret, webhookBody);
      const webhookRes = await fetch(`${appUrl}/api/webhooks/line`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Line-Signature': lineSig,
        },
        body: webhookBody,
      });
      expect(webhookRes.status).toBe(200);
      expect(receivedPaths).toContain('/v2/bot/message/reply');
      expect(receivedBodies[1]).toContain('却下しました');
    } finally {
      await new Promise<void>((resolve) => lineServer.close(() => resolve()));
      lineDb.close();
      await new Promise<void>((resolve) => mockLine.close(() => resolve()));
    }
  });

  it('pushes block and unblock events to external reservation block API on approve and cancel', async () => {
    const events: { action: string; staffCode: string; date: string }[] = [];
    const mockBlockApi = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          action: string;
          staffCode: string;
          date: string;
        };
        events.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => mockBlockApi.listen(0, resolve));
    const blockPort = (mockBlockApi.address() as AddressInfo).port;

    try {
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Director-Code': DEFAULT_DIRECTOR_CODE,
        },
        body: JSON.stringify({
          clinicName: 'さくら歯科クリニック',
          morningStart: '09:00',
          morningEnd: '13:00',
          afternoonStart: '14:30',
          afternoonEnd: '18:30',
          dailyOvertimeThresholdMinutes: 480,
          paidLeaveNoticeDays: 30,
          minStaffPerDay: 4,
          minStaffByRole: { dentist: 1, hygienist: 1, assistant: 1, receptionist: 1 },
          reservationMode: 'http',
          reservationApiUrl: '',
          reservationBlockApiUrl: `http://127.0.0.1:${blockPort}/blocks`,
          reservationApiTokenAction: { kind: 'keep' },
          approvalChannelMode: 'none',
          slackWebhookUrl: '',
          slackSigningSecretAction: { kind: 'keep' },
          lineTargetId: '',
          lineChannelAccessTokenAction: { kind: 'keep' },
          lineChannelSecretAction: { kind: 'keep' },
          adminPinAction: { kind: 'keep' },
        }),
      });

      const created = (await (
        await fetch(`${baseUrl}/api/leave-requests`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            staffId: 'staff-takahashi',
            targetDate: '2027-01-25',
            leaveType: 'paid_leave',
          }),
        })
      ).json()) as LeaveRequestWithContext;

      const approved = (await (
        await fetch(`${baseUrl}/api/leave-requests/${created.request.id}/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision: 'approve', actor: '院長', decisionNote: '' }),
        })
      ).json()) as LeaveRequestWithContext;

      expect(approved.reservationBlock?.syncStatus).toBe('synced');
      expect(events[0]).toMatchObject({
        action: 'block',
        staffCode: 'H001',
        date: '2027-01-25',
      });

      await fetch(`${baseUrl}/api/leave-requests/${created.request.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(events[1]).toMatchObject({
        action: 'unblock',
        staffCode: 'H001',
        date: '2027-01-25',
      });
    } finally {
      await new Promise<void>((resolve) => mockBlockApi.close(() => resolve()));
    }
  });

  it('supports dynamic QR punching and blocks QR APIs when disabled in settings', async () => {
    const qrRes = await fetch(`${baseUrl}/api/qr/current`);
    expect(qrRes.status).toBe(200);
    const qr = (await qrRes.json()) as QrCurrentPayload;
    expect(qr.enabled).toBe(true);
    expect(qr.ttlSeconds).toBe(600);

    const sessionRes = await fetch(
      `${baseUrl}/api/qr/session?token=${encodeURIComponent(qr.token)}`,
    );
    expect(sessionRes.status).toBe(200);
    const session = (await sessionRes.json()) as QrSessionPayload;
    expect(session.staff).toHaveLength(6);

    const tamperedRes = await fetch(`${baseUrl}/api/qr/session?token=bad.token.here.sig`);
    expect(tamperedRes.status).toBe(401);

    const punchRes = await fetch(`${baseUrl}/api/qr/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: qr.token,
        staffId: 'staff-takahashi',
        action: 'clock_in',
      }),
    });
    expect(punchRes.status).toBe(200);
    const punched = (await punchRes.json()) as AttendanceRecordWithMetrics;
    expect(punched.record.status.kind).toBe('working');

    currentNow = '2026-12-24T00:11:00.000Z' as IsoTimestamp;
    const expiredRes = await fetch(`${baseUrl}/api/qr/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: qr.token,
        staffId: 'staff-takahashi',
        action: 'break_start',
      }),
    });
    expect(expiredRes.status).toBe(401);

    const disableRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        clinicName: 'さくら歯科クリニック',
        morningStart: '09:00',
        morningEnd: '13:00',
        afternoonStart: '14:30',
        afternoonEnd: '18:30',
        dailyOvertimeThresholdMinutes: 480,
        qrPunchEnabled: false,
        qrTokenTtlSeconds: 45,
        qrBaseUrl: '',
        adminPinAction: { kind: 'keep' },
      }),
    });
    expect(disableRes.status).toBe(200);

    expect((await fetch(`${baseUrl}/api/qr/current`)).status).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/qr/session?token=${encodeURIComponent(qr.token)}`)).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/qr/punch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: qr.token,
            staffId: 'staff-takahashi',
            action: 'break_start',
          }),
        })
      ).status,
    ).toBe(403);
  });

  it('enforces clock-in/clock-out only mode when breakPunchEnabled is false', async () => {
    const updateRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Director-Code': DEFAULT_DIRECTOR_CODE,
      },
      body: JSON.stringify({
        clinicName: 'さくら歯科クリニック',
        morningStart: '09:00',
        morningEnd: '13:00',
        afternoonStart: '14:30',
        afternoonEnd: '18:30',
        dailyOvertimeThresholdMinutes: 480,
        breakPunchEnabled: false,
        adminPinAction: { kind: 'keep' },
      }),
    });
    expect(updateRes.status).toBe(200);

    const qrRes = await fetch(`${baseUrl}/api/qr/current`);
    const qr = (await qrRes.json()) as QrCurrentPayload;
    const session = (await (
      await fetch(`${baseUrl}/api/qr/session?token=${encodeURIComponent(qr.token)}`)
    ).json()) as QrSessionPayload;
    expect(session.breakPunchEnabled).toBe(false);

    const clockIn = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'clock_in' }),
    });
    expect(clockIn.status).toBe(200);

    const breakBlocked = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'break_start' }),
    });
    expect(breakBlocked.status).toBe(403);

    const clockOut = await fetch(`${baseUrl}/api/punch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: 'staff-takahashi', action: 'clock_out' }),
    });
    expect(clockOut.status).toBe(200);
  });
});
