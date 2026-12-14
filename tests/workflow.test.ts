import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core/mastra';
import { createMockModel } from '@mastra/core/test-utils/llm-mock';
import { LibSQLStore } from '@mastra/libsql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// DNS is the only network call left once the website is empty; stub it.
vi.mock('../src/mastra/tools/lookup-domain', () => ({
  lookupDomainFacts: vi.fn(async (email: string) => ({
    emailDomain: email.split('@')[1],
    mxRecords: ['aspmx.l.google.com'],
    emailProvider: 'Google Workspace',
    acceptsEmail: true,
    isFreeEmail: false,
    matchesWebsite: null,
    spfIncludes: [],
    sendingTools: [],
  })),
}));

const { createFollowupWriter, createLeadAnalyst } = await import('../src/mastra/agents');
const { setConfigForTests } = await import('../src/mastra/config');
const db = await import('../src/mastra/lib/db');
const { verifySignature } = await import('../src/mastra/lib/hmac');
const { runSchedulerTick } = await import('../src/mastra/lib/scheduler');
const { leadPipeline } = await import('../src/mastra/workflows/lead-pipeline');

const qualification = (score: number, tier: string) => ({
  score,
  tier,
  companySummary: 'Acme sells freight software to mid-market manufacturers.',
  icpFitReasons: ['B2B SaaS with a sales team'],
  buyingSignals: ['Asked for demos this quarter'],
  redFlags: [],
  missingInfo: ['Budget'],
  recommendedNextAction: 'Book a discovery call.',
});
const drafts = {
  emails: [1, 2, 3].map((touch) => ({ touch, dayOffset: touch * 2, subject: `Touch ${touch}`, body: `Body ${touch}` })),
  crmNote: 'Hot lead, call this week.',
};

const received: Array<{ body: string; headers: http.IncomingHttpHeaders }> = [];
let crm: http.Server;
let tmp: string;
const SECRET = 'crm-test-secret';

function buildMastra(score: number, tier: string) {
  return new Mastra({
    agents: {
      leadAnalyst: createLeadAnalyst(createMockModel({ mockText: qualification(score, tier), version: 'v2' }) as never),
      followupWriter: createFollowupWriter(createMockModel({ mockText: drafts, version: 'v2' }) as never),
    },
    workflows: { leadPipeline },
    storage: new LibSQLStore({ id: `test-${score}`, url: `file:${path.join(tmp, `mastra-${score}.db`)}` }),
    logger: false,
  });
}

async function newLead(id: string, email = 'ada@acme.io') {
  await db.createLead({ id, source: 'test', ipHash: 'x', input: {}, name: 'Ada', email, company: 'Acme' });
  return { leadId: id, raw: { name: 'Ada Lovelace', email, company: 'Acme', website: '', message: 'We need 40 demos a month.' } };
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'lq-test-'));
  crm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ body, headers: req.headers });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => crm.listen(0, '127.0.0.1', r));
  setConfigForTests({
    DATA_DIR: tmp,
    CRM_WEBHOOK_URL: `http://127.0.0.1:${(crm.address() as AddressInfo).port}/hook`,
    CRM_WEBHOOK_SECRET: SECRET,
    AUTO_APPROVE: 'true',
    FOLLOWUP_DAY_MS: '1000',
  });
  db.resetDbForTests();
});

afterAll(() => {
  crm.close();
  db.resetDbForTests();
  rmSync(tmp, { recursive: true, force: true });
});

