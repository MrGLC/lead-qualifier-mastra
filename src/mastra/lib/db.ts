import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient, type Client, type InValue } from '@libsql/client';
import { config } from '../config';

/**
 * App tables (leads, events, outbox, followups, crm_inbox) in their own LibSQL
 * file next to Mastra's storage. Mastra owns workflow snapshots; this file owns
 * the business record and the human-readable timeline the UI renders.
 */

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY,
    run_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT,
    ip_hash TEXT,
    name TEXT, email TEXT, company TEXT,
    score INTEGER, tier TEXT,
    input TEXT, lead TEXT, enrichment TEXT, qualification TEXT, drafts TEXT,
    approval TEXT, dispatch TEXT, usage TEXT, error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS leads_created ON leads(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    step TEXT NOT NULL,
    type TEXT NOT NULL,
    duration_ms INTEGER,
    data TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS events_lead ON events(lead_id, id)`,
  `CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL,
    target TEXT NOT NULL,
    url TEXT NOT NULL,
    payload TEXT NOT NULL,
    signature TEXT NOT NULL,
    signature_timestamp TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts TEXT NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS followups (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL,
    touch INTEGER NOT NULL,
    day_offset INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    delivery TEXT,
    provider_id TEXT,
    sent_at TEXT,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS followups_due ON followups(status, due_at)`,
  `CREATE TABLE IF NOT EXISTS crm_inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    received_at TEXT NOT NULL,
    lead_id TEXT,
    signature_valid INTEGER NOT NULL,
    verify_reason TEXT,
    payload TEXT NOT NULL
  )`,
];

let client: Client | undefined;
let ready: Promise<Client> | undefined;

export function db(): Promise<Client> {
  ready ??= (async () => {
    const dir = config().dataDir;
    mkdirSync(dir, { recursive: true });
    client = createClient({ url: `file:${path.join(dir, 'app.db')}` });
    await client.execute('PRAGMA journal_mode = WAL');
    await client.execute('PRAGMA busy_timeout = 5000');
    for (const stmt of SCHEMA) await client.execute(stmt);
    return client;
  })();
  return ready;
}

/** Test hook: drop the cached client so the next call opens config().dataDir. */
export function resetDbForTests() {
  client?.close();
  client = undefined;
  ready = undefined;
}

const now = () => new Date().toISOString();
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const parse = <T>(v: unknown): T | null => (typeof v === 'string' && v ? (JSON.parse(v) as T) : null);

// ---------------------------------------------------------------- leads

export type LeadStatus = 'received' | 'running' | 'awaiting_approval' | 'completed' | 'rejected' | 'failed';

export async function createLead(row: { id: string; source: string; ipHash: string; input: unknown; name: string; email: string; company: string }) {
  const c = await db();
  const t = now();
  await c.execute({
    sql: `INSERT INTO leads (id, created_at, updated_at, status, source, ip_hash, name, email, company, input)
          VALUES (?, ?, ?, 'received', ?, ?, ?, ?, ?, ?)`,
    args: [row.id, t, t, row.source, row.ipHash, row.name, row.email, row.company, json(row.input)],
  });
}

const LEAD_JSON_COLUMNS = ['lead', 'enrichment', 'qualification', 'drafts', 'approval', 'dispatch', 'usage'] as const;
type LeadPatch = Partial<{
  run_id: string;
  status: LeadStatus;
  score: number;
  tier: string;
  error: string | null;
  lead: unknown;
  enrichment: unknown;
  qualification: unknown;
  drafts: unknown;
  approval: unknown;
  dispatch: unknown;
  usage: unknown;
}>;

export async function updateLead(id: string, patch: LeadPatch) {
  const c = await db();
  const cols: string[] = [];
  const args: InValue[] = [];
  for (const [k, v] of Object.entries(patch)) {
    cols.push(`${k} = ?`);
    args.push((LEAD_JSON_COLUMNS as readonly string[]).includes(k) ? json(v) : (v as InValue));
  }
  cols.push('updated_at = ?');
  args.push(now(), id);
  await c.execute({ sql: `UPDATE leads SET ${cols.join(', ')} WHERE id = ?`, args });
}

function leadFromRow(r: Record<string, unknown>) {
  return {
    id: r.id as string,
    runId: (r.run_id as string) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    status: r.status as LeadStatus,
    source: r.source as string,
    name: r.name as string,
    email: r.email as string,
    company: r.company as string,
    score: (r.score as number) ?? null,
    tier: (r.tier as string) ?? null,
    error: (r.error as string) ?? null,
    input: parse(r.input),
    lead: parse(r.lead),
    enrichment: parse(r.enrichment),
    qualification: parse(r.qualification),
    drafts: parse(r.drafts),
    approval: parse(r.approval),
    dispatch: parse(r.dispatch),
    usage: parse<unknown[]>(r.usage) ?? [],
  };
}
export type LeadRecord = ReturnType<typeof leadFromRow>;

export async function getLead(id: string): Promise<LeadRecord | null> {
  const c = await db();
  const rs = await c.execute({ sql: 'SELECT * FROM leads WHERE id = ?', args: [id] });
  return rs.rows[0] ? leadFromRow(rs.rows[0] as Record<string, unknown>) : null;
}

export async function listLeads(limit = 20) {
  const c = await db();
  const rs = await c.execute({
    sql: 'SELECT id, created_at, status, source, name, email, company, score, tier FROM leads ORDER BY created_at DESC LIMIT ?',
    args: [limit],
  });
  return rs.rows.map((r) => ({
    id: r.id as string,
    createdAt: r.created_at as string,
    status: r.status as LeadStatus,
    source: r.source as string,
    name: r.name as string,
    email: r.email as string,
    company: r.company as string,
    score: (r.score as number) ?? null,
    tier: (r.tier as string) ?? null,
  }));
}

export async function countLeadsSince(iso: string): Promise<number> {
  const c = await db();
  const rs = await c.execute({ sql: 'SELECT COUNT(*) AS n FROM leads WHERE created_at >= ?', args: [iso] });
  return Number(rs.rows[0]?.n ?? 0);
}

/** Usage is appended per model call so the UI can show cost per lead. */
export async function appendUsage(id: string, entry: unknown) {
  const lead = await getLead(id);
  await updateLead(id, { usage: [...(lead?.usage ?? []), entry] });
}

// ---------------------------------------------------------------- events

export type EventType = 'started' | 'completed' | 'failed' | 'suspended' | 'resumed' | 'info';

export async function addEvent(leadId: string, step: string, type: EventType, data?: unknown, durationMs?: number) {
  const c = await db();
  await c.execute({
    sql: 'INSERT INTO events (lead_id, ts, step, type, duration_ms, data) VALUES (?, ?, ?, ?, ?, ?)',
    args: [leadId, now(), step, type, durationMs ?? null, json(data)],
  });
}

export async function listEvents(leadId: string) {
  const c = await db();
  const rs = await c.execute({ sql: 'SELECT * FROM events WHERE lead_id = ? ORDER BY id', args: [leadId] });
  return rs.rows.map((r) => ({
    id: Number(r.id),
    ts: r.ts as string,
    step: r.step as string,
    type: r.type as EventType,
    durationMs: (r.duration_ms as number) ?? null,
    data: parse(r.data),
  }));
}

// ---------------------------------------------------------------- outbox

export interface OutboxRow {
  id: string;
  leadId: string;
  target: 'external' | 'builtin';
  url: string;
  payload: unknown;
  signature: string;
  signatureTimestamp: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: Array<{ at: string; status: number | null; error?: string; durationMs: number }>;
  responseStatus: number | null;
  responseBody: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export async function saveOutbox(row: OutboxRow) {
  const c = await db();
  await c.execute({
    sql: `INSERT OR REPLACE INTO outbox (id, lead_id, target, url, payload, signature, signature_timestamp, status, attempts,
          response_status, response_body, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      row.id, row.leadId, row.target, row.url, json(row.payload), row.signature, row.signatureTimestamp, row.status,
      json(row.attempts), row.responseStatus, row.responseBody, row.createdAt, row.deliveredAt,
    ],
  });
}

