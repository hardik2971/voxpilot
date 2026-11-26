import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Ban, Building2, CalendarClock, CheckSquare, Clock, FileText, Globe2, Mail, Megaphone, Pencil, Phone, PhoneCall, PhoneIncoming, PhoneOutgoing, Plus, ShieldCheck, Tag, X } from 'lucide-react';
import { DISPOSITION_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS } from '@voxpilot/shared';
import { api, errorMessage } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtDate, fmtDateTime, fmtRelative, formatDuration, fullName, titleCase } from '../../../lib/format';
import { Avatar, Badge, Button, Callout, Card, CardHeader, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, StatRow, StatusBadge, useConfirm } from '../../../components/ui';
import { ContactFormModal, type ContactRecord } from './ContactForm';
import { ScoreChip } from './ContactsList';
import { WhatsAppContactCard } from '../messaging-contact-card';
import { AppointmentBadges, AppointmentStateLine, type AppointmentScheduling } from '../appointments-shared';

interface ContactDetailData extends ContactRecord {
  calls: { id: string; status: string; disposition: string | null; direction: string; durationSec: number; createdAt: string; campaignName: string | null; summary: string | null; sentiment: string | null; leadScore: number | null }[];
  appointments: (AppointmentScheduling & { id: string; title: string; startsAt: string; durationMin: number; status: string; notes: string })[];
  tasks: { id: string; title: string; type: string; dueAt: string | null; status: string }[];
  suppression: { id: string; reason: string; source: string; createdAt: string } | null;
  campaigns: { id: string; name: string; status: string; attempts: number }[];
}

