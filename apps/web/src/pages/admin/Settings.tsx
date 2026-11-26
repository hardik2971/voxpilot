import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Brain, Coins, Database, Flag, Gauge, Headset, Mail, Palette, Save, Search, Server, ShieldAlert, Timer, UserPlus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { LLM_MODELS } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { fmtDateTime, fmtRelative, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, DataTable, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton, StatusBadge, Switch, Tabs, Textarea } from '../../components/ui';
import { ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';
import { BrandingPanel } from './settings-branding';
import { SeoPanel } from './settings-seo';
import { ModerationPanel } from './settings-moderation';
import { StorageAdminPanel } from './settings-storage';

type Section = { key: string; title: string; description: string; icon: LucideIcon };
const SECTIONS: Section[] = [
  { key: 'maintenance', title: 'Maintenance mode', description: 'Blocks tenant traffic (platform admins and webhooks keep working).', icon: AlertTriangle },
  { key: 'signup', title: 'Sign-up', description: 'Self-service registration, default plan and trial credits.', icon: UserPlus },
  { key: 'featureFlags', title: 'Feature flags', description: 'Turn platform capabilities on or off for every tenant.', icon: Flag },
  { key: 'pricing', title: 'Credit pricing', description: 'How platform credits are charged for usage.', icon: Coins },
  { key: 'ai', title: 'AI models', description: 'Default LLM and analysis settings.', icon: Brain },
  { key: 'providerCostRates', title: 'Provider cost estimates', description: 'Minor currency units per minute, shown separately from credits.', icon: Gauge },
  { key: 'limits', title: 'Concurrency & rate limits', description: 'Global, per-number and provider dialing limits.', icon: Timer },
  { key: 'retention', title: 'Retention bounds', description: 'Minimum and maximum recording retention tenants can choose.', icon: Server },
];
const LABELS: Record<string, string> = {
  creditsPerMinute: 'Credits per billable minute',
  phoneNumberMonthlyCredits: 'Phone number rental (credits / month)',
  minimumReserveMinutes: 'Minimum reserved minutes per call',
  defaultLlmModel: 'Default LLM model',
  summaryModel: 'Summary / extraction model',
  maxContextChunks: 'Max knowledge chunks per turn',
  globalMaxConcurrentCalls: 'Global max concurrent calls',
  perNumberMaxConcurrentCalls: 'Per-number max concurrent calls',
  providerMaxCallsPerSecond: 'Provider max calls per second',
  defaultPlanSlug: 'Default plan for new workspaces',
  trialCredits: 'Trial credits on sign-up',
  knowledgeUrlIngestion: 'Knowledge URL ingestion',
  publicApi: 'Public API & API keys',
  inboundCalling: 'Inbound calling',
};

function SettingCard({ section, value, plans, readOnly }: { section: Section; value: Record<string, any>; plans: any[]; readOnly: boolean }) {
  const qc = useQueryClient();
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(value);
  const save = useMutation({
    mutationFn: () => api.patch(`/admin/settings/${section.key}`, v),
    onSuccess: () => {
      toast.success(`${section.title} saved`);
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const field = (k: string, val: any) => {
    const label = LABELS[k] ?? titleCase(k.replace(/([A-Z])/g, ' $1'));
    if (typeof val === 'boolean') return <Switch key={k} checked={v[k]} disabled={readOnly} onChange={(x) => setV({ ...v, [k]: x })} label={label} />;
    if (typeof val === 'number') return <Field key={k} label={label}><Input type="number" disabled={readOnly} value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} /></Field>;
    if (k === 'defaultPlanSlug') return <Field key={k} label={label}><Select disabled={readOnly} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })}>{plans.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}</Select></Field>;
    if (k === 'defaultLlmModel' || k === 'summaryModel') return <Field key={k} label={label}><Select disabled={readOnly} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })}>{LLM_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</Select></Field>;
    if (k === 'message') return <Field key={k} label={label} className="sm:col-span-2"><Textarea rows={2} disabled={readOnly} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>;
    return <Field key={k} label={label}><Input disabled={readOnly} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>;
  };
  const bools = Object.entries(v).filter(([, x]) => typeof x === 'boolean');
  const others = Object.entries(v).filter(([, x]) => typeof x !== 'boolean');
  return (
    <Card className={section.key === 'maintenance' && v.enabled ? 'ring-2 ring-amber-400' : ''}>
      <CardHeader title={section.title} description={section.description} icon={section.icon} actions={!readOnly && <Button size="sm" icon={Save} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>} />
      {section.key === 'maintenance' && v.enabled && <div className="mb-4"><Callout tone="amber" icon={AlertTriangle}>Maintenance is ON — tenants receive HTTP 503 with this message.</Callout></div>}
      {bools.length > 0 && <div className="mb-4 grid gap-3 sm:grid-cols-2">{bools.map(([k, x]) => field(k, x))}</div>}
      {others.length > 0 && <div className="grid gap-4 sm:grid-cols-2">{others.map(([k, x]) => field(k, x))}</div>}
    </Card>
  );
}

