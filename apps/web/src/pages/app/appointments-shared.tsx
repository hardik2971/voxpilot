/**
 * Appointment scheduling UI helpers: conflict handling for manual bookings, reschedule / cancel dialogs
 * and the audit-trail (history) view. Used by Leads → Appointments and the contact page.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CalendarClock, CalendarX2, History } from 'lucide-react';
import type { SlotConflictDetails } from '@voxpilot/shared';
import { ApiError, api, errorMessage } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Button, Callout, Field, Input, Modal, Textarea } from '../../components/ui';

export interface AppointmentHistoryItem {
  at: string;
  type: 'booked' | 'rescheduled' | 'cancelled' | 'updated' | 'restored';
  by: string;
  from?: string | null;
  to?: string | null;
  reason?: string | null;
  callId?: string | null;
  forced?: boolean;
}

/** Scheduling fields present on appointments returned by the API. */
export interface AppointmentScheduling {
  id: string;
  startsAt: string;
  durationMin: number;
  status: string;
  agentId?: string | null;
  bookedBy?: string | null;
  rescheduledFrom?: string | null;
  rescheduleCount?: number;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  cancelledBy?: string | null;
  history?: AppointmentHistoryItem[];
}

export function localInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 409 slot conflict from POST/PATCH /appointments (null for any other error). */
export function slotConflictOf(e: unknown): (SlotConflictDetails & { message: string }) | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const d = e.details as SlotConflictDetails | undefined;
  if (!d || !Array.isArray(d.alternatives)) return null;
  return { ...d, message: e.message };
}

const REASON_TEXT: Record<SlotConflictDetails['reason'], string> = {
  taken: 'That time is already booked.',
  google_busy: 'That time is busy on the synced Google Calendar.',
  outside_hours: 'That time is outside the agent’s booking hours.',
  too_soon: 'That time is sooner than the minimum notice.',
  too_far: 'That time is further ahead than bookings are allowed.',
  past: 'That time has already passed.',
};

