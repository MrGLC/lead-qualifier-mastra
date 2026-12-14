import { z } from 'zod';

/** Hard limits for anything a visitor can submit. */
export const LIMITS = {
  name: 120,
  email: 254,
  company: 160,
  website: 2048,
  message: 4000,
  source: 60,
  title: 120,
} as const;

const trimmed = (max: number) => z.string().trim().max(max);

/** What the inbound webhook / form accepts after payload mapping. */
export const RawLeadSchema = z.object({
  name: trimmed(LIMITS.name).min(1, 'name is required'),
  email: trimmed(LIMITS.email).pipe(z.email('email is invalid')),
  company: trimmed(LIMITS.company).optional().default(''),
  website: trimmed(LIMITS.website).optional().default(''),
  message: trimmed(LIMITS.message).optional().default(''),
  title: trimmed(LIMITS.title).optional().default(''),
  source: trimmed(LIMITS.source).optional().default('webhook'),
});
export type RawLead = z.infer<typeof RawLeadSchema>;

export const NormalizedLeadSchema = z.object({
  name: z.string(),
  firstName: z.string(),
  email: z.string(),
  emailDomain: z.string(),
  isFreeEmail: z.boolean(),
  company: z.string(),
  title: z.string(),
  website: z.string().nullable(),
  websiteDomain: z.string().nullable(),
  message: z.string(),
  source: z.string(),
});
export type NormalizedLead = z.infer<typeof NormalizedLeadSchema>;

export const WebsiteFactsSchema = z.object({
  status: z.enum(['ok', 'blocked', 'unreachable', 'skipped']),
  reason: z.string().optional(),
  url: z.string().nullable(),
  finalUrl: z.string().nullable(),
  httpStatus: z.number().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  headings: z.array(z.string()),
  textExcerpt: z.string(),
  socialLinks: z.array(z.string()),
  techHints: z.array(z.string()),
  contactEmails: z.array(z.string()),
  pagesRead: z.array(z.string()),
});
export type WebsiteFacts = z.infer<typeof WebsiteFactsSchema>;

export const DomainFactsSchema = z.object({
  emailDomain: z.string(),
  mxRecords: z.array(z.string()),
  emailProvider: z.string().nullable(),
  acceptsEmail: z.boolean(),
  isFreeEmail: z.boolean(),
  matchesWebsite: z.boolean().nullable(),
  spfIncludes: z.array(z.string()),
  sendingTools: z.array(z.string()),
  error: z.string().optional(),
});
export type DomainFacts = z.infer<typeof DomainFactsSchema>;

export const EnrichmentSchema = z.object({
  website: WebsiteFactsSchema,
  domain: DomainFactsSchema,
});
export type Enrichment = z.infer<typeof EnrichmentSchema>;

/** Structured output of the lead-analyst agent. */
export const QualificationSchema = z.object({
  score: z.number().int().min(0).max(100).describe('Overall fit and intent, 0–100'),
  tier: z.enum(['hot', 'warm', 'cold']),
  companySummary: z.string().describe('2–3 sentences: what the company does and for whom, from the evidence only'),
  icpFitReasons: z.array(z.string()).describe('Why the lead does or does not match the ICP; cite evidence'),
  buyingSignals: z.array(z.string()),
  redFlags: z.array(z.string()),
  missingInfo: z.array(z.string()).describe('Facts a rep should find out on the first call'),
  recommendedNextAction: z.string().describe('One concrete next step for the sales team'),
});
export type Qualification = z.infer<typeof QualificationSchema>;

export const FollowupEmailSchema = z.object({
  touch: z.number().int().min(1).max(3),
  dayOffset: z.number().int().min(0).max(30),
  subject: z.string().min(1).max(140),
  body: z.string().min(1).max(2500),
});
export type FollowupEmail = z.infer<typeof FollowupEmailSchema>;

/** Structured output of the followup-writer agent. */
export const DraftsSchema = z.object({
  emails: z.array(FollowupEmailSchema).length(3),
  crmNote: z.string().max(280).describe('One line for the CRM activity log'),
});
export type Drafts = z.infer<typeof DraftsSchema>;

export const ApprovalDecisionSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject']),
  emails: z
    .array(
      z.object({
        touch: z.number().int().min(1).max(3),
        subject: z.string().trim().min(1).max(140),
        body: z.string().trim().min(1).max(2500),
      }),
    )
    .max(3)
    .optional(),
  note: z.string().trim().max(500).optional(),
  reviewer: z.string().trim().max(80).optional(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject', 'auto-approve']),
  requiredHuman: z.boolean(),
  policy: z.string(),
  reviewer: z.string().nullable(),
  note: z.string().nullable(),
  emails: z.array(FollowupEmailSchema),
  crmNote: z.string(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const UsageSchema = z.object({
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
});
export type Usage = z.infer<typeof UsageSchema>;
