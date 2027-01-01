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
  qrPunchRequestSchema,
  staffIdSchema,
  syncReservationsSchema,
  updateSettingsSchema,
  updateStaffSchema,
  verifyAdminPinSchema,
  verifyDirectorCodeSchema,
  yearMonthSchema,
} from '../shared/domain/schemas.ts';
import { toJstDate, toJstYearMonth } from '../shared/domain/time.ts';
import { LEAVE_TYPES, type BootstrapPayload, type IsoTimestamp } from '../shared/domain/types.ts';
import { z } from 'zod';
import {
  cancelLeaveRequest,
  checkStaffBookable,
  correctAttendance,
  createLeaveRequest,
  createStaff,
  decideLeaveRequest,
  DomainError,
  getMonthlySummaries,
  getPublicSettings,
  getRawRecordsByMonth,
  getRecordsForDate,
  getSettings,
  getSettingsWithSecrets,
  grantPaidLeave,
  issueCurrentQr,
  listAttendanceByMonth,
  listAuditLogs,
  listLeaveCalendar,
  listLeaveRequests,
  listLocalReservations,
  listPaidLeaveLedger,
  listPaidLeaveOverview,
  listReservationBlocks,
  listStaff,
  precheckLeaveRequest,
  punchAttendance,
  punchWithQr,
  requireAdminAccess,
  requireDirectorAccess,
  resendLeaveNotification,
  retryReservationBlockSync,
  syncLocalReservations,
  updateSettings,
  updateStaff,
  verifyAdminPin,
  verifyDirectorCode,
  verifyQrSession,
} from './repository.ts';
import {
  replyLineMessage,
  sendTestApprovalNotification,
  verifyLineSignature,
  verifySlackSignature,
} from './notificationAdapter.ts';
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

function readRawBody(req: IncomingMessage): Promise<string> {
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
      resolvePromise(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (error) => {
      rejectPromise(error);
    });
  });
}

function parseJsonOrThrow(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new DomainError('VALIDATION_ERROR', 400, 'JSON形式が正しくありません。');
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const raw = await readRawBody(req);
  if (!raw.trim()) {
    return {};
  }
  return parseJsonOrThrow(raw);
}

const slackPayloadSchema = z.object({
  user: z.object({ username: z.string().optional(), name: z.string().optional() }).optional(),
  actions: z.array(
    z.object({
      action_id: z.string(),
      value: z.string().optional(),
    }),
  ),
});

const lineWebhookSchema = z.object({
  events: z.array(
    z.object({
      type: z.string(),
      replyToken: z.string().optional(),
      postback: z.object({ data: z.string() }).optional(),
    }),
  ),
});

function getHeaderPin(req: IncomingMessage): string | undefined {
  const header = req.headers['x-admin-pin'];
  if (typeof header === 'string') return header;
  return undefined;
}

function getHeaderDirectorCode(req: IncomingMessage): string | undefined {
  const header = req.headers['x-director-code'];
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
  readonly lineApiBaseUrl?: string;
}

