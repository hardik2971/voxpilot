import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  FlaskConical,
  GitBranch,
  LayoutTemplate,
  MessageSquare,
  PhoneCall,
  Play,
  Plus,
  SquarePen,
  Trash2,
  Workflow,
} from 'lucide-react';
import { FLOW_NODE_META, FLOW_TEMPLATES, type FlowNodeType, type FlowTemplate } from '@voxpilot/shared';
import { api, ApiError, errorMessage, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtDate, fmtDateTime, formatDuration } from '../../../lib/format';
import { Badge, Button, EmptyState, ErrorState, Field, Input, Modal, SearchInput, Select, Skeleton, Switch, Textarea, useConfirm, type Tone } from '../../../components/ui';
import { EXECUTION_STATUS, ExecutionDrawer } from '../agents/ExecutionsTab';
import { NODE_STYLE } from '../agents/flow/FlowNodes';
import { FLOW_COLORS } from '../agents/flow/flow-theme';

export interface FlowCard {
  id: string;
  name: string;
  description: string;
  status: string;
  active: boolean;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  nodeCount: number;
  connectionCount: number;
  errorCount: number;
  voiceAgent: { id: string; name: string | null } | null;
  updatedAt: string;
}
export interface VoiceAgentOption {
  id: string;
  name: string;
  agentType: string;
  language: string;
  status: string;
  voiceName: string;
  engine: string;
}

type TabId = 'flows' | 'templates' | 'executions';
const TABS: TabId[] = ['flows', 'templates', 'executions'];

/** Segmented tab control (My Flows / Templates / Execution Logs). */
function SegTabs({ value, onChange, flowsCount }: { value: TabId; onChange: (v: TabId) => void; flowsCount: number | undefined }) {
  const items: { id: TabId; label: string; icon: typeof GitBranch }[] = [
    { id: 'flows', label: `My Flows${flowsCount !== undefined ? ` (${flowsCount})` : ''}`, icon: GitBranch },
    { id: 'templates', label: 'Templates', icon: LayoutTemplate },
    { id: 'executions', label: 'Execution Logs', icon: Play },
  ];
  return (
    <div className="vp-scroll inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-ink-100 p-1" role="tablist" aria-label="Flow Builder sections">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn('inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition', value === t.id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600 hover:text-ink-900')}
        >
          <t.icon size={15} />
          {t.label}
        </button>
      ))}
    </div>
  );
}

