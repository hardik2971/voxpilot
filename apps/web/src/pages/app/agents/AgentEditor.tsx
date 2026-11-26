import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Download,
  Route as RouteIcon,
  SlidersHorizontal,
  Workflow,
  Bot,
  Check,
  CircleDollarSign,
  History,
  Mic,
  Play,
  Plus,
  Rocket,
  Save,
  ScrollText,
  Settings2,
  Square,
  Trash2,
  Undo2,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';
import { AGENT_TOOLS, AGENT_TYPES, AGENT_TYPE_LABELS, LANGUAGES, LLM_MODELS, TIMEZONES, type AgentType, type FlowValidation } from '@voxpilot/shared';
import { api, ApiError, errorMessage } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { cn, fmtDateTime, formatMoney } from '../../../lib/format';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  StatusBadge,
  Switch,
  Tabs,
  Textarea,
  useConfirm,
} from '../../../components/ui';
import { TestConsole } from './TestConsole';
import { playVoicePreview, stopPreview, type VoiceInfo, type VoicesResponse } from './voicePreview';
import { DIRECTION_META, TYPE_META } from './AgentsList';
import { FlowBuilder } from './flow/FlowBuilder';
import { ExecutionsTab } from './ExecutionsTab';
import { IncomingTab } from './IncomingTab';
import { SettingsTab } from './SettingsTab';
import { BookingRulesCard } from './BookingRulesCard';

type Config = any;
interface AgentDetail {
  id: string;
  name: string;
  description: string;
  language: string;
  timezone: string;
  direction: 'inbound' | 'outbound' | 'both';
  agentType: AgentType;
  status: string;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  updatedAt: string;
  config: Config;
  flowValidation: FlowValidation | null;
  knowledgeSources: { id: string; name: string; status: string; type: string }[];
  llmAvailable: boolean;
}
interface Draft {
  name: string;
  description: string;
  language: string;
  timezone: string;
  direction: 'inbound' | 'outbound' | 'both';
  agentType: AgentType;
  config: Config;
}

function Slider({ label, value, min, max, step, onChange, hint, format = (v: number) => v.toFixed(2), disabled }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; hint?: string; format?: (v: number) => string; disabled?: boolean }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-[13px]">
        <span className="font-medium text-ink-700">{label}</span>
        <span className="rounded-md bg-ink-100 px-1.5 py-0.5 font-mono text-xs text-ink-700">{format(value)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} className="w-full accent-brand-600" />
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} description={description} />
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

function CreateAgent() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', direction: 'outbound', language: 'en-US', description: '', agentType: 'prompt' as AgentType });
  const create = useMutation({
    mutationFn: () => api.post('/agents', form),
    onSuccess: (a: any) => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      toast.success('Agent created — now configure its prompt and voice');
      nav(`/app/agents/${a.id}`, { replace: true });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="New AI agent" breadcrumbs={[{ label: 'AI Agents', to: '/app/agents' }, { label: 'New' }]} description="Choose the agent type, then give it a name and direction. You'll configure the conversation, voice and knowledge next." />
      <Card>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Agent type">
            {AGENT_TYPES.map((t) => {
              const M = TYPE_META[t];
              const on = form.agentType === t;
              return (
                <button key={t} type="button" role="radio" aria-checked={on} onClick={() => setForm({ ...form, agentType: t, direction: t === 'incoming' ? 'inbound' : form.direction })} className={cn('rounded-xl border p-3 text-left transition', on ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}>
                  <span className="flex items-center gap-2 text-sm font-semibold text-ink-900"><M.icon size={15} className="text-brand-600" /> {AGENT_TYPE_LABELS[t].label}</span>
                  <span className="mt-1 block text-xs text-ink-500">{AGENT_TYPE_LABELS[t].description}</span>
                </button>
              );
            })}
          </div>
          <Field label="Agent name" required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Ava — Lead Qualifier" autoFocus />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What does this agent do?" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Call direction">
              <Select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })} options={Object.entries(DIRECTION_META).map(([v, m]) => ({ value: v, label: m.label }))} />
            </Field>
            <Field label="Language">
              <Select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))} />
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Link to="/app/agents">
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </Link>
            <Button type="submit" icon={Plus} loading={create.isPending} disabled={form.name.trim().length < 2}>
              Create agent
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

