import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ZodError } from 'zod';
import { buildDailyDetailCsv, buildMonthlySummaryCsv } from '../shared/domain/csv.ts';
import {
  attendanceCorrectionSchema,
  attendanceRecordIdSchema,
  cancelLeaveRequestSchema,
  createLeaveRequestSchema,
  createStaffSchema,
  decideLeaveRequestSchema,
  grantPaidLeaveSchema,
  isoDateSchema,
  leaveRequestIdSchema,
  punchRequestSchema,
  staffIdSchema,
  syncReservationsSchema,
  updateSettingsSchema,
  updateStaffSchema,
  verifyAdminPinSchema,
  yearMonthSchema,
} from '../shared/domain/schemas.ts';
import { toJstDate, toJstYearMonth } from '../shared/domain/time.ts';
import { LEAVE_TYPES, type BootstrapPayload, type IsoTimestamp } from '../shared/domain/types.ts';
import { z } from 'zod';
import {
  cancelLeaveRequest,
  correctAttendance,
  createLeaveRequest,
  createStaff,
  decideLeaveRequest,
  DomainError,
  getMonthlySummaries,
  getRawRecordsByMonth,
  getRecordsForDate,
  getSettings,
  getSettingsWithToken,
  grantPaidLeave,
  listAttendanceByMonth,
  listAuditLogs,
  listLeaveRequests,
  listLocalReservations,
  listPaidLeaveLedger,
  listPaidLeaveOverview,
  listStaff,
  precheckLeaveRequest,
  punchAttendance,
  requireAdminAccess,
  syncLocalReservations,
  updateSettings,
  updateStaff,
  verifyAdminPin,
} from './repository.ts';
import { testReservationConnection } from './reservationAdapter.ts';

const MAX_BODY_BYTES = 1024 * 1024;

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        rejectPromise(new DomainError('VALIDATION_ERROR', 413, 'リクエストサイズが大きすぎます。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(raw));
      } catch {
        rejectPromise(
          new DomainError('VALIDATION_ERROR', 400, 'JSON形式が正しくありません。'),
        );
      }
    });

    req.on('error', (error) => {
      rejectPromise(error);
    });
  });
}

function getHeaderPin(req: IncomingMessage): string | undefined {
  const header = req.headers['x-admin-pin'];
  if (typeof header === 'string') return header;
  return undefined;
}

