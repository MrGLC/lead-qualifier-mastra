import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeUrl, isBlockedIp, safeFetch, SsrfError } from '../src/mastra/lib/ssrf';
import { fetchWebsiteFacts } from '../src/mastra/tools/fetch-website';

describe('isBlockedIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::abcd',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '2001:db8::1', 'ff02::1', 'not-an-ip',
  ])('blocks %s', (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '216.150.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'allows public %s',
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );
});

describe('assertSafeUrl', () => {
  it.each([
    ['file:///etc/passwd', /protocol/],
    ['gopher://example.com', /protocol/],
    ['http://user:pass@example.com', /credentials/],
    ['http://example.com:8080/', /port/],
    ['http://localhost/', /not allowed/],
    ['http://metadata.google.internal/', /not allowed/],
    ['http://printer.local/', /not allowed/],
    ['http://127.0.0.1/', /private/],
    ['http://0x7f000001/', /private/], // URL parser normalises to 127.0.0.1
    ['http://2130706433/', /private/],
    ['http://[::1]/', /private/],
    ['http://169.254.169.254/latest/meta-data/', /private/],
    ['not a url', /invalid/],
  ])('refuses %s', (url, msg) => {
    expect(() => assertSafeUrl(url)).toThrow(SsrfError);
    expect(() => assertSafeUrl(url)).toThrow(msg);
  });

  it('accepts ordinary public URLs', () => {
    expect(assertSafeUrl('https://example.com/about').hostname).toBe('example.com');
  });
});

describe('safeFetch against a local server', () => {
  let server: http.Server;
  let base: string;
  let port: string;
  // Tests run against 127.0.0.1, so the IP policy is relaxed for loopback ONLY.
  const allowLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::ffff:127.0.0.1' || !isBlockedIp(ip);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const port = (server.address() as AddressInfo).port;
      if (req.url === '/page') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<html><head><title>Hello</title></head><body><h1>Hi</h1></body></html>');
      }
      if (req.url === '/to-metadata') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      }
      if (req.url?.startsWith('/hop/')) {
        const n = Number(req.url.split('/')[2]);
        res.writeHead(302, { location: n > 0 ? `/hop/${n - 1}` : '/page' });
        return res.end();
      }
      if (req.url === '/huge') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<p>' + 'a'.repeat(50_000) + '</p>');
      }
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(Buffer.alloc(1000));
      }
      if (req.url === '/forbidden') {
        res.writeHead(403, { 'content-type': 'text/html' });
        return res.end('<h1>Access denied</h1>');
      }
      if (req.url === '/slow') return; // never answers
      res.writeHead(404);
      res.end(`port ${port}`);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = String((server.address() as AddressInfo).port);
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => server.close());

  it('the default policy refuses to touch loopback at all', async () => {
    await expect(safeFetch(`${base}/page`)).rejects.toThrow(SsrfError);
    await expect(safeFetch(`${base}/page`, { allowedPorts: [port] })).rejects.toThrow(/private/);
  });

  // Production only allows ports 80/443 and public IPs; the test server lives on
  // 127.0.0.1:<random>, so these two knobs are opened for this server only.
  const local = () => ({ isAllowedIp: allowLoopback, allowedPorts: [port] });
  const fetchLocal = (path: string, extra = {}) => safeFetch(`${base}${path}`, { ...local(), ...extra });

  it('reads HTML through the guard when the IP policy allows it', async () => {
    const res = await fetchLocal('/page');
    expect(res.status).toBe(200);
    expect(res.body).toContain('<title>Hello</title>');
  });

  it('re-checks every redirect hop: a redirect to the metadata IP is refused', async () => {
    await expect(fetchLocal('/to-metadata')).rejects.toThrow(/private or reserved/);
  });

  it('follows at most 2 redirects', async () => {
    await expect(fetchLocal('/hop/1')).resolves.toMatchObject({ status: 200, redirects: [expect.any(String), expect.any(String)] });
    await expect(fetchLocal('/hop/2')).rejects.toThrow(/too many redirects/);
  });

  it('caps the body size and does not read non-HTML bodies', async () => {
    const huge = await fetchLocal('/huge', { maxBytes: 1000 });
    expect(huge.truncated).toBe(true);
    expect(huge.body.length).toBe(1000);
    const bin = await fetchLocal('/binary');
    expect(bin.body).toBe('');
  });

  it('times out slow servers', async () => {
    await expect(fetchLocal('/slow', { timeoutMs: 300 })).rejects.toThrow();
  });

  it('fetch-website degrades gracefully instead of throwing', async () => {
    const blocked = await fetchWebsiteFacts(`${base}/forbidden`, local());
    expect(blocked.status).toBe('blocked');
    expect(blocked.reason).toMatch(/could not read site \(HTTP 403/);
    const refused = await fetchWebsiteFacts('http://169.254.169.254/');
    expect(refused).toMatchObject({ status: 'unreachable' });
    expect(refused.reason).toMatch(/SSRF guard/);
    const none = await fetchWebsiteFacts(null);
    expect(none.status).toBe('skipped');
  });
});