export default function AdminSettings() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const [tab, setTab] = useState(() => {
    const q = new URLSearchParams(window.location.search).get('tab');
    return q && ['config', 'branding', 'seo', 'moderation', 'support', 'email'].includes(q) ? q : 'config';
  });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get('/admin/settings') });
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  const sessions = useQuery({ queryKey: ['admin-support-sessions'], queryFn: () => api.get('/admin/support-sessions'), enabled: tab === 'support' });
  const outbox = useQuery({ queryKey: ['admin-outbox'], queryFn: () => api.get('/admin/email-outbox'), enabled: tab === 'email' });
  const end = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/support-sessions/${id}`),
    onSuccess: () => {
      toast.success('Support session ended');
      qc.invalidateQueries({ queryKey: ['admin-support-sessions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div>
      <PageHeader title="Platform Settings" description="Global configuration, branding, SEO, content moderation and operational tools." actions={!isSuper && <ReadOnlyNote />} />
      <Tabs className="mb-6" value={tab} onChange={setTab} tabs={[{ id: 'config', label: 'Configuration', icon: Server }, { id: 'branding', label: 'Branding', icon: Palette }, { id: 'seo', label: 'SEO', icon: Search }, { id: 'moderation', label: 'Moderation', icon: ShieldAlert }, { id: 'storage', label: 'Storage', icon: Database }, { id: 'support', label: 'Support sessions', icon: Headset }, { id: 'email', label: 'Email outbox', icon: Mail }]} />
      {tab === 'config' && (
        <>
          {error && <ErrorState error={error} onRetry={refetch} />}
          {isLoading && <div className="grid gap-6 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />)}</div>}
          {data && (
            <div className="grid gap-6 lg:grid-cols-2">
              {SECTIONS.filter((s) => data.settings[s.key]).map((s) => <SettingCard key={s.key} section={s} value={data.settings[s.key]} plans={plans.data?.items ?? []} readOnly={!isSuper} />)}
            </div>
          )}
        </>
      )}
      {['branding', 'seo', 'moderation'].includes(tab) && error && <ErrorState error={error} onRetry={refetch} />}
      {['branding', 'seo', 'moderation'].includes(tab) && isLoading && <Skeleton className="h-72" />}
      {tab === 'branding' && data && <BrandingPanel value={data.settings.branding} readOnly={!isSuper} />}
      {tab === 'seo' && data && <SeoPanel value={data.settings.seo} readOnly={!isSuper} />}
      {tab === 'moderation' && data && <ModerationPanel value={data.settings.moderation} readOnly={!isSuper} />}
      {tab === 'storage' && <StorageAdminPanel readOnly={!isSuper} />}
      {tab === 'support' && (
        <TableCard toolbar={<span className="text-sm text-ink-500">Time-bound, reason-coded, read-only access to tenant workspaces. Start one from a tenant's detail page.</span>}>
          {sessions.error ? <ErrorState error={sessions.error} /> : (
            <DataTable
              rows={sessions.data?.items}
              loading={sessions.isLoading}
              rowKey={(r: any) => r.id}
              empty={<EmptyState icon={Headset} title="No support sessions yet" />}
              columns={[
                { key: 't', header: 'Tenant', cell: (s) => <span className="font-medium text-ink-900">{s.tenantName}</span> },
                { key: 'a', header: 'Admin', cell: (s) => s.adminEmail },
                { key: 'r', header: 'Reason', cell: (s) => <span className="line-clamp-2 max-w-[320px] text-sm text-ink-600">{s.reason}</span> },
                { key: 's', header: 'Status', cell: (s) => (s.active ? <Badge tone="green" dot pulse>Active · ends {fmtRelative(s.expiresAt)}</Badge> : <Badge>{s.revokedAt ? 'Ended' : 'Expired'}</Badge>) },
                { key: 'c', header: 'Started', cell: (s) => <span className="text-ink-500">{fmtDateTime(s.createdAt)}</span> },
                { key: 'x', header: '', align: 'right', cell: (s) => s.active && <Button size="xs" variant="outline" loading={end.isPending && end.variables === s.id} onClick={() => end.mutate(s.id)}>End</Button> },
              ]}
            />
          )}
        </TableCard>
      )}
      {tab === 'email' && (
        <>
          <div className="mb-4"><Callout tone="blue" icon={Mail}>When SMTP is not configured, emails (verification, password reset, invitations) are stored here with status “logged” and their links are written to the API log.</Callout></div>
          <TableCard>
            {outbox.error ? <ErrorState error={outbox.error} /> : (
              <DataTable
                rows={outbox.data?.items}
                loading={outbox.isLoading}
                rowKey={(r: any) => r.id}
                empty={<EmptyState icon={Mail} title="No emails sent yet" />}
                columns={[
                  { key: 'to', header: 'To', cell: (m) => <span className="font-medium text-ink-900">{m.to}</span> },
                  { key: 's', header: 'Subject', cell: (m) => m.subject },
                  { key: 'st', header: 'Status', cell: (m) => <StatusBadge status={m.status === 'sent' ? 'succeeded' : m.status === 'logged' ? 'pending' : m.status} label={titleCase(m.status)} /> },
                  { key: 'e', header: 'Error', cell: (m) => (m.error ? <span className="text-xs text-red-600">{m.error}</span> : '—') },
                  { key: 't', header: 'Time', cell: (m) => <span className="text-ink-500">{fmtDateTime(m.createdAt)}</span> },
                ]}
              />
            )}
          </TableCard>
        </>
      )}
    </div>
  );
}