function serveStaticFile(staticDir: string, pathname: string, res: ServerResponse): boolean {
  const resolvedRoot = resolve(staticDir);
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(resolvedRoot, relativePath);

  if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${sep}`)) {
    return false;
  }

  let filePath = candidate;
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    if (extname(pathname) !== '') return false;
    filePath = join(resolvedRoot, 'index.html');
    if (!existsSync(filePath)) return false;
  }

  const ext = extname(filePath);
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const content = readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(content);
  return true;
}

export interface ServerAppOptions {
  readonly db: DatabaseSync;
  readonly staticDir?: string;
  readonly clock?: () => IsoTimestamp;
}

export function createServerApp(options: ServerAppOptions): Server {
  const { db, staticDir } = options;
  const clock = options.clock ?? (() => new Date().toISOString() as IsoTimestamp);

  return createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    try {
      if (!pathname.startsWith('/api/')) {
        if (staticDir && serveStaticFile(staticDir, pathname, res)) {
          return;
        }
        sendError(res, 404, 'NOT_FOUND', 'ページが見つかりません。');
        return;
      }

      const now = clock();
      const today = toJstDate(now);
      const adminPinHeader = getHeaderPin(req);

      if (method === 'GET' && pathname === '/api/bootstrap') {
        const settings = getSettings(db);
        const staff = listStaff(db, { activeOnly: true });
        const todayRecords = getRecordsForDate(db, today, settings, today, now);
        const payload: BootstrapPayload = {
          settings,
          staff,
          today,
          now,
          todayRecords,
        };
        sendJson(res, 200, payload);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/verify-pin') {
        const body = verifyAdminPinSchema.parse(await readJsonBody(req));
        if (!verifyAdminPin(db, body.pin)) {
          sendError(res, 401, 'UNAUTHORIZED', '管理者PINが正しくありません。');
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'POST' && pathname === '/api/punch') {
        const body = punchRequestSchema.parse(await readJsonBody(req));
        const result = punchAttendance(db, body, now);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/attendance') {
        requireAdminAccess(db, adminPinHeader);
        const monthParam = url.searchParams.get('month') ?? toJstYearMonth(today);
        const month = yearMonthSchema.parse(monthParam);
        const staffIdParam = url.searchParams.get('staffId');
        const staffId = staffIdParam ? staffIdSchema.parse(staffIdParam) : undefined;
        const settings = getSettings(db);
        const items = listAttendanceByMonth(db, month, staffId, settings, today, now);
        sendJson(res, 200, { month, items });
        return;
      }

      if (method === 'PUT' && pathname === '/api/attendance/correct') {
        requireAdminAccess(db, adminPinHeader);
        const body = attendanceCorrectionSchema.parse(await readJsonBody(req));
        const result = correctAttendance(db, body, now);
        sendJson(res, 200, result);
        return;
      }

      const auditMatch = pathname.match(/^\/api\/attendance\/([^/]+)\/audit$/);
      if (method === 'GET' && auditMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader);
        const recordId = attendanceRecordIdSchema.parse(decodeURIComponent(auditMatch[1]));
        const logs = listAuditLogs(db, recordId);
        sendJson(res, 200, { logs });
        return;
      }

      if (method === 'GET' && pathname === '/api/summary') {
        requireAdminAccess(db, adminPinHeader);
        const monthParam = url.searchParams.get('month') ?? toJstYearMonth(today);
        const month = yearMonthSchema.parse(monthParam);
        const settings = getSettings(db);
        const summaries = getMonthlySummaries(db, month, settings, today, now);
        sendJson(res, 200, { month, summaries });
        return;
      }

      if (method === 'GET' && pathname === '/api/export/csv') {
        requireAdminAccess(db, adminPinHeader);
        const monthParam = url.searchParams.get('month') ?? toJstYearMonth(today);
        const month = yearMonthSchema.parse(monthParam);
        const type = url.searchParams.get('type') === 'daily' ? 'daily' : 'summary';
        const settings = getSettings(db);

        let csvContent: string;
        let filename: string;
        if (type === 'summary') {
          const summaries = getMonthlySummaries(db, month, settings, today, now);
          csvContent = buildMonthlySummaryCsv(summaries, month);
          filename = `kinmu-summary-${month}.csv`;
        } else {
          const records = getRawRecordsByMonth(db, month);
          const staffList = listStaff(db);
          const staffMap = new Map(staffList.map((member) => [member.id, member]));
          csvContent = buildDailyDetailCsv(records, staffMap, settings, today, now);
          filename = `kinmu-daily-${month}.csv`;
        }

        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(csvContent);
        return;
      }

      if (method === 'GET' && pathname === '/api/staff') {
        requireAdminAccess(db, adminPinHeader);
        const staff = listStaff(db);
        sendJson(res, 200, { staff });
        return;
      }

      if (method === 'POST' && pathname === '/api/staff') {
        requireAdminAccess(db, adminPinHeader);
        const body = createStaffSchema.parse(await readJsonBody(req));
        const created = createStaff(db, body, now);
        sendJson(res, 201, { staff: created });
        return;
      }

      const staffMatch = pathname.match(/^\/api\/staff\/([^/]+)$/);
      if (method === 'PATCH' && staffMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(staffMatch[1]));
        const body = updateStaffSchema.parse(await readJsonBody(req));
        const updated = updateStaff(db, staffId, body, now);
        sendJson(res, 200, { staff: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/settings') {
        requireAdminAccess(db, adminPinHeader);
        const settings = getSettings(db);
        sendJson(res, 200, { settings });
        return;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        requireAdminAccess(db, adminPinHeader);
        const body = updateSettingsSchema.parse(await readJsonBody(req));
        const settings = updateSettings(db, body, now);
        sendJson(res, 200, { settings });
        return;
      }

      if (method === 'GET' && pathname === '/api/leave-requests/check') {
        const staffIdParam = url.searchParams.get('staffId');
        const dateParam = url.searchParams.get('date');
        const leaveTypeParam = url.searchParams.get('leaveType') ?? 'paid_leave';
        const excludeIdParam = url.searchParams.get('excludeRequestId');
        const staffId = staffIdSchema.parse(staffIdParam);
        const targetDate = isoDateSchema.parse(dateParam);
        const leaveType = z.enum(LEAVE_TYPES).parse(leaveTypeParam);
        const excludeRequestId = excludeIdParam
          ? leaveRequestIdSchema.parse(excludeIdParam)
          : undefined;
        const precheck = await precheckLeaveRequest(db, {
          staffId,
          targetDate,
          leaveType,
          today,
          excludeRequestId,
        });
        sendJson(res, 200, { precheck });
        return;
      }

      if (method === 'GET' && pathname === '/api/leave-requests') {
        const statusParam = url.searchParams.get('status') ?? 'all';
        const statusFilter = z
          .enum(['all', 'pending', 'approved', 'rejected', 'cancelled'])
          .parse(statusParam);
        const items = await listLeaveRequests(db, { statusFilter, today });
        sendJson(res, 200, { items });
        return;
      }

      if (method === 'POST' && pathname === '/api/leave-requests') {
        const body = createLeaveRequestSchema.parse(await readJsonBody(req));
        const created = await createLeaveRequest(db, body, today, now);
        sendJson(res, 201, created);
        return;
      }

      const decideMatch = pathname.match(/^\/api\/leave-requests\/([^/]+)\/decide$/);
      if (method === 'POST' && decideMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader);
        const requestId = leaveRequestIdSchema.parse(decodeURIComponent(decideMatch[1]));
        const body = decideLeaveRequestSchema.parse(await readJsonBody(req));
        const updated = await decideLeaveRequest(db, requestId, body, today, now);
        sendJson(res, 200, updated);
        return;
      }

      const cancelMatch = pathname.match(/^\/api\/leave-requests\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch?.[1]) {
        const requestId = leaveRequestIdSchema.parse(decodeURIComponent(cancelMatch[1]));
        const body = cancelLeaveRequestSchema.parse(await readJsonBody(req));
        const settings = getSettings(db);
        const adminAuthorized = !settings.adminPinEnabled || verifyAdminPin(db, adminPinHeader ?? '');
        const request = cancelLeaveRequest(db, requestId, {
          adminAuthorized,
          staffPin: body.pin,
          today,
          now,
        });
        sendJson(res, 200, { request });
        return;
      }

      if (method === 'GET' && pathname === '/api/paid-leave/overview') {
        const yearParam = url.searchParams.get('year') ?? today.slice(0, 4);
        const year = z.string().regex(/^\d{4}$/, '年は YYYY 形式で指定してください').parse(yearParam);
        const items = listPaidLeaveOverview(db, year);
        sendJson(res, 200, { year, items });
        return;
      }

      const ledgerMatch = pathname.match(/^\/api\/staff\/([^/]+)\/paid-leave\/ledger$/);
      if (method === 'GET' && ledgerMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(ledgerMatch[1]));
        const entries = listPaidLeaveLedger(db, staffId);
        sendJson(res, 200, { entries });
        return;
      }

      const grantMatch = pathname.match(/^\/api\/staff\/([^/]+)\/paid-leave\/grant$/);
      if (method === 'POST' && grantMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(grantMatch[1]));
        const body = grantPaidLeaveSchema.parse(await readJsonBody(req));
        const result = grantPaidLeave(db, staffId, body, now);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/integrations/reservations') {
        requireAdminAccess(db, adminPinHeader);
        const appointments = listLocalReservations(db);
        sendJson(res, 200, { appointments });
        return;
      }

      if (method === 'POST' && pathname === '/api/integrations/reservations/sync') {
        requireAdminAccess(db, adminPinHeader);
        const body = syncReservationsSchema.parse(await readJsonBody(req));
        const count = syncLocalReservations(db, body, now);
        sendJson(res, 200, { ok: true, count });
        return;
      }

      if (method === 'POST' && pathname === '/api/integrations/reservations/test') {
        requireAdminAccess(db, adminPinHeader);
        const { settings, reservationApiToken } = getSettingsWithToken(db);
        const result = await testReservationConnection({
          db,
          settings,
          apiToken: reservationApiToken,
          today,
        });
        sendJson(res, 200, result);
        return;
      }

      sendError(res, 404, 'NOT_FOUND', '指定されたAPIが見つかりません。');
    } catch (error) {
      if (error instanceof DomainError) {
        sendError(res, error.status, error.code, error.message);
        return;
      }
      if (error instanceof ZodError) {
        const firstIssue = error.issues[0];
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          firstIssue?.message ?? '入力内容が正しくありません。',
        );
        return;
      }
      process.stderr.write(`kinmu server error on ${method} ${pathname}: ${String(error)}\n`);
      sendError(res, 500, 'INTERNAL_ERROR', 'サーバー内部エラーが発生しました。');
    }
  });
}
