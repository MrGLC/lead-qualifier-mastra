import type { Enrichment, NormalizedLead, Qualification } from '../schemas';

/** Strip angle brackets so scraped text cannot close our XML-ish data tags. */
const safe = (s: string | null | undefined) => (s ?? '').replace(/[<>]/g, ' ');
const list = (items: string[]) => (items.length ? items.map((i) => `- ${safe(i)}`).join('\n') : '- (none)');

export function leadBlock(lead: NormalizedLead): string {
  return [
    '<lead>',
    `name: ${safe(lead.name)}`,
    `title: ${safe(lead.title) || '(not given)'}`,
    `email: ${safe(lead.email)}`,
    `company: ${safe(lead.company) || '(not given)'}`,
    `website: ${safe(lead.website) || '(not given)'}`,
    `source: ${safe(lead.source)}`,
    `message: ${safe(lead.message) || '(empty)'}`,
    '</lead>',
  ].join('\n');
}

export function enrichmentBlock(e: Enrichment): string {
  const w = e.website;
  const d = e.domain;
  const website =
    w.status === 'ok'
      ? [
          `status: read OK (${w.pagesRead.length} page${w.pagesRead.length === 1 ? '' : 's'})`,
          `title: ${safe(w.title)}`,
          `meta description: ${safe(w.description)}`,
          `headings:\n${list(w.headings)}`,
          `tech detected: ${w.techHints.join(', ') || '(none)'}`,
          `social: ${w.socialLinks.join(', ') || '(none)'}`,
          `text excerpt:\n${safe(w.textExcerpt)}`,
        ].join('\n')
      : `status: ${w.status} — ${safe(w.reason)}`;
  const dns = [
    `email domain: ${d.emailDomain}`,
    `free/personal email: ${d.isFreeEmail ? 'yes' : 'no'}`,
    `email provider (MX): ${d.emailProvider ?? 'unknown'}`,
    `domain accepts email: ${d.acceptsEmail ? 'yes' : 'no'}`,
    `email domain matches website: ${d.matchesWebsite === null ? 'n/a (no website)' : d.matchesWebsite ? 'yes' : 'no'}`,
    `sending tools in SPF: ${d.sendingTools.join(', ') || '(none)'}`,
  ].join('\n');
  return `<website>\n${website}\n</website>\n<dns>\n${dns}\n</dns>`;
}

export function analystPrompt(lead: NormalizedLead, enrichment: Enrichment): string {
  return [
    'Qualify this inbound lead against the ICP. Use only the evidence below.',
    leadBlock(lead),
    enrichmentBlock(enrichment),
  ].join('\n\n');
}

export function writerPrompt(lead: NormalizedLead, enrichment: Enrichment, q: Qualification): string {
  return [
    `Draft the 3-touch follow-up sequence for ${safe(lead.firstName)} (${q.tier} lead, score ${q.score}).`,
    leadBlock(lead),
    enrichmentBlock(enrichment),
    [
      '<analysis>',
      `summary: ${safe(q.companySummary)}`,
      `buying signals:\n${list(q.buyingSignals)}`,
      `open questions:\n${list(q.missingInfo)}`,
      `recommended next action: ${safe(q.recommendedNextAction)}`,
      '</analysis>',
    ].join('\n'),
  ].join('\n\n');
}
