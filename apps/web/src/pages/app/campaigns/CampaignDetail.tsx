import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, BarChart3, Bot, CalendarCheck, CheckCircle2, Clock, Copy, Hourglass, Pause, PhoneCall, PhoneOff, Play, Plus, Radio, Rocket, Settings2, ShieldCheck, Target, Trash2, Users, XCircle } from 'lucide-react';
import { CAMPAIGN_CONTACT_STATUSES, CAMPAIGN_GOAL_LABELS, DISPOSITION_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useTenant } from '../../../lib/hooks';
import { CHART, cn, fmtDateTime, fmtRelative, formatDuration, formatNumber, formatPercent, fullName, titleCase } from '../../../lib/format';
import { Badge, BarList, BarsChart, Button, Callout, Card, CardHeader, DataTable, DonutChart, EmptyState, ErrorState, KpiCard, Modal, PageHeader, Pagination, Progress, Select, Skeleton, StatRow, StatusBadge, Tabs, TrendChart, Waveform } from '../../../components/ui';
import { LimitsForm, limitsFromCampaign, limitsToPayload, useCampaignActions, type Campaign, type CampaignStats, type LimitsState } from './shared';

interface CampaignDetailData extends Campaign {
  agent: { id: string; name: string; status: string; publishedVersion: number | null } | null;
  phoneNumber: { id: string; numberE164: string; friendlyName: string | null } | null;
  stats: CampaignStats;
  events: { id: string; type: string; message: string; createdAt: string }[];
}
interface LiveData {
  status: string;
  pauseReason: string | null;
  stats: CampaignStats;
  active: { id: string; status: string; toNumber: string; startedAt: string | null; answeredAt: string | null; conversation: { speaker: string; text: string }[]; provider: string; firstName: string | null; lastName: string | null }[];
  recent: { id: string; status: string; disposition: string | null; durationSec: number; endedAt: string; firstName: string | null; lastName: string | null; leadTemperature: string | null }[];
}

