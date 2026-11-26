import net from 'node:net';

/** Strips the IPv4-mapped IPv6 prefix so `::ffff:10.0.0.1` matches `10.0.0.1` rules. */
export function normalizeIp(ip: string | undefined | null): string {
  const v = String(ip ?? '').trim();
  const m = v.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  return m ? m[1]! : v;
}

/** Validates a single allowlist rule: an exact IPv4/IPv6 address or a CIDR range. Returns the canonical form or null. */
export function parseIpRule(rule: string): string | null {
  const v = rule.trim();
  if (!v || v.length > 64) return null;
  const [addr, prefix, extra] = v.split('/');
  if (extra !== undefined || !addr) return null;
  const family = net.isIP(addr);
  if (!family) return null;
  if (prefix === undefined) return addr.toLowerCase();
  if (!/^\d{1,3}$/.test(prefix)) return null;
  const bits = Number(prefix);
  if (bits < 0 || bits > (family === 4 ? 32 : 128)) return null;
  return `${addr.toLowerCase()}/${bits}`;
}

/** True when `ip` matches any rule. An empty rule list allows every address. */
export function ipAllowed(ip: string | undefined | null, rules: string[]): boolean {
  if (!rules.length) return true;
  const addr = normalizeIp(ip);
  const family = net.isIP(addr);
  if (!family) return false;
  const list = new net.BlockList();
  for (const raw of rules) {
    const rule = parseIpRule(raw);
    if (!rule) continue;
    const [a, p] = rule.split('/');
    const type = net.isIP(a!) === 4 ? 'ipv4' : 'ipv6';
    try {
      if (p === undefined) list.addAddress(a!, type);
      else list.addSubnet(a!, Number(p), type);
    } catch {
      /* ignore malformed rule */
    }
  }
  return list.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}
