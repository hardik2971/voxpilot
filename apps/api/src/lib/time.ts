/** Timezone helpers. Storage is always UTC; schedules are evaluated in the tenant/contact timezone. */

export function zonedParts(date: Date, timeZone: string): { weekday: number; minutes: number; ymd: string } {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = 'UTC';
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(parts.hour) % 24;
  return { weekday: weekdayMap[parts.weekday as string] ?? 0, minutes: hour * 60 + Number(parts.minute), ymd: `${parts.year}-${parts.month}-${parts.day}` };
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Is `date` inside the allowed weekdays + [start, end) local window for the timezone? */
export function isWithinWindow(date: Date, timeZone: string, weekdays: number[], start: string, end: string): boolean {
  const { weekday, minutes } = zonedParts(date, timeZone);
  if (!weekdays.includes(weekday)) return false;
  const s = hhmmToMinutes(start);
  const e = hhmmToMinutes(end);
  if (s === e) return true;
  return s < e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

export const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
export const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
