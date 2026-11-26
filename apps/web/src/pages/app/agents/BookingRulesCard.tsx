import { CalendarClock } from 'lucide-react';
import { DEFAULT_BOOKING_RULES, TIMEZONES, type BookingRules } from '@voxpilot/shared';
import { cn } from '../../../lib/format';
import { Callout, Card, CardHeader, Field, Input, Select, Switch } from '../../../components/ui';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Config = any;

const num = (v: string, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * Booking rules used by the scheduling tools (check availability, book, reschedule, cancel):
 * conflicts with existing appointments and Google Calendar busy times are always checked.
 */
export function BookingRulesCard({ c, setC, ro, agentType }: { c: Config; setC: (p: Record<string, unknown>) => void; ro: boolean; agentType?: string }) {
  const b: BookingRules = { ...DEFAULT_BOOKING_RULES, ...(c.booking ?? {}) };
  const hours = b.hours?.length === 7 ? b.hours : DEFAULT_BOOKING_RULES.hours;
  const set = (p: Partial<BookingRules>) => setC({ booking: { ...b, ...p } });
  const setDay = (i: number, p: Partial<BookingRules['hours'][number]>) => set({ hours: hours.map((d, j) => (j === i ? { ...d, ...p } : d)) });
  const enabled = (c.tools ?? []).includes('book_appointment');
  const isFlow = agentType === 'flow';

  return (
    <Card>
      <CardHeader icon={CalendarClock} title="Booking rules" description="When this agent may book, and how it avoids double-booking. Existing appointments (and Google Calendar busy times) are always checked before a slot is offered or booked." />
      {!enabled && !isFlow && (
        <div className="mb-4">
          <Callout tone="amber" title="Booking is off">
            Turn on the “Book appointment” tool (Tools & Qualification) to let this agent check availability, book, reschedule and cancel appointments.
          </Callout>
        </div>
      )}
      {isFlow && <p className="mb-4 text-xs text-ink-500">Flow tool nodes (Book, Check availability, Reschedule, Cancel) use these rules.</p>}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Appointment length (min)">
          <Input type="number" min={5} max={480} disabled={ro} value={b.durationMin} onChange={(e) => set({ durationMin: num(e.target.value, 5, 480, 30) })} />
        </Field>
        <Field label="Buffer between (min)" hint="Kept free before and after each appointment.">
          <Input type="number" min={0} max={240} disabled={ro} value={b.bufferMin} onChange={(e) => set({ bufferMin: num(e.target.value, 0, 240, 0) })} />
        </Field>
        <Field label="Offer slots every (min)" hint="0 = appointment length.">
          <Input type="number" min={0} max={240} disabled={ro} value={b.slotStepMin} onChange={(e) => set({ slotStepMin: num(e.target.value, 0, 240, 30) })} />
        </Field>
        <Field label="Parallel bookings per slot" hint="E.g. number of specialists.">
          <Input type="number" min={1} max={50} disabled={ro} value={b.capacity} onChange={(e) => set({ capacity: num(e.target.value, 1, 50, 1) })} />
        </Field>
        <Field label="Minimum notice (min)" hint="No bookings sooner than this.">
          <Input type="number" min={0} max={43200} disabled={ro} value={b.minNoticeMin} onChange={(e) => set({ minNoticeMin: num(e.target.value, 0, 43200, 120) })} />
        </Field>
        <Field label="Book up to (days ahead)">
          <Input type="number" min={1} max={365} disabled={ro} value={b.maxDaysAhead} onChange={(e) => set({ maxDaysAhead: num(e.target.value, 1, 365, 60) })} />
        </Field>
        <Field label="Timezone">
          <Select disabled={ro} value={b.timezone} onChange={(e) => set({ timezone: e.target.value })} options={[{ value: '', label: 'Agent timezone' }, ...TIMEZONES.map((t) => ({ value: t, label: t }))]} />
        </Field>
        <Field label="Calendar" hint="Whose bookings count as conflicts.">
          <Select
            disabled={ro}
            value={b.scope}
            onChange={(e) => set({ scope: e.target.value as BookingRules['scope'] })}
            options={[
              { value: 'tenant', label: 'Shared — all agents' },
              { value: 'agent', label: 'This agent only' },
            ]}
          />
        </Field>
      </div>

      <div className="mt-5">
        <div className="mb-2 text-sm font-semibold text-ink-800">Business hours</div>
        <div className="divide-y divide-ink-100 rounded-xl border border-ink-200">
          {hours.map((d, i) => (
            <div key={DAYS[i]} className={cn('flex flex-wrap items-center gap-3 px-3 py-2', !d.enabled && 'bg-ink-50/60')}>
              <div className="w-32">
                <Switch size="sm" disabled={ro} checked={d.enabled} onChange={(v) => setDay(i, { enabled: v })} label={DAYS[i]} />
              </div>
              {d.enabled ? (
                <div className="flex items-center gap-2 text-sm text-ink-600">
                  <Input type="time" aria-label={`${DAYS[i]} opens`} disabled={ro} value={d.start} className="w-32" onChange={(e) => setDay(i, { start: e.target.value || '09:00' })} />
                  <span>to</span>
                  <Input type="time" aria-label={`${DAYS[i]} closes`} disabled={ro} value={d.end === '24:00' ? '23:59' : d.end} className="w-32" onChange={(e) => setDay(i, { end: e.target.value || '17:00' })} />
                </div>
              ) : (
                <span className="text-sm text-ink-400">Closed</span>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <Switch disabled={ro} checked={b.checkGoogleCalendar} onChange={(v) => set({ checkGoogleCalendar: v })} label="Check Google Calendar" description="Busy times on the synced calendar block slots." />
        <Switch disabled={ro} checked={b.allowReschedule} onChange={(v) => set({ allowReschedule: v })} label="Allow rescheduling" description="Callers can move their own appointments." />
        <Switch disabled={ro} checked={b.allowCancel} onChange={(v) => set({ allowCancel: v })} label="Allow cancelling" description="Callers can cancel their own appointments." />
      </div>
      <div className="mt-4">
        <Field label="Appointment title" hint="Optional. Placeholders: {{first_name}}, {{last_name}}. Default: “Consultation with …”.">
          <Input disabled={ro} value={b.title} maxLength={200} placeholder="Consultation with {{first_name}} {{last_name}}" onChange={(e) => set({ title: e.target.value })} />
        </Field>
      </div>
    </Card>
  );
}
