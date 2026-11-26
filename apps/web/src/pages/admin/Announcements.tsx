import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Mail, Megaphone, Send, Trash2 } from 'lucide-react';
import { ANNOUNCEMENT_TENANT_STATUSES, decodeAudience } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { fmtDateTime, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Checkbox, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, Select, Skeleton, Switch, Textarea, useConfirm } from '../../components/ui';
import { ReadOnlyNote, useIsSuper } from './admin-shared';

const toneOf = (l: string) => (l === 'warning' ? 'amber' : l === 'success' ? 'green' : 'brand') as 'amber' | 'green' | 'brand';

export default function AdminAnnouncements() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-announcements'], queryFn: () => api.get('/admin/announcements') });
  const empty = { title: '', body: '', level: 'info', audience: 'all', startsAt: '', endsAt: '', planIds: [] as string[], tenantStatuses: [] as string[], sendEmail: false };
  const [f, setF] = useState(empty);
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans'), enabled: open || !!data });
  const planName = (id: string) => plans.data?.items?.find((x: any) => x.id === id)?.name ?? 'Unknown plan';
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const create = useMutation({
    mutationFn: () => api.post('/admin/announcements', { ...f, startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : null, endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null }),
    onSuccess: (r: any) => {
      toast.success(`Announcement sent to ${r.recipients} workspace${r.recipients === 1 ? '' : 's'}${r.emailed ? ` · emailing ${r.emailed} user${r.emailed === 1 ? '' : 's'}` : ''}`);
      setOpen(false);
      setF(empty);
      qc.invalidateQueries({ queryKey: ['admin-announcements'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({ mutationFn: (id: string) => api.delete(`/admin/announcements/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-announcements'] }) });
  return (
    <div>
      <PageHeader title="Announcements" description="Broadcast messages to workspace notification bells — everyone, or targeted by plan and workspace status — with an optional email copy." actions={isSuper ? <Button icon={Megaphone} onClick={() => setOpen(true)}>New announcement</Button> : <ReadOnlyNote />} />
      {error && <ErrorState error={error} onRetry={refetch} />}
      {isLoading && <Skeleton className="h-40" />}
      {data?.items?.length === 0 && <EmptyState icon={Megaphone} title="No announcements yet" description="Share releases, maintenance windows or policy updates with every customer." />}
      <div className="space-y-3">
        {data?.items?.map((a: any) => {
          const now = Date.now();
          const live = (!a.startsAt || new Date(a.startsAt).getTime() <= now) && (!a.endsAt || new Date(a.endsAt).getTime() > now);
          const aud = decodeAudience(a.audience);
          return (
            <div key={a.id} className="vp-card flex items-start gap-4 p-5">
              <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${a.level === 'warning' ? 'bg-amber-50 text-amber-600' : a.level === 'success' ? 'bg-emerald-50 text-emerald-600' : 'bg-brand-50 text-brand-700'}`}><Megaphone size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 break-words font-semibold text-ink-900">{a.title}</h3>
                  <Badge tone={toneOf(a.level)}>{titleCase(a.level)}</Badge>
                  <Badge>{aud.base === 'owners' ? 'Owners only' : 'All users'}</Badge>
                  {aud.planIds.map((id) => <Badge key={id} tone="blue">{planName(id)}</Badge>)}
                  {aud.statuses.map((st) => <Badge key={st} tone="cyan">{titleCase(st.replace('_', ' '))}</Badge>)}
                  <Badge tone={live ? 'green' : 'gray'} dot>{live ? 'Live' : 'Scheduled / ended'}</Badge>
                </div>
                <p className="mt-1 whitespace-pre-line text-sm text-ink-600">{a.body}</p>
                <p className="mt-2 text-xs text-ink-400">Created {fmtDateTime(a.createdAt)}{a.startsAt ? ` · starts ${fmtDateTime(a.startsAt)}` : ''}{a.endsAt ? ` · ends ${fmtDateTime(a.endsAt)}` : ''}</p>
              </div>
              {isSuper && <IconButton icon={Trash2} label="Delete announcement" onClick={async () => (await confirm({ title: 'Delete announcement?', tone: 'danger', confirmLabel: 'Delete' })) && del.mutate(a.id)} />}
            </div>
          );
        })}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} size="lg" title="New announcement" icon={Megaphone}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button icon={Send} loading={create.isPending} disabled={f.title.trim().length < 2 || f.body.trim().length < 2} onClick={() => create.mutate()}>{f.planIds.length || f.tenantStatuses.length ? 'Send to segment' : 'Send to all workspaces'}</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Title" required className="sm:col-span-2"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Scheduled maintenance on Sunday" /></Field>
          <Field label="Message" required className="sm:col-span-2"><Textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          <Field label="Level"><Select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}><option value="info">Info</option><option value="success">Success</option><option value="warning">Warning</option></Select></Field>
          <Field label="Audience"><Select value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}><option value="all">All users</option><option value="owners">Workspace owners</option></Select></Field>
          <Field label="Starts (optional)"><Input type="datetime-local" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
          <Field label="Ends (optional)"><Input type="datetime-local" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field>
          <Field label="Plans" hint="None selected = every plan" className="sm:col-span-2">
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {(plans.data?.items ?? []).map((pl: any) => <Checkbox key={pl.id} checked={f.planIds.includes(pl.id)} onChange={() => setF({ ...f, planIds: toggle(f.planIds, pl.id) })} label={pl.name} />)}
            </div>
          </Field>
          <Field label="Workspace status" hint="None selected = active, trial and past-due" className="sm:col-span-2">
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {ANNOUNCEMENT_TENANT_STATUSES.map((st) => <Checkbox key={st} checked={f.tenantStatuses.includes(st)} onChange={() => setF({ ...f, tenantStatuses: toggle(f.tenantStatuses, st) })} label={titleCase(st.replace('_', ' '))} />)}
            </div>
          </Field>
          <div className="sm:col-span-2"><Switch checked={f.sendEmail} onChange={(v) => setF({ ...f, sendEmail: v })} label={<span className="inline-flex items-center gap-1.5"><Mail size={14} /> Also send by email</span>} description={f.audience === 'owners' ? 'Emails each workspace owner.' : 'Emails every active member of the targeted workspaces.'} /></div>
          <div className="sm:col-span-2"><Callout tone="blue">An in-app notification lands in the notification bell of every targeted workspace immediately{f.audience === 'owners' ? ' (owners only)' : ''}.</Callout></div>
        </div>
      </Modal>
    </div>
  );
}
