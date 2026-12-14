import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signing, Stripe-style:
 *
 *   X-Signature-Timestamp: <unix seconds>
 *   X-Signature:           sha256=<hex(HMAC_SHA256(secret, `${timestamp}.${rawBody}`))>
 *
 * Including the timestamp in the signed string lets receivers reject replays
 * older than a tolerance window. The body is the exact bytes that were sent.
 */

export const SIGNATURE_HEADER = 'X-Signature';
export const TIMESTAMP_HEADER = 'X-Signature-Timestamp';

export function computeSignature(secret: string, timestamp: string | number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function signPayload(secret: string, rawBody: string, now: Date = new Date()) {
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  return { timestamp, signature: `sha256=${computeSignature(secret, timestamp, rawBody)}` };
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export function verifySignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | null | undefined,
  timestampHeader: string | null | undefined,
  { toleranceSeconds = 300, now = new Date() }: { toleranceSeconds?: number; now?: Date } = {},
): VerifyResult {
  if (!signatureHeader) return { ok: false, reason: 'missing signature' };
  if (!timestampHeader || !/^\d{1,12}$/.test(timestampHeader)) return { ok: false, reason: 'missing or invalid timestamp' };
  const age = Math.abs(Math.floor(now.getTime() / 1000) - Number(timestampHeader));
  if (age > toleranceSeconds) return { ok: false, reason: 'timestamp outside tolerance' };

  const provided = signatureHeader.trim().replace(/^sha256=/i, '');
  if (!/^[0-9a-f]{64}$/i.test(provided)) return { ok: false, reason: 'malformed signature' };
  const expected = computeSignature(secret, timestampHeader, rawBody);
  const a = Buffer.from(provided.toLowerCase(), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'signature mismatch' };
}
