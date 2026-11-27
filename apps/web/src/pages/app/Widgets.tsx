import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, Code2, Globe, MessageSquare, Mic, Palette, Play, Plus, RefreshCw, Save, Send, Settings2, ShieldCheck, Trash2, X } from 'lucide-react';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, fmtDateTime, fmtRelative, formatDuration, fullName } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, CopyButton, DataTable, EmptyState, ErrorState, Field, Input, PageHeader, Pagination, PermissionDenied, Segmented, Select, Skeleton, StatusBadge, Switch, Tabs, Textarea, useConfirm, type Column } from '../../components/ui';
import { dispositionLabel } from './calls/CallsList';

interface Appearance {
  position: 'bottom-right' | 'bottom-left';
  primaryColor: string;
  title: string;
  subtitle: string;
  buttonLabel: string;
  theme: 'light' | 'dark' | 'auto';
}
interface Settings {
  maxSessionSec: number;
  collectContact: boolean;
  requireConsent: boolean;
  consentText: string;
  allowTextInput: boolean;
  voiceReplies: boolean;
}
interface Widget {
  id: string;
  name: string;
  agentId: string;
  agentName: string | null;
  agentPublished: boolean;
  publicKey: string;
  allowedDomains: string[];
  appearance: Appearance;
  settings: Settings;
  isActive: boolean;
  conversationCount: number;
  warnings: string[];
  createdAt: string;
  updatedAt: string;
  stats?: { last30: number; qualified30: number };
}
interface WidgetForm {
  name: string;
  agentId: string;
  allowedDomains: string[];
  appearance: Appearance;
  settings: Settings;
  isActive: boolean;
}
interface Conversation {
  id: string;
  status: string;
  disposition: string | null;
  durationSec: number;
  isTest: boolean;
  createdAt: string;
  contactId: string | null;
  firstName: string | null;
  lastName: string | null;
  summary: string | null;
  sentiment: string | null;
  leadScore: number | null;
  leadTemperature: string | null;
  keywords: string[] | null;
  turns: number;
}

const DEFAULT_FORM: WidgetForm = {
  name: '',
  agentId: '',
  allowedDomains: [],
  appearance: { position: 'bottom-right', primaryColor: '#6D28D9', title: 'Talk to us', subtitle: 'Ask a question — our AI assistant answers instantly.', buttonLabel: 'Call AI assistant', theme: 'auto' },
  settings: { maxSessionSec: 300, collectContact: false, requireConsent: true, consentText: 'This conversation is with an AI assistant and may be recorded and transcribed.', allowTextInput: true, voiceReplies: true },
  isActive: true,
};
const DOMAIN_RX = /^(\*\.)?[a-z0-9.-]+(:\d+)?$/;
const SWATCHES = ['#6D28D9', '#4F46E5', '#0E7490', '#059669', '#DB2777', '#EA580C', '#111827'];

/** The embed script is served by the API at the site root; in dev Vite proxies /widget.js to the API. */
const scriptUrl = () => `${window.location.origin}/widget.js`;
const snippet = (key: string) => `<script src="${scriptUrl()}" data-key="${key}" async></script>`;

function normalizeDomain(raw: string) {
  let d = raw.trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, '');
  return d;
}

function toForm(w: Widget): WidgetForm {
  return { name: w.name, agentId: w.agentId, allowedDomains: w.allowedDomains, appearance: { ...w.appearance }, settings: { ...w.settings }, isActive: w.isActive };
}

