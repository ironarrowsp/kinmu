import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { isoDateSchema, timeHHMMSchema } from '../shared/domain/schemas.ts';
import type {
  ClinicSettings,
  IsoDate,
  LeaveType,
  ReservationAppointment,
  ReservationBlockSyncStatus,
  ReservationCheckResult,
  Staff,
  TimeHHMM,
} from '../shared/domain/types.ts';

const externalAppointmentItemSchema = z.object({
  id: z.union([z.string(), z.number()]).transform((val) => String(val)),
  date: z.string().optional(),
  appointmentDate: z.string().optional(),
  appointment_date: z.string().optional(),
  startTime: z.string().optional(),
  start_time: z.string().optional(),
  endTime: z.string().optional(),
  end_time: z.string().optional(),
  patientName: z.string().optional(),
  patient_name: z.string().optional(),
  staffCode: z.string().optional(),
  staff_code: z.string().optional(),
  staffName: z.string().optional(),
  staff_name: z.string().optional(),
  treatment: z.string().optional(),
  menu: z.string().optional(),
});

const externalResponseSchema = z.union([
  z.array(externalAppointmentItemSchema),
  z.object({ appointments: z.array(externalAppointmentItemSchema) }),
]);

const localAppointmentRowSchema = z.object({
  id: z.string(),
  appointment_date: isoDateSchema,
  start_time: timeHHMMSchema,
  end_time: timeHHMMSchema,
  patient_name: z.string(),
  staff_code: z.string(),
  staff_name: z.string(),
  treatment: z.string(),
});

function normalizeTime(value: string | undefined, fallback: TimeHHMM): TimeHHMM {
  if (!value) return fallback;
  const hhmm = value.slice(0, 5);
  const parsed = timeHHMMSchema.safeParse(hhmm);
  return parsed.success ? parsed.data : fallback;
}

function matchesStaff(apt: ReservationAppointment, staff: Staff): boolean {
  if (apt.staffCode && apt.staffCode === staff.staffCode) return true;
  if (apt.staffName && apt.staffName.replace(/\s+/g, '') === staff.name.replace(/\s+/g, '')) {
    return true;
  }
  return false;
}

export function mapLocalReservationRow(row: unknown): ReservationAppointment {
  const parsed = localAppointmentRowSchema.parse(row);
  return {
    id: parsed.id,
    appointmentDate: parsed.appointment_date,
    startTime: parsed.start_time,
    endTime: parsed.end_time,
    patientName: parsed.patient_name,
    staffCode: parsed.staff_code,
    staffName: parsed.staff_name,
    treatment: parsed.treatment,
  };
}

function describeFetchError(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'タイムアウト（3秒）';
  }
  if (error instanceof z.ZodError) {
    return '予約APIレスポンスのJSONスキーマが想定と異なります';
  }
  if (error instanceof SyntaxError) {
    return '予約APIレスポンスが有効なJSONではありません';
  }
  return '接続できませんでした';
}

export async function fetchStaffAppointmentsForDate(params: {
  db: DatabaseSync;
  settings: ClinicSettings;
  apiToken: string | null;
  staff: Staff;
  date: IsoDate;
}): Promise<ReservationCheckResult> {
  const { db, settings, apiToken, staff, date } = params;

  if (settings.reservationMode === 'disabled') {
    return { ok: true, source: 'disabled', appointments: [] };
  }

  if (settings.reservationMode === 'mock') {
    const rows = db
      .prepare(
        `SELECT id, appointment_date, start_time, end_time, patient_name, staff_code, staff_name, treatment
         FROM reservation_appointments
         WHERE appointment_date = ?
         ORDER BY start_time ASC`,
      )
      .all(date);
    const appointments = rows
      .map(mapLocalReservationRow)
      .filter((apt) => matchesStaff(apt, staff));
    return { ok: true, source: 'mock', appointments };
  }

  if (!settings.reservationApiUrl) {
    return {
      ok: false,
      source: 'http',
      error: '外部予約管理アプリのAPI URLが設定されていません。',
    };
  }

  let endpoint: URL;
  try {
    endpoint = new URL(settings.reservationApiUrl);
  } catch {
    return {
      ok: false,
      source: 'http',
      error: '外部予約管理アプリのAPI URL形式が正しくありません。',
    };
  }
  endpoint.searchParams.set('date', date);
  endpoint.searchParams.set('staffCode', staff.staffCode);
  endpoint.searchParams.set('staffName', staff.name);

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiToken) {
      headers.Authorization = `Bearer ${apiToken}`;
    }

    const response = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(3000),
    });

    if (!response.ok) {
      return {
        ok: false,
        source: 'http',
        error: `予約アプリAPIがエラーを返しました（HTTP ${response.status}）。`,
      };
    }

    const rawJson: unknown = await response.json();
    const parsed = externalResponseSchema.parse(rawJson);
    const rawItems = Array.isArray(parsed) ? parsed : parsed.appointments;

    const normalized: ReservationAppointment[] = [];
    for (const item of rawItems) {
      const rawDate = item.appointmentDate ?? item.appointment_date ?? item.date ?? date;
      const dateCheck = isoDateSchema.safeParse(rawDate);
      if (!dateCheck.success || dateCheck.data !== date) continue;

      const apt: ReservationAppointment = {
        id: item.id,
        appointmentDate: dateCheck.data,
        startTime: normalizeTime(item.startTime ?? item.start_time, '09:00' as TimeHHMM),
        endTime: normalizeTime(item.endTime ?? item.end_time, '09:30' as TimeHHMM),
        patientName: (item.patientName ?? item.patient_name ?? '患者').trim() || '患者',
        staffCode: (item.staffCode ?? item.staff_code ?? '').trim(),
        staffName: (item.staffName ?? item.staff_name ?? '').trim(),
        treatment: (item.treatment ?? item.menu ?? '診療').trim() || '診療',
      };
      if (matchesStaff(apt, staff)) {
        normalized.push(apt);
      }
    }

    return { ok: true, source: 'http', appointments: normalized };
  } catch (error) {
    return { ok: false, source: 'http', error: `予約アプリAPIエラー（${describeFetchError(error)}）。` };
  }
}

