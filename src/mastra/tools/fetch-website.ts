import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { extractPage } from '../lib/html';
import { safeFetch, SsrfError, type SafeFetchOptions } from '../lib/ssrf';
import { WebsiteFactsSchema, type WebsiteFacts } from '../schemas';

const BLOCKED_STATUSES = new Set([401, 403, 406, 429, 451, 503]);
const EXCERPT_CHARS = 2500;

function emptyFacts(url: string | null, status: WebsiteFacts['status'], reason?: string): WebsiteFacts {
  return {
    status,
    reason,
    url,
    finalUrl: null,
    httpStatus: null,
    title: null,
    description: null,
    headings: [],
    textExcerpt: '',
    socialLinks: [],
    techHints: [],
    contactEmails: [],
    pagesRead: [],
  };
}

/**
 * Reads a company homepage (+ its About page when linked or at /about) and
 * returns compact, model-ready facts. Never throws for "the site said no":
 * bot walls, timeouts and SSRF refusals come back as a status + reason so the
 * pipeline keeps going with whatever else it knows.
 */
export async function fetchWebsiteFacts(url: string | null, fetchOptions: SafeFetchOptions = {}): Promise<WebsiteFacts> {
  if (!url) return emptyFacts(null, 'skipped', 'no website provided');

  let home;
  try {
    home = await safeFetch(url, fetchOptions);
  } catch (err) {
    if (err instanceof SsrfError) return emptyFacts(url, 'unreachable', `refused by SSRF guard: ${err.message}`);
    const code = (err as NodeJS.ErrnoException).code ?? (err as Error).name;
    const reason =
      code === 'TimeoutError' || code === 'AbortError'
        ? 'could not read site (timed out)'
        : code === 'ENOTFOUND'
          ? 'could not read site (domain does not resolve)'
          : `could not read site (${code || 'network error'})`;
    return emptyFacts(url, 'unreachable', reason);
  }

  if (BLOCKED_STATUSES.has(home.status)) {
    return {
      ...emptyFacts(url, 'blocked', `could not read site (HTTP ${home.status} — the site blocks automated requests)`),
      finalUrl: home.url,
      httpStatus: home.status,
    };
  }
  if (home.status >= 400 || !home.body) {
    return {
      ...emptyFacts(url, 'unreachable', `could not read site (HTTP ${home.status}${home.body ? '' : ', no HTML'})`),
      finalUrl: home.url,
      httpStatus: home.status,
    };
  }

  const page = extractPage(home.body, home.url, EXCERPT_CHARS);
  const pagesRead = [home.url];
  let text = page.text;
  const headings = [...page.headings];
  const social = new Set(page.socialLinks);
  const emails = new Set(page.contactEmails);
  const tech = new Set(page.techHints);

  // Best effort About page: linked one first, otherwise /about. Failures are fine.
  const aboutUrl = page.aboutUrl ?? new URL('/about', home.url).toString();
  if (aboutUrl !== home.url) {
    try {
      const about = await safeFetch(aboutUrl, { ...fetchOptions, timeoutMs: Math.min(fetchOptions.timeoutMs ?? 6000, 6000) });
      if (about.status === 200 && about.body) {
        const a = extractPage(about.body, about.url, 1200);
        pagesRead.push(about.url);
        text = `${text}\n\n[About page] ${a.text}`;
        for (const h of a.headings) if (!headings.includes(h)) headings.push(h);
        a.socialLinks.forEach((s) => social.add(s));
        a.contactEmails.forEach((e) => emails.add(e));
        a.techHints.forEach((t) => tech.add(t));
      }
    } catch {
      // About page is optional.
    }
  }

  return {
    status: 'ok',
    url,
    finalUrl: home.url,
    httpStatus: home.status,
    title: page.title,
    description: page.description,
    headings: headings.slice(0, 12),
    textExcerpt: text.slice(0, EXCERPT_CHARS + 1300),
    socialLinks: [...social].slice(0, 8),
    techHints: [...tech],
    contactEmails: [...emails].slice(0, 5),
    pagesRead,
  };
}

export const fetchWebsiteTool = createTool({
  id: 'fetch-website',
  description:
    'Fetch a company website (homepage + About page) through an SSRF guard and return title, description, headings, a text excerpt, social links, contact emails and detected marketing/CRM/chat tech.',
  inputSchema: z.object({ url: z.string().nullable() }),
  outputSchema: WebsiteFactsSchema,
  execute: async ({ url }) => fetchWebsiteFacts(url),
});
