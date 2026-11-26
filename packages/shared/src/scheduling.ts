import { z } from 'zod';

/**
 * Appointment scheduling: per-agent booking rules used for conflict-free booking, plus the
 * agent tool names that read/modify appointments during a call.
 */

/** Agent-callable scheduling tools (all enabled by the "book_appointment" agent tool). */
export const SCHEDULING_TOOLS = ['check_availability', 'book_appointment', 'find_appointments', 'reschedule_appointment', 'cancel_appointment'] as const;
export type SchedulingTool = (typeof SCHEDULING_TOOLS)[number];

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM');

export const bookingDaySchema = z.object({ enabled: z.boolean().default(true), start: hhmm.default('09:00'), end: hhmm.default('17:00') });
export type BookingDay = z.infer<typeof bookingDaySchema>;

/** Index 0 = Sunday … 6 = Saturday. Default Mon–Fri 09:00–17:00. */
export const DEFAULT_BOOKING_HOURS: BookingDay[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ enabled: d >= 1 && d <= 5, start: '09:00', end: '17:00' }));

export const bookingRulesSchema = z.object({
  /** Length of a booked appointment. */
  durationMin: z.number().int().min(5).max(480).default(30),
  /** Free time kept before and after every appointment. */
  bufferMin: z.number().int().min(0).max(240).default(0),
  /** Granularity of offered slots (0 = same as duration). */
  slotStepMin: z.number().int().min(0).max(240).default(30),
  /** IANA timezone for business hours; empty = the agent's timezone. */
  timezone: z.string().max(64).default(''),
  hours: z.array(bookingDaySchema).length(7).default(DEFAULT_BOOKING_HOURS),
  /** Earliest bookable time, relative to now. */
  minNoticeMin: z.number().int().min(0).max(43_200).default(120),
  /** Furthest bookable day, relative to today. */
  maxDaysAhead: z.number().int().min(1).max(365).default(60),
  /** Appointments allowed in parallel at the same time (e.g. number of specialists). */
  capacity: z.number().int().min(1).max(50).default(1),
  /** "tenant": every agent shares one calendar; "agent": only this agent's bookings count. */
  scope: z.enum(['tenant', 'agent']).default('tenant'),
  /** Treat busy times on the connected Google Calendar as unavailable. */
  checkGoogleCalendar: z.boolean().default(true),
  allowReschedule: z.boolean().default(true),
  allowCancel: z.boolean().default(true),
  /** Title used for appointments the agent books ({{first_name}} / {{last_name}} / {{company}} allowed). */
  title: z.string().max(200).default(''),
});
export type BookingRules = z.infer<typeof bookingRulesSchema>;
export const DEFAULT_BOOKING_RULES: BookingRules = bookingRulesSchema.parse({});

export const APPOINTMENT_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show'] as const;

/** Body of a 409 returned when a manual booking hits a taken / out-of-hours slot. */
export interface SlotConflictDetails {
  reason: 'taken' | 'outside_hours' | 'too_soon' | 'too_far' | 'past' | 'google_busy';
  alternatives: { startsAt: string; label: string }[];
}
