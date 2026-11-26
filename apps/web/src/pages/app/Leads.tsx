import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarCheck, CalendarDays, CheckCircle2, Clock, Flame, Gauge, History, KanbanSquare, ListTodo, Phone, Plus, Snowflake, Sun } from 'lucide-react';
import { LEAD_STAGE_LABELS, LEAD_STAGES, type LeadStage } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTenant } from '../../lib/hooks';
import { cn, fmtDate, fmtDateTime, fmtRelative, fmtTime, fullName } from '../../lib/format';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, KpiCard, Modal, PageHeader, PermissionDenied, Progress, Segmented, Select, Skeleton, StatusBadge, Tabs, Textarea } from '../../components/ui';
import type { SlotConflictDetails } from '@voxpilot/shared';
import { AppointmentBadges, AppointmentStateLine, CancelAppointmentModal, HistoryModal, RescheduleModal, SlotConflictCallout, slotConflictOf, type AppointmentScheduling } from './appointments-shared';

interface LeadCard {
  id: string;
  firstName: string;
  lastName: string;
  company: string | null;
  phone: string;
  email: string | null;
  leadScore: number | null;
  leadTemperature: string | null;
  lastCalledAt: string | null;
  tags: string[];
}
interface Pipeline {
  stages: { stage: LeadStage; count: number; items: LeadCard[] }[];
  summary: { hot: number; warm: number; cold: number; avgScore: number };
}
interface Appointment extends AppointmentScheduling {
  id: string;
  contactId: string;
  callId: string | null;
  title: string;
  startsAt: string;
  durationMin: number;
  status: string;
  notes: string;
  contact: { firstName: string; lastName: string; phone: string; company: string | null };
}
interface Task {
  id: string;
  contactId: string | null;
  callId: string | null;
  type: string;
  title: string;
  dueAt: string | null;
  status: string;
  source: string;
  contact: { firstName: string; lastName: string; phone: string } | null;
  assignee: string | null;
}

const STAGE_ACCENT: Record<LeadStage, string> = {
  new: 'bg-ink-400',
  contacted: 'bg-sky-500',
  qualified: 'bg-brand-500',
  appointment: 'bg-amber-500',
  converted: 'bg-emerald-500',
  lost: 'bg-red-400',
};

