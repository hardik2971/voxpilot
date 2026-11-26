import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, CircleAlert, ExternalLink, FlaskConical, PhoneCall, Route as RouteIcon } from 'lucide-react';
import type { FlowNodeType } from '@voxpilot/shared';
import { api, type Paged } from '../../../lib/api';
import { cn, fmtDateTime, fmtRelative, formatDuration } from '../../../lib/format';
import { Badge, Card, CardHeader, Drawer, EmptyState, ErrorState, Pagination, Segmented, Skeleton, Spinner, type Tone } from '../../../components/ui';
import { NODE_STYLE } from './flow/FlowNodes';

interface ExecutionRow {
  id: string;
  status: string;
  isTest: boolean;
  callId: string | null;
  agentVersion: number | null;
  currentNodeId: string | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  stepCount: number;
  variables: Record<string, string>;
}
interface Step {
  nodeId: string;
  type: string;
  label?: string;
  at: string;
  input?: unknown;
  output?: unknown;
  branch?: string | null;
  error?: string | null;
  durationMs?: number;
}
interface ExecutionDetail extends ExecutionRow {
  steps: Step[];
  agentName: string;
}

export const EXECUTION_STATUS: Record<string, { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'blue' },
  completed: { label: 'Completed', tone: 'green' },
  transferred: { label: 'Transferred', tone: 'amber' },
  failed: { label: 'Failed', tone: 'red' },
  abandoned: { label: 'Abandoned', tone: 'gray' },
};

const show = (v: unknown) => (v === undefined || v === null || v === '' ? null : typeof v === 'string' ? v : JSON.stringify(v));

export function ExecutionsTab({ agentId }: { agentId: string }) {
  const [page, setPage] = useState(1);
  const [source, setSource] = useState<'all' | 'live' | 'test'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['agent-executions', agentId, page, source],
    queryFn: () => api.get<Paged<ExecutionRow>>(`/agents/${agentId}/executions`, { page, pageSize: 15, source: source === 'all' ? undefined : source }),
  });
  return (
    <Card>
      <CardHeader
        icon={Activity}
        title="Execution log"
        description="Every conversation this agent ran, with the exact path taken, answers captured and errors."
        actions={
          <Segmented
            size="sm"
            value={source}
            onChange={(v) => {
              setSource(v);
              setPage(1);
            }}
            options={[
              { value: 'all', label: 'All' },
              { value: 'live', label: 'Calls' },
              { value: 'test', label: 'Tests' },
            ]}
          />
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 rounded-xl" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <EmptyState icon={Activity} title="No executions yet" description="Run the flow in the test console or place a test call — each conversation appears here with its step timeline." />
      ) : (
        <>
          <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
            {data.items.map((e) => {
              const st = EXECUTION_STATUS[e.status] ?? { label: e.status, tone: 'gray' as Tone };
              const dur = e.endedAt ? Math.max(0, Math.round((new Date(e.endedAt).getTime() - new Date(e.startedAt).getTime()) / 1000)) : null;
              return (
                <li key={e.id}>
                  <button type="button" onClick={() => setOpenId(e.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-ink-50">
                    <Badge tone={st.tone} dot>
                      {st.label}
                    </Badge>
                    <span className="inline-flex items-center gap-1 text-xs text-ink-500">{e.isTest ? <FlaskConical size={12} /> : <PhoneCall size={12} />} {e.isTest ? 'Test' : 'Call'}</span>
                    <span className="text-sm font-medium text-ink-900">{e.stepCount} steps</span>
                    {e.agentVersion && <span className="text-xs text-ink-500">v{e.agentVersion}</span>}
                    {e.error && (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1 truncate text-xs text-red-600">
                        <CircleAlert size={12} className="shrink-0" /> <span className="truncate">{e.error}</span>
                      </span>
                    )}
                    <span className="ml-auto text-xs text-ink-500" title={fmtDateTime(e.startedAt)}>
                      {fmtRelative(e.startedAt)}
                      {dur !== null && ` · ${formatDuration(dur)}`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-3">
            <Pagination page={data.page} pageCount={data.pageCount} total={data.total} onPage={setPage} pageSize={data.pageSize} />
          </div>
        </>
      )}
      <ExecutionDrawer id={openId} onClose={() => setOpenId(null)} />
    </Card>
  );
}

export function ExecutionDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['flow-execution', id], queryFn: () => api.get<ExecutionDetail>(`/flow-executions/${id}`), enabled: !!id });
  const st = data ? (EXECUTION_STATUS[data.status] ?? { label: data.status, tone: 'gray' as Tone }) : null;
  const start = data ? new Date(data.startedAt).getTime() : 0;
  const vars = Object.entries(data?.variables ?? {}).filter(([k]) => k !== 'last_utterance');
  return (
    <Drawer open={!!id} onClose={onClose} title="Execution timeline" description={data ? `${data.agentName} · started ${fmtDateTime(data.startedAt)}` : undefined}>
      {error ? (
        <ErrorState error={error} />
      ) : isLoading || !data ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {st && (
              <Badge tone={st.tone} dot>
                {st.label}
              </Badge>
            )}
            <Badge tone="gray">{data.isTest ? 'Test run' : 'Live call'}</Badge>
            {data.agentVersion && <Badge tone="gray">Version {data.agentVersion}</Badge>}
            {data.callId && (
              <Link to={`/app/calls/${data.callId}`} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline">
                Open call <ExternalLink size={13} />
              </Link>
            )}
          </div>
          {data.error && <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{data.error}</p>}
          <ol className="relative space-y-3 border-l-2 border-ink-100 pl-5">
            {data.steps.map((s, i) => {
              const style = NODE_STYLE[s.type as FlowNodeType];
              const Icon = style?.icon ?? RouteIcon;
              const input = show(s.input);
              const output = show(s.output);
              return (
                <li key={i} className="relative">
                  <span className={cn('absolute -left-[33px] top-0 inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-white', style?.chip ?? 'bg-ink-100 text-ink-600', s.error && 'bg-red-100 text-red-700')}>
                    <Icon size={12} />
                  </span>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="text-sm font-semibold text-ink-900">{s.label ?? s.nodeId}</span>
                    <span className="font-mono text-[11px] text-ink-400">+{Math.max(0, Math.round((new Date(s.at).getTime() - start) / 1000))}s</span>
                  </div>
                  {input && (
                    <p className="mt-1 break-words text-xs text-ink-600">
                      <span className="font-semibold text-ink-500">Caller: </span>
                      {input}
                    </p>
                  )}
                  {output && <p className="mt-1 break-words rounded-lg bg-ink-50 px-2 py-1 text-xs text-ink-700">{output}</p>}
                  {s.branch && <p className="mt-1 text-xs text-amber-700">→ took “{s.branch}”</p>}
                  {s.error && <p className="mt-1 break-words text-xs font-medium text-red-600">{s.error}</p>}
                </li>
              );
            })}
          </ol>
          {vars.length > 0 && (
            <div>
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">Variables</div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-xl border border-ink-200 p-3 text-sm">
                {vars.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="font-mono text-xs text-ink-500">{k}</dt>
                    <dd className="break-words text-ink-800">{v || '—'}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}
