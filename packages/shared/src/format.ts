/** Money is stored as integer minor units + ISO currency. */
export function formatMoney(minor: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2 }).format(minor / 100);
}

export function formatDuration(totalSec: number | null | undefined): string {
  const s = Math.max(0, Math.round(totalSec ?? 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatNumber(n: number | null | undefined): string {
  return new Intl.NumberFormat('en-US').format(n ?? 0);
}

export function formatPercent(ratio: number | null | undefined, digits = 1): string {
  return `${((ratio ?? 0) * 100).toFixed(digits)}%`;
}

/** Mask a phone number for list views: +1 415 ***-**12 */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  if (e164.length < 6) return e164;
  return `${e164.slice(0, 4)}${'•'.repeat(Math.max(0, e164.length - 6))}${e164.slice(-2)}`;
}

/** Credits are integers. 1 credit = 1 billable minute at the default rate. */
export function creditsLabel(n: number): string {
  return `${formatNumber(n)} credit${n === 1 ? '' : 's'}`;
}