export default function ContactDetail() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const q = useQuery({ queryKey: ['contact', id], queryFn: () => api.get<ContactDetailData>(`/contacts/${id}`) });
  const manage = can('contacts.manage');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['contact', id] });
    qc.invalidateQueries({ queryKey: ['contacts'] });
  };
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/contacts/${id}`, body),
    onSuccess: () => {
      toast.success('Contact updated');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const suppress = useMutation({
    mutationFn: () => api.post('/suppression', { phone: q.data!.phoneE164, reason: 'Added from contact profile' }),
    onSuccess: () => {
      toast.success('Added to do-not-call list');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const createTask = useMutation({
    mutationFn: () => api.post('/tasks', { contactId: id, title: taskTitle, type: 'follow_up', dueAt: taskDue ? new Date(taskDue).toISOString() : null }),
    onSuccess: () => {
      toast.success('Task created');
      setTaskOpen(false);
      setTaskTitle('');
      setTaskDue('');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggleTask = useMutation({
    mutationFn: (t: { id: string; status: string }) => api.patch(`/tasks/${t.id}`, { status: t.status === 'open' ? 'done' : 'open' }),
    onSuccess: refresh,
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <div className="grid gap-5 lg:grid-cols-3">
          <Skeleton className="h-96" />
          <Skeleton className="h-96 lg:col-span-2" />
        </div>
      </div>
    );
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const c = q.data;
  const name = fullName(c);
  const addTag = () => {
    const t = tagDraft.trim();
    if (!t || c.tags.includes(t)) return setTagDraft('');
    patch.mutate({ tags: [...c.tags, t] });
    setTagDraft('');
  };

  return (
    <div>
      <PageHeader
        breadcrumbs={[{ label: 'Contacts', to: '/app/contacts' }, { label: name }]}
        title={
          <span className="flex items-center gap-3">
            <Avatar name={name} size={44} />
            <span>
              {name}
              {c.company && <span className="block text-sm font-medium text-ink-500">{c.company}</span>}
            </span>
          </span>
        }
        badge={
          <div className="flex items-center gap-2">
            <ScoreChip score={c.leadScore} temperature={c.leadTemperature} />
            {c.archivedAt && <Badge>Archived</Badge>}
            {c.suppression && (
              <Badge tone="red" icon={Ban}>
                Do not call
              </Badge>
            )}
          </div>
        }
        actions={
          manage ? (
            <>
              <Select aria-label="Lead stage" className="!h-10 !w-44" value={c.leadStage} onChange={(e) => patch.mutate({ leadStage: e.target.value })}>
                {LEAD_STAGES.map((s) => (
                  <option key={s} value={s}>
                    Stage: {LEAD_STAGE_LABELS[s]}
                  </option>
                ))}
              </Select>
              <Button variant="outline" icon={Pencil} onClick={() => setEditing(true)}>
                Edit
              </Button>
              {c.archivedAt ? (
                <Button variant="outline" icon={ArchiveRestore} onClick={() => patch.mutate({ archived: false })}>
                  Restore
                </Button>
              ) : (
                <Button
                  variant="outline"
                  icon={Archive}
                  onClick={async () => {
                    if (await confirm({ title: `Archive ${name}?`, message: 'The contact is hidden from lists and never dialed. Call history is retained.', confirmLabel: 'Archive' })) {
                      patch.mutate({ archived: true }, { onSuccess: () => nav('/app/contacts') });
                    }
                  }}
                >
                  Archive
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Contact details" />
            <div className="space-y-3 text-sm">
              <Row icon={Phone} label="Phone">
                <span className="font-mono">{c.phoneE164}</span>
              </Row>
              <Row icon={Mail} label="Email">
                {c.email ? (
                  <a href={`mailto:${c.email}`} className="text-brand-700 hover:underline">
                    {c.email}
                  </a>
                ) : (
                  '—'
                )}
              </Row>
              <Row icon={Building2} label="Company">
                {c.company ?? '—'}
              </Row>
              <Row icon={Globe2} label="Country / TZ">
                {c.country ?? '—'} · {c.timezone ?? 'Workspace timezone'}
              </Row>
              <Row icon={Clock} label="Last called">
                {c.lastCalledAt ? fmtRelative(c.lastCalledAt) : 'Never'}
              </Row>
              <Row icon={CalendarClock} label="Created">
                {fmtDate(c.createdAt)}
              </Row>
            </div>
            <div className="mt-5 border-t border-ink-100 pt-4">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">
                <Tag size={12} /> Tags
              </div>
              <div className="flex flex-wrap gap-1.5">
                {c.tags.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 ring-1 ring-brand-200">
                    {t}
                    {manage && (
                      <button aria-label={`Remove ${t}`} className="text-brand-400 hover:text-brand-800" onClick={() => patch.mutate({ tags: c.tags.filter((x) => x !== t) })}>
                        <X size={11} />
                      </button>
                    )}
                  </span>
                ))}
                {!c.tags.length && <span className="text-xs text-ink-400">No tags</span>}
              </div>
              {manage && (
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addTag();
                  }}
                >
                  <Input aria-label="New tag" className="!h-8 text-xs" value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} placeholder="Add a tag…" />
                  <Button size="sm" variant="outline" type="submit" icon={Plus} aria-label="Add tag" />
                </form>
              )}
            </div>
            {Object.keys(c.customFields ?? {}).length > 0 && (
              <div className="mt-5 border-t border-ink-100 pt-4">
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Custom fields</div>
                {Object.entries(c.customFields).map(([k, v]) => (
                  <StatRow key={k} label={titleCase(k)} value={v || '—'} className="py-1.5" />
                ))}
              </div>
            )}
            {c.notes && (
              <div className="mt-5 border-t border-ink-100 pt-4">
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Notes</div>
                <p className="whitespace-pre-wrap text-sm text-ink-700">{c.notes}</p>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader icon={ShieldCheck} title="Consent & compliance" actions={<StatusBadge status={c.consentStatus} />} />
            <StatRow label="Source" value={c.consentSource ?? '—'} />
            <StatRow label="Purpose" value={c.consentPurpose ?? '—'} />
            <StatRow label="Evidence" value={c.consentEvidence ?? '—'} />
            <StatRow label="Recorded" value={c.consentAt ? fmtDateTime(c.consentAt) : '—'} />
            {c.suppression ? (
              <Callout tone="red" icon={Ban} title="On do-not-call list">
                {c.suppression.reason} · {titleCase(c.suppression.source)} · {fmtDate(c.suppression.createdAt)}
              </Callout>
            ) : (
              manage && (
                <Button
                  className="mt-3"
                  size="sm"
                  variant="outline"
                  icon={Ban}
                  block
                  loading={suppress.isPending}
                  onClick={async () => {
                    if (await confirm({ title: 'Add to do-not-call list?', message: 'This number will never be dialed by any campaign and pending campaign attempts are skipped.', tone: 'danger', confirmLabel: 'Suppress' })) suppress.mutate();
                  }}
                >
                  Add to do-not-call list
                </Button>
              )
            )}
            {c.consentStatus !== 'granted' && !c.suppression && (
              <p className="mt-3 text-xs text-amber-700">Outbound campaigns skip this contact while your workspace requires consent.</p>
            )}
          </Card>
        </div>

        <div className="space-y-5 lg:col-span-2">
          <Card>
            <CardHeader icon={PhoneCall} title="Call history" description={`${c.calls.length} call${c.calls.length === 1 ? '' : 's'}`} />
            {c.calls.length === 0 ? (
              <EmptyState icon={PhoneCall} title="No calls yet" description="Calls from campaigns, inbound lines and tests will appear here." className="py-6" />
            ) : (
              <ol className="relative space-y-4 border-l border-ink-200 pl-6">
                {c.calls.map((call) => (
                  <li key={call.id} className="relative">
                    <span className={cn('absolute -left-[33px] top-1 inline-flex h-6 w-6 items-center justify-center rounded-full ring-4 ring-white', call.status === 'completed' ? 'bg-brand-600 text-white' : 'bg-ink-200 text-ink-600')}>
                      {call.direction === 'inbound' ? <PhoneIncoming size={12} /> : <PhoneOutgoing size={12} />}
                    </span>
                    <Link to={`/app/calls/${call.id}`} className="block rounded-xl border border-ink-100 p-3.5 transition hover:border-brand-200 hover:bg-brand-50/30">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-ink-900">{call.campaignName ?? (call.direction === 'inbound' ? 'Inbound call' : 'Outbound call')}</span>
                        <StatusBadge status={call.status} />
                        {call.disposition && call.disposition !== call.status && <Badge tone="brand">{DISPOSITION_LABELS[call.disposition as keyof typeof DISPOSITION_LABELS] ?? titleCase(call.disposition)}</Badge>}
                        {call.sentiment && <StatusBadge status={call.sentiment} />}
                        <span className="ml-auto text-xs text-ink-500">
                          {fmtDateTime(call.createdAt)} · {formatDuration(call.durationSec)}
                        </span>
                      </div>
                      {call.summary && <p className="mt-1.5 line-clamp-2 text-sm text-ink-600">{call.summary}</p>}
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <WhatsAppContactCard contactId={c.id} />

          <div className="grid gap-5 md:grid-cols-2">
            <Card>
              <CardHeader icon={CalendarClock} title="Appointments" />
              {c.appointments.length === 0 ? (
                <p className="text-sm text-ink-500">No appointments booked.</p>
              ) : (
                <ul className="space-y-2.5">
                  {c.appointments.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-3 rounded-xl bg-ink-50 p-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-ink-900">{a.title}</div>
                        <div className={cn('text-xs text-ink-500', a.status === 'cancelled' && 'line-through')}>
                          {fmtDateTime(a.startsAt)} · {a.durationMin} min
                        </div>
                        <AppointmentStateLine a={a} />
                      </div>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                        <AppointmentBadges a={a} />
                        <StatusBadge status={a.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader
                icon={CheckSquare}
                title="Tasks"
                actions={
                  can('leads.manage') && (
                    <Button size="xs" variant="outline" icon={Plus} onClick={() => setTaskOpen(true)}>
                      Task
                    </Button>
                  )
                }
              />
              {c.tasks.length === 0 ? (
                <p className="text-sm text-ink-500">No tasks.</p>
              ) : (
                <ul className="space-y-2">
                  {c.tasks.map((t) => (
                    <li key={t.id} className="flex items-start gap-3 rounded-xl bg-ink-50 p-3">
                      <input
                        type="checkbox"
                        aria-label={`Mark ${t.title} done`}
                        className="mt-1 h-4 w-4 accent-brand-600"
                        checked={t.status === 'done'}
                        disabled={!can('leads.manage')}
                        onChange={() => toggleTask.mutate(t)}
                      />
                      <div className="min-w-0">
                        <div className={cn('text-sm font-medium', t.status === 'done' ? 'text-ink-400 line-through' : 'text-ink-900')}>{t.title}</div>
                        <div className="text-xs text-ink-500">
                          {titleCase(t.type)} {t.dueAt && `· due ${fmtRelative(t.dueAt)}`}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card>
            <CardHeader icon={Megaphone} title="Campaigns" />
            {c.campaigns.length === 0 ? (
              <p className="text-sm text-ink-500">Not part of any campaign.</p>
            ) : (
              <ul className="divide-y divide-ink-100">
                {c.campaigns.map((cp) => (
                  <li key={cp.id} className="flex items-center justify-between gap-3 py-2.5">
                    <Link to={`/app/campaigns/${cp.id}`} className="text-sm font-medium text-ink-900 hover:text-brand-700">
                      {cp.name}
                    </Link>
                    <span className="flex items-center gap-3 text-xs text-ink-500">
                      {cp.attempts} attempt{cp.attempts === 1 ? '' : 's'} <StatusBadge status={cp.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <ContactFormModal open={editing} onClose={() => setEditing(false)} contact={c} />
      <Modal
        open={taskOpen}
        onClose={() => setTaskOpen(false)}
        size="sm"
        icon={FileText}
        title="New follow-up task"
        footer={
          <>
            <Button variant="outline" onClick={() => setTaskOpen(false)}>
              Cancel
            </Button>
            <Button disabled={taskTitle.trim().length < 2} loading={createTask.isPending} onClick={() => createTask.mutate()}>
              Create task
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Title" htmlFor="task-title">
            <Input id="task-title" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder={`Call ${c.firstName || 'contact'} about the proposal`} autoFocus />
          </Field>
          <Field label="Due" htmlFor="task-due">
            <Input id="task-due" type="datetime-local" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

function Row({ icon: Icon, label, children }: { icon: typeof Phone; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <Icon size={15} className="mt-0.5 shrink-0 text-ink-400" />
      <div className="w-28 shrink-0 text-ink-500">{label}</div>
      <div className="min-w-0 flex-1 break-words text-ink-800">{children}</div>
    </div>
  );
}
