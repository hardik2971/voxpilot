import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * SSRF protection for tenant-supplied URLs (knowledge ingestion, webhooks).
 * Blocks localhost, private networks, link-local, CGNAT, multicast and cloud metadata
 * addresses, re-validates every redirect hop, and enforces timeouts and size limits.
 */

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata', 'instance-data']);

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}
function inCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(range!) & mask);
}

const BLOCKED_V4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16', // link-local incl. 169.254.169.254 cloud metadata
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
];

export function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) return BLOCKED_V4.some((c) => inCidr(ip, c));
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return true;
    if (v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')) return true; // link-local
    if (v.startsWith('fc') || v.startsWith('fd')) return true; // unique local
    if (v.startsWith('ff')) return true; // multicast
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIp(mapped[1]!);
    if (v.startsWith('fd00:ec2')) return true;
    return false;
  }
  return true;
}

export class SsrfError extends Error {}

/**
 * Test-only escape hatch: lets hermetic tests point crawlers/storage at an in-process server on
 * 127.0.0.1. Ignored (and refused) unless NODE_ENV=test, so it can never weaken production.
 */
const testAllowedHosts = new Set<string>();
export function allowHostsForTests(hosts: string[]) {
  if (process.env.NODE_ENV !== 'test') throw new Error('allowHostsForTests is only available in tests');
  testAllowedHosts.clear();
  for (const h of hosts) testAllowedHosts.add(h.toLowerCase());
}
function testAllowed(url: URL): boolean {
  return process.env.NODE_ENV === 'test' && testAllowedHosts.size > 0 && (testAllowedHosts.has(url.host.toLowerCase()) || testAllowedHosts.has(url.hostname.toLowerCase()));
}

export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new SsrfError('Only http and https URLs are allowed');
  if (url.username || url.password) throw new SsrfError('URLs with credentials are not allowed');
  if (testAllowed(url)) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new SsrfError('This host is not allowed');
  }
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) throw new SsrfError('Port not allowed');
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new SsrfError('Private, loopback and metadata addresses are not allowed');
    return url;
  }
  let addrs: { address: string }[];
  try {
    addrs = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SsrfError('Host could not be resolved');
  }
  if (!addrs.length || addrs.some((a) => isBlockedIp(a.address))) {
    throw new SsrfError('Host resolves to a private or reserved address');
  }
  return url;
}

export async function safeFetch(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number; accept?: string; userAgent?: string } = {},
): Promise<{ url: string; status: number; contentType: string; body: Buffer }> {
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  let current = rawUrl;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const url = await assertPublicUrl(current);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: { 'user-agent': opts.userAgent ?? 'VoxPilotKnowledgeBot/1.0', accept: opts.accept ?? 'text/html,text/plain,application/pdf;q=0.9,*/*;q=0.5' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location')!, url).toString();
        continue;
      }
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len && len > maxBytes) throw new SsrfError(`Response too large (${len} bytes)`);
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            ctrl.abort();
            throw new SsrfError(`Response exceeded ${maxBytes} bytes`);
          }
          chunks.push(value);
        }
      }
      return { url: url.toString(), status: res.status, contentType: res.headers.get('content-type') ?? '', body: Buffer.concat(chunks) };
    } catch (err) {
      if (err instanceof SsrfError) throw err;
      if ((err as Error).name === 'AbortError') throw new SsrfError('Request timed out');
      throw new SsrfError(`Fetch failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SsrfError('Too many redirects');
}
