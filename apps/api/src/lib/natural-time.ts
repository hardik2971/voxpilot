import { zonedParts } from './time';

/** Convert a wall-clock time in `timeZone` to a UTC Date. */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, min: number, timeZone: string): Date {
  const guess = new Date(Date.UTC(y, m - 1, d, h, min));
  const parts = zonedParts(guess, timeZone);
  const [gy, gm, gd] = parts.ymd.split('-').map(Number);
  const localAsUtc = Date.UTC(gy!, gm! - 1, gd!, Math.floor(parts.minutes / 60), parts.minutes % 60);
  const offset = localAsUtc - guess.getTime();
  return new Date(guess.getTime() - offset);
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Parse phrases like "tomorrow at 2pm", "Thursday morning", "next week" into a UTC date. */
export function parseNaturalTime(hint: string | undefined | null, timeZone: string, now = new Date()): Date {
  const text = (hint ?? '').toLowerCase();
  const local = zonedParts(now, timeZone);
  const [y, m, d] = local.ymd.split('-').map(Number);
  let dayOffset = 1;
  if (/\btoday\b/.test(text)) dayOffset = 0;
  else if (/next week/.test(text)) dayOffset = 7;
  else {
    const day = DAYS.findIndex((n) => text.includes(n));
    if (day >= 0) dayOffset = ((day - local.weekday + 7) % 7) || 7;
  }
  let hour = 10;
  let minute = 0;
  const tm = text.match(/(\d{1,2})(?::(\d{2}))?\s?(am|pm)/);
  if (tm) {
    hour = Number(tm[1]) % 12 + (tm[3] === 'pm' ? 12 : 0);
    minute = Number(tm[2] ?? 0);
  } else if (/afternoon/.test(text)) hour = 14;
  else if (/evening/.test(text)) hour = 17;
  else if (/morning/.test(text)) hour = 10;
  const base = new Date(Date.UTC(y!, m! - 1, d!));
  base.setUTCDate(base.getUTCDate() + dayOffset);
  return zonedTimeToUtc(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hour, minute, timeZone);
}
