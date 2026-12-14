import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';

/**
 * SSRF-safe HTTP GET for fetching URLs that visitors submit.
 *
 * Defences, in order:
 *  1. URL policy: http/https only, default ports only, no credentials,
 *     no obviously-internal hostnames (localhost, *.internal, ...).
 *  2. IP policy on EVERY connection: the DNS lookup is done inside the
 *     socket's `lookup` hook, so the address we check is the address we
 *     connect to (no DNS-rebinding window). IP literals are checked directly.
 *  3. Redirects are followed manually (max 2 by default) and each hop goes
 *     through 1 and 2 again.
 *  4. Hard limits: overall deadline, decompressed body size cap, HTML/text only.
 */

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

const blockList = new net.BlockList();
// IPv4 — RFC 6890 special-purpose + cloud metadata.
for (const [net4, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT (also Tailscale)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes 169.254.169.254 metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const) {
  blockList.addSubnet(net4, prefix, 'ipv4');
}
// IPv6. IPv4-mapped addresses (::ffff:a.b.c.d) need no rule of their own:
// BlockList checks them against the IPv4 subnets above. (Adding ::ffff:0:0/96
// here would block every IPv4 address, because BlockList maps them the same way.)
for (const [net6, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds IPv4)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  blockList.addSubnet(net6, prefix, 'ipv6');
}

/** True when the address must never be contacted from the server. */
export function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 0) return true; // not an IP at all: refuse
  return blockList.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/** Validate a URL against the static policy. Returns the parsed URL. */
const DEFAULT_PORTS = ['80', '443'];

export function assertSafeUrl(
  input: string | URL,
  isAllowedIp: (ip: string) => boolean = (ip) => !isBlockedIp(ip),
  allowedPorts: string[] = DEFAULT_PORTS,
): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SsrfError('invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfError(`protocol ${url.protocol} is not allowed`);
  }
  if (url.username || url.password) throw new SsrfError('credentials in URL are not allowed');
  if (url.port && !allowedPorts.includes(url.port)) {
    throw new SsrfError(`port ${url.port} is not allowed`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new SsrfError('missing host');
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new SsrfError(`host ${host} is not allowed`);
  }
  if (net.isIP(host) && !isAllowedIp(host)) {
    throw new SsrfError(`address ${host} is private or reserved`);
  }
  return url;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  /** Override the IP policy (tests only). */
  isAllowedIp?: (ip: string) => boolean;
  /** Explicit ports allowed besides the scheme default (tests only). */
  allowedPorts?: string[];
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
  redirects: string[];
}

const DEFAULTS = {
  timeoutMs: 8000,
  maxBytes: 1_500_000,
  maxRedirects: 2,
  userAgent: 'LeadQualifierBot/1.0 (demo lead enrichment; respects 403)',
};

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

function guardedLookup(isAllowedIp: (ip: string) => boolean) {
  return (hostname: string, options: dns.LookupOptions, callback: LookupCallback) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err, '');
      const list = addresses as dns.LookupAddress[];
      if (list.length === 0) return callback(new SsrfError(`${hostname} did not resolve`), '');
      const bad = list.find((a) => !isAllowedIp(a.address));
      if (bad) return callback(new SsrfError(`${hostname} resolves to a private or reserved address`), '');
      if (options.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

function decode(res: http.IncomingMessage): Readable {
  const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') return res.pipe(zlib.createGunzip());
  if (enc === 'deflate') return res.pipe(zlib.createInflate());
  if (enc === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
}

function requestOnce(
  url: URL,
  opts: Required<Omit<SafeFetchOptions, 'isAllowedIp' | 'allowedPorts'>> & { isAllowedIp: (ip: string) => boolean; signal: AbortSignal },
): Promise<{ status: number; location?: string; contentType: string; body: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: 'GET',
        signal: opts.signal,
        lookup: guardedLookup(opts.isAllowedIp) as unknown as typeof dns.lookup,
        headers: {
          'user-agent': opts.userAgent,
          accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en;q=0.9,*;q=0.5',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        const location = res.headers.location;
        const readable = /text\/html|application\/xhtml|text\/plain/i.test(contentType);
        if ((status >= 300 && status < 400) || !readable) {
          res.resume();
          return resolve({ status, location, contentType, body: '', truncated: false });
        }
        const stream = decode(res);
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        stream.on('data', (chunk: Buffer) => {
          if (truncated) return;
          size += chunk.length;
          if (size > opts.maxBytes) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - opts.maxBytes)));
            res.destroy();
            stream.destroy();
            return resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8'), truncated });
          }
          chunks.push(chunk);
        });
        stream.on('end', () => resolve({ status, contentType, body: Buffer.concat(chunks).toString('utf8'), truncated }));
        stream.on('error', (e) => (truncated ? undefined : reject(e)));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** GET a user-supplied URL with the full SSRF policy applied to every hop. */
export async function safeFetch(input: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const opts = {
    ...DEFAULTS,
    ...options,
    isAllowedIp: options.isAllowedIp ?? ((ip: string) => !isBlockedIp(ip)),
    allowedPorts: options.allowedPorts ?? DEFAULT_PORTS,
  };
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const redirects: string[] = [];
  let url = assertSafeUrl(input, opts.isAllowedIp, opts.allowedPorts);

  for (;;) {
    const res = await requestOnce(url, { ...opts, signal });
    if (res.status >= 300 && res.status < 400 && res.location) {
      if (redirects.length >= opts.maxRedirects) {
        throw new SsrfError(`too many redirects (max ${opts.maxRedirects})`);
      }
      const next = assertSafeUrl(new URL(res.location, url), opts.isAllowedIp, opts.allowedPorts);
      redirects.push(next.toString());
      url = next;
      continue;
    }
    return {
      url: url.toString(),
      status: res.status,
      contentType: res.contentType,
      body: res.body,
      truncated: res.truncated,
      redirects,
    };
  }
}
