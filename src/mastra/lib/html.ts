import * as cheerio from 'cheerio';

/**
 * Pure HTML → facts extraction. No network here so it is trivially testable.
 */

export interface PageFacts {
  title: string | null;
  description: string | null;
  headings: string[];
  text: string;
  socialLinks: string[];
  contactEmails: string[];
  techHints: string[];
  aboutUrl: string | null;
}

/** Fingerprints that matter to a marketing agency: what the prospect already runs. */
const TECH_FINGERPRINTS: Array<[label: string, pattern: RegExp]> = [
  // Patterns target script/asset hosts and init snippets, not prose, so a blog
  // post that merely mentions "Salesforce" does not count as running it.
  ['Google Analytics', /googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js|gtag\(\s*['"]config/i],
  ['Google Tag Manager', /googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]{5,}/],
  ['Meta Pixel', /connect\.facebook\.net\/[^"']*fbevents\.js|fbq\(\s*['"]init/i],
  ['LinkedIn Insight Tag', /snap\.licdn\.com\/li\.lms-analytics|_linkedin_partner_id/i],
  ['Google Ads', /googleadservices\.com\/pagead|['"]AW-\d{6,}/],
  ['HubSpot', /js\.hs-scripts\.com|js\.hsforms\.net|js\.hs-analytics\.net|js\.hubspot\.com|js\.hs-banner\.com/i],
  ['Salesforce / Pardot', /pi\.pardot\.com|go\.pardot\.com|\.my\.salesforce\.com|force\.com\/(embeddedservice|lightning)|salesforceliveagent\.com/i],
  ['Marketo', /munchkin\.marketo\.net|mktoForms2|\.marketo\.com\/js\//i],
  ['ActiveCampaign', /trackcmp\.net|\.activehosted\.com/i],
  ['Mailchimp', /chimpstatic\.com|\.list-manage\.com/i],
  ['Klaviyo', /static\.klaviyo\.com|klaviyo\.js/i],
  ['Segment', /cdn\.segment\.com\/analytics\.js/i],
  ['Hotjar', /static\.hotjar\.com|hjSiteSettings|hotjar-\d+\.js/i],
  ['Intercom', /widget\.intercom\.io|js\.intercomcdn\.com|intercomSettings/i],
  ['Drift', /js\.driftt\.com/i],
  ['Zendesk', /static\.zdassets\.com|zEmbed/i],
  ['Crisp', /client\.crisp\.chat/i],
  ['tawk.to', /embed\.tawk\.to/i],
  ['LiveChat', /cdn\.livechatinc\.com/i],
  ['Calendly', /assets\.calendly\.com|calendly\.com\/[a-z0-9_-]+\/[a-z0-9_-]+/i],
  ['WordPress', /\/wp-content\/|\/wp-includes\//i],
  ['Webflow', /assets\.website-files\.com|data-wf-page/i],
  ['Shopify', /cdn\.shopify\.com|Shopify\.theme/i],
  ['Wix', /static\.wixstatic\.com|static\.parastorage\.com/i],
  ['Squarespace', /static1\.squarespace\.com/i],
  ['Next.js', /__NEXT_DATA__|\/_next\/static\//],
  ['Cloudflare', /\/cdn-cgi\//i],
];

const SOCIAL_HOSTS = /(^|\.)((linkedin|facebook|instagram|youtube|github|tiktok)\.com|twitter\.com|x\.com)$/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi;
const ASSET_EMAIL_RE = /\.(png|jpe?g|gif|svg|webp|avif)$/i;
const ABOUT_RE = /\/(about|about-us|company|who-we-are|our-story|nosotros|quienes-somos|empresa)\/?$/i;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function detectTech(html: string): string[] {
  return TECH_FINGERPRINTS.filter(([, re]) => re.test(html)).map(([label]) => label);
}

export function extractPage(html: string, pageUrl: string, maxText = 2500): PageFacts {
  const $ = cheerio.load(html);
  const base = new URL(pageUrl);

  const title = clean($('title').first().text()) || null;
  const description =
    clean(
      $('meta[name="description"]').attr('content') ?? $('meta[property="og:description"]').attr('content') ?? '',
    ) || null;

  const headings: string[] = [];
  $('h1, h2, h3').each((_, el) => {
    const t = clean($(el).text());
    if (t && t.length <= 140 && !headings.includes(t)) headings.push(t);
  });

  const socialLinks = new Set<string>();
  const mailtos = new Set<string>();
  let aboutUrl: string | null = null;
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (href.toLowerCase().startsWith('mailto:')) {
      const addr = href.slice(7).split('?')[0].trim().toLowerCase();
      if (addr.includes('@')) mailtos.add(addr);
      return;
    }
    let abs: URL;
    try {
      abs = new URL(href, base);
    } catch {
      return;
    }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return;
    if (SOCIAL_HOSTS.test(abs.hostname) && abs.pathname.length > 1) {
      socialLinks.add(`${abs.origin}${abs.pathname}`.replace(/\/$/, ''));
    }
    if (!aboutUrl && abs.hostname === base.hostname && ABOUT_RE.test(abs.pathname)) {
      aboutUrl = `${abs.origin}${abs.pathname}`;
    }
  });

  $('script, style, noscript, svg, template, iframe').remove();
  const text = clean($('body').text() || $.root().text());
  for (const m of text.match(EMAIL_RE) ?? []) {
    const addr = m.toLowerCase();
    if (!ASSET_EMAIL_RE.test(addr)) mailtos.add(addr);
  }

  return {
    title,
    description,
    headings: headings.slice(0, 12),
    text: text.slice(0, maxText),
    socialLinks: [...socialLinks].slice(0, 8),
    contactEmails: [...mailtos].slice(0, 5),
    techHints: detectTech(html),
    aboutUrl,
  };
}