/** Conflict callout with one-click alternatives and an optional "book anyway". */
export function SlotConflictCallout({ conflict, onPick, onForce, forcing }: { conflict: SlotConflictDetails; onPick: (startsAt: string) => void; onForce?: () => void; forcing?: boolean }) {
  return (
    <Callout tone="amber" icon={AlertTriangle} title={REASON_TEXT[conflict.reason] ?? 'That time is not available.'}>
      {conflict.alternatives.length ? (
        <>
          <p className="mb-2">Nearest free times:</p>
          <div className="flex flex-wrap gap-2">
            {conflict.alternatives.map((a) => (
              <Button key={a.startsAt} size="xs" variant="outline" onClick={() => onPick(a.startsAt)}>
                {fmtDateTime(a.startsAt)}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <p>No free time was found nearby.</p>
      )}
      {onForce && (
        <div className="mt-3">
          <Button size="xs" variant="ghost" loading={forcing} onClick={onForce}>
            Book anyway (double-book)
          </Button>
        </div>
      )}
    </Callout>
  );
}

const actorLabel = (by: string | null | undefined) => {
  if (!by) return 'unknown';
  if (by.startsWith('agent')) return 'AI agent';
  if (by.startsWith('user:')) return 'team member';
  if (by === 'google_calendar') return 'Google Calendar';
  if (by === 'call') return 'call outcome';
  return by;
};

/** Small status line: "Rescheduled from …" / "Cancelled by … — reason". */
export function AppointmentStateLine({ a }: { a: AppointmentScheduling }) {
  if (a.status === 'cancelled') {
    return (
      <p className="mt-1 text-xs text-red-600">
        Cancelled{a.cancelledAt ? ` ${fmtDateTime(a.cancelledAt)}` : ''}
        {a.cancelledBy ? ` by ${actorLabel(a.cancelledBy)}` : ''}
        {a.cancelReason ? ` — “${a.cancelReason}”` : ''}
      </p>
    );
  }
  if (a.rescheduledFrom) {
    return (
      <p className="mt-1 text-xs text-amber-700">
        Rescheduled from {fmtDateTime(a.rescheduledFrom)}
        {a.rescheduleCount && a.rescheduleCount > 1 ? ` (${a.rescheduleCount}×)` : ''}
      </p>
    );
  }
  return null;
}

export function AppointmentBadges({ a }: { a: AppointmentScheduling }) {
  return (
    <>
      {!!a.rescheduleCount && a.status !== 'cancelled' && <Badge tone="amber">Rescheduled</Badge>}
      {a.bookedBy?.startsWith('agent') && <Badge tone="brand">Booked by AI</Badge>}
      {a.history?.some((h) => h.forced) && <Badge tone="red">Double-booked</Badge>}
    </>
  );
}

export function HistoryModal({ a, onClose }: { a: AppointmentScheduling | null; onClose: () => void }) {
  const items = [...(a?.history ?? [])].reverse();
  return (
    <Modal open={!!a} onClose={onClose} title="Appointment history" description="Every booking, reschedule and cancellation, newest first." icon={History}>
      {!items.length ? (
        <p className="text-sm text-ink-500">No history recorded for this appointment (it was created before history tracking).</p>
      ) : (
        <ol className="space-y-3">
          {items.map((h, i) => (
            <li key={i} className="rounded-xl border border-ink-200 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold capitalize text-ink-900">{h.type}</span>
                <span className="text-xs text-ink-500">{fmtDateTime(h.at)}</span>
              </div>
              <div className="mt-1 text-xs text-ink-600">
                by {actorLabel(h.by)}
                {h.type === 'rescheduled' && h.from && h.to ? ` · ${fmtDateTime(h.from)} → ${fmtDateTime(h.to)}` : ''}
                {h.type === 'booked' && h.to ? ` · ${fmtDateTime(h.to)}` : ''}
                {h.type === 'cancelled' && h.from ? ` · was ${fmtDateTime(h.from)}` : ''}
                {h.forced ? ' · forced over a conflict' : ''}
              </div>
              {h.reason && <p className="mt-1 text-xs text-ink-500">“{h.reason}”</p>}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

/** Invalidate every view that lists appointments, toast and close. */
function useAfterChange(success: string, onDone: () => void) {
  const qc = useQueryClient();
  return () => {
    toast.success(success);
    qc.invalidateQueries({ queryKey: ['appointments'] });
    qc.invalidateQueries({ queryKey: ['leads-pipeline'] });
    qc.invalidateQueries({ queryKey: ['contact'] });
    onDone();
  };
}

export function RescheduleModal({ a, onClose, canForce }: { a: AppointmentScheduling | null; onClose: () => void; canForce: boolean }) {
  const [when, setWhen] = useState('');
  const [conflict, setConflict] = useState<SlotConflictDetails | null>(null);
  const done = useAfterChange('Appointment rescheduled', () => {
    setConflict(null);
    setWhen('');
    onClose();
  });
  const save = useMutation({
    mutationFn: (force: boolean) => api.patch(`/appointments/${a!.id}`, { startsAt: new Date(when).toISOString(), ...(force ? { force: true } : {}) }),
    onSuccess: done,
    onError: (e) => {
      const c = slotConflictOf(e);
      if (c) setConflict(c);
      else toast.error(errorMessage(e));
    },
  });
  const value = when || (a ? localInputValue(new Date(a.startsAt)) : '');
  return (
    <Modal
      open={!!a}
      onClose={() => {
        setConflict(null);
        setWhen('');
        onClose();
      }}
      title="Reschedule appointment"
      description={a ? `Currently ${fmtDateTime(a.startsAt)}. Availability and booking rules are checked.` : undefined}
      icon={CalendarClock}
      footer={
        <Button loading={save.isPending && !save.variables} disabled={!when} onClick={() => save.mutate(false)}>
          Reschedule
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="New date & time" required>
          <Input
            type="datetime-local"
            value={value}
            onChange={(e) => {
              setWhen(e.target.value);
              setConflict(null);
            }}
          />
        </Field>
        {conflict && (
          <SlotConflictCallout
            conflict={conflict}
            onPick={(iso) => {
              setWhen(localInputValue(new Date(iso)));
              setConflict(null);
            }}
            onForce={canForce ? () => save.mutate(true) : undefined}
            forcing={save.isPending && !!save.variables}
          />
        )}
      </div>
    </Modal>
  );
}

export function CancelAppointmentModal({ a, onClose }: { a: AppointmentScheduling | null; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const done = useAfterChange('Appointment cancelled', () => {
    setReason('');
    onClose();
  });
  const save = useMutation({ mutationFn: () => api.patch(`/appointments/${a!.id}`, { status: 'cancelled', cancelReason: reason.trim() || undefined }), onSuccess: done, onError: (e) => toast.error(errorMessage(e)) });
  return (
    <Modal
      open={!!a}
      onClose={onClose}
      title="Cancel appointment"
      description={a ? `${fmtDateTime(a.startsAt)} — the Google Calendar event is removed too.` : undefined}
      icon={CalendarX2}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" loading={save.isPending} onClick={() => save.mutate()}>
            Cancel appointment
          </Button>
        </>
      }
    >
      <Field label="Reason" hint="Saved in the appointment history and sent with the appointment.cancelled event.">
        <Textarea rows={3} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer asked to cancel by email" />
      </Field>
    </Modal>
  );
}
