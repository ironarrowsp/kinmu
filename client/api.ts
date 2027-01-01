import type {
  ApprovalChannelMode,
  ApprovalNotification,
  AttendanceRecordWithMetrics,
  AuditLogEntry,
  BootstrapPayload,
  ClinicSettings,
  EmploymentType,
  IsoDate,
  LeaveCalendarEntry,
  LeavePrecheckResult,
  LeaveRequest,
  LeaveRequestWithContext,
  LeaveType,
  MonthlyStaffSummary,
  PaidLeaveLedgerEntry,
  PunchAction,
  QrCurrentPayload,
  QrSessionPayload,
  ReservationAppointment,
  ReservationMode,
  ReservationStaffBlock,
  Staff,
  StaffId,
  StaffPaidLeaveOverview,
  StaffRole,
  TimeHHMM,
  YearMonth,
} from '../shared/domain/types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface ErrorResponseBody {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

function buildHeaders(options: {
  adminPin?: string | null;
  directorCode?: string | null;
  hasBody: boolean;
}): HeadersInit {
  const headers: Record<string, string> = {};
  if (options.hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.adminPin) {
    headers['X-Admin-Pin'] = options.adminPin;
  }
  if (options.directorCode) {
    headers['X-Director-Code'] = options.directorCode;
  }
  return headers;
}

async function parseApiError(
  response: Response,
  fallbackCode: string,
  fallbackMessage: string,
): Promise<ApiError> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return new ApiError(response.status, fallbackCode, fallbackMessage);
  }
  const data = (await response.json()) as ErrorResponseBody;
  return new ApiError(
    response.status,
    data.error?.code ?? fallbackCode,
    data.error?.message ?? fallbackMessage,
  );
}

async function requestJson<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    adminPin?: string | null;
    directorCode?: string | null;
  } = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: buildHeaders({
      adminPin: options.adminPin ?? null,
      directorCode: options.directorCode ?? null,
      hasBody,
    }),
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  if (!response.ok) {
    throw await parseApiError(response, 'HTTP_ERROR', '通信エラーが発生しました。');
  }

  return (await response.json()) as T;
}

export function fetchBootstrap(): Promise<BootstrapPayload> {
  return requestJson<BootstrapPayload>('/api/bootstrap');
}

export function verifyAdminPinRequest(pin: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/admin/verify-pin', {
    method: 'POST',
    body: { pin },
  });
}

export function verifyDirectorCodeRequest(code: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/director/verify-code', {
    method: 'POST',
    body: { code },
  });
}

export function fetchSettings(directorCode: string): Promise<{ settings: ClinicSettings }> {
  return requestJson<{ settings: ClinicSettings }>('/api/settings', { directorCode });
}

export function punchStaff(payload: {
  staffId: StaffId;
  action: PunchAction;
  pin?: string;
}): Promise<AttendanceRecordWithMetrics> {
  return requestJson<AttendanceRecordWithMetrics>('/api/punch', {
    method: 'POST',
    body: payload,
  });
}

export function fetchAttendance(
  month: YearMonth,
  staffId: string | undefined,
  adminPin: string | null,
): Promise<{ month: YearMonth; items: readonly AttendanceRecordWithMetrics[] }> {
  const params = new URLSearchParams({ month });
  if (staffId) params.set('staffId', staffId);
  return requestJson(`/api/attendance?${params.toString()}`, { adminPin });
}

export type CorrectionPayload =
  | {
      mode: 'work';
      staffId: StaffId;
      workDate: IsoDate;
      clockInTime: TimeHHMM;
      clockOutTime: TimeHHMM | null;
      breaks: readonly { startTime: TimeHHMM; endTime: TimeHHMM }[];
      note: string;
      reason: string;
      actor: string;
    }
  | {
      mode: 'leave';
      staffId: StaffId;
      workDate: IsoDate;
      leaveType: LeaveType;
      note: string;
      reason: string;
      actor: string;
    };

export function submitCorrection(
  payload: CorrectionPayload,
  adminPin: string | null,
): Promise<AttendanceRecordWithMetrics> {
  return requestJson<AttendanceRecordWithMetrics>('/api/attendance/correct', {
    method: 'PUT',
    body: payload,
    adminPin,
  });
}

export function fetchAuditLogs(
  recordId: string,
  adminPin: string | null,
): Promise<{ logs: readonly AuditLogEntry[] }> {
  return requestJson(`/api/attendance/${encodeURIComponent(recordId)}/audit`, { adminPin });
}

