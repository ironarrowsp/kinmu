import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import type { IsoTimestamp } from '../shared/domain/types.ts';

export const QR_GRACE_SECONDS = 15;

export function generateQrSecret(): string {
  return randomBytes(32).toString('hex');
}

function signPayload(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
}

export function issueQrToken(params: {
  secret: string;
  nowMs: number;
  ttlSeconds: number;
}): { token: string; issuedAt: IsoTimestamp; expiresAt: IsoTimestamp } {
  const issuedSec = Math.floor(params.nowMs / 1000);
  const expiresSec = issuedSec + params.ttlSeconds;
  const nonce = randomBytes(8).toString('base64url');
  const payload = `${issuedSec}.${expiresSec}.${nonce}`;
  const sig = signPayload(params.secret, payload);
  return {
    token: `${payload}.${sig}`,
    issuedAt: new Date(issuedSec * 1000).toISOString() as IsoTimestamp,
    expiresAt: new Date(expiresSec * 1000).toISOString() as IsoTimestamp,
  };
}

export type VerifyQrTokenResult =
  | { readonly ok: true; readonly expiresAt: IsoTimestamp }
  | { readonly ok: false; readonly code: 'QR_INVALID' | 'QR_EXPIRED'; readonly message: string };

export function verifyQrToken(params: {
  secret: string;
  token: string;
  nowMs: number;
  graceSeconds?: number;
}): VerifyQrTokenResult {
  const parts = params.token.split('.');
  if (parts.length !== 4) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: '無効なQRコードです。院内タブレットの最新QRを読み取ってください。',
    };
  }
  const [issuedRaw, expiresRaw, nonce, actualSig] = parts;
  if (!issuedRaw || !expiresRaw || !nonce || !actualSig) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: '無効なQRコードです。院内タブレットの最新QRを読み取ってください。',
    };
  }
  if (!/^\d+$/.test(issuedRaw) || !/^\d+$/.test(expiresRaw)) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: '無効なQRコードです。院内タブレットの最新QRを読み取ってください。',
    };
  }
  const issuedSec = Number(issuedRaw);
  const expiresSec = Number(expiresRaw);
  if (!Number.isSafeInteger(issuedSec) || !Number.isSafeInteger(expiresSec) || expiresSec <= issuedSec) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: '無効なQRコードです。院内タブレットの最新QRを読み取ってください。',
    };
  }

  const expectedSig = signPayload(params.secret, `${issuedRaw}.${expiresRaw}.${nonce}`);
  const actualBuf = Buffer.from(actualSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: 'QRコードの署名が一致しません。院内タブレットの最新QRを読み取ってください。',
    };
  }

  const nowSec = Math.floor(params.nowMs / 1000);
  const grace = params.graceSeconds ?? QR_GRACE_SECONDS;
  if (issuedSec > nowSec + grace) {
    return {
      ok: false,
      code: 'QR_INVALID',
      message: 'QRコードの発行時刻が不正です。もう一度タブレットのQRを読み取ってください。',
    };
  }
  if (nowSec > expiresSec + grace) {
    return {
      ok: false,
      code: 'QR_EXPIRED',
      message: 'QRコードの有効期限が切れています。もう一度タブレットのQRを読み取ってください。',
    };
  }

  return {
    ok: true,
    expiresAt: new Date(expiresSec * 1000).toISOString() as IsoTimestamp,
  };
}

export function detectLanOrigin(port: number): string | null {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const net of entries) {
      if (net.family === 'IPv4' && !net.internal) {
        return `http://${net.address}:${port}`;
      }
    }
  }
  return null;
}
