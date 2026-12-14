import { describe, expect, it } from 'vitest';
import { isFreeEmailDomain, normalizeWebsite, registrableDomain, spfIncludes, sendingToolsFromSpf, providerFromMx } from '../src/mastra/lib/domain';
import { mapInboundPayload } from '../src/mastra/lib/inbound';
import { ApprovalDecisionSchema, DraftsSchema, LIMITS, QualificationSchema, RawLeadSchema } from '../src/mastra/schemas';
import { normalizeSequence, approvalPolicy } from '../src/mastra/workflows/lead-pipeline';
import { tierForScore } from '../src/mastra/icp';

describe('RawLeadSchema', () => {
  it('trims, defaults optional fields and validates email', () => {
    const lead = RawLeadSchema.parse({ name: '  Ada ', email: ' ada@acme.io ' });
    expect(lead).toEqual({ name: 'Ada', email: 'ada@acme.io', company: '', website: '', message: '', title: '', source: 'webhook' });
    expect(RawLeadSchema.safeParse({ name: 'Ada', email: 'not-an-email' }).success).toBe(false);
    expect(RawLeadSchema.safeParse({ email: 'a@b.co' }).success).toBe(false);
  });

  it('enforces input size limits', () => {
    const r = RawLeadSchema.safeParse({ name: 'A', email: 'a@b.co', message: 'x'.repeat(LIMITS.message + 1) });
    expect(r.success).toBe(false);
  });
});

describe('agent output schemas', () => {
  it('QualificationSchema bounds the score', () => {
    const base = { tier: 'hot', companySummary: 's', icpFitReasons: [], buyingSignals: [], redFlags: [], missingInfo: [], recommendedNextAction: 'x' };
    expect(QualificationSchema.safeParse({ ...base, score: 101 }).success).toBe(false);
    expect(QualificationSchema.safeParse({ ...base, score: 80 }).success).toBe(true);
  });

  it('DraftsSchema requires exactly three touches and normalizeSequence pins days 0/3/7', () => {
    const email = (touch: number, dayOffset: number) => ({ touch, dayOffset, subject: `S${touch}`, body: 'B' });
    expect(DraftsSchema.safeParse({ emails: [email(1, 0)], crmNote: 'n' }).success).toBe(false);
    const fixed = normalizeSequence({ emails: [email(3, 9), email(1, 1), email(2, 2)], crmNote: ' note ' });
    expect(fixed.emails.map((e) => [e.touch, e.dayOffset, e.subject])).toEqual([[1, 0, 'S1'], [2, 3, 'S2'], [3, 7, 'S3']]);
    expect(fixed.crmNote).toBe('note');
  });

  it('ApprovalDecisionSchema accepts approve / edit / reject only', () => {
    expect(ApprovalDecisionSchema.safeParse({ decision: 'approve' }).success).toBe(true);
    expect(ApprovalDecisionSchema.safeParse({ decision: 'edit', emails: [{ touch: 1, subject: 'a', body: 'b' }] }).success).toBe(true);
    expect(ApprovalDecisionSchema.safeParse({ decision: 'yolo' }).success).toBe(false);
  });
});

describe('tiering and approval policy', () => {
  it('derives tier from score thresholds', () => {
    expect([90, 75, 74, 45, 44, 0].map(tierForScore)).toEqual(['hot', 'hot', 'warm', 'warm', 'cold', 'cold']);
  });
  it('always requires a human for hot leads, even with AUTO_APPROVE', () => {
    expect(approvalPolicy('hot', true).requiresHuman).toBe(true);
    expect(approvalPolicy('warm', true).requiresHuman).toBe(false);
    expect(approvalPolicy('cold', false).requiresHuman).toBe(true);
  });
});

describe('mapInboundPayload', () => {
  it('passes flat payloads through and folds aliases', () => {
    expect(mapInboundPayload({ full_name: 'Ada L', work_email: 'ada@acme.io', company_name: 'Acme', url: 'acme.io', comments: 'hi', utm_source: 'ads' })).toEqual({
      name: 'Ada L', email: 'ada@acme.io', company: 'Acme', website: 'acme.io', message: 'hi', source: 'ads',
    });
  });

  it('joins first/last name and unwraps { data: ... }', () => {
    expect(mapInboundPayload({ data: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@acme.io' } })).toMatchObject({
      name: 'Ada Lovelace', email: 'ada@acme.io',
    });
  });

  it('maps Typeform form_response answers by ref and by type', () => {
    const out = mapInboundPayload({
      form_response: {
        hidden: { utm_source: 'typeform-lp' },
        answers: [
          { type: 'text', text: 'Ada', field: { ref: 'name' } },
          { type: 'email', email: 'ada@acme.io', field: { ref: 'q1' } },
          { type: 'url', url: 'https://acme.io', field: { ref: 'q2' } },
          { type: 'long_text', text: 'Need pipeline', field: { ref: 'q3' } },
        ],
      },
    });
    expect(out).toEqual({ name: 'Ada', email: 'ada@acme.io', website: 'https://acme.io', message: 'Need pipeline', source: 'typeform-lp' });
  });

  it('returns an empty object for non-objects', () => {
    expect(mapInboundPayload('nope')).toEqual({});
    expect(mapInboundPayload([1, 2])).toEqual({});
  });
});

describe('domain helpers', () => {
  it('normalises websites and rejects non-http schemes', () => {
    expect(normalizeWebsite('acme.io')?.toString()).toBe('https://acme.io/');
    expect(normalizeWebsite('http://acme.io/about#x')?.toString()).toBe('http://acme.io/about');
    expect(normalizeWebsite('javascript:alert(1)')).toBeNull();
    expect(normalizeWebsite('localhost')).toBeNull();
    expect(normalizeWebsite('')).toBeNull();
  });

  it('approximates registrable domains', () => {
    expect(registrableDomain('www.acme.io')).toBe('acme.io');
    expect(registrableDomain('mail.eu.acme.io')).toBe('acme.io');
    expect(registrableDomain('shop.acme.co.uk')).toBe('acme.co.uk');
    expect(registrableDomain('acme.com.mx')).toBe('acme.com.mx');
  });

  it('detects free mail, MX providers and SPF sending tools', () => {
    expect(isFreeEmailDomain('gmail.com')).toBe(true);
    expect(isFreeEmailDomain('acme.io')).toBe(false);
    expect(providerFromMx(['aspmx.l.google.com.'])).toBe('Google Workspace');
    expect(providerFromMx(['acme-io.mail.protection.outlook.com'])).toBe('Microsoft 365');
    expect(providerFromMx([])).toBeNull();
    const inc = spfIncludes([['v=spf1 include:_spf.google.com ', 'include:sendgrid.net include:mail.zendesk.com ~all']]);
    expect(inc).toEqual(['_spf.google.com', 'sendgrid.net', 'mail.zendesk.com']);
    expect(sendingToolsFromSpf(inc)).toEqual(['SendGrid', 'Zendesk']);
  });
});
