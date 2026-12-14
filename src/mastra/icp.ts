/**
 * Ideal Customer Profile — the single place to tune who counts as a good lead.
 *
 * The default describes a B2B lead-generation / marketing agency's buyer:
 * companies that sell to other businesses and could pay for outbound,
 * paid acquisition, SEO/content or marketing-ops help. Edit this object (or
 * swap it per tenant) and both agents pick it up on the next run.
 */
export const ICP = {
  sellerName: 'Northwind Growth',
  sellerPitch:
    'a B2B lead-generation agency that runs outbound, paid acquisition and marketing-ops programs that fill sales pipelines',

  idealCustomer: [
    'B2B company (sells to other businesses), roughly 10–1,000 employees',
    'Has a sales team or a clear sales motion (demos, quotes, contracts) that needs pipeline',
    'Sells something with enough deal value to justify paid lead generation (SaaS, services, industrial, logistics, fintech, healthcare B2B)',
    'Shows marketing maturity or intent: CRM/marketing automation, analytics, ad pixels, active content, hiring for sales or marketing',
  ],

  goodSignals: [
    'Message mentions pipeline, leads, demos, outbound, growth targets, a launch or a new market',
    'Corporate email on the same domain as the website',
    'Website exposes a CRM or marketing-automation stack (HubSpot, Salesforce/Pardot, Marketo, ActiveCampaign)',
    'Clear decision-maker title (founder, CEO, VP/Head of Sales or Marketing, RevOps)',
  ],

  disqualifiers: [
    'Pure B2C retail or consumer apps with no business buyers',
    'Students, job seekers, vendors pitching their own services, or spam',
    'Personal / free email with no company website',
    'Website unreachable AND no company context in the message',
  ],

  /** Score thresholds. The tier is always derived from the score with these. */
  tiers: { hot: 75, warm: 45 },
} as const;

export type Tier = 'hot' | 'warm' | 'cold';

export function tierForScore(score: number): Tier {
  if (score >= ICP.tiers.hot) return 'hot';
  if (score >= ICP.tiers.warm) return 'warm';
  return 'cold';
}

export function icpAsPrompt(): string {
  const list = (items: readonly string[]) => items.map((i) => `- ${i}`).join('\n');
  return [
    `You qualify inbound leads for ${ICP.sellerName}, ${ICP.sellerPitch}.`,
    '',
    'Ideal customer profile:',
    list(ICP.idealCustomer),
    '',
    'Positive signals:',
    list(ICP.goodSignals),
    '',
    'Disqualifiers:',
    list(ICP.disqualifiers),
    '',
    `Scoring: 0–100. ${ICP.tiers.hot}+ = hot, ${ICP.tiers.warm}–${ICP.tiers.hot - 1} = warm, below ${ICP.tiers.warm} = cold.`,
  ].join('\n');
}