export default function AgentEditor() {
  const { id } = useParams();
  if (!id) return <CreateAgent />;
  return <EditAgent id={id} />;
}

function EditAgent({ id }: { id: string }) {
  const { can } = useAuth();
  const manage = can('agents.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [tab, setTab] = useState('overview');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  const q = useQuery({ queryKey: ['agent', id], queryFn: () => api.get<AgentDetail>(`/agents/${id}`) });
  const agent = q.data;
  const original = useMemo<Draft | null>(() => (agent ? { name: agent.name, description: agent.description, language: agent.language, timezone: agent.timezone, direction: agent.direction, agentType: agent.agentType ?? 'prompt', config: agent.config } : null), [agent]);
  useEffect(() => {
    if (original) setDraft(structuredClone(original));
  }, [original]);
  const dirty = !!draft && !!original && JSON.stringify(draft) !== JSON.stringify(original);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const save = useMutation({
    mutationFn: (d: Draft) => api.patch(`/agents/${id}`, { name: d.name, description: d.description, language: d.language, timezone: d.timezone, direction: d.direction, ...(d.agentType !== agent?.agentType ? { agentType: d.agentType } : {}), config: d.config }),
    onSuccess: () => {
      toast.success('Changes saved');
      qc.invalidateQueries({ queryKey: ['agent', id] });
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.error) return <div className="vp-card"><ErrorState error={q.error} onRetry={q.refetch} /></div>;
  if (!agent || !draft)
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-1/2" />
        <Skeleton className="h-[520px] w-full rounded-2xl" />
      </div>
    );

  const c = draft.config;
  const setC = (patch: Record<string, unknown>) => setDraft({ ...draft, config: { ...c, ...patch } });
  const setB = (patch: Record<string, unknown>) => setC({ behavior: { ...c.behavior, ...patch } });
  const setV = (patch: Record<string, unknown>) => setC({ voice: { ...c.voice, ...patch } });
  const setQual = (patch: Record<string, unknown>) => setC({ qualification: { ...c.qualification, ...patch } });
  const ro = !manage;
  const type: AgentType = draft.agentType ?? 'prompt';
  const isFlow = type === 'flow';
  const flowErrors = isFlow ? (agent.flowValidation?.errors.length ?? 0) : 0;

  const tabs = [
    { id: 'overview', label: 'Overview', icon: Settings2 },
    ...(isFlow ? [{ id: 'flow', label: 'Flow builder', icon: Workflow, ...(flowErrors ? { count: flowErrors } : {}) }] : []),
    ...(type === 'incoming' ? [{ id: 'routing', label: 'Routing', icon: RouteIcon, count: c.incoming?.routes?.length ?? 0 }] : []),
    { id: 'prompt', label: isFlow ? 'Behavior' : 'Prompt & Behavior', icon: ScrollText },
    { id: 'voice', label: 'Voice', icon: Mic },
    { id: 'knowledge', label: 'Knowledge', icon: BookOpen, count: c.knowledgeSourceIds?.length ?? 0 },
    ...(isFlow ? [] : [{ id: 'tools', label: 'Tools & Qualification', icon: Wrench }]),
    { id: 'settings', label: 'Call settings', icon: SlidersHorizontal },
    ...(type !== 'prompt' ? [{ id: 'executions', label: 'Executions', icon: Activity }] : []),
    { id: 'versions', label: 'Versions', icon: History },
  ];
  const activeTab = tabs.some((t) => t.id === tab) ? tab : 'overview';
  const wide = activeTab === 'flow';
  const TypeIcon = TYPE_META[type].icon;

  return (
    <div className="pb-24">
      <PageHeader
        breadcrumbs={[{ label: 'AI Agents', to: '/app/agents' }, { label: agent.name }]}
        title={
          <span className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)]">
              <TypeIcon size={20} />
            </span>
            <span className="min-w-0 break-words">{agent.name}</span>
          </span>
        }
        badge={
          <div className="flex items-center gap-1.5">
            <Badge tone="brand">{AGENT_TYPE_LABELS[agent.agentType ?? 'prompt'].label}</Badge>
            <StatusBadge status={agent.status} />
            {agent.publishedVersion && <Badge tone="gray">Live v{agent.publishedVersion}</Badge>}
            {agent.hasUnpublishedChanges && agent.publishedVersion && <Badge tone="amber">Unpublished changes</Badge>}
          </div>
        }
        actions={
          <>
            <Button
              variant="outline"
              icon={Download}
              onClick={() => api.download(`/agents/${id}/export`, undefined, `${agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent'}.voxpilot-agent.json`).catch((e) => toast.error(errorMessage(e)))}
            >
              Export
            </Button>
            {manage && (
            <>
              <Button variant="outline" icon={Save} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(draft)}>
                Save draft
              </Button>
              <Button
                icon={Rocket}
                onClick={async () => {
                  if (dirty) await save.mutateAsync(draft).catch(() => undefined);
                  setPublishOpen(true);
                }}
              >
                Publish
              </Button>
            </>
            )}
          </>
        }
      />
      {ro && <Callout tone="blue" title="View only">Your role can view agents but not edit them.</Callout>}

      <div className={cn('mt-4 grid gap-6', !wide && 'xl:grid-cols-[minmax(0,1fr)_400px]')}>
        <div className="min-w-0 space-y-5">
          <Tabs tabs={tabs} value={activeTab} onChange={setTab} />
          {activeTab === 'flow' && (
            <FlowBuilder agentId={id} agentName={draft.name} flow={c.flow ?? null} greeting={c.greeting} ro={ro} dirty={dirty} canCall={manage} onChange={(flow) => setDraft((d) => (d ? { ...d, config: { ...d.config, flow } } : d))} />
          )}
          {activeTab === 'routing' && <IncomingTab incoming={c.incoming ?? null} ro={ro} onChange={(incoming) => setC({ incoming })} />}
          {activeTab === 'settings' && <SettingsTab c={c} setC={setC} ro={ro} language={draft.language} />}
          {activeTab === 'settings' && <BookingRulesCard c={c} setC={setC} ro={ro} agentType={type} />}
          {activeTab === 'executions' && <ExecutionsTab agentId={id} />}
          {activeTab === 'overview' && (
            <>
              <Section title="Identity" description="How your team identifies this agent and where it operates.">
                <Field label="Agent name" required>
                  <Input disabled={ro} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </Field>
                <Field label="Description">
                  <Textarea disabled={ro} rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Language">
                    <Select disabled={ro} value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })} options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))} />
                  </Field>
                  <Field label="Timezone">
                    <Select disabled={ro} value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} options={[...new Set([draft.timezone, ...TIMEZONES])].map((t) => ({ value: t, label: t }))} />
                  </Field>
                  <Field label="Call direction">
                    <Select disabled={ro} value={draft.direction} onChange={(e) => setDraft({ ...draft, direction: e.target.value as Draft['direction'] })} options={Object.entries(DIRECTION_META).map(([v, m]) => ({ value: v, label: m.label }))} />
                  </Field>
                </div>
                <Field label="Agent type" hint={AGENT_TYPE_LABELS[type].description}>
                  <Select disabled={ro} value={type} onChange={(e) => setDraft({ ...draft, agentType: e.target.value as AgentType })} options={AGENT_TYPES.map((t) => ({ value: t, label: AGENT_TYPE_LABELS[t].label }))} />
                </Field>
                {type !== agent.agentType && <Callout tone="amber" title="Agent type changes on save">Published versions keep their type; publish again to make the new type live.</Callout>}
              </Section>
              <Section title="Objective" description="One sentence describing what a successful call looks like.">
                <Textarea disabled={ro} rows={2} value={c.objective} onChange={(e) => setC({ objective: e.target.value })} placeholder="Qualify inbound leads and book a consultation when they are a good fit." />
              </Section>
            </>
          )}
          {activeTab === 'prompt' && (
            <>
              {isFlow && (
                <Section title="Closing & AI steps" description="The flow defines what is said; these settings apply to AI conversation steps and to paths that end without an End node.">
                  <Field label="Fallback closing" hint="Said when a flow path ends without an End node.">
                    <Textarea disabled={ro} rows={2} value={c.closing} onChange={(e) => setC({ closing: e.target.value })} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Tone">
                      <Select disabled={ro} value={c.tone} onChange={(e) => setC({ tone: e.target.value })} options={['professional', 'friendly', 'empathetic', 'energetic', 'calm'].map((t) => ({ value: t, label: t[0]!.toUpperCase() + t.slice(1) }))} />
                    </Field>
                    <Field label="Language model (AI steps)">
                      <Select disabled={ro} value={c.llm.model} onChange={(e) => setC({ llm: { ...c.llm, model: e.target.value } })} options={LLM_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
                    </Field>
                  </div>
                </Section>
              )}
              {!isFlow && (
              <Section title="Conversation script" description="Template variables are filled per call.">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {['{{first_name}}', '{{last_name}}', '{{company}}', '{{agent_name}}', '{{contact_company}}'].map((v) => (
                    <code key={v} className="rounded-md bg-brand-50 px-1.5 py-0.5 font-mono text-brand-700">
                      {v}
                    </code>
                  ))}
                </div>
                <Field label="Greeting" hint="First thing the agent says. AI and recording disclosures from Compliance settings are appended automatically.">
                  <Textarea disabled={ro} rows={2} value={c.greeting} onChange={(e) => setC({ greeting: e.target.value })} />
                </Field>
                <Field label="System prompt" hint="Your instructions. Platform safety rules always take priority and cannot be overridden.">
                  <Textarea disabled={ro} rows={9} className="font-mono text-[13px]" value={c.systemPrompt} onChange={(e) => setC({ systemPrompt: e.target.value })} />
                </Field>
                <Field label="Closing message">
                  <Textarea disabled={ro} rows={2} value={c.closing} onChange={(e) => setC({ closing: e.target.value })} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Tone">
                    <Select disabled={ro} value={c.tone} onChange={(e) => setC({ tone: e.target.value })} options={['professional', 'friendly', 'empathetic', 'energetic', 'calm'].map((t) => ({ value: t, label: t[0]!.toUpperCase() + t.slice(1) }))} />
                  </Field>
                  <Field label="Language model">
                    <Select disabled={ro} value={c.llm.model} onChange={(e) => setC({ llm: { ...c.llm, model: e.target.value } })} options={LLM_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
                  </Field>
                </div>
                <Slider disabled={ro} label="Creativity (temperature)" value={c.llm.temperature} min={0} max={1.5} step={0.05} onChange={(v) => setC({ llm: { ...c.llm, temperature: v } })} hint="Lower is more predictable; 0.3–0.5 works well for sales and support." />
                {!agent.llmAvailable && (
                  <Callout tone="blue" title="Offline reasoning engine active">
                    No OpenAI key is configured, so the agent uses VoxPilot's offline engine grounded in your knowledge base. Add an OpenAI key in Super Admin → Providers for fully generative conversations.
                  </Callout>
                )}
              </Section>
              )}
              <Section title="Conversation behavior">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Switch disabled={ro} checked={c.behavior.allowInterruptions} onChange={(v) => setB({ allowInterruptions: v })} label="Allow interruptions" description="Caller can talk over the agent (barge-in)." />
                  <Switch disabled={ro} checked={c.behavior.escalationEnabled} onChange={(v) => setB({ escalationEnabled: v })} label="Human escalation" description="Offer a hand-off when asked or unsure." />
                </div>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Silence timeout (sec)">
                    <Input disabled={ro} type="number" min={2} max={60} value={c.behavior.silenceTimeoutSec} onChange={(e) => setB({ silenceTimeoutSec: Number(e.target.value) })} />
                  </Field>
                  <Field label="Max call duration (sec)">
                    <Input disabled={ro} type="number" min={30} max={3600} value={c.behavior.maxDurationSec} onChange={(e) => setB({ maxDurationSec: Number(e.target.value) })} />
                  </Field>
                  <Field label="Escalation number" hint="E.164 transfer target">
                    <Input disabled={ro || !c.behavior.escalationEnabled} value={c.behavior.escalationNumber} placeholder="+14155550100" onChange={(e) => setB({ escalationNumber: e.target.value })} />
                  </Field>
                </div>
                <Field label="Fallback response" hint="Used when the agent didn't understand.">
                  <Input disabled={ro} value={c.behavior.fallbackResponse} onChange={(e) => setB({ fallbackResponse: e.target.value })} />
                </Field>
                <Field label="Refusal message" hint="Used for out-of-scope or unsafe requests.">
                  <Input disabled={ro} value={c.behavior.refusalMessage} onChange={(e) => setB({ refusalMessage: e.target.value })} />
                </Field>
                <Field label="Voicemail message" hint="Left when an answering machine is detected. Leave empty to hang up silently.">
                  <Textarea disabled={ro} rows={2} value={c.behavior.voicemailMessage} onChange={(e) => setB({ voicemailMessage: e.target.value })} />
                </Field>
              </Section>
            </>
          )}
          {activeTab === 'voice' && <VoiceTab config={c} setV={setV} ro={ro} language={draft.language} />}
          {activeTab === 'knowledge' && (
            <Section title="Knowledge sources" description="The agent retrieves relevant passages from these sources on every turn. Content is treated as untrusted reference data.">
              {agent.knowledgeSources.length === 0 ? (
                <EmptyState icon={BookOpen} title="No knowledge sources yet" description="Upload documents, add website URLs or write articles in the Knowledge Base." action={<Link to="/app/knowledge"><Button variant="outline">Open Knowledge Base</Button></Link>} />
              ) : (
                <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
                  {agent.knowledgeSources.map((s) => {
                    const on = (c.knowledgeSourceIds ?? []).includes(s.id);
                    return (
                      <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                            <BookOpen size={16} />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-ink-900">{s.name}</div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-500">
                              <span className="uppercase">{s.type}</span>
                              <StatusBadge status={s.status} />
                            </div>
                          </div>
                        </div>
                        <Switch
                          disabled={ro || s.status !== 'ready'}
                          checked={on}
                          onChange={(v) => setC({ knowledgeSourceIds: v ? [...(c.knowledgeSourceIds ?? []), s.id] : (c.knowledgeSourceIds ?? []).filter((x: string) => x !== s.id) })}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>
          )}
          {activeTab === 'tools' && <ToolsTab c={c} setC={setC} setQual={setQual} ro={ro} />}
          {activeTab === 'versions' && <VersionsTab id={id} manage={manage} confirm={confirm} />}
        </div>

        {!wide && (
          <div className="min-w-0 space-y-5 xl:sticky xl:top-24 xl:self-start">
            <TestConsole key={agent.agentType} agentId={id} dirty={dirty} canCall={manage} agentType={agent.agentType ?? 'prompt'} />
            <CostPanel llmModel={c.llm.model} />
          </div>
        )}
      </div>

      {manage && dirty && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-200 bg-white/95 px-4 py-3 shadow-[0_-8px_30px_-12px_rgb(16_24_64/0.2)] backdrop-blur lg:left-[260px]">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 sm:px-4">
            <span className="flex items-center gap-2 text-sm text-ink-700">
              <span className="h-2 w-2 rounded-full bg-amber-500" /> You have unsaved changes
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" icon={Undo2} onClick={() => original && setDraft(structuredClone(original))}>
                Discard
              </Button>
              <Button icon={Save} loading={save.isPending} onClick={() => save.mutate(draft)}>
                Save changes
              </Button>
            </div>
          </div>
        </div>
      )}
      <PublishModal open={publishOpen} onClose={() => setPublishOpen(false)} id={id} />
    </div>
  );
}

function CostPanel({ llmModel }: { llmModel: string }) {
  const llm = LLM_MODELS.find((m) => m.id === llmModel)?.costPerMinuteMinor ?? 1;
  const rows = [
    { label: 'Voice (ElevenLabs)', v: 10 },
    { label: `LLM (${llmModel})`, v: llm },
    { label: 'Telephony (Twilio, US)', v: 1.4 },
  ];
  const total = rows.reduce((s, r) => s + r.v, 0);
  return (
    <Card>
      <CardHeader icon={CircleDollarSign} title="Estimated cost per minute" description="Provider costs, billed by providers directly." />
      <ul className="space-y-2 text-sm">
        {rows.map((r) => (
          <li key={r.label} className="flex justify-between text-ink-600">
            <span>{r.label}</span>
            <span className="font-medium text-ink-900">{formatMoney(r.v)}</span>
          </li>
        ))}
        <li className="flex justify-between border-t border-ink-100 pt-2 font-semibold text-ink-900">
          <span>Total</span>
          <span>{formatMoney(total)}/min</span>
        </li>
      </ul>
      <p className="mt-3 text-xs text-ink-500">Platform usage is charged separately in credits (1 credit per started minute by default).</p>
    </Card>
  );
}

function VoiceTab({ config: c, setV, ro, language }: { config: Config; setV: (p: Record<string, unknown>) => void; ro: boolean; language: string }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['voices'], queryFn: () => api.get<VoicesResponse>('/providers/voices'), staleTime: 300_000 });
  const [playing, setPlaying] = useState<string | null>(null);
  const v = c.voice;
  const lang = language.split('-')[0];
  const play = async (voice: VoiceInfo) => {
    if (playing === voice.voiceId) {
      stopPreview();
      setPlaying(null);
      return;
    }
    setPlaying(voice.voiceId);
    try {
      await playVoicePreview(voice, `Hi, this is ${voice.name}. ${c.greeting?.replace(/\{\{[^}]+\}\}/g, 'there').slice(0, 140) || 'Thanks for taking my call today.'}`, { model: v.model, stability: v.stability, similarityBoost: v.similarityBoost, style: v.style, speed: v.speed });
    } catch {
      toast.error('Preview unavailable');
    } finally {
      setTimeout(() => setPlaying((p) => (p === voice.voiceId ? null : p)), 400);
    }
  };
  if (error) return <div className="vp-card"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <>
      {data?.source === 'demo' && (
        <Callout tone="blue" icon={AlertTriangle} title="Demo voice catalog">
          ElevenLabs isn't connected, so a demo catalog is shown and previews use your browser's speech engine. Connect ElevenLabs in Super Admin → Providers (or set ELEVENLABS_API_KEY) to use the live catalog.
        </Callout>
      )}
      <Section title="Voice" description="Choose the voice callers hear.">
        {isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>
        ) : (
          <div className="vp-scroll grid max-h-[380px] gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
            {data?.items.map((voice) => {
              const sel = v.voiceId === voice.voiceId;
              const supports = !voice.languages.length || voice.languages.includes(lang!) || v.model.includes('multilingual') || v.model.includes('v2_5');
              return (
                <div key={voice.voiceId} className={cn('flex items-center gap-3 rounded-xl border p-3 transition', sel ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}>
                  <button type="button" onClick={() => play(voice)} aria-label={`Preview ${voice.name}`} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-sm">
                    {playing === voice.voiceId ? <Square size={14} /> : <Play size={15} className="ml-0.5" />}
                  </button>
                  <button type="button" disabled={ro} onClick={() => setV({ voiceId: voice.voiceId, voiceName: voice.name, provider: voice.provider })} className="min-w-0 flex-1 text-left">
                    <div className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                      {voice.name} {sel && <Check size={14} className="text-brand-600" />}
                    </div>
                    <div className="truncate text-xs text-ink-500">{[voice.gender, voice.accent, voice.age].filter(Boolean).join(' · ')}</div>
                    {!supports && <div className="text-[11px] text-amber-600">May not support {language}</div>}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Section>
      <Section title="Voice model & tuning">
        <Field label="Voice model">
          <Select disabled={ro} value={v.model} onChange={(e) => setV({ model: e.target.value })} options={(data?.models ?? [{ id: v.model, label: v.model }]).map((m) => ({ value: m.id, label: m.label }))} />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Slider disabled={ro} label="Stability" value={v.stability} min={0} max={1} step={0.05} onChange={(x) => setV({ stability: x })} hint="Higher is more consistent, lower more expressive." />
          <Slider disabled={ro} label="Similarity boost" value={v.similarityBoost} min={0} max={1} step={0.05} onChange={(x) => setV({ similarityBoost: x })} hint="How closely to match the original voice." />
          <Slider disabled={ro} label="Style exaggeration" value={v.style} min={0} max={1} step={0.05} onChange={(x) => setV({ style: x })} />
          <Slider disabled={ro} label="Speaking speed" value={v.speed} min={0.7} max={1.3} step={0.05} onChange={(x) => setV({ speed: x })} format={(x) => `${x.toFixed(2)}×`} />
        </div>
      </Section>
    </>
  );
}

function ListEditor({ items, onChange, placeholder, ro, max = 10 }: { items: string[]; onChange: (v: string[]) => void; placeholder: string; ro: boolean; max?: number }) {
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="flex gap-2">
          <Input disabled={ro} value={it} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} placeholder={placeholder} aria-label={`Item ${i + 1}`} />
          {!ro && <Button variant="ghost" icon={Trash2} aria-label="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))} />}
        </div>
      ))}
      {!ro && items.length < max && (
        <Button size="sm" variant="outline" icon={Plus} onClick={() => onChange([...items, ''])}>
          Add
        </Button>
      )}
    </div>
  );
}

function ToolsTab({ c, setC, setQual, ro }: { c: Config; setC: (p: Record<string, unknown>) => void; setQual: (p: Record<string, unknown>) => void; ro: boolean }) {
  const fields: { key: string; label: string; description: string }[] = c.extractionFields ?? [];
  const setFields = (f: typeof fields) => setC({ extractionFields: f });
  return (
    <>
      <Section title="Tools & actions" description="Capabilities the agent may use during a call.">
        <div className="grid gap-3 sm:grid-cols-2">
          {AGENT_TOOLS.map((t) => {
            const on = (c.tools ?? []).includes(t.id);
            return (
              <label key={t.id} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3.5 transition', on ? 'border-brand-400 bg-brand-50/50' : 'border-ink-200 hover:border-ink-300', ro && 'pointer-events-none opacity-70')}>
                <Checkbox checked={on} onChange={(v) => setC({ tools: v ? [...(c.tools ?? []), t.id] : (c.tools ?? []).filter((x: string) => x !== t.id) })} />
                <span>
                  <span className="block text-sm font-semibold text-ink-900">{t.label}</span>
                  <span className="block text-xs text-ink-500">{t.description}</span>
                </span>
              </label>
            );
          })}
        </div>
      </Section>
      <Section title="Lead qualification" description="What the agent should learn. Scores above the thresholds classify leads as hot or warm.">
        <ListEditor ro={ro} items={c.qualification.criteria ?? []} onChange={(v) => setQual({ criteria: v })} placeholder="e.g. their monthly electric bill" />
        <div className="grid gap-5 sm:grid-cols-2">
          <Slider disabled={ro} label="Hot lead threshold" value={c.qualification.hotThreshold} min={0} max={100} step={1} onChange={(v) => setQual({ hotThreshold: v })} format={(v) => `${v}`} />
          <Slider disabled={ro} label="Warm lead threshold" value={c.qualification.warmThreshold} min={0} max={100} step={1} onChange={(v) => setQual({ warmThreshold: v })} format={(v) => `${v}`} />
        </div>
        {c.qualification.warmThreshold >= c.qualification.hotThreshold && <p className="text-xs text-amber-600">Warm threshold should be lower than the hot threshold.</p>}
      </Section>
      <Section title="Data extraction" description="Structured fields pulled from every call into insights, webhooks and exports.">
        {fields.map((f, i) => (
          <div key={i} className="grid gap-2 rounded-xl border border-ink-200 p-3 sm:grid-cols-[160px_1fr_1.5fr_auto]">
            <Input disabled={ro} value={f.key} placeholder="key" aria-label="Field key" className="font-mono text-xs" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : x)))} />
            <Input disabled={ro} value={f.label} placeholder="Label" aria-label="Field label" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <Input disabled={ro} value={f.description} placeholder="What to extract" aria-label="Field description" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
            {!ro && <Button variant="ghost" icon={Trash2} aria-label="Remove field" onClick={() => setFields(fields.filter((_, j) => j !== i))} />}
          </div>
        ))}
        {!ro && fields.length < 15 && (
          <Button size="sm" variant="outline" icon={Plus} onClick={() => setFields([...fields, { key: `field_${fields.length + 1}`, label: '', description: '' }])}>
            Add field
          </Button>
        )}
      </Section>
    </>
  );
}

