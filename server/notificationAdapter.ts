import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  LEAVE_TYPE_LABELS,
  STAFF_ROLE_LABELS,
  type ApprovalChannelMode,
  type ApprovalDeliveryStatus,
  type ApprovalNotification,
  type ApprovalNotificationId,
  type ClinicSettings,
  type IsoTimestamp,
  type LeavePrecheckResult,
  type LeaveRequest,
  type Staff,
} from '../shared/domain/types.ts';

export interface NotificationSecrets {
  readonly slackSigningSecret: string | null;
  readonly lineChannelAccessToken: string | null;
  readonly lineChannelSecret: string | null;
}

const DEFAULT_LINE_API_BASE = 'https://api.line.me';

function normalizeLineBase(lineApiBaseUrl: string | undefined): string {
  return (lineApiBaseUrl ?? DEFAULT_LINE_API_BASE).replace(/\/+$/, '');
}

function describeSendError(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'タイムアウト（5秒）';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'ネットワークエラー';
}

async function postJson(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
): Promise<{ ok: true } | { ok: false; status?: number; detail: string }> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return { ok: false, status: response.status, detail: `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: describeSendError(error) };
  }
}

function timingSafeMatchString(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function computeSlackSignature(
  signingSecret: string,
  timestamp: string,
  rawBody: string,
): string {
  const baseString = `v0:${timestamp}:${rawBody}`;
  const digest = createHmac('sha256', signingSecret).update(baseString, 'utf8').digest('hex');
  return `v0=${digest}`;
}

export function verifySlackSignature(params: {
  signingSecret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  nowMs?: number;
}): boolean {
  const { signingSecret, timestampHeader, signatureHeader, rawBody } = params;
  if (!timestampHeader || !signatureHeader) return false;
  const parsedTs = Number(timestampHeader);
  if (!Number.isFinite(parsedTs)) return false;
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSec - parsedTs) > 300) return false;
  const expected = computeSlackSignature(signingSecret, timestampHeader, rawBody);
  return timingSafeMatchString(signatureHeader, expected);
}

export function computeLineSignature(channelSecret: string, rawBody: string): string {
  return createHmac('sha256', channelSecret).update(rawBody, 'utf8').digest('base64');
}

export function verifyLineSignature(params: {
  channelSecret: string;
  signatureHeader: string | undefined;
  rawBody: string;
}): boolean {
  if (!params.signatureHeader) return false;
  const expected = computeLineSignature(params.channelSecret, params.rawBody);
  return timingSafeMatchString(params.signatureHeader, expected);
}

function formatWarningLines(precheck: LeavePrecheckResult): string[] {
  const lines: string[] = [];
  for (const warning of precheck.warnings) {
    if (warning.kind === 'patient_appointments') {
      const detail = warning.appointments
        .map((apt) => `${apt.startTime}〜${apt.endTime} ${apt.patientName}様(${apt.treatment})`)
        .join(' / ');
      lines.push(`【警告】担当患者の予約 ${warning.count}件: ${detail}`);
    } else if (warning.kind === 'understaffed_total') {
      lines.push(
        `【警告】スタッフ不足: 出勤予定 ${warning.remainingCount}名 / 最低基準 ${warning.minimumRequired}名`,
      );
    } else if (warning.kind === 'understaffed_role') {
      lines.push(
        `【警告】${STAFF_ROLE_LABELS[warning.role]}不足: 残り ${warning.remainingCount}名 / 最低基準 ${warning.minimumRequired}名`,
      );
    } else if (warning.kind === 'reservation_sync_unavailable') {
      lines.push(`【警告】予約確認失敗: ${warning.message}`);
    }
  }
  return lines;
}

export function formatLeaveNotificationText(
  request: LeaveRequest,
  staff: Staff,
  precheck: LeavePrecheckResult,
): string {
  const lines = [
    `【有給・休暇申請】${staff.name}（${STAFF_ROLE_LABELS[staff.role]}）`,
    `希望日: ${request.targetDate}（${request.daysInAdvanceAtSubmit}日前申請）`,
    `種別: ${LEAVE_TYPE_LABELS[request.leaveType]}`,
    ...(request.reason ? [`理由: ${request.reason}`] : []),
    `当日出勤予定: ${precheck.remainingStaffCount}名 / 全${precheck.totalActiveStaff}名`,
  ];
  const warningLines = formatWarningLines(precheck);
  if (warningLines.length > 0) {
    lines.push(...warningLines);
  } else {
    lines.push('確認事項: 予約・人員の警告なし');
  }
  return lines.join('\n');
}

export function buildSlackApprovalPayload(
  request: LeaveRequest,
  staff: Staff,
  precheck: LeavePrecheckResult,
): Record<string, unknown> {
  const summaryText = formatLeaveNotificationText(request, staff, precheck);
  return {
    text: `【有給・休暇申請】${staff.name} (${request.targetDate})`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: '有給・休暇申請（承認待ち）',
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: summaryText,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'kinmu_leave_approve',
            style: 'primary',
            text: { type: 'plain_text', text: '承認する' },
            value: request.id,
          },
          {
            type: 'button',
            action_id: 'kinmu_leave_reject',
            style: 'danger',
            text: { type: 'plain_text', text: '却下する' },
            value: request.id,
          },
        ],
      },
    ],
  };
}

export function buildLineApprovalPayload(
  to: string,
  request: LeaveRequest,
  staff: Staff,
  precheck: LeavePrecheckResult,
): Record<string, unknown> {
  const summaryText = formatLeaveNotificationText(request, staff, precheck);
  return {
    to,
    messages: [
      {
        type: 'flex',
        altText: `【有給・休暇申請】${staff.name} (${request.targetDate})`,
        contents: {
          type: 'bubble',
          header: {
            type: 'box',
            layout: 'vertical',
            contents: [
              {
                type: 'text',
                text: '有給・休暇申請（承認待ち）',
                weight: 'bold',
                size: 'md',
                color: '#0F766E',
              },
            ],
          },
          body: {
            type: 'box',
            layout: 'vertical',
            contents: [
              {
                type: 'text',
                text: summaryText,
                wrap: true,
                size: 'sm',
                color: '#0F172A',
              },
            ],
          },
          footer: {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              {
                type: 'button',
                style: 'primary',
                color: '#0F766E',
                action: {
                  type: 'postback',
                  label: '承認する',
                  data: `action=approve&requestId=${encodeURIComponent(request.id)}`,
                },
              },
              {
                type: 'button',
                style: 'secondary',
                action: {
                  type: 'postback',
                  label: '却下する',
                  data: `action=reject&requestId=${encodeURIComponent(request.id)}`,
                },
              },
            ],
          },
        },
      },
    ],
  };
}

function recordNotification(params: {
  db: DatabaseSync;
  leaveRequestId: LeaveRequest['id'];
  channel: Exclude<ApprovalChannelMode, 'none'>;
  deliveryStatus: ApprovalDeliveryStatus;
  summaryText: string;
  payload: unknown;
  errorMessage: string | null;
  now: IsoTimestamp;
}): ApprovalNotification {
  const id = `notif-${randomUUID()}` as ApprovalNotificationId;
  params.db
    .prepare(
      `INSERT INTO approval_notifications (
        id, leave_request_id, channel, delivery_status, summary_text, payload_json, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      params.leaveRequestId,
      params.channel,
      params.deliveryStatus,
      params.summaryText,
      JSON.stringify(params.payload),
      params.errorMessage,
      params.now,
    );

  return {
    id,
    leaveRequestId: params.leaveRequestId,
    channel: params.channel,
    deliveryStatus: params.deliveryStatus,
    summaryText: params.summaryText,
    errorMessage: params.errorMessage,
    createdAt: params.now,
  };
}