export default function FlowsPage() {
  const [params, setParams] = useSearchParams();
  const tab: TabId = TABS.includes(params.get('tab') as TabId) ? (params.get('tab') as TabId) : 'flows';
  const { can } = useAuth();
  const manage = can('agents.manage');
  const [createOpen, setCreateOpen] = useState<{ templateId?: string } | null>(null);
  const count = useQuery({ queryKey: ['flows', 'count'], queryFn: () => api.get<Paged<FlowCard>>('/flows', { pageSize: 1 }) });
  const setTab = (v: TabId) => {
    const next = new URLSearchParams(params);
    if (v === 'flows') next.delete('tab');
    else next.set('tab', v);
    setParams(next, { replace: true });
  };
  return (
    <div className="mx-auto max-w-[1280px] pb-16">
      <div className="mb-6 sm:mt-4">
        <h1 className="font-display text-3xl font-bold tracking-tight text-ink-950">Flow Builder</h1>
        <p className="mt-1 text-[15px] text-ink-600">Create and manage conversation flows with drag-and-drop visual builder</p>
      </div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <SegTabs value={tab} onChange={setTab} flowsCount={count.data?.total} />
        {manage && (
          <Button icon={Plus} className="!border-ink-900 !bg-none !bg-ink-900 !shadow-sm hover:!bg-ink-800" onClick={() => setCreateOpen({})}>
            Create Flow
          </Button>
        )}
      </div>
      {tab === 'flows' && <MyFlows manage={manage} onCreate={() => setCreateOpen({})} />}
      {tab === 'templates' && <Templates manage={manage} onUse={(templateId) => setCreateOpen({ templateId })} />}
      {tab === 'executions' && <ExecutionLogs />}
      <CreateFlowModal open={!!createOpen} templateId={createOpen?.templateId} onClose={() => setCreateOpen(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- My Flows

const PER_PAGE = [9, 18, 36];

export function Pager({ page, pageCount, total, pageSize, onPage, onPageSize }: { page: number; pageCount: number; total: number; pageSize: number; onPage: (p: number) => void; onPageSize: (n: number) => void }) {
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const pages = useMemo(() => {
    const start = Math.max(1, Math.min(page - 2, pageCount - 4));
    return Array.from({ length: Math.min(5, pageCount) }, (_, i) => start + i);
  }, [page, pageCount]);
  const btn = 'inline-flex h-8 min-w-8 items-center justify-center rounded-lg border border-ink-200 bg-white px-2 text-sm text-ink-600 transition hover:bg-ink-50 disabled:opacity-40 disabled:pointer-events-none';
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-sm text-ink-600">
      <span>
        Showing {from} to {to} of {total} items
      </span>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 whitespace-nowrap">
          Per page:
          <Select className="!h-8 w-20" value={String(pageSize)} onChange={(e) => onPageSize(Number(e.target.value))} options={PER_PAGE.map((n) => ({ value: String(n), label: String(n) }))} aria-label="Items per page" />
        </label>
        <div className="flex items-center gap-1">
          <button className={btn} disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page">
            <ChevronsLeft size={15} />
          </button>
          <button className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <ChevronLeft size={15} />
          </button>
          {pages.map((p) => (
            <button key={p} className={cn(btn, p === page && '!border-ink-900 !bg-ink-900 font-semibold !text-white')} onClick={() => onPage(p)} aria-current={p === page ? 'page' : undefined}>
              {p}
            </button>
          ))}
          <button className={btn} disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Next page">
            <ChevronRight size={15} />
          </button>
          <button className={btn} disabled={page >= pageCount} onClick={() => onPage(pageCount)} aria-label="Last page">
            <ChevronsRight size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Active toggle (publishes on activation; shows validation problems when it cannot). */
export function useFlowActive() {
  const qc = useQueryClient();
  const [problems, setProblems] = useState<{ name: string; items: string[] } | null>(null);
  const m = useMutation({
    mutationFn: (v: { id: string; name: string; active: boolean }) => api.post<FlowCard>(`/flows/${v.id}/active`, { active: v.active }),
    onSuccess: (r) => {
      toast.success(r.active ? `“${r.name}” is live (v${r.publishedVersion})` : `“${r.name}” is now inactive`);
      qc.invalidateQueries({ queryKey: ['flows'] });
      qc.invalidateQueries({ queryKey: ['agent', r.id] });
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (e, v) => {
      if (e instanceof ApiError && Array.isArray(e.details)) setProblems({ name: v.name, items: e.details as string[] });
      else toast.error(errorMessage(e));
    },
  });
  const modal = (
    <Modal open={!!problems} onClose={() => setProblems(null)} icon={AlertTriangle} title={`“${problems?.name}” can’t go live yet`} description="Activating publishes the flow. Fix these first:" footer={<Button onClick={() => setProblems(null)}>OK</Button>}>
      <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
        {problems?.items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </Modal>
  );
  return { toggle: m.mutate, pendingId: m.isPending ? m.variables?.id : null, modal };
}

function MyFlows({ manage, onCreate }: { manage: boolean; onCreate: () => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(9);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['flows', 'list', q, page, pageSize], queryFn: () => api.get<Paged<FlowCard>>('/flows', { q: q || undefined, page, pageSize }) });
  useEffect(() => setPage(1), [q, pageSize]);
  const active = useFlowActive();
  const remove = async (f: FlowCard) => {
    const usage = await api.get<{ campaigns: { name: string }[]; phoneNumbers: { number: string }[]; widgets: { name: string }[] }>(`/flows/${f.id}/usage`).catch(() => null);
    const blockers = [...(usage?.campaigns.map((c) => `campaign “${c.name}”`) ?? []), ...(usage?.phoneNumbers.map((n) => `phone number ${n.number}`) ?? [])];
    if (blockers.length) return toast.error(`“${f.name}” is still used by ${blockers.join(', ')}. Reassign or stop them first.`);
    const ok = await confirm({
      title: `Delete “${f.name}”?`,
      message: usage?.widgets.length ? `It is attached to ${usage.widgets.length} website widget(s), which will stop answering. Executions and versions are kept for your records.` : 'The flow is archived; its executions and versions are kept for your records.',
      confirmLabel: 'Delete flow',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.delete(`/flows/${f.id}`);
      toast.success('Flow deleted');
      qc.invalidateQueries({ queryKey: ['flows'] });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <div>
      <div className="mb-4 max-w-sm">
        <SearchInput value={q} onChange={setQ} placeholder="Search flows…" />
      </div>
      {error ? (
        <div className="vp-card">
          <ErrorState error={error} onRetry={refetch} />
        </div>
      ) : isLoading ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-[300px] rounded-2xl" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <div className="vp-card">
          <EmptyState
            icon={Workflow}
            title={q ? 'No flows match your search' : 'No flows yet'}
            description="Design a call script node by node — questions, conditions, bookings, webhooks — or start from a template."
            action={manage && !q ? <Button icon={Plus} onClick={onCreate}>Create Flow</Button> : undefined}
          />
        </div>
      ) : (
        <>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {data.items.map((f) => (
              <article key={f.id} className="flex flex-col rounded-2xl border border-ink-200 bg-white p-6 shadow-xs transition hover:shadow-[var(--shadow-card)]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <GitBranch size={18} className="text-ink-700" />
                    <Badge tone={f.active ? 'green' : 'gray'}>{f.active ? 'Active' : 'Inactive'}</Badge>
                    {f.active && f.hasUnpublishedChanges && <Badge tone="amber">Unpublished edits</Badge>}
                  </div>
                  <Switch checked={f.active} disabled={!manage || active.pendingId === f.id} onChange={(v) => active.toggle({ id: f.id, name: f.name, active: v })} label={<span className="sr-only">{f.active ? 'Deactivate' : 'Activate'} {f.name}</span>} />
                </div>
                <h3 className="mt-4 text-xl font-bold leading-snug text-ink-950">{f.name}</h3>
                <p className="mt-1.5 line-clamp-3 min-h-[2.75rem] text-sm text-ink-600">{f.description || 'No description'}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <span className="rounded-md border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-800">{f.nodeCount} nodes</span>
                  <span className="rounded-md border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-800">{f.connectionCount} connections</span>
                  {f.errorCount > 0 && <span className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">{f.errorCount} issue{f.errorCount === 1 ? '' : 's'}</span>}
                </div>
                <p className="mt-4 text-xs text-ink-600">Last updated: {fmtDate(f.updatedAt)}</p>
                <div className="mt-auto flex items-center gap-2 pt-5">
                  <Button variant="outline" size="sm" icon={SquarePen} className="flex-1" onClick={() => nav(`/app/flows/${f.id}`)}>
                    Edit
                  </Button>
                  <Button variant="outline" size="sm" icon={Play} className="flex-1" onClick={() => nav(`/app/flows/${f.id}?test=1`)}>
                    Test
                  </Button>
                  {manage && (
                    <button type="button" onClick={() => void remove(f)} className="inline-flex h-8 w-9 shrink-0 items-center justify-center rounded-lg text-red-600 hover:bg-red-50" aria-label={`Delete ${f.name}`}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          <Pager page={data.page} pageCount={data.pageCount} total={data.total} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />
        </>
      )}
      {active.modal}
    </div>
  );
}

// ---------------------------------------------------------------- Templates

function TemplatePreview({ t }: { t: FlowTemplate }) {
  const order = [...t.flow.nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  return (
    <ol className="space-y-2">
      {order.map((n) => {
        const S = NODE_STYLE[n.type as FlowNodeType];
        const C = FLOW_COLORS[n.type as FlowNodeType];
        return (
          <li key={n.id} className={cn('flex items-start gap-2.5 rounded-xl px-3 py-2 text-white', C.solid)}>
            <S.icon size={15} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold">{n.data.label || FLOW_NODE_META[n.type].label}</div>
              {(n.data.text || n.data.subject) && <div className="truncate text-xs text-white/85">{n.data.text || n.data.subject}</div>}
            </div>
            <span className="ml-auto shrink-0 rounded bg-white/20 px-1.5 text-[10px] font-semibold uppercase tracking-wide">{FLOW_NODE_META[n.type].label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Templates({ manage, onUse }: { manage: boolean; onUse: (id: string) => void }) {
  const [preview, setPreview] = useState<FlowTemplate | null>(null);
  return (
    <>
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {FLOW_TEMPLATES.map((t) => {
          const types = [...new Set(t.flow.nodes.map((n) => n.type))].filter((x) => x !== 'start').slice(0, 6) as FlowNodeType[];
          return (
            <article key={t.id} className="flex flex-col rounded-2xl border border-ink-200 bg-white p-6 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <LayoutTemplate size={18} className="text-ink-700" />
                <Badge tone="brand">{t.category}</Badge>
              </div>
              <h3 className="mt-4 text-lg font-bold text-ink-950">{t.name}</h3>
              <p className="mt-1.5 line-clamp-3 text-sm text-ink-600">{t.description}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <span className="rounded-md border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-800">{t.flow.nodes.length} nodes</span>
                <span className="rounded-md border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-800">{t.flow.edges.length} connections</span>
              </div>
              <div className="mt-3 flex gap-1" aria-hidden="true">
                {types.map((x) => {
                  const S = NODE_STYLE[x];
                  return (
                    <span key={x} title={FLOW_NODE_META[x].label} className={cn('inline-flex h-7 w-7 items-center justify-center rounded-lg text-white', FLOW_COLORS[x].tile)}>
                      <S.icon size={14} />
                    </span>
                  );
                })}
              </div>
              <div className="mt-auto flex gap-2 pt-5">
                <Button variant="outline" size="sm" icon={Eye} className="flex-1" onClick={() => setPreview(t)}>
                  Preview
                </Button>
                {manage && (
                  <Button size="sm" icon={Plus} className="flex-1" onClick={() => onUse(t.id)}>
                    Use template
                  </Button>
                )}
              </div>
            </article>
          );
        })}
      </div>
      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        icon={LayoutTemplate}
        title={preview?.name}
        description={preview?.description}
        footer={
          <>
            <Button variant="outline" onClick={() => setPreview(null)}>
              Close
            </Button>
            {manage && preview && (
              <Button
                icon={Plus}
                onClick={() => {
                  onUse(preview.id);
                  setPreview(null);
                }}
              >
                Use template
              </Button>
            )}
          </>
        }
      >
        {preview && <TemplatePreview t={preview} />}
      </Modal>
    </>
  );
}

// ---------------------------------------------------------------- Create Flow

function CreateFlowModal({ open, templateId, onClose }: { open: boolean; templateId?: string; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', description: '', templateId: '', voiceAgentId: '' });
  useEffect(() => {
    if (!open) return;
    const t = FLOW_TEMPLATES.find((x) => x.id === templateId);
    setForm({ name: t?.name ?? '', description: t?.description ?? '', templateId: t?.id ?? '', voiceAgentId: '' });
  }, [open, templateId]);
  const voices = useQuery({ queryKey: ['flow-voice-agents'], queryFn: () => api.get<{ items: VoiceAgentOption[] }>('/flows/voice-agents'), enabled: open });
  const create = useMutation({
    mutationFn: () => api.post<FlowCard>('/flows', { name: form.name, description: form.description, templateId: form.templateId || undefined, voiceAgentId: form.voiceAgentId || null }),
    onSuccess: (f) => {
      toast.success('Flow created');
      qc.invalidateQueries({ queryKey: ['flows'] });
      qc.invalidateQueries({ queryKey: ['agents'] });
      onClose();
      nav(`/app/flows/${f.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={Workflow}
      title="Create Flow"
      description="Flows are drafts until you switch them on. You can change everything later."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Plus} loading={create.isPending} disabled={form.name.trim().length < 2} onClick={() => create.mutate()}>
            Create Flow
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (form.name.trim().length >= 2) create.mutate();
        }}
      >
        <Field label="Name" required>
          <Input autoFocus value={form.name} maxLength={80} placeholder="Site visit booking" onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={form.description} maxLength={500} placeholder="What does this flow do?" onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <Field label="Start from">
          <Select value={form.templateId} onChange={(e) => setForm({ ...form, templateId: e.target.value })} options={[{ value: '', label: 'Blank flow (greeting → question → end)' }, ...FLOW_TEMPLATES.map((t) => ({ value: t.id, label: `Template: ${t.name}` }))]} />
        </Field>
        <Field label="Voice Agent (Optional)" hint="Speak with another agent’s voice, languages, knowledge and booking rules.">
          <Select value={form.voiceAgentId} onChange={(e) => setForm({ ...form, voiceAgentId: e.target.value })} options={[{ value: '', label: 'No agent' }, ...(voices.data?.items ?? []).map((v) => ({ value: v.id, label: `${v.name} · ${v.voiceName || 'no voice'}` }))]} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Execution Logs

interface ExecRow {
  id: string;
  agentId: string;
  flowName: string;
  status: string;
  channel: 'call' | 'test' | 'widget';
  isTest: boolean;
  callId: string | null;
  agentVersion: number | null;
  lastNodeLabel: string | null;
  currentNodeId: string | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  stepCount: number;
}
const CHANNEL: Record<string, { label: string; icon: typeof PhoneCall }> = {
  call: { label: 'Call', icon: PhoneCall },
  test: { label: 'Test', icon: FlaskConical },
  widget: { label: 'Widget', icon: MessageSquare },
};

function ExecutionLogs() {
  const [filters, setFilters] = useState({ agentId: '', status: '', channel: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(18);
  const [openId, setOpenId] = useState<string | null>(null);
  const flows = useQuery({ queryKey: ['flows', 'all-names'], queryFn: () => api.get<Paged<FlowCard>>('/flows', { pageSize: 200 }) });
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['flow-executions', filters, page, pageSize],
    queryFn: () => api.get<Paged<ExecRow>>('/flow-executions', { ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), page, pageSize }),
  });
  const set = (patch: Partial<typeof filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-2xl border border-ink-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-5">
        <Field label="Flow">
          <Select value={filters.agentId} onChange={(e) => set({ agentId: e.target.value })} options={[{ value: '', label: 'All flows' }, ...(flows.data?.items ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
        </Field>
        <Field label="Status">
          <Select value={filters.status} onChange={(e) => set({ status: e.target.value })} options={[{ value: '', label: 'Any status' }, ...Object.entries(EXECUTION_STATUS).map(([k, v]) => ({ value: k, label: v.label }))]} />
        </Field>
        <Field label="Channel">
          <Select value={filters.channel} onChange={(e) => set({ channel: e.target.value })} options={[{ value: '', label: 'All channels' }, { value: 'call', label: 'Calls' }, { value: 'test', label: 'Test console' }, { value: 'widget', label: 'Website widget' }]} />
        </Field>
        <Field label="From">
          <Input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
        </Field>
        <Field label="To">
          <Input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </Field>
      </div>
      <div className="overflow-hidden rounded-2xl border border-ink-200 bg-white">
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-10 rounded-lg" />
            ))}
          </div>
        ) : !data?.items.length ? (
          <EmptyState icon={Activity} title="No executions yet" description="Every flow conversation — calls, website chats and test-console runs — appears here with its step timeline." />
        ) : (
          <div className="vp-scroll overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-ink-100 bg-ink-50/70 text-xs font-semibold uppercase tracking-wide text-ink-500">
                <tr>
                  <th className="px-4 py-3">Flow</th>
                  <th className="px-4 py-3">Started</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Channel</th>
                  <th className="px-4 py-3">Last node</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {data.items.map((e) => {
                  const st = EXECUTION_STATUS[e.status] ?? { label: e.status, tone: 'gray' as Tone };
                  const ch = CHANNEL[e.channel] ?? CHANNEL.call!;
                  return (
                    <tr key={e.id} className="cursor-pointer hover:bg-ink-50" onClick={() => setOpenId(e.id)} tabIndex={0} onKeyDown={(k) => k.key === 'Enter' && setOpenId(e.id)}>
                      <td className="px-4 py-3 font-medium text-ink-900">
                        <Link to={`/app/flows/${e.agentId}`} onClick={(x) => x.stopPropagation()} className="hover:text-brand-700 hover:underline">
                          {e.flowName}
                        </Link>
                        {e.agentVersion && <span className="ml-1.5 text-xs text-ink-400">v{e.agentVersion}</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-ink-600">{fmtDateTime(e.startedAt)}</td>
                      <td className="px-4 py-3 text-ink-600">{e.durationSec !== null ? formatDuration(e.durationSec) : '—'}</td>
                      <td className="px-4 py-3">
                        <Badge tone={st.tone} dot>
                          {st.label}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5 text-ink-600">
                          <ch.icon size={13} /> {ch.label}
                          {e.isTest && e.channel === 'call' && <Badge tone="gray">test call</Badge>}
                        </span>
                      </td>
                      <td className="max-w-[220px] truncate px-4 py-3 text-ink-600" title={e.error ?? undefined}>
                        {e.lastNodeLabel ?? e.currentNodeId ?? '—'}
                        {e.error && <span className="ml-1 text-red-600">· {e.error}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && data.total > 0 && <Pager page={data.page} pageCount={data.pageCount} total={data.total} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} />}
      <ExecutionDrawer id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
