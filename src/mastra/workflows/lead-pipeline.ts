import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { config } from '../config';
import { tierForScore } from '../icp';
import { addEvent, appendUsage, updateLead } from '../lib/db';
import { deliverWebhook } from '../lib/deliver';
import { isFreeEmailDomain, normalizeWebsite } from '../lib/domain';
import { scheduleFollowups } from '../lib/scheduler';
import {
  ApprovalDecisionSchema,
  ApprovalSchema,
  DraftsSchema,
  EnrichmentSchema,
  FollowupEmailSchema,
  NormalizedLeadSchema,
  QualificationSchema,
  RawLeadSchema,
  type Drafts,
  type FollowupEmail,
} from '../schemas';
import { fetchWebsiteFacts } from '../tools/fetch-website';
import { lookupDomainFacts } from '../tools/lookup-domain';
import { analystPrompt, writerPrompt } from './prompts';

/**
 * lead-pipeline: intake → enrich → qualify → draft-followups → approval → dispatch
 *
 * Each step carries the accumulated context forward explicitly (no hidden
 * globals), and writes a human-readable event to the app timeline so the UI
 * can render status, duration and real output per step.
 */

// ---------------------------------------------------------------- timeline helper

async function track<T>(leadId: string, step: string, fn: () => Promise<T>, summarize: (out: T) => unknown): Promise<T> {
  const started = Date.now();
  await addEvent(leadId, step, 'started');
  try {
    const out = await fn();
    await addEvent(leadId, step, 'completed', summarize(out), Date.now() - started);
    return out;
  } catch (err) {
    const message = (err as Error).message?.slice(0, 500) ?? 'unknown error';
    await addEvent(leadId, step, 'failed', { error: message }, Date.now() - started);
    await updateLead(leadId, { status: 'failed', error: `${step}: ${message}` });
    throw err;
  }
}

// ---------------------------------------------------------------- schemas carried between steps

const IntakeIn = z.object({ leadId: z.string(), raw: z.record(z.string(), z.unknown()) });
const WithLead = z.object({ leadId: z.string(), lead: NormalizedLeadSchema });
const WithEnrichment = WithLead.extend({ enrichment: EnrichmentSchema });
const WithQualification = WithEnrichment.extend({ qualification: QualificationSchema });
const WithDrafts = WithQualification.extend({ drafts: DraftsSchema });
const WithApproval = WithQualification.extend({ approval: ApprovalSchema });
const DispatchOut = z.object({
  leadId: z.string(),
  decision: z.string(),
  crm: z.object({ status: z.string(), target: z.string(), responseStatus: z.number().nullable(), attempts: z.number() }),
  followups: z.array(z.object({ touch: z.number(), dueAt: z.string(), status: z.string() })),
});

// ---------------------------------------------------------------- 1. intake

export const intakeStep = createStep({
  id: 'intake',
  description: 'Validate and normalise the inbound lead.',
  inputSchema: IntakeIn,
  outputSchema: WithLead,
  execute: async ({ inputData, runId }) => {
    const { leadId } = inputData;
    await updateLead(leadId, { status: 'running', run_id: runId });
    return track(
      leadId,
      'intake',
      async () => {
        const raw = RawLeadSchema.parse(inputData.raw);
        const email = raw.email.toLowerCase();
        const emailDomain = email.split('@')[1];
        const site = normalizeWebsite(raw.website);
        const lead = {
          name: raw.name,
          firstName: raw.name.split(/\s+/)[0],
          email,
          emailDomain,
          isFreeEmail: isFreeEmailDomain(emailDomain),
          company: raw.company,
          title: raw.title,
          website: site ? site.toString() : null,
          websiteDomain: site ? site.hostname.replace(/^www\./, '') : null,
          message: raw.message,
          source: raw.source || 'webhook',
        };
        await updateLead(leadId, { lead });
        return { leadId, lead };
      },
      (o) => ({ lead: o.lead }),
    );
  },
});

// ---------------------------------------------------------------- 2. enrich

export const enrichStep = createStep({
  id: 'enrich',
  description: 'Read the company website (SSRF-guarded) and look up email DNS facts.',
  inputSchema: WithLead,
  outputSchema: WithEnrichment,
  execute: async ({ inputData }) => {
    const { leadId, lead } = inputData;
    return track(
      leadId,
      'enrich',
      async () => {
        // Both lookups run in parallel; neither throws for "site said no".
        const [website, domain] = await Promise.all([
          fetchWebsiteFacts(lead.website),
          lookupDomainFacts(lead.email, lead.websiteDomain),
        ]);
        const enrichment = { website, domain };
        await updateLead(leadId, { enrichment });
        return { ...inputData, enrichment };
      },
      (o) => ({
        website: {
          status: o.enrichment.website.status,
          reason: o.enrichment.website.reason,
          title: o.enrichment.website.title,
          pagesRead: o.enrichment.website.pagesRead,
          techHints: o.enrichment.website.techHints,
        },
        domain: {
          emailProvider: o.enrichment.domain.emailProvider,
          matchesWebsite: o.enrichment.domain.matchesWebsite,
          sendingTools: o.enrichment.domain.sendingTools,
        },
      }),
    );
  },
});