export async function sendLeaveApprovalNotification(params: {
  db: DatabaseSync;
  settings: ClinicSettings;
  secrets: NotificationSecrets;
  request: LeaveRequest;
  staff: Staff;
  precheck: LeavePrecheckResult;
  now: IsoTimestamp;
  lineApiBaseUrl?: string;
}): Promise<ApprovalNotification | null> {
  const { db, settings, secrets, request, staff, precheck, now } = params;
  const mode = settings.approvalChannelMode;
  if (mode === 'none') {
    return null;
  }

  const summaryText = formatLeaveNotificationText(request, staff, precheck);

  if (mode === 'mock') {
    return recordNotification({
      db,
      leaveRequestId: request.id,
      channel: 'mock',
      deliveryStatus: 'sent',
      summaryText,
      payload: buildSlackApprovalPayload(request, staff, precheck),
      errorMessage: null,
      now,
    });
  }

  if (mode === 'slack') {
    const payload = buildSlackApprovalPayload(request, staff, precheck);
    if (!settings.slackWebhookUrl) {
      return recordNotification({
        db,
        leaveRequestId: request.id,
        channel: 'slack',
        deliveryStatus: 'failed',
        summaryText,
        payload,
        errorMessage: 'Slack Incoming Webhook URLが設定されていません。',
        now,
      });
    }
    const result = await postJson(settings.slackWebhookUrl, payload, {});
    return recordNotification({
      db,
      leaveRequestId: request.id,
      channel: 'slack',
      deliveryStatus: result.ok ? 'sent' : 'failed',
      summaryText,
      payload,
      errorMessage: result.ok ? null : `Slack送信エラー（${result.detail}）。`,
      now,
    });
  }

  const lineBase = normalizeLineBase(params.lineApiBaseUrl);
  const payload = buildLineApprovalPayload(settings.lineTargetId, request, staff, precheck);
  if (!settings.lineTargetId || !secrets.lineChannelAccessToken) {
    return recordNotification({
      db,
      leaveRequestId: request.id,
      channel: 'line',
      deliveryStatus: 'failed',
      summaryText,
      payload,
      errorMessage: 'LINE通知先IDまたはChannel Access Tokenが設定されていません。',
      now,
    });
  }

  const result = await postJson(`${lineBase}/v2/bot/message/push`, payload, {
    Authorization: `Bearer ${secrets.lineChannelAccessToken}`,
  });
  return recordNotification({
    db,
    leaveRequestId: request.id,
    channel: 'line',
    deliveryStatus: result.ok ? 'sent' : 'failed',
    summaryText,
    payload,
    errorMessage: result.ok ? null : `LINE送信エラー（${result.detail}）。`,
    now,
  });
}

