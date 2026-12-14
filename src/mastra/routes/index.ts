import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Mastra } from '@mastra/core/mastra';
import { registerApiRoute } from '@mastra/core/server';
import { config, publicConfig } from '../config';
import { estimateCostUsd, type UsageEntry } from '../lib/cost';
import {
  addEvent,
  countLeadsSince,
  createLead,
  db,
  getLead,
  listCrmInbox,
  listEvents,
  listFollowups,
  listLeads,
  listOutbox,
  saveCrmInbox,
  transitionLead,
  updateLead,
} from '../lib/db';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from '../lib/hmac';
import { mapInboundPayload } from '../lib/inbound';
import { SlidingWindowRateLimiter } from '../lib/rate-limit';
import { ApprovalDecisionSchema, RawLeadSchema } from '../schemas';
import { APP_CSS, APP_JS, INDEX_HTML } from '../ui/assets';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ctx = any; // Hono context as provided by Mastra's server

const MAX_BODY_BYTES = 16 * 1024;
const startedAt = Date.now();

const limiter = (() => {
  let instance: SlidingWindowRateLimiter | undefined;
  return () =>
    (instance ??= new SlidingWindowRateLimiter(config().RATE_LIMIT_RUNS, config().RATE_LIMIT_WINDOW_MINUTES * 60_000));
})();

// ---------------------------------------------------------------- helpers

function clientIp(c: Ctx): string {
  if (config().TRUST_PROXY) {
    const fwd = c.req.header('x-forwarded-for');
    if (fwd) return fwd.split(',')[0].trim();
  }
  return c.env?.incoming?.socket?.remoteAddress ?? 'unknown';
}

const ipHash = (ip: string) => createHash('sha256').update(`lead-qualifier:${ip}`).digest('hex').slice(0, 16);

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return '***';
  return `${user.slice(0, 1)}***@${domain}`;
}

function problem(c: Ctx, status: number, error: string, extra: Record<string, unknown> = {}) {
  return c.json({ error, ...extra }, status);
}