export async function listOutbox(leadId: string): Promise<OutboxRow[]> {
  const c = await db();
  const rs = await c.execute({ sql: 'SELECT * FROM outbox WHERE lead_id = ? ORDER BY created_at', args: [leadId] });
  return rs.rows.map((r) => ({
    id: r.id as string,
    leadId: r.lead_id as string,
    target: r.target as OutboxRow['target'],
    url: r.url as string,
    payload: parse(r.payload),
    signature: r.signature as string,
    signatureTimestamp: r.signature_timestamp as string,
    status: r.status as OutboxRow['status'],
    attempts: parse<OutboxRow['attempts']>(r.attempts) ?? [],
    responseStatus: (r.response_status as number) ?? null,
    responseBody: (r.response_body as string) ?? null,
    createdAt: r.created_at as string,
    deliveredAt: (r.delivered_at as string) ?? null,
  }));
}

// ---------------------------------------------------------------- follow-ups

export interface FollowupRow {
  id: string;
  leadId: string;
  touch: number;
  dayOffset: number;
  dueAt: string;
  toEmail: string;
  subject: string;
  body: string;
  status: 'scheduled' | 'due' | 'sent' | 'failed' | 'cancelled';
  delivery: 'simulated' | 'resend' | null;
  providerId: string | null;
  sentAt: string | null;
  error: string | null;
}

