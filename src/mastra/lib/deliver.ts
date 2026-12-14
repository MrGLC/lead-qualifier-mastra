import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { saveOutbox, type OutboxRow } from './db';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signPayload } from './hmac';

/**
 * Outbound CRM webhook: signed JSON POST with retry + exponential backoff.
 * Every attempt is recorded on the outbox row so the UI (and an operator) can
 * see exactly what was sent and what came back.
 */

export interface DeliverOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
}

const RETRYABLE = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;

export async function deliverWebhook(leadId: string, payload: unknown, opts: DeliverOptions = {}): Promise<OutboxRow> {
  const cfg = config();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxAttempts = opts.maxAttempts ?? 4;
  const baseDelayMs = opts.baseDelayMs ?? 500;

  const target: OutboxRow['target'] = cfg.CRM_WEBHOOK_URL ? 'external' : 'builtin';
  const url = cfg.CRM_WEBHOOK_URL || cfg.builtinCrmUrl;
  const body = JSON.stringify(payload);
  const { timestamp, signature } = signPayload(cfg.crmSecret, body);

  const row: OutboxRow = {
    id: randomUUID(),
    leadId,
    target,
    url: target === 'builtin' ? '/crm/inbox (built-in demo CRM)' : redactUrl(url),
    payload,
    signature,
    signatureTimestamp: timestamp,
    status: 'pending',
    attempts: [],
    responseStatus: null,
    responseBody: null,
    createdAt: new Date().toISOString(),
    deliveredAt: null,
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const started = Date.now();
    let retry = false;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'lead-qualifier-mastra/1.0',
          [SIGNATURE_HEADER]: signature,
          [TIMESTAMP_HEADER]: timestamp,
          'X-Lead-Id': leadId,
          'Idempotency-Key': row.id,
        },
        body,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        redirect: 'manual',
      });
      const text = (await res.text()).slice(0, 2000);
      row.attempts.push({ at: new Date(started).toISOString(), status: res.status, durationMs: Date.now() - started });
      row.responseStatus = res.status;
      row.responseBody = text;
      if (res.ok) {
        row.status = 'delivered';
        row.deliveredAt = new Date().toISOString();
        break;
      }
      retry = RETRYABLE(res.status);
    } catch (err) {
      row.attempts.push({
        at: new Date(started).toISOString(),
        status: null,
        error: (err as Error).name === 'TimeoutError' ? 'timeout' : (err as Error).message.slice(0, 200),
        durationMs: Date.now() - started,
      });
      retry = true;
    }
    if (!retry || attempt === maxAttempts) {
      row.status = 'failed';
      break;
    }
    // 500ms, 1s, 2s ... plus up to 250ms jitter.
    await sleep(baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
  }

  await saveOutbox(row);
  return row;
}

/** Never echo query strings (tokens often live there) back to the UI. */
function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}${u.search ? '?…' : ''}`;
  } catch {
    return 'external webhook';
  }
}
