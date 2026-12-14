import { Resolver } from 'node:dns/promises';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { isFreeEmailDomain, providerFromMx, registrableDomain, sendingToolsFromSpf, spfIncludes } from '../lib/domain';
import { DomainFactsSchema, type DomainFacts } from '../schemas';

/**
 * DNS-only enrichment: who hosts the lead's email (MX), whether the domain can
 * receive mail at all, which sending tools its SPF record authorises, and
 * whether the email domain matches the website. No HTTP, so no SSRF surface.
 */
export async function lookupDomainFacts(email: string, websiteDomain: string | null): Promise<DomainFacts> {
  const emailDomain = email.split('@')[1]?.toLowerCase() ?? '';
  const isFreeEmail = isFreeEmailDomain(emailDomain);
  const matchesWebsite = websiteDomain ? registrableDomain(emailDomain) === registrableDomain(websiteDomain) : null;

  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  const [mx, txt] = await Promise.allSettled([resolver.resolveMx(emailDomain), resolver.resolveTxt(emailDomain)]);

  const mxRecords =
    mx.status === 'fulfilled' ? mx.value.sort((a, b) => a.priority - b.priority).map((r) => r.exchange).slice(0, 5) : [];
  const includes = txt.status === 'fulfilled' ? spfIncludes(txt.value) : [];
  const error =
    mx.status === 'rejected' ? `MX lookup failed (${(mx.reason as NodeJS.ErrnoException).code ?? 'error'})` : undefined;

  return {
    emailDomain,
    mxRecords,
    emailProvider: isFreeEmail ? 'Personal mailbox (free provider)' : providerFromMx(mxRecords),
    acceptsEmail: mxRecords.length > 0,
    isFreeEmail,
    matchesWebsite,
    spfIncludes: includes,
    sendingTools: sendingToolsFromSpf(includes),
    ...(error ? { error } : {}),
  };
}

export const lookupDomainTool = createTool({
  id: 'lookup-domain',
  description:
    'Look up DNS facts for a lead email: MX records and email provider, SPF-authorised sending tools, free-mail detection and whether the email domain matches the company website.',
  inputSchema: z.object({ email: z.string(), websiteDomain: z.string().nullable() }),
  outputSchema: DomainFactsSchema,
  execute: async ({ email, websiteDomain }) => lookupDomainFacts(email, websiteDomain),
});