export async function sendTestApprovalNotification(params: {
  settings: ClinicSettings;
  secrets: NotificationSecrets;
  lineApiBaseUrl?: string;
}): Promise<{ ok: boolean; channel: ApprovalChannelMode; message: string }> {
  const { settings, secrets } = params;
  const mode = settings.approvalChannelMode;
  if (mode === 'none') {
    return {
      ok: true,
      channel: 'none',
      message: '通知はオフになっています。LINE または Slack を準備したら切り替えてください。',
    };
  }
  if (mode === 'mock') {
    return {
      ok: true,
      channel: 'mock',
      message: 'テスト通知モードで動作中です。有給申請時に通知内容が記録され、アプリ上で承認シミュレーションを試せます。',
    };
  }

  const testText = `【テスト通知】${settings.clinicName} 勤怠管理システムからの有給承認通知テストです。`;

  if (mode === 'slack') {
    if (!settings.slackWebhookUrl) {
      return {
        ok: false,
        channel: 'slack',
        message: 'Slack Incoming Webhook URLを設定して保存してください。',
      };
    }
    const result = await postJson(settings.slackWebhookUrl, { text: testText }, {});
    return result.ok
      ? { ok: true, channel: 'slack', message: 'Slackへのテスト通知送信に成功しました。' }
      : { ok: false, channel: 'slack', message: `Slackテスト送信エラー（${result.detail}）。` };
  }

  const lineBase = normalizeLineBase(params.lineApiBaseUrl);
  if (!settings.lineTargetId || !secrets.lineChannelAccessToken) {
    return {
      ok: false,
      channel: 'line',
      message: 'LINE通知先IDとChannel Access Tokenを設定して保存してください。',
    };
  }
  const result = await postJson(
    `${lineBase}/v2/bot/message/push`,
    {
      to: settings.lineTargetId,
      messages: [{ type: 'text', text: testText }],
    },
    { Authorization: `Bearer ${secrets.lineChannelAccessToken}` },
  );
  return result.ok
    ? { ok: true, channel: 'line', message: 'LINEへのテスト通知送信に成功しました。' }
    : { ok: false, channel: 'line', message: `LINEテスト送信エラー（${result.detail}）。` };
}

export async function replyLineMessage(params: {
  channelAccessToken: string;
  replyToken: string;
  text: string;
  lineApiBaseUrl?: string;
}): Promise<void> {
  const lineBase = normalizeLineBase(params.lineApiBaseUrl);
  const result = await postJson(
    `${lineBase}/v2/bot/message/reply`,
    {
      replyToken: params.replyToken,
      messages: [{ type: 'text', text: params.text }],
    },
    { Authorization: `Bearer ${params.channelAccessToken}` },
  );
  if (!result.ok) {
    process.stderr.write(`LINE reply failed (${result.detail})\n`);
  }
}