export function createServerApp(options: ServerAppOptions): Server {
  const { db, staticDir, lineApiBaseUrl } = options;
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
      const directorCodeHeader = getHeaderDirectorCode(req);

      if (method === 'GET' && pathname === '/api/bootstrap') {
        const settings = getSettings(db);
        const publicSettings = getPublicSettings(db);
        const staff = listStaff(db, { activeOnly: true });
        const todayRecords = getRecordsForDate(db, today, settings, today, now);
        const payload: BootstrapPayload = {
          settings: publicSettings,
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

      if (method === 'POST' && pathname === '/api/director/verify-code') {
        const body = verifyDirectorCodeSchema.parse(await readJsonBody(req));
        if (!verifyDirectorCode(db, body.code)) {
          sendError(res, 401, 'UNAUTHORIZED', '院長コードが正しくありません。');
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

      if (method === 'GET' && pathname === '/api/qr/current') {
        const envPort = Number(process.env.PORT ?? 3001);
        let fallbackPort = Number.isInteger(envPort) && envPort > 0 ? envPort : 3001;
        if (req.headers.host) {
          try {
            const hostPort = Number(new URL(`http://${req.headers.host}`).port);
            if (Number.isInteger(hostPort) && hostPort > 0) fallbackPort = hostPort;
          } catch {
            fallbackPort = Number.isInteger(envPort) && envPort > 0 ? envPort : 3001;
          }
        }
        sendJson(res, 200, issueCurrentQr(db, now, fallbackPort));
        return;
      }

      if (method === 'GET' && pathname === '/api/qr/session') {
        const rawToken = url.searchParams.get('token') ?? '';
        const token = z
          .string()
          .min(1, 'QRトークンが指定されていません。')
          .max(300, 'QRトークンが長すぎます。')
          .parse(rawToken);
        sendJson(res, 200, verifyQrSession(db, token, now));
        return;
      }

      if (method === 'POST' && pathname === '/api/qr/punch') {
        const body = qrPunchRequestSchema.parse(await readJsonBody(req));
        const result = punchWithQr(db, body, now);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/attendance') {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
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
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const body = attendanceCorrectionSchema.parse(await readJsonBody(req));
        const result = await correctAttendance(db, body, now);
        sendJson(res, 200, result);
        return;
      }

      const auditMatch = pathname.match(/^\/api\/attendance\/([^/]+)\/audit$/);
      if (method === 'GET' && auditMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const recordId = attendanceRecordIdSchema.parse(decodeURIComponent(auditMatch[1]));
        const logs = listAuditLogs(db, recordId);
        sendJson(res, 200, { logs });
        return;
      }

      if (method === 'GET' && pathname === '/api/summary') {
        requireDirectorAccess(db, directorCodeHeader);
        const monthParam = url.searchParams.get('month') ?? toJstYearMonth(today);
        const month = yearMonthSchema.parse(monthParam);
        const settings = getSettings(db);
        const summaries = getMonthlySummaries(db, month, settings, today, now);
        sendJson(res, 200, { month, summaries });
        return;
      }

      if (method === 'GET' && pathname === '/api/export/csv') {
        requireDirectorAccess(db, directorCodeHeader);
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
        requireDirectorAccess(db, directorCodeHeader);
        const staff = listStaff(db);
        sendJson(res, 200, { staff });
        return;
      }

      if (method === 'POST' && pathname === '/api/staff') {
        requireDirectorAccess(db, directorCodeHeader);
        const body = createStaffSchema.parse(await readJsonBody(req));
        const created = createStaff(db, body, now);
        sendJson(res, 201, { staff: created });
        return;
      }

      const staffMatch = pathname.match(/^\/api\/staff\/([^/]+)$/);
      if (method === 'PATCH' && staffMatch?.[1]) {
        requireDirectorAccess(db, directorCodeHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(staffMatch[1]));
        const body = updateStaffSchema.parse(await readJsonBody(req));
        const updated = updateStaff(db, staffId, body, now);
        sendJson(res, 200, { staff: updated });
        return;
      }

      if (method === 'GET' && pathname === '/api/settings') {
        requireDirectorAccess(db, directorCodeHeader);
        const settings = getSettings(db);
        sendJson(res, 200, { settings });
        return;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        requireDirectorAccess(db, directorCodeHeader);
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

      if (method === 'GET' && pathname === '/api/leave-calendar') {
        const monthParam = url.searchParams.get('month') ?? toJstYearMonth(today);
        const month = yearMonthSchema.parse(monthParam);
        const entries = listLeaveCalendar(db, month);
        sendJson(res, 200, { month, entries });
        return;
      }

      if (method === 'GET' && pathname === '/api/leave-requests') {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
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
        const created = await createLeaveRequest(db, body, today, now, lineApiBaseUrl);
        sendJson(res, 201, created);
        return;
      }

      const notifyMatch = pathname.match(/^\/api\/leave-requests\/([^/]+)\/notify$/);
      if (method === 'POST' && notifyMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const requestId = leaveRequestIdSchema.parse(decodeURIComponent(notifyMatch[1]));
        const notification = await resendLeaveNotification(
          db,
          requestId,
          today,
          now,
          lineApiBaseUrl,
        );
        sendJson(res, 200, { notification });
        return;
      }

      const decideMatch = pathname.match(/^\/api\/leave-requests\/([^/]+)\/decide$/);
      if (method === 'POST' && decideMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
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
        const adminAuthorized =
          !settings.adminPinEnabled ||
          verifyAdminPin(db, adminPinHeader ?? '') ||
          verifyDirectorCode(db, directorCodeHeader ?? '');
        const request = await cancelLeaveRequest(db, requestId, {
          adminAuthorized,
          staffPin: body.pin,
          today,
          now,
        });
        sendJson(res, 200, { request });
        return;
      }

      if (method === 'GET' && pathname === '/api/paid-leave/overview') {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const yearParam = url.searchParams.get('year') ?? today.slice(0, 4);
        const year = z.string().regex(/^\d{4}$/, '年は YYYY 形式で指定してください').parse(yearParam);
        const items = listPaidLeaveOverview(db, year);
        sendJson(res, 200, { year, items });
        return;
      }

      const ledgerMatch = pathname.match(/^\/api\/staff\/([^/]+)\/paid-leave\/ledger$/);
      if (method === 'GET' && ledgerMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(ledgerMatch[1]));
        const entries = listPaidLeaveLedger(db, staffId);
        sendJson(res, 200, { entries });
        return;
      }

      const grantMatch = pathname.match(/^\/api\/staff\/([^/]+)\/paid-leave\/grant$/);
      if (method === 'POST' && grantMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const staffId = staffIdSchema.parse(decodeURIComponent(grantMatch[1]));
        const body = grantPaidLeaveSchema.parse(await readJsonBody(req));
        const result = grantPaidLeave(db, staffId, body, now);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/integrations/reservations') {
        requireDirectorAccess(db, directorCodeHeader);
        const appointments = listLocalReservations(db);
        sendJson(res, 200, { appointments });
        return;
      }

      if (method === 'POST' && pathname === '/api/integrations/reservations/sync') {
        requireDirectorAccess(db, directorCodeHeader);
        const body = syncReservationsSchema.parse(await readJsonBody(req));
        const count = syncLocalReservations(db, body, now);
        sendJson(res, 200, { ok: true, count });
        return;
      }

      if (method === 'POST' && pathname === '/api/integrations/reservations/test') {
        requireDirectorAccess(db, directorCodeHeader);
        const { settings, reservationApiToken } = getSettingsWithSecrets(db);
        const result = await testReservationConnection({
          db,
          settings,
          apiToken: reservationApiToken,
          today,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/integrations/reservations/blocks') {
        const monthParam = url.searchParams.get('month');
        const dateParam = url.searchParams.get('date');
        const staffCodeParam = url.searchParams.get('staffCode');
        const blocks = listReservationBlocks(db, {
          month: monthParam ? yearMonthSchema.parse(monthParam) : undefined,
          date: dateParam ? isoDateSchema.parse(dateParam) : undefined,
          staffCode: staffCodeParam ?? undefined,
        });
        sendJson(res, 200, { blocks });
        return;
      }

      if (method === 'GET' && pathname === '/api/integrations/reservations/availability') {
        const dateParam = url.searchParams.get('date');
        const staffCodeParam = url.searchParams.get('staffCode');
        const date = isoDateSchema.parse(dateParam);
        const staffCode = z.string().trim().min(1).max(40).parse(staffCodeParam);
        sendJson(res, 200, checkStaffBookable(db, date, staffCode));
        return;
      }

      const resyncMatch = pathname.match(
        /^\/api\/integrations\/reservations\/blocks\/([^/]+)\/resync$/,
      );
      if (method === 'POST' && resyncMatch?.[1]) {
        requireAdminAccess(db, adminPinHeader, directorCodeHeader);
        const blockId = decodeURIComponent(resyncMatch[1]);
        const block = await retryReservationBlockSync(db, blockId, now);
        sendJson(res, 200, { block });
        return;
      }

      if (method === 'POST' && pathname === '/api/integrations/notifications/test') {
        requireDirectorAccess(db, directorCodeHeader);
        const { settings, notificationSecrets } = getSettingsWithSecrets(db);
        const result = await sendTestApprovalNotification({
          settings,
          secrets: notificationSecrets,
          lineApiBaseUrl,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && pathname === '/api/webhooks/slack/actions') {
        const { notificationSecrets } = getSettingsWithSecrets(db);
        const signingSecret = notificationSecrets.slackSigningSecret;
        if (!signingSecret) {
          sendError(res, 503, 'NOT_CONFIGURED', 'Slack Signing Secretが設定されていません。');
          return;
        }
        const rawBody = await readRawBody(req);
        const timestampHeader =
          typeof req.headers['x-slack-request-timestamp'] === 'string'
            ? req.headers['x-slack-request-timestamp']
            : undefined;
        const signatureHeader =
          typeof req.headers['x-slack-signature'] === 'string'
            ? req.headers['x-slack-signature']
            : undefined;
        if (
          !verifySlackSignature({
            signingSecret,
            timestampHeader,
            signatureHeader,
            rawBody,
            nowMs: Date.parse(now),
          })
        ) {
          sendError(res, 401, 'UNAUTHORIZED', 'Slack署名の検証に失敗しました。');
          return;
        }

        const params = new URLSearchParams(rawBody);
        const payloadRaw = params.get('payload');
        if (!payloadRaw) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Slack payloadが見つかりません。');
          return;
        }
        const payload = slackPayloadSchema.parse(parseJsonOrThrow(payloadRaw));
        const action = payload.actions[0];
        if (!action || !action.value) {
          sendError(res, 400, 'VALIDATION_ERROR', 'アクション情報が不足しています。');
          return;
        }
        const decision =
          action.action_id === 'kinmu_leave_approve'
            ? 'approve'
            : action.action_id === 'kinmu_leave_reject'
              ? 'reject'
              : null;
        if (!decision) {
          sendError(res, 400, 'VALIDATION_ERROR', '未対応のアクションです。');
          return;
        }
        const requestId = leaveRequestIdSchema.parse(action.value);
        const actorName = payload.user?.name || payload.user?.username || 'Slack管理者';
        const updated = await decideLeaveRequest(
          db,
          requestId,
          { decision, actor: `${actorName}(Slack)`, decisionNote: 'Slackから操作' },
          today,
          now,
        );
        sendJson(res, 200, {
          replace_original: false,
          text: `${updated.staff.name}さんの${updated.request.targetDate}の休暇申請を${
            decision === 'approve' ? '承認' : '却下'
          }しました（操作者: ${actorName}）。`,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/webhooks/line') {
        const { notificationSecrets } = getSettingsWithSecrets(db);
        const channelSecret = notificationSecrets.lineChannelSecret;
        if (!channelSecret) {
          sendError(res, 503, 'NOT_CONFIGURED', 'LINE Channel Secretが設定されていません。');
          return;
        }
        const rawBody = await readRawBody(req);
        const signatureHeader =
          typeof req.headers['x-line-signature'] === 'string'
            ? req.headers['x-line-signature']
            : undefined;
        if (
          !verifyLineSignature({
            channelSecret,
            signatureHeader,
            rawBody,
          })
        ) {
          sendError(res, 401, 'UNAUTHORIZED', 'LINE署名の検証に失敗しました。');
          return;
        }

        const body = lineWebhookSchema.parse(parseJsonOrThrow(rawBody));
        let processed = 0;
        for (const event of body.events) {
          if (event.type !== 'postback' || !event.postback?.data) continue;
          const postbackParams = new URLSearchParams(event.postback.data);
          const actionParam = postbackParams.get('action');
          const requestIdParam = postbackParams.get('requestId');
          if (
            (actionParam !== 'approve' && actionParam !== 'reject') ||
            !requestIdParam
          ) {
            continue;
          }
          const requestId = leaveRequestIdSchema.parse(requestIdParam);
          let replyText: string;
          try {
            const updated = await decideLeaveRequest(
              db,
              requestId,
              {
                decision: actionParam,
                actor: 'LINE管理者',
                decisionNote: 'LINEから操作',
              },
              today,
              now,
            );
            replyText = `${updated.staff.name}さんの${updated.request.targetDate}の休暇申請を${
              actionParam === 'approve' ? '承認' : '却下'
            }しました。`;
            processed += 1;
          } catch (error) {
            if (!(error instanceof DomainError)) {
              process.stderr.write(`LINE webhook event error for ${requestId}: ${String(error)}\n`);
            }
            replyText =
              error instanceof DomainError
                ? error.message
                : '休暇申請の更新に失敗しました。';
          }
          if (event.replyToken && notificationSecrets.lineChannelAccessToken) {
            await replyLineMessage({
              channelAccessToken: notificationSecrets.lineChannelAccessToken,
              replyToken: event.replyToken,
              text: replyText,
              lineApiBaseUrl,
            });
          }
        }
        sendJson(res, 200, { ok: true, processed });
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