export async function testReservationConnection(params: {
  db: DatabaseSync;
  settings: ClinicSettings;
  apiToken: string | null;
  today: IsoDate;
}): Promise<{ ok: boolean; source: ClinicSettings['reservationMode']; message: string; sampleCount: number }> {
  const { db, settings, apiToken, today } = params;

  if (settings.reservationMode === 'disabled') {
    return {
      ok: true,
      source: 'disabled',
      message: '予約連携は無効になっています。',
      sampleCount: 0,
    };
  }

  if (settings.reservationMode === 'mock') {
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM reservation_appointments').get();
    const count = countRow && typeof countRow.count === 'number' ? countRow.count : 0;
    return {
      ok: true,
      source: 'mock',
      message: `内蔵デモ予約データに接続しています（${count}件）。`,
      sampleCount: count,
    };
  }

  if (!settings.reservationApiUrl) {
    return {
      ok: false,
      source: 'http',
      message: '外部API URLが設定されていません。',
      sampleCount: 0,
    };
  }

  let endpoint: URL;
  try {
    endpoint = new URL(settings.reservationApiUrl);
  } catch {
    return {
      ok: false,
      source: 'http',
      message: '外部API URLの形式が正しくありません。',
      sampleCount: 0,
    };
  }
  endpoint.searchParams.set('date', today);

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiToken) {
      headers.Authorization = `Bearer ${apiToken}`;
    }
    const response = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      return {
        ok: false,
        source: 'http',
        message: `接続エラー（HTTP ${response.status}）`,
        sampleCount: 0,
      };
    }
    const rawJson: unknown = await response.json();
    const parsed = externalResponseSchema.parse(rawJson);
    const items = Array.isArray(parsed) ? parsed : parsed.appointments;
    return {
      ok: true,
      source: 'http',
      message: `外部予約アプリとの接続に成功しました（取得 ${items.length}件）。`,
      sampleCount: items.length,
    };
  } catch (error) {
    return {
      ok: false,
      source: 'http',
      message: `接続できませんでした（${describeFetchError(error)}）。`,
      sampleCount: 0,
    };
  }
}

export async function pushStaffBlockToReservationApp(params: {
  settings: ClinicSettings;
  apiToken: string | null;
  action: 'block' | 'unblock';
  staff: { readonly staffCode: string; readonly name: string };
  date: IsoDate;
  leaveType: LeaveType;
}): Promise<{ syncStatus: ReservationBlockSyncStatus; syncError: string | null }> {
  const { settings, apiToken, action, staff, date, leaveType } = params;

  if (settings.reservationMode === 'disabled') {
    return { syncStatus: 'local_only', syncError: null };
  }
  if (settings.reservationMode === 'mock') {
    return { syncStatus: 'synced', syncError: null };
  }
  if (!settings.reservationBlockApiUrl) {
    return { syncStatus: 'local_only', syncError: null };
  }

  let endpoint: URL;
  try {
    endpoint = new URL(settings.reservationBlockApiUrl);
  } catch {
    return {
      syncStatus: 'failed',
      syncError: '予約ブロックAPI URLの形式が正しくありません。',
    };
  }

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiToken) {
      headers.Authorization = `Bearer ${apiToken}`;
    }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action,
        staffCode: staff.staffCode,
        staffName: staff.name,
        date,
        leaveType,
        allDay: leaveType !== 'half_paid_leave',
        reason: '休暇のため予約不可',
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return {
        syncStatus: 'failed',
        syncError: `予約ブロックAPIがエラーを返しました（HTTP ${response.status}）。`,
      };
    }
    return { syncStatus: 'synced', syncError: null };
  } catch (error) {
    return {
      syncStatus: 'failed',
      syncError: `予約ブロックAPI送信エラー（${describeFetchError(error)}）。`,
    };
  }
}
