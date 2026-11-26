import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { Archive, ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Bot, Copy, MoreHorizontal, Pencil, Plus, Sparkles, Mic, PhoneCall, Clock, CheckCircle2, FileText, Workflow, PhoneIncoming, Upload, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { AGENT_TYPES, AGENT_TYPE_LABELS, LANGUAGES, type AgentType } from '@voxpilot/shared';
import { api, errorMessage } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtRelative, formatDuration, formatNumber } from '../../../lib/format';
import { Badge, Button, Dropdown, EmptyState, ErrorState, Field, Input, Modal, PageHeader, SearchInput, Segmented, Select, Skeleton, StatusBadge, useConfirm } from '../../../components/ui';

export interface AgentRow {
  id: string;
  name: string;
  description: string;
  language: string;
  direction: 'inbound' | 'outbound' | 'both';
  agentType: AgentType;
  status: string;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  updatedAt: string;
  config: any;
  stats: { total: number; completed: number; avgDuration: number };
}

interface Template {
  id: string;
  name: string;
  category: string;
  description: string;
  direction: 'inbound' | 'outbound' | 'both';
  agentType?: AgentType;
  config: any;
}

export const TYPE_META: Record<AgentType, { icon: LucideIcon; tone: 'brand' | 'blue' | 'cyan' }> = {
  prompt: { icon: Bot, tone: 'brand' },
  flow: { icon: Workflow, tone: 'blue' },
  incoming: { icon: PhoneIncoming, tone: 'cyan' },
};

export const DIRECTION_META = {
  outbound: { label: 'Outbound', icon: ArrowUpRight },
  inbound: { label: 'Inbound', icon: ArrowDownLeft },
  both: { label: 'Inbound & outbound', icon: ArrowLeftRight },
} as const;

function NewAgentModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['agent-templates'], queryFn: () => api.get<{ items: Template[] }>('/agents/templates'), enabled: open });
  const [selected, setSelected] = useState<string>('blank');
  const [name, setName] = useState('');
  const [agentType, setAgentType] = useState<AgentType>('prompt');
  const templates = (data?.items ?? []).filter((t) => (t.agentType ?? 'prompt') === agentType);
  const tpl = templates.find((t) => t.id === selected);
  const create = useMutation({
    mutationFn: () =>
      api.post('/agents', {
        name: name.trim() || (tpl ? `${tpl.name} Agent` : 'New Agent'),
        description: tpl?.description ?? '',
        direction: tpl?.direction ?? (agentType === 'incoming' ? 'inbound' : 'outbound'),
        agentType,
        config: tpl?.config ?? {},
      }),
    onSuccess: (a: any) => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      toast.success('Agent created');
      onClose();
      nav(`/app/agents/${a.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      icon={Sparkles}
      title="Create an AI agent"
      description="Start from a proven template or a blank canvas. You can change everything later."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} onClick={() => create.mutate()} icon={Plus}>
            Create agent
          </Button>
        </>
      }
    >
      <div className="mb-5 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Agent type">
        {AGENT_TYPES.map((t) => {
          const M = TYPE_META[t];
          const on = agentType === t;
          return (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                setAgentType(t);
                setSelected('blank');
              }}
              className={cn('rounded-xl border p-3 text-left transition', on ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                <M.icon size={15} className="text-brand-600" /> {AGENT_TYPE_LABELS[t].label}
              </span>
              <span className="mt-1 block text-xs text-ink-500">{AGENT_TYPE_LABELS[t].description}</span>
            </button>
          );
        })}
      </div>
      <Field label="Agent name" hint="Callers won't hear this — it's how your team identifies the agent." className="mb-5">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tpl ? `e.g. ${tpl.name} — Ava` : 'e.g. Ava — Lead Qualifier'} autoFocus />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <button
          onClick={() => setSelected('blank')}
          className={cn('rounded-2xl border p-4 text-left transition', selected === 'blank' ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}
        >
          <span className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-ink-100 text-ink-600">
            <FileText size={18} />
          </span>
          <div className="font-semibold text-ink-900">{agentType === 'flow' ? 'Blank flow' : agentType === 'incoming' ? 'Blank front desk' : 'Blank agent'}</div>
          <p className="mt-1 text-sm text-ink-500">{agentType === 'flow' ? 'Start with a greeting, one question and a goodbye, then build visually.' : agentType === 'incoming' ? 'Add your own departments, keywords and transfer numbers.' : 'Write your own prompt, greeting and behavior from scratch.'}</p>
        </button>
        {isLoading &&
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-36 rounded-2xl" />)}
        {templates.map((t) => {
          const D = DIRECTION_META[t.direction].icon;
          const TI = TYPE_META[t.agentType ?? 'prompt'].icon;
          return (
            <button
              key={t.id}
              onClick={() => setSelected(t.id)}
              className={cn('rounded-2xl border p-4 text-left transition', selected === t.id ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white">
                  <TI size={18} />
                </span>
                <Badge tone="brand">{t.category}</Badge>
              </div>
              <div className="font-semibold text-ink-900">{t.name}</div>
              <p className="mt-1 line-clamp-2 text-sm text-ink-500">{t.description}</p>
              <div className="mt-3 flex items-center gap-1.5 text-xs text-ink-500">
                <D size={13} /> {DIRECTION_META[t.direction].label}
              </div>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

export default function AgentsList() {
  const { can } = useAuth();
  const manage = can('agents.manage');
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'published' | 'draft' | 'archived'>('all');
  const [type, setType] = useState<'all' | AgentType>('all');
  const [openNew, setOpenNew] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['agents', q, status, type],
    queryFn: () => api.get<{ items: AgentRow[] }>('/agents', { q, status: status === 'all' ? undefined : status, type: type === 'all' ? undefined : type }),
  });
  const importAgent = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 2_000_000) throw new Error('File is larger than 2 MB');
      let doc: unknown;
      try {
        doc = JSON.parse(await file.text());
      } catch {
        throw new Error('This is not a valid JSON file');
      }
      return api.post<{ id: string; name: string }>('/agents/import', doc);
    },
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      toast.success(`Imported "${a.name}" as a draft`);
      nav(`/app/agents/${a.id}`);
    },
    onError: (e) => toast.error(`Import failed: ${errorMessage(e)}`),
  });

  const duplicate = useMutation({
    mutationFn: (id: string) => api.post(`/agents/${id}/duplicate`),
    onSuccess: () => {
      toast.success('Agent duplicated');
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const archive = useMutation({
    mutationFn: (id: string) => api.delete(`/agents/${id}`),
    onSuccess: () => {
      toast.success('Agent archived');
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const totals = useMemo(() => {
    const items = data?.items ?? [];
    return { total: items.length, published: items.filter((a) => a.status === 'published').length, calls: items.reduce((s, a) => s + a.stats.total, 0) };
  }, [data]);

  const lang = (code: string) => LANGUAGES.find((l) => l.code === code)?.label ?? code;

  return (
    <div>
      <PageHeader
        title="AI Agents"
        description="Design voice agents that call, qualify and book — grounded in your knowledge base and governed by platform safety rules."
        actions={
          manage && (
            <>
              <Button variant="outline" icon={Upload} loading={importAgent.isPending} onClick={() => importInput.current?.click()}>
                Import
              </Button>
              <input
                ref={importInput}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) importAgent.mutate(f);
                  e.target.value = '';
                }}
              />
              <Button icon={Plus} onClick={() => setOpenNew(true)}>
                New agent
              </Button>
            </>
          )
        }
      />
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchInput value={q} onChange={setQ} placeholder="Search agents…" className="sm:w-72" />
        <div className="flex flex-wrap items-center gap-3">
          <Select
            aria-label="Agent type"
            className="h-9 w-auto min-w-[150px] text-sm"
            value={type}
            onChange={(e) => setType(e.target.value as typeof type)}
            options={[{ value: 'all', label: 'All types' }, ...AGENT_TYPES.map((t) => ({ value: t, label: AGENT_TYPE_LABELS[t].label }))]}
          />
          <span className="hidden text-sm text-ink-500 md:block">
            {totals.published} published · {formatNumber(totals.calls)} calls handled
          </span>
          <Segmented
            size="sm"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Active' },
              { value: 'published', label: 'Published' },
              { value: 'draft', label: 'Drafts' },
              { value: 'archived', label: 'Archived' },
            ]}
          />
        </div>
      </div>

      {error ? (
        <div className="vp-card">
          <ErrorState error={error} onRetry={refetch} />
        </div>
      ) : isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-64 rounded-2xl" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <div className="vp-card">
          <EmptyState
            icon={Bot}
            title={q || status !== 'all' || type !== 'all' ? 'No agents match your filters' : 'Create your first AI agent'}
            description="Agents combine a prompt, a voice and your knowledge base. Start from a template to go live in minutes."
            action={manage && !q && <Button icon={Plus} onClick={() => setOpenNew(true)}>New agent</Button>}
          />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.items.map((a) => {
            const D = DIRECTION_META[a.direction]?.icon ?? ArrowUpRight;
            const TM = TYPE_META[a.agentType ?? 'prompt'] ?? TYPE_META.prompt;
            const rate = a.stats.total ? a.stats.completed / a.stats.total : 0;
            return (
              <div key={a.id} className="vp-card group flex flex-col p-5 transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-pop)]">
                <div className="flex items-start gap-3">
                  <span className="relative inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)]">
                    <TM.icon size={22} />
                    {a.status === 'published' && <span className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-500" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Link to={`/app/agents/${a.id}`} className="block truncate font-semibold text-ink-950 hover:text-brand-700">
                      {a.name}
                    </Link>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={TM.tone} icon={TM.icon}>
                        {AGENT_TYPE_LABELS[a.agentType ?? 'prompt'].label}
                      </Badge>
                      <StatusBadge status={a.status} />
                      {a.publishedVersion && <Badge tone="gray">v{a.publishedVersion}</Badge>}
                      {a.hasUnpublishedChanges && a.status !== 'draft' && <Badge tone="amber">Unpublished changes</Badge>}
                    </div>
                  </div>
                  <Dropdown
                    trigger={
                      <button aria-label="Agent actions" className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
                        <MoreHorizontal size={18} />
                      </button>
                    }
                    items={[
                      { label: manage ? 'Edit agent' : 'View agent', icon: Pencil, onClick: () => nav(`/app/agents/${a.id}`) },
                      ...(manage
                        ? [
                            { label: 'Duplicate', icon: Copy, onClick: () => duplicate.mutate(a.id) },
                            { divider: true, label: '' },
                            {
                              label: 'Archive',
                              icon: Archive,
                              danger: true,
                              disabled: a.status === 'archived',
                              onClick: async () => {
                                if (await confirm({ title: `Archive "${a.name}"?`, message: 'Archived agents can no longer be used by new campaigns. Call history is kept.', confirmLabel: 'Archive', tone: 'danger' })) archive.mutate(a.id);
                              },
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
                <p className="mt-3 line-clamp-2 min-h-[40px] text-sm text-ink-500">{a.description || 'No description yet.'}</p>
                <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-ink-600">
                  <span className="inline-flex items-center gap-1.5">
                    <D size={13} className="text-ink-400" /> {DIRECTION_META[a.direction]?.label}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Mic size={13} className="text-ink-400" /> {a.config?.voice?.voiceName || 'No voice'}
                  </span>
                  <span>{lang(a.language)}</span>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-ink-50 p-3">
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-ink-500">
                      <PhoneCall size={11} /> Calls
                    </div>
                    <div className="mt-0.5 font-display text-lg font-bold text-ink-950">{formatNumber(a.stats.total)}</div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-ink-500">
                      <CheckCircle2 size={11} /> Completed
                    </div>
                    <div className="mt-0.5 font-display text-lg font-bold text-ink-950">{Math.round(rate * 100)}%</div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1 text-[11px] text-ink-500">
                      <Clock size={11} /> Avg talk
                    </div>
                    <div className="mt-0.5 font-display text-lg font-bold text-ink-950">{formatDuration(a.stats.avgDuration)}</div>
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-3 text-xs text-ink-400">
                  <span>Updated {fmtRelative(a.updatedAt)}</span>
                  <Link to={`/app/agents/${a.id}`} className="font-semibold text-brand-700 hover:underline">
                    {manage ? 'Open builder →' : 'View →'}
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <NewAgentModal open={openNew} onClose={() => setOpenNew(false)} />
    </div>
  );
}
