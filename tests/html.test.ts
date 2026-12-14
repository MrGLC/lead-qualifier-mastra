import { describe, expect, it } from 'vitest';
import { detectTech, extractPage } from '../src/mastra/lib/html';

const html = `<!doctype html><html><head>
  <title> Acme Logistics — Freight for B2B </title>
  <meta name="description" content="Freight forwarding for mid-market manufacturers.">
  <script src="https://js.hs-scripts.com/123.js"></script>
  <script>gtag('config', 'G-XYZ')</script><script src="https://www.googletagmanager.com/gtag/js?id=G-XYZ"></script>
</head><body>
  <nav><a href="/about-us">About</a><a href="mailto:sales@acme.io?subject=hi">Email</a></nav>
  <h1>Ship smarter</h1><h2>Ship smarter</h2><h3>Trusted by 300 manufacturers</h3>
  <p>Contact ops@acme.io or our logo@2x.png asset. We mention Salesforce in a blog post.</p>
  <a href="https://www.linkedin.com/company/acme/">LinkedIn</a><a href="https://twitter.com/">bare</a>
  <script>var secret = "do not include me";</script>
</body></html>`;

describe('extractPage', () => {
  const page = extractPage(html, 'https://acme.io/');

  it('pulls title, description and de-duplicated headings', () => {
    expect(page.title).toBe('Acme Logistics — Freight for B2B');
    expect(page.description).toBe('Freight forwarding for mid-market manufacturers.');
    expect(page.headings).toEqual(['Ship smarter', 'Trusted by 300 manufacturers']);
  });

  it('finds the About page, social profiles and contact emails', () => {
    expect(page.aboutUrl).toBe('https://acme.io/about-us');
    expect(page.socialLinks).toEqual(['https://www.linkedin.com/company/acme']);
    expect(page.contactEmails).toEqual(['sales@acme.io', 'ops@acme.io']);
  });

  it('keeps scripts out of the visible text', () => {
    expect(page.text).toContain('Ship smarter');
    expect(page.text).not.toContain('do not include me');
  });

  it('detects tech from script hosts, not from prose mentions', () => {
    expect(page.techHints).toEqual(expect.arrayContaining(['HubSpot', 'Google Analytics']));
    expect(page.techHints).not.toContain('Salesforce / Pardot');
    expect(detectTech('<p>We love Salesforce and HubSpot</p>')).toEqual([]);
  });
});