// ---------------------------------------------------------------- 3. qualify

export const qualifyStep = createStep({
  id: 'qualify',
  description: 'lead-analyst agent scores the lead against the ICP (structured output).',
  inputSchema: WithEnrichment,
  outputSchema: WithQualification,
  execute: async ({ inputData, mastra }) => {
    const { leadId, lead, enrichment } = inputData;
    return track(
      leadId,
      'qualify',
      async () => {
        const agent = mastra.getAgent('leadAnalyst');
        const t0 = Date.now();
        const res = await agent.generate(analystPrompt(lead, enrichment), {
          structuredOutput: { schema: QualificationSchema },
          modelSettings: { maxOutputTokens: config().ANALYST_MAX_OUTPUT_TOKENS },
          // Effort is the cost/latency lever on adaptive-thinking models.
          providerOptions: { anthropic: { effort: 'medium' } },
        });
        const raw = res.object;
        if (!raw) throw new Error('lead-analyst returned no structured output');
        // The tier is a function of the score — enforce it instead of trusting the model.
        const qualification = { ...raw, tier: tierForScore(raw.score) };
        await appendUsage(leadId, {
          step: 'qualify',
          model: config().ANALYST_MODEL,
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
          durationMs: Date.now() - t0,
        });
        await updateLead(leadId, { qualification, score: qualification.score, tier: qualification.tier });
        return { ...inputData, qualification };
      },
      (o) => ({ score: o.qualification.score, tier: o.qualification.tier, model: config().ANALYST_MODEL }),
    );
  },
});

// ---------------------------------------------------------------- 4. draft-followups

const DAY_OFFSETS = [0, 3, 7] as const;

/** Make the sequence exactly touches 1..3 on days 0/3/7 whatever the model did. */
export function normalizeSequence(drafts: Drafts): Drafts {
  const sorted = [...drafts.emails].sort((a, b) => a.touch - b.touch).slice(0, 3);
  return {
    crmNote: drafts.crmNote.trim(),
    emails: sorted.map((e, i) => ({ ...e, touch: i + 1, dayOffset: DAY_OFFSETS[i] })),
  };
}

export const draftStep = createStep({
  id: 'draft-followups',
  description: 'followup-writer agent drafts a 3-touch sequence and a CRM note (structured output).',
  inputSchema: WithQualification,
  outputSchema: WithDrafts,
  execute: async ({ inputData, mastra }) => {
    const { leadId, lead, enrichment, qualification } = inputData;
    return track(
      leadId,
      'draft-followups',
      async () => {
        const agent = mastra.getAgent('followupWriter');
        const t0 = Date.now();
        const res = await agent.generate(writerPrompt(lead, enrichment, qualification), {
          structuredOutput: { schema: DraftsSchema },
          modelSettings: { maxOutputTokens: config().WRITER_MAX_OUTPUT_TOKENS },
          providerOptions: { anthropic: { effort: 'low' } },
        });
        if (!res.object) throw new Error('followup-writer returned no structured output');
        const drafts = normalizeSequence(res.object);
        await appendUsage(leadId, {
          step: 'draft-followups',
          model: config().WRITER_MODEL,
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
          durationMs: Date.now() - t0,
        });
        await updateLead(leadId, { drafts });
        return { ...inputData, drafts };
      },
      (o) => ({ subjects: o.drafts.emails.map((e) => e.subject), crmNote: o.drafts.crmNote, model: config().WRITER_MODEL }),
    );
  },
});

// ---------------------------------------------------------------- 5. approval (human in the loop)

export function approvalPolicy(tier: string, autoApprove: boolean) {
  if (tier === 'hot') return { requiresHuman: true, policy: 'Hot lead: a human must approve before anything is sent.' };
  if (!autoApprove) return { requiresHuman: true, policy: 'AUTO_APPROVE=false: every sequence is reviewed by a human.' };
  return { requiresHuman: false, policy: `Auto-approved: ${tier} lead and AUTO_APPROVE=true.` };
}

const ApprovalSuspend = z.object({
  reason: z.string(),
  tier: z.string(),
  score: z.number(),
  emails: z.array(FollowupEmailSchema),
  crmNote: z.string(),
  suspendedAt: z.string(),
});

