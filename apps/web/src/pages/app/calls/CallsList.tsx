import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, FileText, FlaskConical, Globe, Mic, Network, PhoneCall, PhoneIncoming, PhoneOutgoing, Radio, X } from 'lucide-react';
import { DISPOSITION_LABELS, type CallDisposition } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtDateTime, formatDuration, fullName } from '../../../lib/format';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Input, Pagination, PageHeader, PermissionDenied, SearchInput, Select, StatusBadge, Tabs, type Column } from '../../../components/ui';
import { toast } from 'sonner';

export interface CallRow {
  id: string;
  direction: 'inbound' | 'outbound';
  status: string;
  disposition: string | null;
  provider: string;
  isTest: boolean;
  toNumber: string | null;
  fromNumber: string | null;
  durationSec: number;
  creditsCharged: number;
  createdAt: string;
  campaignId: string | null;
  campaignName: string | null;
  agentId: string | null;
  agentName: string | null;
  contactId: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  summary: string | null;
  sentiment: string | null;
  leadScore: number | null;
  leadTemperature: string | null;
  qualified: boolean | null;
  hasRecording: boolean;
  /** phone | widget | sip (older API responses omit it → phone). */
  channel?: 'phone' | 'widget' | 'sip' | string;
  engine?: string;
  widgetId?: string | null;
}

export const CHANNEL_LABELS: Record<string, string> = { phone: 'Phone', widget: 'Website widget', sip: 'SIP' };

/** Small badge for non-phone channels (phone is the default and stays unlabelled in dense lists). */
export function ChannelBadge({ channel, always }: { channel?: string | null; always?: boolean }) {
  const c = channel || 'phone';
  if (c === 'widget') return <Badge tone="brand" icon={Globe}>Widget</Badge>;
  if (c === 'sip') return <Badge tone="cyan" icon={Network}>SIP</Badge>;
  return always ? <Badge tone="gray" icon={PhoneCall}>Phone</Badge> : null;
}

/** Display name for the other party of a call. */
export function partyName(r: Pick<CallRow, 'firstName' | 'lastName' | 'direction' | 'fromNumber' | 'toNumber' | 'channel'>) {
  return fullName(r, r.channel === 'widget' ? 'Website visitor' : r.direction === 'inbound' ? (r.fromNumber ?? 'Unknown caller') : (r.toNumber ?? 'Unknown'));
}

export function dispositionLabel(d: string | null | undefined) {
  if (!d) return '—';
  return DISPOSITION_LABELS[d as CallDisposition] ?? d.replace(/_/g, ' ');
}

export function DirectionIcon({ direction, className, channel }: { direction: string; className?: string; channel?: string | null }) {
  const Icon = channel === 'widget' ? Globe : direction === 'inbound' ? PhoneIncoming : PhoneOutgoing;
  return (
    <span title={channel === 'widget' ? 'Website widget' : direction === 'inbound' ? 'Inbound' : 'Outbound'} className={cn('inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl', direction === 'inbound' ? 'bg-cyan-50 text-cyan-700' : 'bg-brand-50 text-brand-700', className)}>
      <Icon size={15} />
    </span>
  );
}

type Tab = 'all' | 'recordings' | 'transcribed' | 'live';
const EMPTY_FILTERS = { status: '', direction: '', channel: '', sentiment: '', temperature: '', campaignId: '', agentId: '', from: '', to: '' };

