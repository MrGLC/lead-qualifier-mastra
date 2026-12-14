/** Pure domain helpers shared by intake and the lookup-domain tool. */

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.com.mx', 'ymail.com', 'hotmail.com',
  'hotmail.co.uk', 'outlook.com', 'outlook.es', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de', 'gmx.net', 'mail.com', 'yandex.com',
  'yandex.ru', 'zoho.com', 'qq.com', '163.com', 'hey.com', 'fastmail.com', 'tutanota.com',
]);

export function isFreeEmailDomain(domain: string): boolean {
  return FREE_EMAIL_DOMAINS.has(domain.toLowerCase());
}

const TWO_LEVEL_SUFFIXES = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'gob', 'ltd', 'plc']);

/**
 * Approximate registrable domain ("eTLD+1") without shipping the Public Suffix
 * List: good enough to compare an email domain with a website domain.
 */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const [sld, tld] = labels.slice(-2);
  const take = tld.length === 2 && TWO_LEVEL_SUFFIXES.has(sld) ? 3 : 2;
  return labels.slice(-take).join('.');
}

/** Turn whatever the visitor typed into an https URL, or null. */
export function normalizeWebsite(input: string): URL | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.')) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

const MX_PROVIDERS: Array<[RegExp, string]> = [
  [/google\.com$|googlemail\.com$/, 'Google Workspace'],
  [/outlook\.com$|protection\.outlook\.com$|microsoft\.com$/, 'Microsoft 365'],
  [/zoho\.(com|eu|in)$/, 'Zoho Mail'],
  [/protonmail\.ch$|proton\.me$/, 'Proton Mail'],
  [/mimecast\.com$/, 'Mimecast (security gateway)'],
  [/pphosted\.com$|proofpoint\.com$/, 'Proofpoint (security gateway)'],
  [/barracudanetworks\.com$/, 'Barracuda (security gateway)'],
  [/secureserver\.net$/, 'GoDaddy'],
  [/amazonaws\.com$|awsapps\.com$/, 'Amazon WorkMail / SES'],
  [/yandex\.(net|ru)$/, 'Yandex'],
  [/icloud\.com$|me\.com$/, 'iCloud'],
  [/yahoodns\.net$/, 'Yahoo'],
  [/messagingengine\.com$/, 'Fastmail'],
  [/ovh\.net$/, 'OVH'],
  [/ionos\.|1and1\./, 'IONOS'],
];

export function providerFromMx(exchanges: string[]): string | null {
  for (const mx of exchanges) {
    const host = mx.toLowerCase().replace(/\.$/, '');
    for (const [re, label] of MX_PROVIDERS) if (re.test(host)) return label;
  }
  return exchanges.length ? 'Self-hosted / other' : null;
}

const SPF_TOOLS: Array<[RegExp, string]> = [
  [/sendgrid\.net/, 'SendGrid'],
  [/mailgun\.org/, 'Mailgun'],
  [/servers\.mcsv\.net|mailchimp/, 'Mailchimp'],
  [/hubspotemail\.net|hubspot/, 'HubSpot'],
  [/salesforce\.com|exacttarget/, 'Salesforce'],
  [/mktomail\.com/, 'Marketo'],
  [/amazonses\.com/, 'Amazon SES'],
  [/zendesk\.com/, 'Zendesk'],
  [/freshdesk|freshworks/, 'Freshworks'],
  [/intercom/, 'Intercom'],
  [/pardot/, 'Pardot'],
  [/activecampaign|acems/, 'ActiveCampaign'],
];

export function sendingToolsFromSpf(includes: string[]): string[] {
  const out = new Set<string>();
  for (const inc of includes) for (const [re, label] of SPF_TOOLS) if (re.test(inc.toLowerCase())) out.add(label);
  return [...out];
}

export function spfIncludes(txtRecords: string[][]): string[] {
  const spf = txtRecords.map((parts) => parts.join('')).find((t) => t.toLowerCase().startsWith('v=spf1'));
  if (!spf) return [];
  return [...spf.matchAll(/include:([^\s]+)/gi)].map((m) => m[1].toLowerCase()).slice(0, 15);
}