export const approvalStep = createStep({
  id: 'approval',
  description: 'Suspends for a human to approve, edit or reject the drafted sequence.',
  inputSchema: WithDrafts,
  outputSchema: WithApproval,
  suspendSchema: ApprovalSuspend,
  resumeSchema: ApprovalDecisionSchema,
  execute: async ({ inputData, resumeData, suspendData, suspend }) => {
    const { leadId, drafts, qualification, ...rest } = inputData;
    const { requiresHuman, policy } = approvalPolicy(qualification.tier, config().AUTO_APPROVE);

    if (!requiresHuman) {
      const approval = {
        decision: 'auto-approve' as const,
        requiredHuman: false,
        policy,
        reviewer: null,
        note: null,
        emails: drafts.emails,
        crmNote: drafts.crmNote,
      };
      await addEvent(leadId, 'approval', 'completed', { decision: 'auto-approve', policy }, 0);
      await updateLead(leadId, { approval });
      return { leadId, ...rest, qualification, approval };
    }

    if (!resumeData) {
      const suspendedAt = new Date().toISOString();
      await updateLead(leadId, { status: 'awaiting_approval' });
      await addEvent(leadId, 'approval', 'suspended', { policy, tier: qualification.tier, score: qualification.score });
      return await suspend({
        reason: policy,
        tier: qualification.tier,
        score: qualification.score,
        emails: drafts.emails,
        crmNote: drafts.crmNote,
        suspendedAt,
      });
    }

    // Resumed by POST /leads/:id/approve.
    let emails: FollowupEmail[] = drafts.emails;
    if (resumeData.decision === 'edit' && resumeData.emails?.length) {
      const edits = new Map(resumeData.emails.map((e) => [e.touch, e]));
      emails = drafts.emails.map((e) => {
        const edit = edits.get(e.touch);
        return edit ? { ...e, subject: edit.subject, body: edit.body } : e;
      });
    }
    const approval = {
      decision: resumeData.decision,
      requiredHuman: true,
      policy,
      reviewer: resumeData.reviewer ?? 'demo reviewer',
      note: resumeData.note ?? null,
      emails: resumeData.decision === 'reject' ? [] : emails,
      crmNote: drafts.crmNote,
    };
    const waitedMs = suspendData?.suspendedAt ? Date.now() - Date.parse(suspendData.suspendedAt) : undefined;
    await addEvent(leadId, 'approval', 'resumed', { decision: resumeData.decision, edited: resumeData.decision === 'edit' });
    await addEvent(leadId, 'approval', 'completed', { decision: resumeData.decision, policy, note: approval.note }, waitedMs);
    await updateLead(leadId, { approval, status: 'running' });
    return { leadId, ...rest, qualification, approval };
  },
});

// ---------------------------------------------------------------- 6. dispatch

export function buildCrmPayload(input: z.infer<typeof WithApproval>, followups: Array<{ touch: number; dueAt: string; subject: string }>) {
  const { leadId, lead, enrichment, qualification, approval } = input;
  return {
    event: approval.decision === 'reject' ? 'lead.rejected' : 'lead.qualified',
    version: 1,
    leadId,
    occurredAt: new Date().toISOString(),
    lead: {
      name: lead.name,
      email: lead.email,
      company: lead.company,
      title: lead.title,
      website: lead.website,
      source: lead.source,
      message: lead.message,
    },
    qualification: {
      score: qualification.score,
      tier: qualification.tier,
      summary: qualification.companySummary,
      icpFitReasons: qualification.icpFitReasons,
      buyingSignals: qualification.buyingSignals,
      redFlags: qualification.redFlags,
      missingInfo: qualification.missingInfo,
      nextAction: qualification.recommendedNextAction,
    },
    enrichment: {
      websiteStatus: enrichment.website.status,
      websiteTitle: enrichment.website.title,
      techStack: enrichment.website.techHints,
      socialLinks: enrichment.website.socialLinks,
      emailProvider: enrichment.domain.emailProvider,
      emailMatchesWebsite: enrichment.domain.matchesWebsite,
    },
    approval: { decision: approval.decision, reviewer: approval.reviewer, policy: approval.policy },
    crmNote: approval.crmNote,
    followups,
  };
}

export const dispatchStep = createStep({
  id: 'dispatch',
  description: 'POST the signed lead to the CRM webhook and schedule the follow-up jobs.',
  inputSchema: WithApproval,
  outputSchema: DispatchOut,
  execute: async ({ inputData }) => {
    const { leadId, lead, approval } = inputData;
    return track(
      leadId,
      'dispatch',
      async () => {
        const rejected = approval.decision === 'reject';
        const scheduled = rejected ? [] : await scheduleFollowups(leadId, lead.email, approval.emails);
        const payload = buildCrmPayload(
          inputData,
          scheduled.map((f) => ({ touch: f.touch, dueAt: f.dueAt, subject: f.subject })),
        );
        const outbox = await deliverWebhook(leadId, payload);
        const result = {
          leadId,
          decision: approval.decision,
          crm: {
            status: outbox.status,
            target: outbox.target,
            responseStatus: outbox.responseStatus,
            attempts: outbox.attempts.length,
          },
          followups: scheduled.map((f) => ({ touch: f.touch, dueAt: f.dueAt, status: f.status })),
        };
        await updateLead(leadId, { dispatch: result, status: rejected ? 'rejected' : 'completed' });
        return result;
      },
      (o) => o,
    );
  },
});

// ---------------------------------------------------------------- workflow

export const leadPipeline = createWorkflow({
  id: 'lead-pipeline',
  description: 'Qualify an inbound lead, enrich it, draft follow-ups, wait for approval, then dispatch.',
  inputSchema: IntakeIn,
  outputSchema: DispatchOut,
})
  .then(intakeStep)
  .then(enrichStep)
  .then(qualifyStep)
  .then(draftStep)
  .then(approvalStep)
  .then(dispatchStep)
  .commit();