export default function CallsList() {
  const { can } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>('all');
  // Deep links such as /app/calls?q=financing (analytics keywords) or ?channel=widget.
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const [page, setPage] = useState(1);
  const [f, setF] = useState(() => ({ ...EMPTY_FILTERS, channel: ['phone', 'widget', 'sip'].includes(params.get('channel') ?? '') ? params.get('channel')! : '' }));
  const set = (k: keyof typeof EMPTY_FILTERS, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setPage(1);
  };
  const query = useMemo(
    () => ({
      q,
      page,
      pageSize: 25,
      ...Object.fromEntries(Object.entries(f).filter(([k, v]) => v && k !== 'from' && k !== 'to')),
      from: f.from ? new Date(f.from).toISOString() : undefined,
      to: f.to ? new Date(new Date(f.to).getTime() + 86_400_000).toISOString() : undefined,
      hasRecording: tab === 'recordings' ? 'true' : undefined,
      hasTranscript: tab === 'transcribed' ? 'true' : undefined,
    }),
    [q, page, f, tab],
  );
  const list = useQuery({ queryKey: ['calls', query], queryFn: () => api.get<Paged<CallRow>>('/calls', query), placeholderData: keepPreviousData, enabled: tab !== 'live' && can('calls.view') });
  const live = useQuery({ queryKey: ['calls-active'], queryFn: () => api.get<{ items: CallRow[] }>('/calls/active'), refetchInterval: 4000, enabled: can('calls.view') });
  const campaigns = useQuery({ queryKey: ['campaigns-options'], queryFn: () => api.get<Paged<{ id: string; name: string }>>('/campaigns', { pageSize: 200 }), enabled: can('campaigns.view') });
  const agents = useQuery({ queryKey: ['agents-options'], queryFn: () => api.get<{ items: { id: string; name: string }[] }>('/agents'), enabled: can('agents.view') });
  const [exporting, setExporting] = useState(false);

  if (!can('calls.view')) return <PermissionDenied what="call history" />;

  const activeFilters = Object.values(f).filter(Boolean).length;
  const columns: Column<CallRow>[] = [
    {
      key: 'contact',
      header: 'Contact',
      cell: (r) => (
        <div className="flex items-center gap-3">
          <DirectionIcon direction={r.direction} channel={r.channel} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-medium text-ink-900">
              <span className="truncate">{partyName(r)}</span>
              <ChannelBadge channel={r.channel} />
              {r.isTest && <Badge tone="blue" icon={FlaskConical}>Test</Badge>}
            </div>
            <div className="truncate text-xs text-ink-500">{[r.company, r.direction === 'inbound' ? r.fromNumber : r.toNumber].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'source',
      header: 'Campaign / Agent',
      cell: (r) => (
        <div className="min-w-0 max-w-[200px]">
          <div className="truncate text-ink-800">{r.campaignName ?? (r.channel === 'widget' ? 'Website widget' : r.direction === 'inbound' ? 'Inbound line' : r.isTest ? 'Agent test' : 'Direct call')}</div>
          <div className="truncate text-xs text-ink-500">{r.agentName ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (r) => (
        <div className="space-y-1">
          <StatusBadge status={r.status} />
          {r.disposition && r.disposition !== r.status && <div className="text-xs text-ink-500">{dispositionLabel(r.disposition)}</div>}
        </div>
      ),
    },
    { key: 'duration', header: 'Duration', align: 'right', cell: (r) => <span className="font-mono text-[13px] tabular-nums text-ink-700">{formatDuration(r.durationSec)}</span> },
    {
      key: 'insights',
      header: 'Insights',
      cell: (r) =>
        r.sentiment || r.leadTemperature ? (
          <div className="flex flex-wrap gap-1">
            {r.sentiment && <StatusBadge status={r.sentiment} />}
            {r.leadTemperature && <StatusBadge status={r.leadTemperature} label={`${r.leadTemperature[0]!.toUpperCase()}${r.leadTemperature.slice(1)}${r.leadScore != null ? ` · ${r.leadScore}` : ''}`} />}
          </div>
        ) : (
          <span className="text-ink-400">—</span>
        ),
    },
    {
      key: 'summary',
      header: 'Summary',
      cell: (r) => <p className="line-clamp-2 min-w-[200px] max-w-[300px] text-xs leading-relaxed text-ink-600">{r.summary ?? <span className="text-ink-400">No summary</span>}</p>,
    },
    {
      key: 'meta',
      header: 'When',
      align: 'right',
      cell: (r) => (
        <div className="flex flex-col items-end gap-1">
          <span className="whitespace-nowrap text-xs text-ink-600">{fmtDateTime(r.createdAt)}</span>
          <span className="flex items-center gap-1">
            {r.hasRecording && (
              <span title="Recording available" className="text-brand-600">
                <Mic size={14} />
              </span>
            )}
            {r.provider === 'simulator' && <Badge tone="gray">Simulated</Badge>}
          </span>
        </div>
      ),
    },
  ];

  const liveCount = live.data?.items.length ?? 0;
  const data = tab === 'live' ? live : list;
  const rows = tab === 'live' ? live.data?.items : list.data?.items;

  return (
    <div>
      <PageHeader
        title="Calls & Conversations"
        description="Every inbound and outbound call with transcripts, AI summaries, recordings and outcomes."
        actions={
          can('calls.export') && (
            <Button
              variant="outline"
              icon={Download}
              loading={exporting}
              onClick={async () => {
                setExporting(true);
                try {
                  const { page: _p, pageSize: _s, ...filters } = query;
                  await api.download('/calls/export/csv', filters, `calls-${new Date().toISOString().slice(0, 10)}.csv`);
                  toast.success('Export downloaded');
                } catch (e) {
                  toast.error(errorMessage(e));
                } finally {
                  setExporting(false);
                }
              }}
            >
              Export CSV
            </Button>
          )
        }
      />
      <Card padded={false}>
        <div className="px-4 pt-2">
          <Tabs
            value={tab}
            onChange={(t) => {
              setTab(t as Tab);
              setPage(1);
            }}
            tabs={[
              { id: 'all', label: 'All calls', icon: PhoneCall, count: tab === 'all' ? list.data?.total : undefined },
              { id: 'recordings', label: 'With recordings', icon: Mic, count: tab === 'recordings' ? list.data?.total : undefined },
              { id: 'transcribed', label: 'Transcribed', icon: FileText, count: tab === 'transcribed' ? list.data?.total : undefined },
              { id: 'live', label: 'Live now', icon: Radio, count: liveCount },
            ]}
          />
        </div>
        {tab !== 'live' && (
          <div className="space-y-3 border-b border-ink-100 p-4">
            <div className="flex flex-col gap-3 lg:flex-row">
              <SearchInput
                value={q}
                onChange={(v) => {
                  setQ(v);
                  setPage(1);
                }}
                placeholder="Search contact, number, transcript or summary…"
                className="lg:max-w-md lg:flex-1"
              />
              <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
                <Select aria-label="Status" value={f.status} onChange={(e) => set('status', e.target.value)}>
                  <option value="">All statuses</option>
                  {['completed', 'in_progress', 'ringing', 'no_answer', 'busy', 'failed', 'canceled'].map((s) => (
                    <option key={s} value={s}>
                      {s.replace('_', ' ').replace(/^\w/, (c) => c.toUpperCase())}
                    </option>
                  ))}
                </Select>
                <Select aria-label="Direction" value={f.direction} onChange={(e) => set('direction', e.target.value)}>
                  <option value="">All directions</option>
                  <option value="outbound">Outbound</option>
                  <option value="inbound">Inbound</option>
                </Select>
                <Select aria-label="Sentiment" value={f.sentiment} onChange={(e) => set('sentiment', e.target.value)}>
                  <option value="">Any sentiment</option>
                  <option value="positive">Positive</option>
                  <option value="neutral">Neutral</option>
                  <option value="negative">Negative</option>
                </Select>
                <Select aria-label="Lead temperature" value={f.temperature} onChange={(e) => set('temperature', e.target.value)}>
                  <option value="">Any temperature</option>
                  <option value="hot">Hot</option>
                  <option value="warm">Warm</option>
                  <option value="cold">Cold</option>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:flex lg:flex-wrap lg:items-center">
              <Select aria-label="Channel" className="lg:w-44" value={f.channel} onChange={(e) => set('channel', e.target.value)}>
                <option value="">All channels</option>
                <option value="phone">Phone</option>
                <option value="widget">Website widget</option>
                <option value="sip">SIP</option>
              </Select>
              <Select aria-label="Campaign" className="lg:w-56" value={f.campaignId} onChange={(e) => set('campaignId', e.target.value)}>
                <option value="">All campaigns</option>
                {campaigns.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select aria-label="Agent" className="lg:w-56" value={f.agentId} onChange={(e) => set('agentId', e.target.value)}>
                <option value="">All agents</option>
                {agents.data?.items.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
              <Input type="date" aria-label="From date" className="lg:w-40" value={f.from} onChange={(e) => set('from', e.target.value)} />
              <Input type="date" aria-label="To date" className="lg:w-40" value={f.to} onChange={(e) => set('to', e.target.value)} />
              {activeFilters > 0 && (
                <Button variant="ghost" size="sm" icon={X} onClick={() => setF(EMPTY_FILTERS)}>
                  Clear {activeFilters} filter{activeFilters > 1 ? 's' : ''}
                </Button>
              )}
            </div>
          </div>
        )}
        {tab === 'live' && (
          <div className="flex items-center gap-2 border-b border-ink-100 px-4 py-3 text-sm text-ink-500">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
            </span>
            Refreshing every 4 seconds · {liveCount} call{liveCount === 1 ? '' : 's'} in progress
          </div>
        )}
        {data.isError ? (
          <ErrorState error={data.error} onRetry={() => data.refetch()} />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            loading={data.isLoading}
            rowKey={(r) => r.id}
            onRowClick={(r) => nav(`/app/calls/${r.id}`)}
            empty={
              tab === 'live' ? (
                <EmptyState icon={Radio} title="No calls in progress" description="Live calls from running campaigns and inbound lines appear here in real time." />
              ) : (
                <EmptyState icon={PhoneCall} title={q || activeFilters ? 'No calls match your filters' : 'No calls yet'} description={q || activeFilters ? 'Try a different search or clear filters.' : 'Launch a campaign or place a test call from an agent to see conversations here.'} />
              )
            }
          />
        )}
        {tab !== 'live' && list.data && <Pagination page={list.data.page} pageCount={list.data.pageCount} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
      </Card>
    </div>
  );
}