// ------------------------------------------------------------------ Domain chips
function DomainChips({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const add = () => {
    const parts = text.split(/[\s,]+/).map(normalizeDomain).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((p) => !DOMAIN_RX.test(p));
    if (bad) return setErr(`"${bad}" is not a valid hostname. Use example.com or *.example.com`);
    if (value.length + parts.length > 20) return setErr('Up to 20 domains per widget');
    onChange([...new Set([...value, ...parts])]);
    setText('');
    setErr(null);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <Field
      label="Allowed websites"
      error={err}
      hint={value.length ? 'Only these sites can start conversations. *.example.com covers subdomains (add example.com separately).' : undefined}
    >
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-xl border border-ink-200 bg-white px-2 py-1.5 focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-100">
        {value.map((d) => (
          <span key={d} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800 ring-1 ring-brand-100">
            <span className="truncate">{d}</span>
            {!disabled && (
              <button type="button" aria-label={`Remove ${d}`} className="rounded text-brand-500 hover:text-brand-800" onClick={() => onChange(value.filter((x) => x !== d))}>
                <X size={12} />
              </button>
            )}
          </span>
        ))}
        <input
          className="min-w-[140px] flex-1 border-0 bg-transparent px-1 py-1 text-sm outline-none placeholder:text-ink-400"
          placeholder={value.length ? 'Add another…' : 'yourdomain.com'}
          value={text}
          disabled={disabled}
          aria-label="Add allowed domain"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onBlur={add}
        />
      </div>
      {!value.length && (
        <div className="mt-2">
          <Callout tone="amber" icon={AlertTriangle} title="Any website can embed this widget">
            Add your domain so other sites can’t use your agent and credits.
          </Callout>
        </div>
      )}
    </Field>
  );
}

// ------------------------------------------------------------------ Visual preview (no network)
function AppearancePreview({ a, s, agentName }: { a: Appearance; s: Settings; agentName: string }) {
  const [open, setOpen] = useState(true);
  const dark = a.theme === 'dark';
  const left = a.position === 'bottom-left';
  return (
    <div className="relative h-[420px] overflow-hidden rounded-2xl border border-ink-200 bg-gradient-to-br from-ink-50 to-white">
      <div className="flex items-center gap-1.5 border-b border-ink-200 bg-white/80 px-3 py-2">
        <span className="h-2.5 w-2.5 rounded-full bg-red-300" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
        <span className="ml-2 truncate rounded-md bg-ink-100 px-2 py-0.5 text-[11px] text-ink-500">yourwebsite.com</span>
      </div>
      <div className="space-y-2 p-4" aria-hidden>
        <div className="h-3 w-2/3 rounded bg-ink-200/70" />
        <div className="h-3 w-1/2 rounded bg-ink-200/50" />
        <div className="h-20 w-full rounded-xl bg-ink-100/70" />
      </div>
      {open ? (
        <div className={cn('absolute bottom-3 flex w-[min(260px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border shadow-xl', left ? 'left-3' : 'right-3', dark ? 'border-ink-700 bg-ink-900 text-white' : 'border-ink-200 bg-white text-ink-900')}>
          <div className="flex items-start gap-2 p-3 text-white" style={{ background: a.primaryColor }}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{a.title || 'Talk to us'}</div>
              <div className="line-clamp-2 text-[11px] opacity-90">{a.subtitle}</div>
            </div>
            <button type="button" className="rounded-md bg-white/20 p-1" aria-label="Collapse preview" onClick={() => setOpen(false)}>
              <X size={12} />
            </button>
          </div>
          <div className={cn('space-y-2 p-3 text-[11px]', dark ? 'bg-ink-800' : 'bg-ink-50')}>
            <div className={cn('max-w-[85%] rounded-xl rounded-tl-sm px-2.5 py-1.5', dark ? 'bg-ink-900' : 'bg-white ring-1 ring-ink-200')}>Hi! I’m {agentName}. How can I help?</div>
            <div className="ml-auto max-w-[80%] rounded-xl rounded-tr-sm px-2.5 py-1.5 text-white" style={{ background: a.primaryColor }}>
              Do you offer financing?
            </div>
            {s.requireConsent && (
              <label className="flex items-start gap-1.5 opacity-80">
                <input type="checkbox" readOnly checked className="mt-0.5" style={{ accentColor: a.primaryColor }} />
                <span className="line-clamp-2">{s.consentText}</span>
              </label>
            )}
          </div>
          <div className={cn('flex items-center gap-2 border-t p-2', dark ? 'border-ink-700' : 'border-ink-100')}>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full text-white" style={{ background: a.primaryColor }}>
              <Mic size={14} />
            </span>
            {s.allowTextInput && (
              <span className={cn('flex h-8 flex-1 items-center justify-between rounded-lg border px-2 text-[11px]', dark ? 'border-ink-700 text-ink-400' : 'border-ink-200 text-ink-400')}>
                Type a message… <Send size={12} style={{ color: a.primaryColor }} />
              </span>
            )}
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className={cn('absolute bottom-3 inline-flex max-w-[calc(100%-24px)] items-center gap-2 rounded-full px-4 py-2.5 text-sm font-semibold text-white shadow-lg', left ? 'left-3' : 'right-3')} style={{ background: a.primaryColor }}>
          <Mic size={16} /> <span className="truncate">{a.buttonLabel || 'Call AI assistant'}</span>
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Editor
function WidgetEditor({ form, setForm, agents, readOnly }: { form: WidgetForm; setForm: (f: WidgetForm) => void; agents: { id: string; name: string }[]; readOnly?: boolean }) {
  const a = form.appearance;
  const s = form.settings;
  const setA = (p: Partial<Appearance>) => setForm({ ...form, appearance: { ...a, ...p } });
  const setS = (p: Partial<Settings>) => setForm({ ...form, settings: { ...s, ...p } });
  const agentName = (agents.find((x) => x.id === form.agentId)?.name ?? 'Leo').split(/\s+[—-]\s+/)[0]!;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
      <fieldset disabled={readOnly} className="min-w-0 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Widget name" required>
            <Input value={form.name} maxLength={80} placeholder="Website — Homepage" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Agent" required hint={agents.length ? 'Only published agents can power a widget.' : undefined}>
            <Select value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}>
              <option value="">Choose a published agent…</option>
              {agents.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {!agents.length && (
          <Callout tone="amber" icon={AlertTriangle} title="No published agents yet">
            Publish an agent (Agents → open an agent → Publish) to attach it to a widget.
          </Callout>
        )}
        <DomainChips value={form.allowedDomains} onChange={(v) => setForm({ ...form, allowedDomains: v })} disabled={readOnly} />

        <div>
          <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Palette size={15} className="text-brand-600" /> Appearance
          </h4>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Launcher button label">
              <Input value={a.buttonLabel} maxLength={30} onChange={(e) => setA({ buttonLabel: e.target.value })} />
            </Field>
            <Field label="Panel title">
              <Input value={a.title} maxLength={60} onChange={(e) => setA({ title: e.target.value })} />
            </Field>
            <Field label="Subtitle" className="sm:col-span-2">
              <Input value={a.subtitle} maxLength={120} onChange={(e) => setA({ subtitle: e.target.value })} />
            </Field>
            <Field label="Brand colour">
              <div className="flex flex-wrap items-center gap-2">
                {SWATCHES.map((c) => (
                  <button key={c} type="button" aria-label={`Use colour ${c}`} onClick={() => setA({ primaryColor: c })} className={cn('h-7 w-7 rounded-full ring-2 ring-offset-2 transition', a.primaryColor.toLowerCase() === c.toLowerCase() ? 'ring-ink-900' : 'ring-transparent')} style={{ background: c }} />
                ))}
                <input type="color" aria-label="Custom colour" value={a.primaryColor} onChange={(e) => setA({ primaryColor: e.target.value.toUpperCase() })} className="h-8 w-10 cursor-pointer rounded-lg border border-ink-200 bg-white p-0.5" />
              </div>
            </Field>
            <Field label="Position & theme">
              <div className="flex flex-wrap gap-2">
                <Segmented
                  size="sm"
                  value={a.position}
                  onChange={(v) => setA({ position: v })}
                  options={[
                    { value: 'bottom-left', label: 'Left' },
                    { value: 'bottom-right', label: 'Right' },
                  ]}
                />
                <Segmented
                  size="sm"
                  value={a.theme}
                  onChange={(v) => setA({ theme: v })}
                  options={[
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                    { value: 'auto', label: 'Auto' },
                  ]}
                />
              </div>
            </Field>
          </div>
        </div>

        <div>
          <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Settings2 size={15} className="text-brand-600" /> Conversation settings
          </h4>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Maximum session length" hint="Sessions end automatically at this limit; credits are reserved for it.">
              <Select value={String(s.maxSessionSec)} onChange={(e) => setS({ maxSessionSec: Number(e.target.value) })}>
                {[60, 120, 180, 300, 420, 600, 900, 1200, 1800].map((n) => (
                  <option key={n} value={n}>
                    {formatDuration(n)} min
                  </option>
                ))}
              </Select>
            </Field>
            <div className="space-y-3 pt-1">
              <Switch checked={s.voiceReplies} onChange={(v) => setS({ voiceReplies: v })} label="Spoken replies" description="Agent voice via ElevenLabs when configured, else the browser’s voice." />
              <Switch checked={s.allowTextInput} onChange={(v) => setS({ allowTextInput: v })} label="Allow typing" description="Text box next to the microphone (always shown when voice input is unsupported)." />
              <Switch checked={s.collectContact} onChange={(v) => setS({ collectContact: v })} label="Ask for contact details" description="Name plus email or phone before starting; creates or links a CRM contact." />
            </div>
            <div className="space-y-3 sm:col-span-2">
              <Switch checked={s.requireConsent} onChange={(v) => setS({ requireConsent: v })} label="Require consent checkbox" description="Visitors must accept the notice below before the conversation starts." />
              <Field label="Consent / disclosure text">
                <Textarea rows={2} maxLength={300} value={s.consentText} onChange={(e) => setS({ consentText: e.target.value })} />
              </Field>
              <Switch checked={form.isActive} onChange={(v) => setForm({ ...form, isActive: v })} label="Widget active" description="Turn off to hide the assistant on every site without removing the snippet." />
            </div>
          </div>
        </div>
      </fieldset>
      <div className="min-w-0 space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-500">Live preview</div>
        <AppearancePreview a={a} s={s} agentName={agentName} />
        <p className="text-xs text-ink-500">Visual preview only — use “Try it live” to talk to the real agent.</p>
      </div>
    </div>
  );
}

function validate(f: WidgetForm): string | null {
  if (f.name.trim().length < 2) return 'Give the widget a name (at least 2 characters).';
  if (!f.agentId) return 'Choose a published agent.';
  if (!/^#[0-9a-fA-F]{6}$/.test(f.appearance.primaryColor)) return 'Brand colour must be a hex colour like #6D28D9.';
  return null;
}

// ------------------------------------------------------------------ Try it live (real widget.js)
function LivePreview({ widget }: { widget: Widget }) {
  const [run, setRun] = useState(0);
  const containerId = `vp-live-${widget.id.slice(0, 8)}`;
  useEffect(() => {
    if (!run) return;
    const el = document.createElement('script');
    el.src = `${scriptUrl()}?preview=${Date.now()}`;
    el.async = true;
    el.dataset.key = widget.publicKey;
    el.dataset.target = `#${containerId}`;
    el.dataset.open = 'true';
    el.onerror = () => toast.error('Could not load widget.js from the API');
    document.body.appendChild(el);
    return () => {
      (window as any).VoxPilotWidget?.destroy?.(widget.publicKey);
      el.remove();
      const box = document.getElementById(containerId);
      if (box) box.innerHTML = '';
    };
  }, [run, widget.publicKey, containerId]);
  return (
    <div className="space-y-3">
      <Callout tone="blue" icon={ShieldCheck} title="This loads the real embed script">
        Talk to the agent exactly as visitors will (microphone access requested by your browser). Preview sessions use credits for spoken minutes and are marked as test conversations. Save changes first — the widget reads its saved configuration.
      </Callout>
      {!widget.isActive && <Callout tone="amber" icon={AlertTriangle} title="This widget is turned off">Activate it in Setup to start conversations.</Callout>}
      <div className="flex flex-wrap items-center gap-2">
        <Button icon={run ? RefreshCw : Play} onClick={() => setRun((n) => n + 1)}>
          {run ? 'Reload widget' : 'Load widget'}
        </Button>
        <span className="text-xs text-ink-500">Script: {scriptUrl()}</span>
      </div>
      <div className="relative overflow-hidden rounded-2xl border border-dashed border-ink-300 bg-[repeating-linear-gradient(45deg,#fafafe,#fafafe_12px,#f3f2f9_12px,#f3f2f9_24px)]">
        <div id={containerId} className="h-[600px] w-full" />
        {!run && <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-ink-500">Press “Load widget” to embed it here.</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Conversations
function Conversations({ widget }: { widget: Widget }) {
  const nav = useNavigate();
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['widget-conversations', widget.id, page], queryFn: () => api.get<Paged<Conversation>>(`/widgets/${widget.id}/conversations`, { page, pageSize: 15 }), placeholderData: keepPreviousData });
  const columns: Column<Conversation>[] = [
    {
      key: 'visitor',
      header: 'Visitor',
      cell: (r) => (
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-medium text-ink-900">
            <span className="truncate">{r.firstName || r.lastName ? fullName(r) : 'Website visitor'}</span>
            {r.isTest && <Badge tone="blue">Preview</Badge>}
          </div>
          <div className="text-xs text-ink-500">{fmtDateTime(r.createdAt)}</div>
        </div>
      ),
    },
    { key: 'outcome', header: 'Outcome', cell: (r) => (r.status === 'in_progress' ? <StatusBadge status="in_progress" label="Live" /> : <span className="text-ink-700">{dispositionLabel(r.disposition ?? r.status)}</span>) },
    { key: 'lead', header: 'Lead', cell: (r) => (r.leadTemperature ? <StatusBadge status={r.leadTemperature} label={`${r.leadTemperature}${r.leadScore != null ? ` · ${r.leadScore}` : ''}`} /> : <span className="text-ink-400">—</span>) },
    { key: 'topics', header: 'Topics', cell: (r) => <div className="flex max-w-[260px] flex-wrap gap-1">{(r.keywords ?? []).slice(0, 3).map((k) => <span key={k} className="rounded-md bg-ink-100 px-1.5 py-0.5 text-[11px] text-ink-600">{k}</span>)}</div> },
    { key: 'dur', header: 'Length', align: 'right', cell: (r) => <span className="font-mono text-xs tabular-nums text-ink-700">{formatDuration(r.durationSec)} · {r.turns} msg</span> },
  ];
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="-mx-5 -mb-5">
      <DataTable columns={columns} rows={q.data?.items} loading={q.isLoading} rowKey={(r) => r.id} onRowClick={(r) => nav(`/app/calls/${r.id}`)} empty={<EmptyState icon={MessageSquare} title="No conversations yet" description="Conversations appear here as soon as visitors talk to this widget." />} />
      {q.data && q.data.total > 0 && <Pagination page={q.data.page} pageCount={q.data.pageCount} total={q.data.total} pageSize={q.data.pageSize} onPage={setPage} />}
    </div>
  );
}

// ------------------------------------------------------------------ Pages
type DetailTab = 'setup' | 'embed' | 'live' | 'conversations';

function usePublishedAgents(enabled: boolean) {
  const agentsQ = useQuery({ queryKey: ['agents-published'], queryFn: () => api.get<{ items: { id: string; name: string; status: string; publishedVersion: number | null }[] }>('/agents'), enabled });
  const published = useMemo(() => (agentsQ.data?.items ?? []).filter((a) => a.publishedVersion && a.status !== 'archived').map((a) => ({ id: a.id, name: a.name })), [agentsQ.data]);
  return { published, loading: agentsQ.isLoading };
}

/** Full-page "New widget" form (replaces the old modal) at /app/widgets/new. */
export function NewWidget() {
  const { can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { published, loading } = usePublishedAgents(can('agents.view'));
  const [form, setForm] = useState<WidgetForm>(DEFAULT_FORM);
  // Pre-select the first published agent once the list arrives (unless the user already chose one).
  useEffect(() => {
    if (!form.agentId && published[0]) setForm((f) => ({ ...f, agentId: published[0]!.id }));
  }, [published]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = useMutation({
    mutationFn: (f: WidgetForm) => api.post<Widget>('/widgets', f),
    onSuccess: (w) => {
      toast.success('Widget created — copy the embed snippet to your site');
      qc.invalidateQueries({ queryKey: ['widgets'] });
      nav(`/app/widgets?widget=${w.id}&tab=embed`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('widgets.manage')) return <PermissionDenied what="website widgets" />;
  const back = () => nav('/app/widgets');
  const submit = () => {
    const err = validate(form);
    if (err) return toast.error(err);
    create.mutate(form);
  };

  return (
    <div>
      <div className="mb-3">
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={back}>
          Back to widgets
        </Button>
      </div>
      <PageHeader
        breadcrumbs={[{ label: 'Website widget', to: '/app/widgets' }, { label: 'New widget' }]}
        title="New website widget"
        description="Pick the agent, restrict it to your domains and match your brand."
      />
      <Card>
        {loading ? <Skeleton className="h-96" /> : <WidgetEditor form={form} setForm={setForm} agents={published} />}
        <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-4">
          <Button variant="outline" onClick={back}>
            Cancel
          </Button>
          <Button icon={Plus} loading={create.isPending} onClick={submit}>
            Create widget
          </Button>
        </div>
      </Card>
    </div>
  );
}

export default function Widgets() {
  const { can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const manage = can('widgets.manage');
  const list = useQuery({ queryKey: ['widgets'], queryFn: () => api.get<{ items: Widget[] }>('/widgets'), enabled: can('agents.view') });
  const { published } = usePublishedAgents(can('agents.view'));
  const [params, setParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(params.get('widget'));
  const [tab, setTab] = useState<DetailTab>((params.get('tab') as DetailTab) || 'setup');
  const [form, setForm] = useState<WidgetForm | null>(null);
  // Arriving from the New widget page: open that widget once, then clean the URL.
  useEffect(() => {
    if (params.has('widget') || params.has('tab')) setParams({}, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const items = list.data?.items ?? [];
  const selected = items.find((w) => w.id === selectedId) ?? items[0] ?? null;
  useEffect(() => {
    if (selected) setForm(toForm(selected));
    // Reset the editor only when switching widgets or after a save refreshes the row.
  }, [selected?.id, selected?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const invalidate = () => qc.invalidateQueries({ queryKey: ['widgets'] });
  const save = useMutation({
    mutationFn: (f: WidgetForm) => api.patch<Widget>(`/widgets/${selected!.id}`, f),
    onSuccess: () => {
      toast.success('Widget saved');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const regen = useMutation({
    mutationFn: () => api.post<Widget>(`/widgets/${selected!.id}/regenerate-key`),
    onSuccess: () => {
      toast.success('New key generated — update the snippet on your site');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/widgets/${id}`),
    onSuccess: () => {
      toast.success('Widget deleted');
      setSelectedId(null);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('agents.view')) return <PermissionDenied what="website widgets" />;

  const dirty = !!(selected && form && JSON.stringify(form) !== JSON.stringify(toForm(selected)));
  const startCreate = () => nav('/app/widgets/new');

  return (
    <div>
      <PageHeader
        title="Website voice widget"
        description="Let visitors talk to your AI agents right from your website — voice in the browser, with typing as a fallback. Conversations land in Calls with transcripts, insights and lead scores."
        actions={
          manage && (
            <Button icon={Plus} onClick={startCreate}>
              New widget
            </Button>
          )
        }
      />

      {list.isError ? (
        <Card>
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </Card>
      ) : list.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
      ) : !items.length ? (
        <Card>
          <EmptyState
            icon={Globe}
            title="No widgets yet"
            description="Create a widget, pick the agent that should answer, then paste one line of HTML into your website."
            action={
              manage && (
                <Button icon={Plus} onClick={startCreate}>
                  Create your first widget
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setSelectedId(w.id)}
                aria-pressed={selected?.id === w.id}
                className={cn('vp-card min-w-0 p-4 text-left transition hover:border-brand-300', selected?.id === w.id && 'ring-2 ring-brand-500')}
              >
                <div className="flex items-start gap-3">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: w.appearance.primaryColor }}>
                    <Mic size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-ink-900">{w.name}</span>
                      {w.isActive ? <Badge tone="green" dot>Active</Badge> : <Badge tone="gray">Off</Badge>}
                    </div>
                    <div className="truncate text-xs text-ink-500">{w.agentName ?? 'Agent removed'}</div>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {w.allowedDomains.length ? (
                    w.allowedDomains.slice(0, 2).map((d) => (
                      <span key={d} className="max-w-full truncate rounded-md bg-ink-100 px-1.5 py-0.5 text-[11px] text-ink-600">
                        {d}
                      </span>
                    ))
                  ) : (
                    <Badge tone="amber" icon={AlertTriangle}>
                      Any website
                    </Badge>
                  )}
                  {w.allowedDomains.length > 2 && <span className="text-[11px] text-ink-500">+{w.allowedDomains.length - 2}</span>}
                  {w.warnings.includes('agent_unpublished') && <Badge tone="red">Agent not published</Badge>}
                </div>
                <div className="mt-3 flex items-center justify-between text-xs text-ink-500">
                  <span>
                    <b className="text-ink-800">{w.stats?.last30 ?? 0}</b> conversations · 30d
                  </span>
                  <span>{w.conversationCount} all-time</span>
                </div>
              </button>
            ))}
          </div>

          {selected && form && (
            <Card>
              <CardHeader
                icon={Globe}
                title={selected.name}
                description={`Updated ${fmtRelative(selected.updatedAt)} · ${selected.conversationCount} conversations`}
                actions={
                  manage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Trash2}
                      onClick={async () => {
                        if (await confirm({ title: `Delete “${selected.name}”?`, message: 'The snippet stops working on every site immediately. Past conversations stay in Calls.', confirmLabel: 'Delete widget', tone: 'danger' })) remove.mutate(selected.id);
                      }}
                    >
                      Delete
                    </Button>
                  )
                }
              />
              <Tabs
                className="mb-5"
                value={tab}
                onChange={(t) => setTab(t as DetailTab)}
                tabs={[
                  { id: 'setup', label: 'Setup', icon: Settings2 },
                  { id: 'embed', label: 'Embed', icon: Code2 },
                  { id: 'live', label: 'Try it live', icon: Play },
                  ...(can('calls.view') ? [{ id: 'conversations', label: 'Conversations', icon: MessageSquare, count: selected.conversationCount }] : []),
                ]}
              />
              {tab === 'setup' && (
                <div className="space-y-5">
                  <WidgetEditor form={form} setForm={setForm} agents={published.some((p) => p.id === form.agentId) ? published : [...published, { id: form.agentId, name: `${selected.agentName ?? 'Current agent'}${selected.agentPublished ? '' : ' (unpublished)'}` }]} readOnly={!manage} />
                  {manage && (
                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-4">
                      {dirty && <span className="mr-auto text-xs text-amber-700">Unsaved changes</span>}
                      <Button variant="outline" disabled={!dirty} onClick={() => setForm(toForm(selected))}>
                        Discard
                      </Button>
                      <Button
                        icon={Save}
                        loading={save.isPending}
                        disabled={!dirty}
                        onClick={() => {
                          const err = validate(form);
                          if (err) return toast.error(err);
                          save.mutate(form);
                        }}
                      >
                        Save changes
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {tab === 'embed' && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-600">Paste this snippet just before the closing <code className="rounded bg-ink-100 px-1">&lt;/body&gt;</code> tag on every page where the assistant should appear.</p>
                  <div className="relative">
                    <pre className="vp-scroll overflow-x-auto rounded-xl bg-ink-950 p-4 pr-4 text-[12.5px] leading-relaxed text-brand-100">
                      <code>{snippet(selected.publicKey)}</code>
                    </pre>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyButton text={snippet(selected.publicKey)} label="Copy snippet" />
                    <CopyButton text={selected.publicKey} label="Copy key" />
                    {manage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={RefreshCw}
                        loading={regen.isPending}
                        onClick={async () => {
                          if (await confirm({ title: 'Regenerate the public key?', message: 'The current snippet stops working right away. You will need to update it on your website.', confirmLabel: 'Regenerate', tone: 'danger' })) regen.mutate();
                        }}
                      >
                        Regenerate key
                      </Button>
                    )}
                  </div>
                  {selected.allowedDomains.length ? (
                    <Callout tone="green" icon={ShieldCheck} title="Origin protection on">
                      Requests are only accepted from: {selected.allowedDomains.join(', ')}.
                    </Callout>
                  ) : (
                    <Callout tone="amber" icon={AlertTriangle} title="Any website can use this key">
                      Add your domain under Setup → Allowed websites.
                    </Callout>
                  )}
                  <ul className="grid gap-2 text-xs text-ink-600 sm:grid-cols-2">
                    <li className="rounded-xl bg-ink-50 p-3">The public key only identifies the widget. Sessions use short-lived signed tokens and are limited per visitor.</li>
                    <li className="rounded-xl bg-ink-50 p-3">Optional attributes: <code>data-open="true"</code> opens the panel on load; <code>data-target="#id"</code> renders inline inside an element.</li>
                  </ul>
                </div>
              )}
              {tab === 'live' && <LivePreview key={selected.id + selected.publicKey} widget={selected} />}
              {tab === 'conversations' && can('calls.view') && <Conversations widget={selected} />}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
