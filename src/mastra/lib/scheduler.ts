import { randomUUID } from 'node:crypto';
import { config } from '../config';
import type { FollowupEmail } from '../schemas';
import { addEvent, claimDueFollowups, insertFollowups, markFollowup, type FollowupRow } from './db';

/**
 * Follow-ups are persisted jobs (followups table) with absolute due dates.
 * A small in-process ticker claims due rows atomically and sends them.
 *
 * Sending is SIMULATED unless RESEND_API_KEY and EMAIL_FROM are both set, and
 * even then only to addresses allowed by EMAIL_ALLOWLIST when it is set — a
 * public demo must never become a way to email arbitrary people.
 */

export async function scheduleFollowups(leadId: string, toEmail: string, emails: FollowupEmail[], from = new Date()) {
  const dayMs = config().FOLLOWUP_DAY_MS;
  const rows: FollowupRow[] = emails.map((e) => ({
    id: randomUUID(),
    leadId,
    touch: e.touch,
    dayOffset: e.dayOffset,
    dueAt: new Date(from.getTime() + e.dayOffset * dayMs).toISOString(),
    toEmail,
    subject: e.subject,
    body: e.body,
    status: 'scheduled',
    delivery: null,
    providerId: null,
    sentAt: null,
    error: null,
  }));
  await insertFollowups(rows);
  return rows;
}

function realSendAllowed(to: string): boolean {
  const cfg = config();
  if (!cfg.RESEND_API_KEY || !cfg.EMAIL_FROM) return false;
  const allow = (cfg.EMAIL_ALLOWLIST ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length === 0) return true;
  const addr = to.toLowerCase();
  return allow.some((a) => addr === a || addr.endsWith(`@${a.replace(/^@/, '')}`));
}

async function sendViaResend(f: FollowupRow): Promise<string> {
  const cfg = config();
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${cfg.RESEND_API_KEY}`,
      'content-type': 'application/json',
      'Idempotency-Key': `followup/${f.id}`,
    },
    body: JSON.stringify({ from: cfg.EMAIL_FROM, to: [f.toEmail], subject: f.subject, text: f.body }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) throw new Error(`Resend HTTP ${res.status}: ${data.message ?? 'error'}`);
  return data.id ?? 'unknown';
}

export async function runSchedulerTick(now = new Date()): Promise<number> {
  const due = await claimDueFollowups(now.toISOString());
  for (const f of due) {
    try {
      if (realSendAllowed(f.toEmail)) {
        const providerId = await sendViaResend(f);
        await markFollowup(f.id, { status: 'sent', delivery: 'resend', providerId, sentAt: new Date().toISOString() });
        await addEvent(f.leadId, 'followups', 'info', { touch: f.touch, delivery: 'resend', message: `Touch ${f.touch} sent via Resend` });
      } else {
        await markFollowup(f.id, { status: 'sent', delivery: 'simulated', sentAt: new Date().toISOString() });
        await addEvent(f.leadId, 'followups', 'info', {
          touch: f.touch,
          delivery: 'simulated',
          message: `Touch ${f.touch} marked sent (SIMULATED — no email left the server)`,
        });
      }
    } catch (err) {
      await markFollowup(f.id, { status: 'failed', error: (err as Error).message.slice(0, 300) });
      await addEvent(f.leadId, 'followups', 'failed', { touch: f.touch, error: (err as Error).message.slice(0, 300) });
    }
  }
  return due.length;
}

const KEY = Symbol.for('lead-qualifier.scheduler');

/** Idempotent: `mastra dev` hot reloads must not start a second ticker. */
export function startScheduler() {
  const g = globalThis as unknown as Record<symbol, NodeJS.Timeout | undefined>;
  if (g[KEY]) return;
  const interval = Math.max(1000, config().SCHEDULER_INTERVAL_MS);
  let busy = false;
  g[KEY] = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await runSchedulerTick();
    } catch (err) {
      console.error('[scheduler] tick failed:', (err as Error).message);
    } finally {
      busy = false;
    }
  }, interval);
  g[KEY].unref();
}