function VersionsTab({ id, manage, confirm }: { id: string; manage: boolean; confirm: ReturnType<typeof useConfirm> }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['agent-versions', id], queryFn: () => api.get<{ items: any[] }>(`/agents/${id}/versions`) });
  const restore = useMutation({
    mutationFn: (v: number) => api.post(`/agents/${id}/versions/${v}/restore`),
    onSuccess: () => {
      toast.success('Version restored into the draft');
      qc.invalidateQueries({ queryKey: ['agent', id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (error) return <div className="vp-card"><ErrorState error={error} onRetry={refetch} /></div>;
  return (
    <Section title="Version history" description="Each publish freezes an immutable snapshot. Campaigns pin the version that was live at launch.">
      {isLoading ? (
        <Skeleton className="h-40" />
      ) : !data?.items.length ? (
        <EmptyState icon={History} title="Not published yet" description="Publish the agent to create version 1." />
      ) : (
        <ol className="relative space-y-4 border-l-2 border-ink-100 pl-5">
          {data.items.map((v, i) => (
            <li key={v.id} className="relative">
              <span className={cn('absolute -left-[27px] top-1 h-3 w-3 rounded-full border-2 border-white', i === 0 ? 'bg-emerald-500' : 'bg-ink-300')} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 font-semibold text-ink-900">
                    Version {v.version} {i === 0 && <Badge tone="green">Live</Badge>}
                  </div>
                  <div className="text-xs text-ink-500">
                    {fmtDateTime(v.publishedAt)} · {v.publishedBy ?? 'Unknown'} · voice {v.snapshot?.config?.voice?.voiceName || '—'}
                  </div>
                  {v.notes && <p className="mt-1 text-sm text-ink-600">{v.notes}</p>}
                </div>
                {manage && i > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    icon={Undo2}
                    loading={restore.isPending}
                    onClick={async () => {
                      if (await confirm({ title: `Restore version ${v.version}?`, message: 'Its configuration replaces your current draft. Publish afterwards to make it live.', confirmLabel: 'Restore' })) restore.mutate(v.version);
                    }}
                  >
                    Restore
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

function PublishModal({ open, onClose, id }: { open: boolean; onClose: () => void; id: string }) {
  const qc = useQueryClient();
  const [notes, setNotes] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const publish = useMutation({
    mutationFn: () => api.post<{ version: number }>(`/agents/${id}/publish`, { notes }),
    onSuccess: (r) => {
      toast.success(`Published version ${r.version}`);
      qc.invalidateQueries({ queryKey: ['agent', id] });
      qc.invalidateQueries({ queryKey: ['agent-versions', id] });
      qc.invalidateQueries({ queryKey: ['agents'] });
      setNotes('');
      setProblems([]);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && Array.isArray(e.details)) setProblems(e.details as string[]);
      else setProblems([errorMessage(e)]);
    },
  });
  return (
    <Modal
      open={open}
      onClose={() => {
        setProblems([]);
        onClose();
      }}
      icon={Rocket}
      title="Publish agent"
      description="Creates an immutable version. New campaigns will use it; running campaigns keep their pinned version."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Rocket} loading={publish.isPending} onClick={() => publish.mutate()}>
            Publish version
          </Button>
        </>
      }
    >
      {problems.length > 0 && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-800">
            <AlertTriangle size={16} /> Fix these before publishing
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <Field label="Release notes" hint="Optional — what changed in this version?">
        <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Sharper greeting and new qualification criteria" />
      </Field>
    </Modal>
  );
}