export function fetchSummary(
  month: YearMonth,
  directorCode: string | null,
): Promise<{ month: YearMonth; summaries: readonly MonthlyStaffSummary[] }> {
  return requestJson(`/api/summary?month=${encodeURIComponent(month)}`, { directorCode });
}

export async function downloadCsvExport(
  month: YearMonth,
  type: 'summary' | 'daily',
  directorCode: string | null,
): Promise<void> {
  const response = await fetch(
    `/api/export/csv?month=${encodeURIComponent(month)}&type=${type}`,
    {
      headers: buildHeaders({ directorCode, hasBody: false }),
    },
  );
  if (!response.ok) {
    throw await parseApiError(response, 'CSV_ERROR', 'CSVダウンロードに失敗しました。');
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `kinmu-${type}-${month}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export function fetchAllStaff(directorCode: string | null): Promise<{ staff: readonly Staff[] }> {
  return requestJson('/api/staff', { directorCode });
}

export interface CreateStaffInput {
  staffCode: string;
  name: string;
  role: StaffRole;
  employmentType: EmploymentType;
  scheduledStart: TimeHHMM;
  scheduledEnd: TimeHHMM;
  scheduledBreakMinutes: number;
  pin?: string | null;
  paidLeaveBalance: number;
}

export function createStaffRequest(
  input: CreateStaffInput,
  directorCode: string | null,
): Promise<{ staff: Staff }> {
  return requestJson('/api/staff', { method: 'POST', body: input, directorCode });
}

export interface UpdateStaffInput extends Partial<CreateStaffInput> {
  isActive?: boolean;
}

export function updateStaffRequest(
  staffId: StaffId,
  input: UpdateStaffInput,
  directorCode: string | null,
): Promise<{ staff: Staff }> {
  return requestJson(`/api/staff/${encodeURIComponent(staffId)}`, {
    method: 'PATCH',
    body: input,
    directorCode,
  });
}

export interface UpdateSettingsInput {
  clinicName: string;
  morningStart: TimeHHMM;
  morningEnd: TimeHHMM;
  afternoonStart: TimeHHMM;
  afternoonEnd: TimeHHMM;
  dailyOvertimeThresholdMinutes: number;
  paidLeaveNoticeDays: number;
  minStaffPerDay: number;
  minStaffByRole: Record<StaffRole, number>;
  reservationMode: ReservationMode;
  reservationApiUrl: string;
  reservationBlockApiUrl: string;
  reservationApiTokenAction: { kind: 'keep' } | { kind: 'set'; token: string } | { kind: 'clear' };
  qrPunchEnabled: boolean;
  qrTokenTtlSeconds: number;
  qrBaseUrl: string;
  breakPunchEnabled: boolean;
  approvalChannelMode: ApprovalChannelMode;
  slackWebhookUrl: string;
  slackSigningSecretAction: { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'clear' };
  lineTargetId: string;
  lineChannelAccessTokenAction: { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'clear' };
  lineChannelSecretAction: { kind: 'keep' } | { kind: 'set'; value: string } | { kind: 'clear' };
  adminPinAction: { kind: 'keep' } | { kind: 'set'; pin: string } | { kind: 'clear' };
  directorCodeAction?: { kind: 'keep' } | { kind: 'set'; code: string };
}

export function updateSettingsRequest(
  input: UpdateSettingsInput,
  directorCode: string | null,
): Promise<{ settings: ClinicSettings }> {
  return requestJson('/api/settings', { method: 'PUT', body: input, directorCode });
}

export function checkLeaveRequest(params: {
  staffId: StaffId;
  date: IsoDate;
  leaveType: LeaveType;
  excludeRequestId?: string;
}): Promise<{ precheck: LeavePrecheckResult }> {
  const query = new URLSearchParams({
    staffId: params.staffId,
    date: params.date,
    leaveType: params.leaveType,
  });
  if (params.excludeRequestId) {
    query.set('excludeRequestId', params.excludeRequestId);
  }
  return requestJson(`/api/leave-requests/check?${query.toString()}`);
}

export function fetchLeaveCalendar(
  month: YearMonth,
): Promise<{ month: YearMonth; entries: readonly LeaveCalendarEntry[] }> {
  return requestJson(`/api/leave-calendar?month=${encodeURIComponent(month)}`);
}

export function fetchLeaveRequests(
  status: 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled' = 'all',
  adminPin: string | null = null,
): Promise<{ items: readonly LeaveRequestWithContext[] }> {
  return requestJson(`/api/leave-requests?status=${encodeURIComponent(status)}`, { adminPin });
}

export function createLeaveRequestApi(payload: {
  staffId: StaffId;
  targetDate: IsoDate;
  leaveType: LeaveType;
  pin?: string;
}): Promise<LeaveRequestWithContext> {
  return requestJson('/api/leave-requests', {
    method: 'POST',
    body: payload,
  });
}

export function decideLeaveRequestApi(
  requestId: string,
  payload: {
    decision: 'approve' | 'reject';
    actor: string;
    decisionNote: string;
  },
  adminPin: string | null,
): Promise<LeaveRequestWithContext> {
  return requestJson(`/api/leave-requests/${encodeURIComponent(requestId)}/decide`, {
    method: 'POST',
    body: payload,
    adminPin,
  });
}

export function cancelLeaveRequestApi(
  requestId: string,
  pin: string | undefined,
  adminPin: string | null,
): Promise<{ request: LeaveRequest }> {
  return requestJson(`/api/leave-requests/${encodeURIComponent(requestId)}/cancel`, {
    method: 'POST',
    body: pin ? { pin } : {},
    adminPin,
  });
}

export function fetchPaidLeaveOverview(
  year: string,
  adminPin: string | null = null,
): Promise<{ year: string; items: readonly StaffPaidLeaveOverview[] }> {
  return requestJson(`/api/paid-leave/overview?year=${encodeURIComponent(year)}`, { adminPin });
}

export function fetchPaidLeaveLedger(
  staffId: StaffId,
  adminPin: string | null,
): Promise<{ entries: readonly PaidLeaveLedgerEntry[] }> {
  return requestJson(`/api/staff/${encodeURIComponent(staffId)}/paid-leave/ledger`, { adminPin });
}

export function grantPaidLeaveApi(
  staffId: StaffId,
  payload: { deltaDays: number; note: string; actor: string },
  adminPin: string | null,
): Promise<{ staff: Staff; entry: PaidLeaveLedgerEntry }> {
  return requestJson(`/api/staff/${encodeURIComponent(staffId)}/paid-leave/grant`, {
    method: 'POST',
    body: payload,
    adminPin,
  });
}

export function fetchLocalReservations(
  directorCode: string | null,
): Promise<{ appointments: readonly ReservationAppointment[] }> {
  return requestJson('/api/integrations/reservations', { directorCode });
}

export function syncLocalReservationsApi(
  appointments: readonly ReservationAppointment[],
  directorCode: string | null,
): Promise<{ ok: boolean; count: number }> {
  return requestJson('/api/integrations/reservations/sync', {
    method: 'POST',
    body: { appointments },
    directorCode,
  });
}

export function testReservationConnectionApi(
  directorCode: string | null,
): Promise<{ ok: boolean; source: ReservationMode; message: string; sampleCount: number }> {
  return requestJson('/api/integrations/reservations/test', {
    method: 'POST',
    directorCode,
  });
}

export function resendLeaveNotificationApi(
  requestId: string,
  adminPin: string | null,
): Promise<{ notification: ApprovalNotification }> {
  return requestJson(`/api/leave-requests/${encodeURIComponent(requestId)}/notify`, {
    method: 'POST',
    adminPin,
  });
}

export function testApprovalNotificationApi(
  directorCode: string | null,
): Promise<{ ok: boolean; channel: ApprovalChannelMode; message: string }> {
  return requestJson('/api/integrations/notifications/test', {
    method: 'POST',
    directorCode,
  });
}

export function fetchReservationBlocks(
  month?: YearMonth,
): Promise<{ blocks: readonly ReservationStaffBlock[] }> {
  const query = month ? `?month=${encodeURIComponent(month)}` : '';
  return requestJson(`/api/integrations/reservations/blocks${query}`);
}

export function resyncReservationBlockApi(
  blockId: string,
  adminPin: string | null,
): Promise<{ block: ReservationStaffBlock }> {
  return requestJson(`/api/integrations/reservations/blocks/${encodeURIComponent(blockId)}/resync`, {
    method: 'POST',
    adminPin,
  });
}

export function fetchCurrentQr(): Promise<QrCurrentPayload> {
  return requestJson('/api/qr/current');
}

export function fetchQrSession(token: string): Promise<QrSessionPayload> {
  return requestJson(`/api/qr/session?token=${encodeURIComponent(token)}`);
}

export function punchWithQrApi(payload: {
  token: string;
  staffId: StaffId;
  action: PunchAction;
  pin?: string;
}): Promise<AttendanceRecordWithMetrics> {
  return requestJson('/api/qr/punch', {
    method: 'POST',
    body: payload,
  });
}