async function readRawBody(c: Ctx): Promise<string | null> {
  const declared = Number(c.req.header('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return null;
  const text = await c.req.text();
  return Buffer.byteLength(text) > MAX_BODY_BYTES ? null : text;
}

function baseUrl(c: Ctx): string {
  return config().PUBLIC_BASE_URL?.replace(/\/$/, '') ?? new URL(c.req.url).origin;
}

/**
 * Shared by POST /webhooks/lead (integrations) and POST /leads (the demo form):
 * size limit → JSON parse → payload mapping → schema validation → rate limit →
 * daily cap → persist → start the workflow in the background.
 */
async function intake(c: Ctx, rawBody: string, sourceDefault: string) {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return problem(c, 400, 'body must be JSON');
  }
  const mapped = mapInboundPayload(body);
  mapped.source ??= sourceDefault;
  const parsed = RawLeadSchema.safeParse(mapped);
  if (!parsed.success) {
    return problem(c, 422, 'invalid lead', {
      issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const ip = clientIp(c);
  const decision = limiter().take(ipHash(ip));
  if (!decision.allowed) {
    c.header('Retry-After', String(decision.retryAfterSeconds));
    return problem(c, 429, `rate limit: ${config().RATE_LIMIT_RUNS} runs per ${config().RATE_LIMIT_WINDOW_MINUTES} minutes`, {
      retryAfterSeconds: decision.retryAfterSeconds,
    });
  }
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  if ((await countLeadsSince(today.toISOString())) >= config().DAILY_RUN_CAP) {
    return problem(c, 503, 'daily demo cap reached, try again tomorrow');
  }

  const leadId = `lead_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  await createLead({
    id: leadId,
    source: parsed.data.source,
    ipHash: ipHash(ip),
    input: parsed.data,
    name: parsed.data.name,
    email: parsed.data.email,
    company: parsed.data.company,
  });
  await addEvent(leadId, 'webhook', 'info', { message: `Lead received from ${parsed.data.source}` });

  const mastra = c.get('mastra') as Mastra;
  const runId = await startPipeline(mastra, leadId, parsed.data);
  const statusUrl = `${baseUrl(c)}/leads/${leadId}`;
  c.header('Location', statusUrl);
  return c.json({ leadId, runId, statusUrl }, 202);
}

/** Start in the background; the HTTP request returns immediately. */
async function startPipeline(mastra: Mastra, leadId: string, raw: Record<string, unknown>): Promise<string> {
  const workflow = mastra.getWorkflow('leadPipeline');
  const run = await workflow.createRun();
  await updateLead(leadId, { run_id: run.runId });
  void run
    .start({ inputData: { leadId, raw } })
    .then((r) => settle(leadId, r.status, (r as { error?: unknown }).error))
    .catch((err) => settle(leadId, 'failed', err));
  return run.runId;
}

async function settle(leadId: string, status: string, error?: unknown) {
  if (status !== 'failed') return;
  const lead = await getLead(leadId);
  if (lead && lead.status !== 'failed') {
    await updateLead(leadId, { status: 'failed', error: String((error as Error)?.message ?? error ?? 'workflow failed') });
  }
}

// ---------------------------------------------------------------- routes

export function appRoutes() {
  return [
    registerApiRoute('/', {
      method: 'GET',
      handler: async (c: Ctx) => c.html(INDEX_HTML),
    }),
    registerApiRoute('/assets/app.js', {
      method: 'GET',
      handler: async (c: Ctx) => c.body(APP_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }),
    }),
    registerApiRoute('/assets/app.css', {
      method: 'GET',
      handler: async (c: Ctx) => c.body(APP_CSS, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-cache' }),
    }),

    registerApiRoute('/healthz', {
      method: 'GET',
      handler: async (c: Ctx) => {
        let storage = 'ok';
        try {
          await (await db()).execute('SELECT 1');
        } catch {
          storage = 'error';
        }
        return c.json({ ok: storage === 'ok', uptimeSeconds: Math.round((Date.now() - startedAt) / 1000), storage, config: publicConfig() });
      },
    }),

    registerApiRoute('/webhooks/lead', {
      method: 'POST',
      handler: async (c: Ctx) => {
        const raw = await readRawBody(c);
        if (raw === null) return problem(c, 413, `body larger than ${MAX_BODY_BYTES} bytes`);
        const secret = config().INBOUND_WEBHOOK_SECRET;
        if (secret) {
          const v = verifySignature(secret, raw, c.req.header(SIGNATURE_HEADER), c.req.header(TIMESTAMP_HEADER));
          if (!v.ok) return problem(c, 401, `invalid signature: ${v.reason}`);
        }
        return intake(c, raw, 'webhook');
      },
    }),

    registerApiRoute('/leads', {
      method: 'POST',
      handler: async (c: Ctx) => {
        const raw = await readRawBody(c);
        if (raw === null) return problem(c, 413, `body larger than ${MAX_BODY_BYTES} bytes`);
        return intake(c, raw, 'demo-form');
      },
    }),

    registerApiRoute('/leads', {
      method: 'GET',
      handler: async (c: Ctx) => {
        const limit = Math.min(Number(c.req.query('limit') ?? 20) || 20, 50);
        const leads = await listLeads(limit);
        return c.json({ leads: leads.map((l) => ({ ...l, email: maskEmail(l.email) })) });
      },
    }),

    registerApiRoute('/leads/:id', {
      method: 'GET',
      handler: async (c: Ctx) => {
        const id = c.req.param('id');
        const lead = await getLead(id);
        if (!lead) return problem(c, 404, 'lead not found');
        const [events, outbox, followups, crmInbox] = await Promise.all([
          listEvents(id),
          listOutbox(id),
          listFollowups(id),
          listCrmInbox(id, 5),
        ]);
        let runStatus: string | null = null;
        if (lead.runId) {
          const mastra = c.get('mastra') as Mastra;
          const state = await mastra.getWorkflow('leadPipeline').getWorkflowRunById(lead.runId).catch(() => null);
          runStatus = state?.status ?? null;
        }
        const usage = lead.usage as UsageEntry[];
        const { input: _input, ...rest } = lead;
        return c.json({
          lead: rest,
          runStatus,
          usage: {
            calls: usage,
            inputTokens: usage.reduce((s, u) => s + u.inputTokens, 0),
            outputTokens: usage.reduce((s, u) => s + u.outputTokens, 0),
            estimatedCostUsd: estimateCostUsd(usage),
          },
          events,
          outbox,
          followups,
          crmInbox,
          policy: { autoApprove: config().AUTO_APPROVE, approvalRequiresToken: Boolean(config().APPROVAL_TOKEN) },
        });
      },
    }),

    registerApiRoute('/leads/:id/approve', {
      method: 'POST',
      handler: async (c: Ctx) => {
        const id = c.req.param('id');
        const token = config().APPROVAL_TOKEN;
        if (token) {
          const given = Buffer.from(c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? '');
          const want = Buffer.from(token);
          if (given.length !== want.length || !timingSafeEqual(given, want)) return problem(c, 401, 'approval token required');
        }
        const raw = await readRawBody(c);
        if (raw === null) return problem(c, 413, 'body too large');
        let body: unknown;
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          return problem(c, 400, 'body must be JSON');
        }
        const parsed = ApprovalDecisionSchema.safeParse(body);
        if (!parsed.success) {
          return problem(c, 422, 'invalid decision', {
            issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
          });
        }
        const lead = await getLead(id);
        if (!lead) return problem(c, 404, 'lead not found');
        // Compare-and-set so a double click cannot resume twice.
        if (!lead.runId || !(await transitionLead(id, 'awaiting_approval', 'running'))) {
          return problem(c, 409, `lead is ${lead.status}, not awaiting approval`);
        }
        const mastra = c.get('mastra') as Mastra;
        const run = await mastra.getWorkflow('leadPipeline').createRun({ runId: lead.runId });
        void run
          .resume({ step: 'approval', resumeData: parsed.data })
          .then((r) => settle(id, r.status, (r as { error?: unknown }).error))
          .catch((err) => settle(id, 'failed', err));
        return c.json({ leadId: id, runId: lead.runId, decision: parsed.data.decision, statusUrl: `${baseUrl(c)}/leads/${id}` }, 202);
      },
    }),

    // ------------------------------------------------------------ built-in demo CRM

    registerApiRoute('/crm/inbox', {
      method: 'POST',
      handler: async (c: Ctx) => {
        const raw = await readRawBody(c);
        if (raw === null) return problem(c, 413, 'body too large');
        const v = verifySignature(config().crmSecret, raw, c.req.header(SIGNATURE_HEADER), c.req.header(TIMESTAMP_HEADER));
        let payload: { leadId?: string } = {};
        try {
          payload = JSON.parse(raw);
        } catch {
          return problem(c, 400, 'body must be JSON');
        }
        if (!v.ok) return problem(c, 401, `invalid signature: ${v.reason}`);
        const id = await saveCrmInbox({ leadId: payload.leadId ?? null, signatureValid: true, verifyReason: null, payload });
        return c.json({ received: true, crmRecordId: `crm_${id}`, signatureVerified: true }, 201);
      },
    }),
  ];
}