const dispLabel = (d: string | null) => (d ? (DISPOSITION_LABELS[d as keyof typeof DISPOSITION_LABELS] ?? titleCase(d)) : '—');

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function LiveTab({ c }: { c: CampaignDetailData }) {
  const running = c.status === 'running';
  const live = useQuery({ queryKey: ['campaign-live', c.id], queryFn: () => api.get<LiveData>(`/campaigns/${c.id}/live`), refetchInterval: running ? 3000 : false });
  const now = useNow(running && !!live.data?.active.length);
  if (live.isLoading) return <Skeleton className="h-80" />;
  if (live.isError) return <ErrorState error={live.error} onRetry={() => live.refetch()} />;
  const d = live.data!;
  const s = d.stats;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Calls placed" value={formatNumber(s.calls)} icon={PhoneCall} hint={`${formatNumber(s.minutes)} billable min`} />
        <KpiCard label="Connection rate" value={s.calls ? formatPercent(s.connectionRate) : '—'} icon={Radio} tone="green" hint={`${formatNumber(s.connected)} connected`} />
        <KpiCard label="Qualified leads" value={formatNumber(s.qualified)} icon={Target} tone="pink" hint={s.connected ? `${formatPercent(s.qualified / s.connected, 0)} of connected` : undefined} />
        <KpiCard label="Appointments" value={formatNumber(s.appointments)} icon={CalendarCheck} tone="amber" hint={`${formatNumber(s.credits)} credits used`} />
      </div>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-ink-900">Campaign progress</div>
            <div className="text-xs text-ink-500">
              {formatNumber(s.completed)} completed · {formatNumber(s.failed)} unreachable · {formatNumber(s.skipped)} skipped · {formatNumber(s.pending)} waiting · {formatNumber(s.inProgress)} on a call
            </div>
          </div>
          <div className="font-display text-2xl font-bold text-ink-950">{Math.round(s.progress * 100)}%</div>
        </div>
        <Progress className="mt-3" value={s.progress} tone={c.status === 'paused' ? 'amber' : 'brand'} />
      </Card>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            icon={Activity}
            title="Live calls"
            description={running ? 'Refreshing every 3 seconds' : `Campaign is ${c.status}`}
            actions={running && <Badge tone="green" dot pulse>Live</Badge>}
          />
          {d.active.length === 0 ? (
            <EmptyState
              icon={running ? Hourglass : PhoneOff}
              title={running ? (s.pending > 0 ? 'Waiting for the next dial' : 'No calls in progress') : 'No active calls'}
              description={
                running
                  ? s.pending > 0
                    ? `Calls are placed only inside the calling window (${c.schedule.windowStart}–${c.schedule.windowEnd}, ${c.timezone}) and within each contact’s permitted local hours. Credits and concurrency limits also apply.`
                    : 'All recipients have been attempted. Retries run automatically when they become due.'
                  : 'Start or resume the campaign to place calls.'
              }
              className="py-8"
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {d.active.map((a) => {
                const since = a.answeredAt ?? a.startedAt;
                const secs = since ? Math.max(0, Math.round((now - new Date(since).getTime()) / 1000)) : 0;
                const talking = a.status === 'in_progress';
                return (
                  <Link key={a.id} to={`/app/calls/${a.id}`} className={cn('block rounded-2xl border p-4 transition animate-[var(--animate-fade-in)] hover:shadow-[var(--shadow-card)]', talking ? 'border-emerald-200 bg-gradient-to-br from-emerald-50/80 to-white' : 'border-sky-200 bg-sky-50/40')}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-ink-900">{fullName(a, a.toNumber)}</div>
                        <div className="font-mono text-xs text-ink-500">{a.toNumber}</div>
                      </div>
                      <div className="text-right">
                        <StatusBadge status={a.status} />
                        <div className="mt-1 font-mono text-xs text-ink-500">{formatDuration(secs)}</div>
                      </div>
                    </div>
                    {talking ? (
                      <div className="mt-3 space-y-1.5">
                        {a.conversation.length ? (
                          a.conversation.map((t, i) => (
                            <div key={i} className={cn('max-w-[92%] rounded-xl px-3 py-1.5 text-xs leading-relaxed', t.speaker === 'agent' ? 'bg-brand-600 text-white' : 'ml-auto bg-white text-ink-700 ring-1 ring-ink-200')}>
                              <span className="line-clamp-2">{t.text}</span>
                            </div>
                          ))
                        ) : (
                          <div className="flex items-center gap-2 text-xs text-emerald-700">
                            <Waveform bars={7} color="bg-emerald-500" /> Connected — conversation starting…
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mt-3 flex items-center gap-2 text-xs text-sky-700">
                        <Waveform bars={5} color="bg-sky-500" /> {a.status === 'ringing' ? 'Ringing…' : 'Dialing…'}
                      </div>
                    )}
                    {a.provider === 'simulator' && <div className="mt-2 text-[10px] font-medium uppercase tracking-wide text-ink-400">Simulated call</div>}
                  </Link>
                );
              })}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader icon={CheckCircle2} title="Recently finished" />
          {d.recent.length === 0 ? (
            <p className="text-sm text-ink-500">No finished calls yet.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {d.recent.map((r) => (
                <li key={r.id}>
                  <Link to={`/app/calls/${r.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:text-brand-700">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-ink-900">{fullName(r)}</div>
                      <div className="text-xs text-ink-500">
                        {dispLabel(r.disposition)} · {formatDuration(r.durationSec)}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {r.leadTemperature ? <StatusBadge status={r.leadTemperature} /> : <StatusBadge status={r.status} />}
                      <span className="text-[11px] text-ink-400">{fmtRelative(r.endedAt)}</span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function AnalyticsTab({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['campaign-analytics', id], queryFn: () => api.get<any>(`/campaigns/${id}/analytics`) });
  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const sentimentColors: Record<string, string> = { positive: CHART.green, neutral: CHART.muted, negative: CHART.red };
  const tempColors: Record<string, string> = { hot: CHART.red, warm: CHART.amber, cold: CHART.blue };
  const timeline = (d.timeline as { bucket: string; total: number; connected: number }[]).map((t) => ({ ...t, label: new Date(t.bucket + ':00Z').toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric' }) }));
  const disp = (d.dispositions as { key: string | null; n: number }[]).filter((x) => x.key).sort((a, b) => b.n - a.n);
  if (!d.stats.calls) return <Card><EmptyState icon={BarChart3} title="No calls yet" description="Analytics appear once the campaign places its first calls." /></Card>;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card className="lg:col-span-2">
        <CardHeader title="Calls over time" description="Hourly attempts vs. connected calls (UTC hours)" />
        <TrendChart data={timeline} xKey="label" series={[{ key: 'total', name: 'Attempted' }, { key: 'connected', name: 'Connected', color: CHART.green }]} />
      </Card>
      <Card>
        <CardHeader title="Outcomes" description="Final disposition of each call" />
        <BarList items={disp.map((x) => ({ label: dispLabel(x.key), value: x.n }))} />
      </Card>
      <Card>
        <CardHeader title="Sentiment" description="AI-generated, from connected calls" />
        <DonutChart data={(d.sentiment as { key: string | null; n: number }[]).filter((x) => x.key).map((x) => ({ name: titleCase(x.key), value: x.n, color: sentimentColors[x.key!] }))} centerLabel="analyzed" />
      </Card>
      <Card>
        <CardHeader title="Lead temperature" description="Based on the agent’s qualification thresholds" />
        <DonutChart data={(d.temperatures as { key: string | null; n: number }[]).filter((x) => x.key).map((x) => ({ name: titleCase(x.key), value: x.n, color: tempColors[x.key!] }))} centerLabel="scored leads" />
      </Card>
      <Card>
        <CardHeader title="Attempts per contact" description="How many dials it took to reach a final state" />
        <BarsChart data={(d.attempts as { attempts: number; n: number }[]).map((a) => ({ label: a.attempts === 0 ? 'Not yet' : `${a.attempts} attempt${a.attempts > 1 ? 's' : ''}`, n: a.n }))} xKey="label" series={[{ key: 'n', name: 'Contacts' }]} height={220} />
      </Card>
    </div>
  );
}

function RecipientsTab({ c }: { c: CampaignDetailData }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState('');
  const [stage, setStage] = useState('');
  const list = useQuery({ queryKey: ['campaign-recipients', c.id, status, page], queryFn: () => api.get<Paged<any>>(`/campaigns/${c.id}/contacts`, { status, page, pageSize: 25 }), placeholderData: keepPreviousData, refetchInterval: c.status === 'running' ? 10_000 : false });
  const tags = useQuery({ queryKey: ['contact-tags'], queryFn: () => api.get<{ items: { tag: string; n: number }[] }>('/contacts/tags'), enabled: adding });
  const add = useMutation({
    mutationFn: () => api.post<{ added: number }>(`/campaigns/${c.id}/contacts`, { contactFilter: { tags: tag ? [tag] : [], leadStages: stage ? [stage] : [], all: !tag && !stage } }),
    onSuccess: (r) => {
      toast.success(`${formatNumber(r.added)} recipients added (duplicates ignored)`);
      setAdding(false);
      qc.invalidateQueries({ queryKey: ['campaign-recipients', c.id] });
      qc.invalidateQueries({ queryKey: ['campaign', c.id] });
      qc.invalidateQueries({ queryKey: ['campaign-live', c.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const finished = ['completed', 'cancelled'].includes(c.status);
  return (
    <Card padded={false}>
      <div className="flex flex-col gap-3 border-b border-ink-100 p-4 sm:flex-row sm:items-center sm:justify-between">
        <Select aria-label="Recipient status" className="!h-9 sm:!w-56" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
          <option value="">All statuses</option>
          {CAMPAIGN_CONTACT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
        {can('campaigns.manage') && !finished && (
          <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
            Add recipients
          </Button>
        )}
      </div>
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : (
        <DataTable
          rows={list.data?.items}
          loading={list.isLoading}
          rowKey={(r) => r.id}
          empty={<EmptyState icon={Users} title="No recipients" description={status ? 'No recipients with this status.' : 'Add recipients to start calling.'} />}
          columns={[
            {
              key: 'n',
              header: 'Contact',
              cell: (r) => (
                <Link to={`/app/contacts/${r.contactId}`} className="block hover:text-brand-700">
                  <div className="font-medium text-ink-900">{fullName(r)}</div>
                  <div className="font-mono text-xs text-ink-500">{r.phone}</div>
                </Link>
              ),
            },
            { key: 's', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
            { key: 'a', header: 'Attempts', align: 'center', cell: (r) => <span className="font-semibold">{r.attempts}</span> },
            { key: 'o', header: 'Last outcome', cell: (r) => (r.skipReason ? <span className="text-xs text-amber-700">{r.skipReason}</span> : <span className="text-sm">{dispLabel(r.lastOutcome)}</span>) },
            { key: 'next', header: 'Next attempt', cell: (r) => <span className="text-xs text-ink-500">{r.nextAttemptAt ? fmtDateTime(r.nextAttemptAt) : '—'}</span> },
            { key: 'u', header: 'Updated', cell: (r) => <span className="text-xs text-ink-500">{fmtRelative(r.updatedAt)}</span> },
            {
              key: 'call',
              header: '',
              align: 'right',
              cell: (r) =>
                r.lastCallId ? (
                  <Link to={`/app/calls/${r.lastCallId}`} className="text-xs font-semibold text-brand-700 hover:underline">
                    View call
                  </Link>
                ) : null,
            },
          ]}
        />
      )}
      {list.data && <Pagination page={list.data.page} pageCount={list.data.pageCount} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        size="sm"
        icon={Users}
        title="Add recipients"
        description="Contacts already in this campaign are ignored. Eligibility is checked again before each dial."
        footer={
          <>
            <Button variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button loading={add.isPending} onClick={() => add.mutate()}>
              Add {tag || stage ? 'matching' : 'all'} contacts
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Select aria-label="Tag" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">Any tag</option>
            {tags.data?.items.map((t) => (
              <option key={t.tag} value={t.tag}>
                {t.tag} ({t.n})
              </option>
            ))}
          </Select>
          <Select aria-label="Lead stage" value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">Any lead stage</option>
            {LEAD_STAGES.map((s) => (
              <option key={s} value={s}>
                {LEAD_STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
          {!tag && !stage && <Callout tone="amber">With no filter, every active contact is added.</Callout>}
        </div>
      </Modal>
    </Card>
  );
}

const EVENT_ICON: Record<string, typeof Activity> = { created: Plus, started: Rocket, scheduled: Clock, paused: Pause, auto_paused: Pause, resumed: Play, cancelled: XCircle, completed: CheckCircle2, updated: Settings2, recipients_added: Users };

function ActivityTab({ c }: { c: CampaignDetailData }) {
  if (!c.events.length) return <Card><EmptyState icon={Activity} title="No activity yet" /></Card>;
  return (
    <Card>
      <CardHeader title="Campaign history" description="Immutable event log of lifecycle changes" />
      <ol className="relative space-y-5 border-l border-ink-200 pl-6">
        {c.events.map((e) => {
          const Icon = EVENT_ICON[e.type] ?? Activity;
          const tone = e.type.includes('pause') ? 'bg-amber-500' : e.type === 'cancelled' ? 'bg-red-500' : e.type === 'completed' ? 'bg-emerald-500' : 'bg-brand-600';
          return (
            <li key={e.id} className="relative">
              <span className={cn('absolute -left-[35px] inline-flex h-7 w-7 items-center justify-center rounded-full text-white ring-4 ring-white', tone)}>
                <Icon size={13} />
              </span>
              <div className="text-sm font-semibold text-ink-900">{titleCase(e.type)}</div>
              <div className="text-sm text-ink-600">{e.message}</div>
              <div className="text-xs text-ink-400">{fmtDateTime(e.createdAt)}</div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function SettingsTab({ c }: { c: CampaignDetailData }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data: tenant } = useTenant();
  const [v, setV] = useState<LimitsState>(() => limitsFromCampaign(c));
  useEffect(() => setV(limitsFromCampaign(c)), [c]);
  const numbers = useQuery({ queryKey: ['phone-numbers'], queryFn: () => api.get<{ items: { id: string; numberE164: string; friendlyName: string | null }[] }>('/phone-numbers') });
  const save = useMutation({
    mutationFn: () => api.patch(`/campaigns/${c.id}`, limitsToPayload(v)),
    onSuccess: () => {
      toast.success('Campaign settings saved');
      qc.invalidateQueries({ queryKey: ['campaign', c.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const locked = ['completed', 'cancelled'].includes(c.status) || !can('campaigns.manage');
  return (
    <Card>
      <CardHeader icon={Settings2} title="Schedule & limits" description={locked ? 'This campaign can no longer be edited.' : 'Changes apply to the next dials. Calls in progress are not affected.'} actions={!locked && <Button loading={save.isPending} onClick={() => save.mutate()}>Save changes</Button>} />
      <LimitsForm value={v} onChange={setV} numbers={numbers.data?.items ?? []} tenantTz={tenant?.timezone} disabled={locked} />
    </Card>
  );
}

export default function CampaignDetail() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const actions = useCampaignActions();
  const [validation, setValidation] = useState<any | null>(null);
  const q = useQuery({
    queryKey: ['campaign', id],
    queryFn: () => api.get<CampaignDetailData>(`/campaigns/${id}`),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 10_000 : false),
  });
  const validate = useMutation({ mutationFn: () => api.post(`/campaigns/${id}/validate`), onSuccess: setValidation, onError: (e) => toast.error(errorMessage(e)) });
  if (q.isLoading) return <Skeleton className="h-[480px]" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const c = q.data;
  const tab = sp.get('tab') ?? 'live';
  const manage = can('campaigns.manage');
  return (
    <div>
      <PageHeader
        breadcrumbs={[{ label: 'Campaigns', to: '/app/campaigns' }, { label: c.name }]}
        title={c.name}
        badge={<StatusBadge status={c.status} />}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{CAMPAIGN_GOAL_LABELS[c.goal as keyof typeof CAMPAIGN_GOAL_LABELS] ?? c.goal}</span>
            {c.agent && (
              <Link to={`/app/agents/${c.agent.id}`} className="inline-flex items-center gap-1 hover:text-brand-700">
                <Bot size={13} /> {c.agent.name} {c.agentVersion ? `v${c.agentVersion}` : ''}
              </Link>
            )}
            {c.phoneNumber && <span className="font-mono text-xs">{c.phoneNumber.numberE164}</span>}
            <span>
              {c.schedule.windowStart}–{c.schedule.windowEnd} · {c.timezone}
            </span>
          </span>
        }
        actions={
          manage && (
            <>
              {['draft', 'scheduled'].includes(c.status) && (
                <Button variant="outline" icon={ShieldCheck} loading={validate.isPending} onClick={() => validate.mutate()}>
                  Validate
                </Button>
              )}
              {c.status === 'draft' && (
                <Button icon={Rocket} loading={actions.startPending} onClick={() => actions.start(c.id, c.name)}>
                  Launch
                </Button>
              )}
              {['running', 'scheduled'].includes(c.status) && (
                <Button variant="outline" icon={Pause} loading={actions.pause.isPending} onClick={() => actions.pause.mutate(c.id)}>
                  Pause
                </Button>
              )}
              {c.status === 'paused' && (
                <Button icon={Play} loading={actions.resume.isPending} onClick={() => actions.resume.mutate(c.id)}>
                  Resume
                </Button>
              )}
              <Button variant="outline" icon={Copy} loading={actions.duplicate.isPending} onClick={() => actions.duplicate.mutate(c.id)}>
                Duplicate
              </Button>
              {!['completed', 'cancelled', 'draft'].includes(c.status) && (
                <Button variant="ghost" icon={XCircle} className="text-red-600 hover:bg-red-50" loading={actions.cancelPending} onClick={() => actions.cancel(c.id, c.name)}>
                  Cancel
                </Button>
              )}
              {c.status === 'draft' && <Button variant="ghost" icon={Trash2} className="text-red-600 hover:bg-red-50" onClick={() => actions.remove(c.id, c.name)} aria-label="Delete draft" />}
            </>
          )
        }
      />
      {c.status === 'paused' && c.pauseReason && (
        <div className="mb-5">
          <Callout tone="amber" icon={Pause} title="Campaign paused" action={c.pauseReason.toLowerCase().includes('credit') ? <Link to="/app/billing"><Button size="sm" variant="outline">Add credits</Button></Link> : undefined}>
            {c.pauseReason}
          </Callout>
        </div>
      )}
      {c.status === 'scheduled' && c.schedule.startAt && (
        <div className="mb-5">
          <Callout tone="blue" icon={Clock}>Scheduled to start {fmtDateTime(c.schedule.startAt)} ({fmtRelative(c.schedule.startAt)}).</Callout>
        </div>
      )}
      <Tabs
        className="mb-5"
        value={tab}
        onChange={(t) => setSp(t === 'live' ? {} : { tab: t }, { replace: true })}
        tabs={[
          { id: 'live', label: 'Live monitor', icon: Activity },
          { id: 'analytics', label: 'Analytics', icon: BarChart3 },
          { id: 'recipients', label: 'Recipients', icon: Users, count: c.stats.total },
          { id: 'activity', label: 'Activity', icon: Clock },
          { id: 'settings', label: 'Settings', icon: Settings2 },
        ]}
      />
      {tab === 'live' && <LiveTab c={c} />}
      {tab === 'analytics' && <AnalyticsTab id={c.id} />}
      {tab === 'recipients' && <RecipientsTab c={c} />}
      {tab === 'activity' && <ActivityTab c={c} />}
      {tab === 'settings' && <SettingsTab c={c} />}

      <Modal open={!!validation} onClose={() => setValidation(null)} title="Pre-launch validation" icon={ShieldCheck} size="lg" footer={<Button variant="outline" onClick={() => setValidation(null)}>Close</Button>}>
        {validation && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <StatBox label="Recipients" value={validation.recipients} />
              <StatBox label="Eligible" value={validation.eligible} />
              <StatBox label="Est. credits" value={validation.estimate.expectedCredits} hint={`${formatNumber(validation.estimate.available)} available`} />
            </div>
            {validation.ok && <Callout tone="green" icon={CheckCircle2} title="Ready to launch">All compliance gates passed.</Callout>}
            {validation.errors.map((e: string) => (
              <Callout key={e} tone="red" icon={XCircle}>{e}</Callout>
            ))}
            {validation.warnings.map((w: string) => (
              <Callout key={w} tone="amber">{w}</Callout>
            ))}
            {Object.entries(validation.ineligible as Record<string, number>).map(([r, n]) => (
              <StatRow key={r} label={r} value={formatNumber(n)} />
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

function StatBox({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-xl bg-ink-50 p-3">
      <div className="text-xs text-ink-500">{label}</div>
      <div className="font-display text-xl font-bold text-ink-950">{formatNumber(value)}</div>
      {hint && <div className="text-[11px] text-ink-400">{hint}</div>}
    </div>
  );
}