// ------------------------------------------------------------------ Contact picker
function ContactPicker({ value, onChange }: { value: { id: string; label: string } | null; onChange: (v: { id: string; label: string } | null) => void }) {
  const [q, setQ] = useState('');
  const res = useQuery({ queryKey: ['contact-search', q], queryFn: () => api.get<Paged<LeadCard & { phoneE164: string }>>('/contacts', { q, pageSize: 8 }), enabled: !value });
  if (value)
    return (
      <div className="flex items-center justify-between rounded-xl border border-brand-200 bg-brand-50/60 px-3 py-2 text-sm">
        <span className="font-medium text-ink-900">{value.label}</span>
        <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  return (
    <div>
      <Input placeholder="Search contacts by name, phone or email…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="vp-scroll mt-2 max-h-48 overflow-y-auto rounded-xl border border-ink-200">
        {res.isLoading && <div className="p-3 text-sm text-ink-500">Searching…</div>}
        {res.data?.items.map((c) => (
          <button type="button" key={c.id} onClick={() => onChange({ id: c.id, label: fullName(c) })} className="flex w-full items-center justify-between border-b border-ink-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-brand-50/50">
            <span className="font-medium text-ink-800">{fullName(c)}</span>
            <span className="text-xs text-ink-500">{c.company ?? c.phoneE164}</span>
          </button>
        ))}
        {res.data && !res.data.items.length && <div className="p-3 text-sm text-ink-500">No contacts found.</div>}
      </div>
    </div>
  );
}

function localInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ------------------------------------------------------------------ Pipeline
function PipelineBoard({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [temp, setTemp] = useState('');
  const [dragOver, setDragOver] = useState<LeadStage | null>(null);
  const key = ['leads-pipeline', temp];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<Pipeline>('/leads/pipeline', { temperature: temp || undefined, limit: 40 }) });
  const move = useMutation({
    mutationFn: ({ id, stage }: { id: string; stage: LeadStage; from: LeadStage }) => api.post(`/leads/${id}/stage`, { stage }),
    onMutate: async ({ id, stage, from }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Pipeline>(key);
      if (prev) {
        const card = prev.stages.find((s) => s.stage === from)?.items.find((i) => i.id === id);
        qc.setQueryData<Pipeline>(key, {
          ...prev,
          stages: prev.stages.map((s) =>
            s.stage === from ? { ...s, count: s.count - 1, items: s.items.filter((i) => i.id !== id) } : s.stage === stage && card ? { ...s, count: s.count + 1, items: [card, ...s.items] } : s,
          ),
        });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error(errorMessage(e));
    },
    onSuccess: (_d, v) => toast.success(`Moved to ${LEAD_STAGE_LABELS[v.stage]}`),
    onSettled: () => qc.invalidateQueries({ queryKey: ['leads-pipeline'] }),
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-500">{canManage ? 'Drag a card to another column to change its stage. AI updates stages automatically after each call.' : 'Read-only view of your lead pipeline.'}</p>
        <Segmented
          size="sm"
          value={temp}
          onChange={setTemp}
          options={[
            { value: '', label: 'All' },
            { value: 'hot', label: 'Hot' },
            { value: 'warm', label: 'Warm' },
            { value: 'cold', label: 'Cold' },
          ]}
        />
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="vp-scroll -mx-1 flex gap-4 overflow-x-auto px-1 pb-3">
          {(q.data?.stages ?? LEAD_STAGES.map((s) => ({ stage: s, count: 0, items: [] as LeadCard[] }))).map((col) => (
            <div
              key={col.stage}
              onDragOver={(e) => {
                if (!canManage) return;
                e.preventDefault();
                setDragOver(col.stage);
              }}
              onDragLeave={() => setDragOver((s) => (s === col.stage ? null : s))}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(null);
                try {
                  const { id, from } = JSON.parse(e.dataTransfer.getData('application/json')) as { id: string; from: LeadStage };
                  if (from !== col.stage) move.mutate({ id, stage: col.stage, from });
                } catch {
                  /* ignore foreign drops */
                }
              }}
              className={cn('flex w-[280px] shrink-0 flex-col rounded-2xl border bg-ink-100/60 transition', dragOver === col.stage ? 'border-brand-400 bg-brand-50 ring-4 ring-brand-500/10' : 'border-ink-200/70')}
            >
              <div className="flex items-center justify-between px-3.5 py-3">
                <div className="flex items-center gap-2">
                  <span className={cn('h-2.5 w-2.5 rounded-full', STAGE_ACCENT[col.stage])} />
                  <span className="text-sm font-semibold text-ink-800">{LEAD_STAGE_LABELS[col.stage]}</span>
                </div>
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-semibold text-ink-600 ring-1 ring-ink-200">{col.count}</span>
              </div>
              <div className="vp-scroll flex max-h-[640px] min-h-[140px] flex-col gap-2 overflow-y-auto px-2.5 pb-3">
                {q.isLoading && Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-24 bg-white" />)}
                {col.items.map((l) => (
                  <div
                    key={l.id}
                    draggable={canManage}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/json', JSON.stringify({ id: l.id, from: col.stage }));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onClick={() => nav(`/app/contacts/${l.id}`)}
                    onKeyDown={(e) => e.key === 'Enter' && nav(`/app/contacts/${l.id}`)}
                    tabIndex={0}
                    role="button"
                    aria-label={`${fullName(l)} — open contact`}
                    className={cn('group rounded-xl border border-ink-200/80 bg-white p-3 shadow-xs transition hover:border-brand-300 hover:shadow-md', canManage && 'cursor-grab active:cursor-grabbing')}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-ink-900">{fullName(l)}</div>
                        <div className="truncate text-xs text-ink-500">{l.company ?? l.phone}</div>
                      </div>
                      {l.leadTemperature && <StatusBadge status={l.leadTemperature} />}
                    </div>
                    {l.leadScore != null && (
                      <div className="mt-2.5 flex items-center gap-2">
                        <Progress size="sm" value={l.leadScore / 100} tone={l.leadScore >= 75 ? 'red' : l.leadScore >= 45 ? 'amber' : 'brand'} />
                        <span className="w-7 text-right text-xs font-semibold text-ink-700">{l.leadScore}</span>
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap gap-1">
                        {l.tags.slice(0, 2).map((t) => (
                          <span key={t} className="truncate rounded-md bg-ink-100 px-1.5 py-0.5 text-[10.5px] text-ink-600">
                            {t}
                          </span>
                        ))}
                      </div>
                      <span className="flex shrink-0 items-center gap-1 text-[11px] text-ink-400" title="Last called">
                        <Phone size={11} /> {l.lastCalledAt ? fmtRelative(l.lastCalledAt) : 'never'}
                      </span>
                    </div>
                  </div>
                ))}
                {!q.isLoading && !col.items.length && <div className="rounded-xl border border-dashed border-ink-300 px-3 py-6 text-center text-xs text-ink-400">No leads in this stage</div>}
                {col.count > col.items.length && <div className="pt-1 text-center text-xs text-ink-500">+{col.count - col.items.length} more — see Contacts</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Appointments
function Appointments({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: tenant } = useTenant();
  const [view, setView] = useState<'upcoming' | 'past' | 'cancelled'>('upcoming');
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [cancelling, setCancelling] = useState<Appointment | null>(null);
  const [historyOf, setHistoryOf] = useState<Appointment | null>(null);
  const q = useQuery({
    queryKey: ['appointments'],
    queryFn: () => api.get<{ items: Appointment[] }>('/appointments', { from: new Date(Date.now() - 60 * 86_400_000).toISOString(), to: new Date(Date.now() + 120 * 86_400_000).toISOString() }),
  });
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => api.patch(`/appointments/${id}`, { status }),
    onSuccess: () => {
      toast.success('Appointment updated');
      qc.invalidateQueries({ queryKey: ['appointments'] });
      qc.invalidateQueries({ queryKey: ['leads-pipeline'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const groups = useMemo(() => {
    const now = Date.now();
    const all = q.data?.items ?? [];
    const items =
      view === 'cancelled'
        ? all.filter((a) => a.status === 'cancelled')
        : all.filter((a) => a.status !== 'cancelled' && (view === 'upcoming' ? new Date(a.startsAt).getTime() >= now - 30 * 60_000 : new Date(a.startsAt).getTime() < now - 30 * 60_000));
    if (view !== 'upcoming') items.reverse();
    const map = new Map<string, Appointment[]>();
    for (const a of items) {
      const k = fmtDate(a.startsAt, { weekday: 'long', month: 'long', day: 'numeric' });
      map.set(k, [...(map.get(k) ?? []), a]);
    }
    return [...map.entries()];
  }, [q.data, view]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'upcoming', label: 'Upcoming' },
            { value: 'past', label: 'Past' },
            { value: 'cancelled', label: 'Cancelled' },
          ]}
        />
        <div className="flex items-center gap-3">
          {tenant?.timezone && <span className="text-xs text-ink-500">Times shown in your browser’s timezone</span>}
          {canManage && (
            <Button icon={Plus} onClick={() => setOpen(true)}>
              New appointment
            </Button>
          )}
        </div>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : !groups.length ? (
        <Card>
          <EmptyState icon={CalendarDays} title={view === 'upcoming' ? 'No upcoming appointments' : view === 'past' ? 'No past appointments' : 'No cancelled appointments'} description="Appointments booked by your AI agents during calls appear here automatically." />
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map(([day, items]) => (
            <section key={day}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500">{day}</h3>
              <Card padded={false} className="divide-y divide-ink-100">
                {items.map((a) => (
                  <div key={a.id} className={cn('flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center', a.status === 'cancelled' && 'opacity-70')}>
                    <div className="flex w-24 shrink-0 flex-col">
                      <span className={cn('font-display text-lg font-bold text-ink-950', a.status === 'cancelled' && 'line-through')}>{fmtTime(a.startsAt)}</span>
                      <span className="text-xs text-ink-500">{a.durationMin} min</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <button className="text-left text-sm font-semibold text-ink-900 hover:text-brand-700" onClick={() => nav(`/app/contacts/${a.contactId}`)}>
                        {a.title}
                      </button>
                      <div className="text-xs text-ink-500">
                        {fullName(a.contact)} · {a.contact.phone}
                        {a.contact.company ? ` · ${a.contact.company}` : ''}
                      </div>
                      <AppointmentStateLine a={a} />
                      {a.notes && <p className="mt-1 line-clamp-1 text-xs text-ink-500">{a.notes}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <AppointmentBadges a={a} />
                      <StatusBadge status={a.status} />
                      <Button size="xs" variant="ghost" icon={History} onClick={() => setHistoryOf(a)} aria-label="Appointment history">
                        History
                      </Button>
                      {a.callId && (
                        <Button size="xs" variant="ghost" icon={Phone} onClick={() => nav(`/app/calls/${a.callId}`)}>
                          Call
                        </Button>
                      )}
                      {canManage && a.status === 'scheduled' && (
                        <Select aria-label="Update status" className="!h-8 w-36 text-xs" value="" onChange={(e) => {
                            const v = e.target.value;
                            if (v === 'reschedule') setMoving(a);
                            else if (v === 'cancelled') setCancelling(a);
                            else if (v) update.mutate({ id: a.id, status: v });
                          }}
                        >
                          <option value="">Update…</option>
                          <option value="reschedule">Reschedule…</option>
                          <option value="completed">Mark completed</option>
                          <option value="no_show">Mark no-show</option>
                          <option value="cancelled">Cancel…</option>
                        </Select>
                      )}
                    </div>
                  </div>
                ))}
              </Card>
            </section>
          ))}
        </div>
      )}
      <NewAppointment open={open} onClose={() => setOpen(false)} canForce={canManage} />
      <RescheduleModal a={moving} onClose={() => setMoving(null)} canForce={canManage} />
      <CancelAppointmentModal a={cancelling} onClose={() => setCancelling(null)} />
      <HistoryModal a={historyOf} onClose={() => setHistoryOf(null)} />
    </div>
  );
}

function NewAppointment({ open, onClose, canForce }: { open: boolean; onClose: () => void; canForce: boolean }) {
  const qc = useQueryClient();
  const [contact, setContact] = useState<{ id: string; label: string } | null>(null);
  const [title, setTitle] = useState('Consultation');
  const [when, setWhen] = useState(() => localInputValue(new Date(Date.now() + 86_400_000)));
  const [duration, setDuration] = useState(30);
  const [notes, setNotes] = useState('');
  const [conflict, setConflict] = useState<SlotConflictDetails | null>(null);
  const save = useMutation({
    mutationFn: (force: boolean) => api.post('/appointments', { contactId: contact!.id, title, startsAt: new Date(when).toISOString(), durationMin: duration, notes, ...(force ? { force: true } : {}) }),
    onSuccess: () => {
      toast.success('Appointment booked');
      qc.invalidateQueries({ queryKey: ['appointments'] });
      qc.invalidateQueries({ queryKey: ['leads-pipeline'] });
      setContact(null);
      setNotes('');
      setConflict(null);
      onClose();
    },
    onError: (e) => {
      const c = slotConflictOf(e);
      if (c) setConflict(c);
      else toast.error(errorMessage(e));
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New appointment"
      description="The lead moves to the Appointment stage automatically."
      icon={CalendarCheck}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending && !save.variables} disabled={!contact || title.trim().length < 2 || !when} onClick={() => save.mutate(false)}>
            Book appointment
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Contact" required>
          <ContactPicker value={contact} onChange={setContact} />
        </Field>
        <Field label="Title" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date & time" required>
            <Input
              type="datetime-local"
              value={when}
              onChange={(e) => {
                setWhen(e.target.value);
                setConflict(null);
              }}
            />
          </Field>
          <Field label="Duration">
            <Select value={String(duration)} onChange={(e) => setDuration(Number(e.target.value))}>
              {[15, 30, 45, 60, 90].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Notes">
          <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything the specialist should know…" />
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

// ------------------------------------------------------------------ Tasks
function Tasks({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [status, setStatus] = useState<'open' | 'done' | 'all'>('open');
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['tasks', status], queryFn: () => api.get<{ items: Task[] }>('/tasks', { status }) });
  const toggle = useMutation({
    mutationFn: (t: Task) => api.patch(`/tasks/${t.id}`, { status: t.status === 'done' ? 'open' : 'done' }),
    onSuccess: (_d, t) => {
      toast.success(t.status === 'done' ? 'Task reopened' : 'Task completed');
      qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const SOURCE: Record<string, { label: string; tone: 'brand' | 'cyan' | 'gray' }> = { call_outcome: { label: 'From call', tone: 'brand' }, workflow: { label: 'Workflow', tone: 'cyan' }, manual: { label: 'Manual', tone: 'gray' } };
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={status}
          onChange={setStatus}
          options={[
            { value: 'open', label: 'Open' },
            { value: 'done', label: 'Done' },
            { value: 'all', label: 'All' },
          ]}
        />
        {canManage && (
          <Button icon={Plus} onClick={() => setOpen(true)}>
            New task
          </Button>
        )}
      </div>
      <Card padded={false}>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : !q.data?.items.length ? (
          <EmptyState icon={ListTodo} title={status === 'open' ? 'No open tasks' : 'No tasks'} description="Callback requests and escalations from calls, and workflow actions, create tasks here." />
        ) : (
          <ul className="divide-y divide-ink-100">
            {q.data.items.map((t) => {
              const overdue = t.status === 'open' && t.dueAt && new Date(t.dueAt) < new Date();
              const src = SOURCE[t.source] ?? { label: t.source, tone: 'gray' as const };
              return (
                <li key={t.id} className={cn('flex items-start gap-3 px-4 py-3.5', overdue && 'bg-red-50/40')}>
                  <div className="pt-0.5">
                    <Checkbox checked={t.status === 'done'} disabled={!canManage || toggle.isPending} onChange={() => toggle.mutate(t)} label={<span className="sr-only">Complete task</span>} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={cn('text-sm font-medium', t.status === 'done' ? 'text-ink-400 line-through' : 'text-ink-900')}>{t.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                      {t.contact && (
                        <button className="font-medium text-brand-700 hover:underline" onClick={() => nav(`/app/contacts/${t.contactId}`)}>
                          {fullName(t.contact)}
                        </button>
                      )}
                      {t.contact?.phone && <span>{t.contact.phone}</span>}
                      <Badge tone={src.tone}>{src.label}</Badge>
                      <Badge tone="gray">{t.type.replace('_', ' ')}</Badge>
                      {t.callId && (
                        <button className="hover:text-brand-700" onClick={() => nav(`/app/calls/${t.callId}`)}>
                          View call
                        </button>
                      )}
                    </div>
                  </div>
                  <div className={cn('flex shrink-0 items-center gap-1 text-xs', overdue ? 'font-semibold text-red-600' : 'text-ink-500')}>
                    <Clock size={13} />
                    {t.dueAt ? (overdue ? `Overdue · ${fmtRelative(t.dueAt)}` : fmtDateTime(t.dueAt)) : 'No due date'}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <NewTask open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function NewTask({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [contact, setContact] = useState<{ id: string; label: string } | null>(null);
  const [title, setTitle] = useState('');
  const [type, setType] = useState('follow_up');
  const [due, setDue] = useState(() => localInputValue(new Date(Date.now() + 86_400_000)));
  const save = useMutation({
    mutationFn: () => api.post('/tasks', { contactId: contact!.id, title, type, dueAt: due ? new Date(due).toISOString() : null }),
    onSuccess: () => {
      toast.success('Task created');
      qc.invalidateQueries({ queryKey: ['tasks'] });
      setContact(null);
      setTitle('');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New task"
      icon={ListTodo}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!contact || title.trim().length < 2} onClick={() => save.mutate()}>
            Create task
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Contact" required>
          <ContactPicker value={contact} onChange={setContact} />
        </Field>
        <Field label="Task" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Send financing options by email" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="follow_up">Follow-up</option>
              <option value="callback">Callback</option>
              <option value="review">Review</option>
            </Select>
          </Field>
          <Field label="Due">
            <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Page
export default function Leads() {
  const { can } = useAuth();
  const [tab, setTab] = useState('pipeline');
  const summary = useQuery({ queryKey: ['leads-pipeline', ''], queryFn: () => api.get<Pipeline>('/leads/pipeline', { limit: 40 }), enabled: can('leads.view') });
  if (!can('leads.view')) return <PermissionDenied what="leads" />;
  const s = summary.data?.summary;
  const total = summary.data?.stages.reduce((a, st) => a + st.count, 0) ?? 0;
  const canManage = can('leads.manage');
  return (
    <div>
      <PageHeader title="Leads & CRM" description="Your pipeline, appointments and follow-ups — kept up to date by every AI call." />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Hot leads" value={s?.hot ?? 0} icon={Flame} tone="pink" loading={summary.isLoading} hint={total ? `${Math.round(((s?.hot ?? 0) / total) * 100)}% of ${total} leads` : undefined} />
        <KpiCard label="Warm leads" value={s?.warm ?? 0} icon={Sun} tone="amber" loading={summary.isLoading} />
        <KpiCard label="Cold leads" value={s?.cold ?? 0} icon={Snowflake} tone="cyan" loading={summary.isLoading} />
        <KpiCard label="Average lead score" value={s?.avgScore ?? 0} icon={Gauge} tone="brand" loading={summary.isLoading} hint="0–100, from AI call analysis" />
      </div>
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'pipeline', label: 'Pipeline', icon: KanbanSquare, count: total },
          { id: 'appointments', label: 'Appointments', icon: CalendarDays },
          { id: 'tasks', label: 'Tasks', icon: CheckCircle2 },
        ]}
      />
      {tab === 'pipeline' && <PipelineBoard canManage={canManage} />}
      {tab === 'appointments' && <Appointments canManage={canManage} />}
      {tab === 'tasks' && <Tasks canManage={canManage} />}
    </div>
  );
}