export async function insertFollowups(rows: FollowupRow[]) {
  const c = await db();
  await c.batch(
    rows.map((r) => ({
      sql: `INSERT INTO followups (id, lead_id, touch, day_offset, due_at, to_email, subject, body, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [r.id, r.leadId, r.touch, r.dayOffset, r.dueAt, r.toEmail, r.subject, r.body, r.status],
    })),
    'write',
  );
}

function followupFromRow(r: Record<string, unknown>): FollowupRow {
  return {
    id: r.id as string,
    leadId: r.lead_id as string,
    touch: Number(r.touch),
    dayOffset: Number(r.day_offset),
    dueAt: r.due_at as string,
    toEmail: r.to_email as string,
    subject: r.subject as string,
    body: r.body as string,
    status: r.status as FollowupRow['status'],
    delivery: (r.delivery as FollowupRow['delivery']) ?? null,
    providerId: (r.provider_id as string) ?? null,
    sentAt: (r.sent_at as string) ?? null,
    error: (r.error as string) ?? null,
  };
}

export async function listFollowups(leadId: string): Promise<FollowupRow[]> {
  const c = await db();
  const rs = await c.execute({ sql: 'SELECT * FROM followups WHERE lead_id = ? ORDER BY touch', args: [leadId] });
  return rs.rows.map((r) => followupFromRow(r as Record<string, unknown>));
}

export async function claimDueFollowups(nowIso: string, limit = 20): Promise<FollowupRow[]> {
  const c = await db();
  const rs = await c.execute({
    sql: `UPDATE followups SET status = 'due' WHERE id IN (
            SELECT id FROM followups WHERE status = 'scheduled' AND due_at <= ? ORDER BY due_at LIMIT ?)
          RETURNING *`,
    args: [nowIso, limit],
  });
  return rs.rows.map((r) => followupFromRow(r as Record<string, unknown>));
}

export async function markFollowup(id: string, patch: Pick<FollowupRow, 'status'> & Partial<Pick<FollowupRow, 'delivery' | 'providerId' | 'sentAt' | 'error'>>) {
  const c = await db();
  await c.execute({
    sql: 'UPDATE followups SET status = ?, delivery = ?, provider_id = ?, sent_at = ?, error = ? WHERE id = ?',
    args: [patch.status, patch.delivery ?? null, patch.providerId ?? null, patch.sentAt ?? null, patch.error ?? null, id],
  });
}

// ---------------------------------------------------------------- built-in CRM inbox

export async function saveCrmInbox(row: { leadId: string | null; signatureValid: boolean; verifyReason: string | null; payload: unknown }) {
  const c = await db();
  const rs = await c.execute({
    sql: 'INSERT INTO crm_inbox (received_at, lead_id, signature_valid, verify_reason, payload) VALUES (?, ?, ?, ?, ?) RETURNING id',
    args: [now(), row.leadId, row.signatureValid ? 1 : 0, row.verifyReason, json(row.payload)],
  });
  return Number(rs.rows[0]?.id);
}

export async function listCrmInbox(leadId?: string, limit = 20) {
  const c = await db();
  const rs = leadId
    ? await c.execute({ sql: 'SELECT * FROM crm_inbox WHERE lead_id = ? ORDER BY id DESC LIMIT ?', args: [leadId, limit] })
    : await c.execute({ sql: 'SELECT * FROM crm_inbox ORDER BY id DESC LIMIT ?', args: [limit] });
  return rs.rows.map((r) => ({
    id: Number(r.id),
    receivedAt: r.received_at as string,
    leadId: (r.lead_id as string) ?? null,
    signatureValid: Boolean(r.signature_valid),
    verifyReason: (r.verify_reason as string) ?? null,
    payload: parse(r.payload),
  }));
}

/** Compare-and-set on status; false when another request won the race. */
export async function transitionLead(id: string, from: LeadStatus, to: LeadStatus): Promise<boolean> {
  const c = await db();
  const rs = await c.execute({
    sql: 'UPDATE leads SET status = ?, updated_at = ? WHERE id = ? AND status = ?',
    args: [to, now(), id, from],
  });
  return rs.rowsAffected === 1;
}
