import { describe, expect, it } from 'vitest';
import { computeSignature, signPayload, verifySignature } from '../src/mastra/lib/hmac';

const secret = 'test-secret';
const body = JSON.stringify({ leadId: 'lead_1', score: 90 });

describe('HMAC webhook signing', () => {
  it('signs `${timestamp}.${body}` with HMAC-SHA256 hex and a sha256= prefix', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const { timestamp, signature } = signPayload(secret, body, now);
    expect(timestamp).toBe(String(now.getTime() / 1000));
    expect(signature).toBe(`sha256=${computeSignature(secret, timestamp, body)}`);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it('matches a known vector (so other languages can verify)', () => {
    // node -e "console.log(require('crypto').createHmac('sha256','test-secret').update('1700000000.{}').digest('hex'))"
    expect(computeSignature(secret, '1700000000', '{}')).toBe('87d3ed18b9b403e7da0fc3a3ae8b9394303805a049ea06f87c2ef4380b521fa9');
  });

  it('verifies a fresh, untampered signature', () => {
    const now = new Date();
    const { timestamp, signature } = signPayload(secret, body, now);
    expect(verifySignature(secret, body, signature, timestamp, { now })).toEqual({ ok: true });
    // Prefix is optional for receivers that strip it.
    expect(verifySignature(secret, body, signature.replace('sha256=', ''), timestamp, { now }).ok).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets and malformed headers', () => {
    const now = new Date();
    const { timestamp, signature } = signPayload(secret, body, now);
    expect(verifySignature(secret, body.replace('90', '99'), signature, timestamp, { now })).toEqual({ ok: false, reason: 'signature mismatch' });
    expect(verifySignature('other', body, signature, timestamp, { now }).ok).toBe(false);
    expect(verifySignature(secret, body, undefined, timestamp, { now })).toEqual({ ok: false, reason: 'missing signature' });
    expect(verifySignature(secret, body, 'sha256=zz', timestamp, { now })).toEqual({ ok: false, reason: 'malformed signature' });
    expect(verifySignature(secret, body, signature, 'abc', { now }).ok).toBe(false);
  });

  it('rejects replays outside the tolerance window', () => {
    const signedAt = new Date('2026-12-14T12:00:00Z');
    const { timestamp, signature } = signPayload(secret, body, signedAt);
    const later = new Date(signedAt.getTime() + 301_000);
    expect(verifySignature(secret, body, signature, timestamp, { now: later })).toEqual({
      ok: false,
      reason: 'timestamp outside tolerance',
    });
  });
});
