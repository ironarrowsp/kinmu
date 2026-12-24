import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ZodError } from 'zod';
import { buildDailyDetailCsv, buildMonthlySummaryCsv } from '../shared/domain/csv.ts';
import {
  attendanceCorrectionSchema,
  attendanceRecordIdSchema,
  createStaffSchema,
  punchRequestSchema,
  staffIdSchema,
  updateSettingsSchema,
  updateStaffSchema,
  verifyAdminPinSchema,
  yearMonthSchema,
} from '../shared/domain/schemas.ts';
import { toJstDate, toJstYearMonth } from '../shared/domain/time.ts';
import type { BootstrapPayload, IsoTimestamp } from '../shared/domain/types.ts';
import {
  correctAttendance,
  createStaff,
  DomainError,
  getMonthlySummaries,
  getRawRecordsByMonth,
  getRecordsForDate,
  getSettings,
  listAttendanceByMonth,
  listAuditLogs,
  listStaff,
  punchAttendance,
  requireAdminAccess,
  updateSettings,
  updateStaff,
  verifyAdminPin,
} from './repository.ts';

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
      sendError(res, 500, 'INTERNAL_ERROR', 'サーバー内部エラーが発生しました。');
    }
  });
}
