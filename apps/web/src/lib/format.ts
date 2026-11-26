export { formatDuration, formatMoney, formatNumber, formatPercent, maskPhone, creditsLabel } from '@voxpilot/shared';

export function cn(...parts: unknown[]): string {
  return parts.filter(Boolean).join(' ');
}

const toDate = (d: string | Date | null | undefined) => (d ? (d instanceof Date ? d : new Date(d)) : null);

export function fmtDate(d: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) {
  const x = toDate(d);
  return x ? new Intl.DateTimeFormat('en-US', opts).format(x) : '—';
}

export function fmtDateTime(d: string | Date | null | undefined, timeZone?: string) {
  const x = toDate(d);
  if (!x) return '—';
  try {
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(x);
  } catch {
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(x);
  }
}

export function fmtTime(d: string | Date | null | undefined) {
  const x = toDate(d);
  return x ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(x) : '—';
}

export function fmtRelative(d: string | Date | null | undefined) {
  const x = toDate(d);
  if (!x) return '—';
  const diff = (x.getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 45) return 'just now';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return fmtDate(x);
}

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function initials(name: string | null | undefined) {
  return (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}

export function fullName(c: { firstName?: string | null; lastName?: string | null } | null | undefined, fallback = 'Unknown') {
  const n = `${c?.firstName ?? ''} ${c?.lastName ?? ''}`.trim();
  return n || fallback;
}

export function titleCase(s: string | null | undefined) {
  return (s ?? '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Chart palette (brand-led, colour-blind-friendly order). */
export const CHART = {
  primary: '#7C3AED',
  secondary: '#A855F7',
  light: '#C4B5FD',
  muted: '#CBD5E1',
  green: '#10B981',
  amber: '#F59E0B',
  red: '#EF4444',
  blue: '#3B82F6',
  cyan: '#06B6D4',
  pink: '#EC4899',
  series: ['#7C3AED', '#06B6D4', '#F59E0B', '#10B981', '#EC4899', '#3B82F6', '#A855F7', '#EF4444'],
};