describe('lead-pipeline workflow (model mocked)', () => {
  it('hot lead: runs every step, suspends for a human, then dispatches a signed webhook', async () => {
    const mastra = buildMastra(88, 'warm'); // model says warm; tier must be derived from the score
    const workflow = mastra.getWorkflow('leadPipeline');
    const run = await workflow.createRun();
    const result = await run.start({ inputData: await newLead('lead_hot') });

    expect(result.status).toBe('suspended');
    let lead = await db.getLead('lead_hot');
    expect(lead?.status).toBe('awaiting_approval');
    expect(lead?.tier).toBe('hot');
    expect(lead?.enrichment).toMatchObject({ website: { status: 'skipped' }, domain: { emailProvider: 'Google Workspace' } });
    // The writer's day offsets are normalised to 0/3/7.
    expect((lead?.drafts as typeof drafts).emails.map((e) => e.dayOffset)).toEqual([0, 3, 7]);

    const resumed = await run.resume({
      step: 'approval',
      resumeData: { decision: 'edit', emails: [{ touch: 1, subject: 'Edited subject', body: 'Edited body' }], reviewer: 'test' },
    });
    expect(resumed.status).toBe('success');

    lead = await db.getLead('lead_hot');
    expect(lead?.status).toBe('completed');

    // Webhook: delivered once, signature verifies with the shared secret.
    const outbox = await db.listOutbox('lead_hot');
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ status: 'delivered', target: 'external', responseStatus: 200 });
    const hit = received.at(-1)!;
    expect(verifySignature(SECRET, hit.body, hit.headers['x-signature'] as string, hit.headers['x-signature-timestamp'] as string)).toEqual({ ok: true });
    const payload = JSON.parse(hit.body);
    expect(payload).toMatchObject({ event: 'lead.qualified', leadId: 'lead_hot', qualification: { score: 88, tier: 'hot' } });

    // Follow-ups: persisted with due dates, the human edit applied to touch 1.
    const followups = await db.listFollowups('lead_hot');
    expect(followups.map((f) => [f.touch, f.dayOffset, f.status])).toEqual([[1, 0, 'scheduled'], [2, 3, 'scheduled'], [3, 7, 'scheduled']]);
    expect(followups[0].subject).toBe('Edited subject');

    // Scheduler: touch 1 is due now and gets SIMULATED delivery.
    expect(await runSchedulerTick(new Date(Date.now() + 10))).toBe(1);
    const after = await db.listFollowups('lead_hot');
    expect(after[0]).toMatchObject({ status: 'sent', delivery: 'simulated' });
    expect(after[1].status).toBe('scheduled');

    // Timeline has every step in order.
    const steps = (await db.listEvents('lead_hot')).filter((e) => e.type === 'completed').map((e) => e.step);
    expect(steps).toEqual(['intake', 'enrich', 'qualify', 'draft-followups', 'approval', 'dispatch']);
  });

  it('warm lead with AUTO_APPROVE=true skips the human and dispatches directly', async () => {
    const mastra = buildMastra(60, 'warm');
    const run = await mastra.getWorkflow('leadPipeline').createRun();
    const result = await run.start({ inputData: await newLead('lead_warm', 'bo@acme.io') });
    expect(result.status).toBe('success');
    const lead = await db.getLead('lead_warm');
    expect(lead?.approval).toMatchObject({ decision: 'auto-approve', requiredHuman: false });
    expect(await db.listFollowups('lead_warm')).toHaveLength(3);
  });

  it('rejected lead: CRM gets lead.rejected and nothing is scheduled', async () => {
    const mastra = buildMastra(90, 'hot');
    const run = await mastra.getWorkflow('leadPipeline').createRun();
    await run.start({ inputData: await newLead('lead_rej', 'cy@acme.io') });
    const resumed = await run.resume({ step: 'approval', resumeData: { decision: 'reject', note: 'competitor' } });
    expect(resumed.status).toBe('success');
    expect((await db.getLead('lead_rej'))?.status).toBe('rejected');
    expect(await db.listFollowups('lead_rej')).toHaveLength(0);
    expect(JSON.parse(received.at(-1)!.body).event).toBe('lead.rejected');
  });

  it('invalid input fails at intake and marks the lead failed', async () => {
    const mastra = buildMastra(50, 'warm');
    const run = await mastra.getWorkflow('leadPipeline').createRun();
    await db.createLead({ id: 'lead_bad', source: 'test', ipHash: 'x', input: {}, name: '', email: '', company: '' });
    const result = await run.start({ inputData: { leadId: 'lead_bad', raw: { name: '', email: 'nope' } } });
    expect(result.status).toBe('failed');
    const lead = await db.getLead('lead_bad');
    expect(lead?.status).toBe('failed');
    expect(lead?.error).toMatch(/^intake:/);
  });
});
