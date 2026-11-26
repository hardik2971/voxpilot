import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bot, CalendarCheck, Copy, Megaphone, MoreHorizontal, Pause, PhoneCall, Play, Plus, Radio, Target, Users } from 'lucide-react';
import { CAMPAIGN_GOAL_LABELS } from '@voxpilot/shared';
import { api, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtDate, formatNumber, formatPercent } from '../../../lib/format';
import { Button, Card, Dropdown, EmptyState, ErrorState, KpiCard, PageHeader, Pagination, Progress, SearchInput, Segmented, Skeleton, StatusBadge } from '../../../components/ui';
import { useCampaignActions, type Campaign } from './shared';

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'paused', label: 'Paused' },
  { value: 'draft', label: 'Drafts' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

function Metric({ label, value, icon: Icon }: { label: string; value: React.ReactNode; icon: typeof Users }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-ink-400">
        <Icon size={12} /> {label}
      </div>
      <div className="mt-0.5 truncate text-sm font-semibold text-ink-900">{value}</div>
    </div>
  );
}

function CampaignCard({ c }: { c: Campaign }) {
  const nav = useNavigate();
  const { can } = useAuth();
  const actions = useCampaignActions();
  const s = c.stats!;
  const running = c.status === 'running';
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={() => nav(`/app/campaigns/${c.id}`)}
      onKeyDown={(e) => e.key === 'Enter' && nav(`/app/campaigns/${c.id}`)}
      className={cn('vp-card group relative cursor-pointer overflow-hidden p-5 transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-pop)]', running && 'ring-1 ring-emerald-300/60')}
    >
      {running && <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-400 via-brand-500 to-accent-500" />}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StatusBadge status={c.status} />
            <span className="text-xs text-ink-400">{CAMPAIGN_GOAL_LABELS[c.goal as keyof typeof CAMPAIGN_GOAL_LABELS] ?? c.goal}</span>
          </div>
          <h3 className="mt-2 truncate text-base font-semibold text-ink-950 group-hover:text-brand-700">{c.name}</h3>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
            <Bot size={12} /> {c.agentName ?? 'No agent'}
            {c.agentVersion ? ` · v${c.agentVersion}` : ''}
            <span className="text-ink-300">·</span>
            {c.status === 'scheduled' && c.schedule?.startAt ? `Starts ${fmtDate(c.schedule.startAt)}` : `Created ${fmtDate(c.createdAt)}`}
          </div>
        </div>
        {can('campaigns.manage') && (
          <div onClick={(e) => e.stopPropagation()}>
            <Dropdown
              trigger={<button aria-label="Campaign actions" className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700"><MoreHorizontal size={18} /></button>}
              items={[
                ...(running ? [{ label: 'Pause', icon: Pause, onClick: () => actions.pause.mutate(c.id) }] : []),
                ...(c.status === 'paused' ? [{ label: 'Resume', icon: Play, onClick: () => actions.resume.mutate(c.id) }] : []),
                ...(c.status === 'draft' ? [{ label: 'Launch…', icon: Play, onClick: () => actions.start(c.id, c.name) }] : []),
                { label: 'Duplicate', icon: Copy, onClick: () => actions.duplicate.mutate(c.id) },
              ]}
            />
          </div>
        )}
      </div>
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="text-ink-500">
            {formatNumber(s.completed + s.failed + s.skipped)} / {formatNumber(s.total)} contacts processed
          </span>
          <span className="font-semibold text-ink-800">{Math.round(s.progress * 100)}%</span>
        </div>
        <Progress value={s.progress} tone={c.status === 'paused' ? 'amber' : 'brand'} />
      </div>
      <div className="mt-4 grid grid-cols-4 gap-3 border-t border-ink-100 pt-4">
        <Metric label="Calls" icon={PhoneCall} value={formatNumber(s.calls)} />
        <Metric label="Connect" icon={Radio} value={s.calls ? formatPercent(s.connectionRate, 0) : '—'} />
        <Metric label="Qualified" icon={Target} value={formatNumber(s.qualified)} />
        <Metric label="Booked" icon={CalendarCheck} value={formatNumber(s.appointments)} />
      </div>
    </div>
  );
}

export default function CampaignsList() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [status, setStatus] = useState<string>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ['campaigns', { status, q, page }],
    queryFn: () => api.get<Paged<Campaign>>('/campaigns', { status, q, page, pageSize: 12 }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (query.state.data?.items.some((c) => c.status === 'running') ? 8000 : false),
  });
  const all = useQuery({ queryKey: ['campaigns', 'kpis'], queryFn: () => api.get<Paged<Campaign>>('/campaigns', { pageSize: 200 }) });
  const kpi = useMemo(() => {
    const items = all.data?.items ?? [];
    const sum = (k: 'calls' | 'connected' | 'qualified' | 'appointments') => items.reduce((a, c) => a + (c.stats?.[k] ?? 0), 0);
    const calls = sum('calls');
    return { active: items.filter((c) => ['running', 'scheduled'].includes(c.status)).length, calls, connectionRate: calls ? sum('connected') / calls : 0, qualified: sum('qualified'), appointments: sum('appointments') };
  }, [all.data]);

  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Outbound calling campaigns with schedules, concurrency limits, retries and compliance gates."
        actions={
          can('campaigns.manage') && (
            <Button icon={Plus} onClick={() => nav('/app/campaigns/new')}>
              New campaign
            </Button>
          )
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Active campaigns" value={formatNumber(kpi.active)} icon={Megaphone} loading={all.isLoading} hint="Running or scheduled" />
        <KpiCard label="Calls placed" value={formatNumber(kpi.calls)} icon={PhoneCall} tone="cyan" loading={all.isLoading} />
        <KpiCard label="Connection rate" value={formatPercent(kpi.connectionRate)} icon={Radio} tone="green" loading={all.isLoading} hint="Answered ÷ attempted" />
        <KpiCard label="Appointments booked" value={formatNumber(kpi.appointments)} icon={CalendarCheck} tone="amber" loading={all.isLoading} hint={`${formatNumber(kpi.qualified)} qualified leads`} />
      </div>
      <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="vp-scroll overflow-x-auto">
          <Segmented
            size="sm"
            value={status}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            options={FILTERS.map((f) => ({ value: f.value, label: f.label }))}
          />
        </div>
        <SearchInput
          className="md:w-72"
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search campaigns"
        />
      </div>
      {list.isError ? (
        <Card>
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </Card>
      ) : list.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-60 rounded-2xl" />
          ))}
        </div>
      ) : list.data!.items.length === 0 ? (
        <Card>
          <EmptyState
            icon={Megaphone}
            title={status || q ? 'No campaigns match' : 'Launch your first campaign'}
            description={status || q ? 'Try a different filter.' : 'Pick an agent, choose your audience and set a calling window. Compliance checks run before anything is dialed.'}
            action={
              !status && !q && can('campaigns.manage') ? (
                <Button icon={Plus} onClick={() => nav('/app/campaigns/new')}>
                  Create campaign
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {list.data!.items.map((c) => (
              <CampaignCard key={c.id} c={c} />
            ))}
          </div>
          {list.data!.pageCount > 1 && (
            <Card padded={false} className="mt-4">
              <Pagination page={list.data!.page} pageCount={list.data!.pageCount} total={list.data!.total} pageSize={list.data!.pageSize} onPage={setPage} />
            </Card>
          )}
        </>
      )}
      <p className="mt-6 text-center text-xs text-ink-400">
        Campaigns only call contacts with valid consent who are not on your <Link to="/app/contacts?tab=dnc" className="text-brand-700 hover:underline">do-not-call list</Link>.
      </p>
    </div>
  );
}
