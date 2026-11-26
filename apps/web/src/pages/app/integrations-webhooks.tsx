import { useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, FileText, Filter, GitBranch, MoreHorizontal, Pencil, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook, X, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { WEBHOOK_EVENTS, WEBHOOK_EVENT_DESCRIPTIONS, type WebhookEvent } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime, fmtRelative } from '../../lib/format';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  Drawer,
  Dropdown,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  Modal,
  Pagination,
  Select,
  Skeleton,
  StatRow,
  StatusBadge,
  Switch,
  useConfirm,
} from '../../components/ui';
import { JsonBlock, SecretOnceModal } from './integrations-shared';

interface Endpoint {
  id: string;
  url: string;
  description: string;
  enabledEvents: string[];
  isActive: boolean;
  failureCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
  filters?: EndpointFilters | null;
}
interface EndpointFilters {
  formIds?: string[];
  nodeIds?: string[];
  agentIds?: string[];
}
interface Option {
  id: string;
  name: string;
}
interface Delivery {
  id: string;
  endpointId: string;
  url: string;
  eventId: string;
  eventType: string;
  status: string;
  attemptCount: number;
  responseStatus: number | null;
  error: string | null;
  replayOf: string | null;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  createdAt: string;
  payload: unknown;
  responseBody: string | null;
}

const EVENT_GROUPS = WEBHOOK_EVENTS.reduce<Record<string, WebhookEvent[]>>((acc, e) => {
  const g = e.split('.')[0]!;
  (acc[g] ??= []).push(e);
  return acc;
}, {});

/** Agents for the filter picker. */
function useAgentOptions(enabled = true) {
  return useQuery({
    queryKey: ['webhook-filter-agents'],
    queryFn: () => api.get<{ items: Option[] }>('/agents'),
    select: (d) => (d.items ?? []).map((a) => ({ id: a.id, name: a.name })),
    staleTime: 60_000,
    enabled,
  });
}
/** Forms for the filter picker — the forms module may be unavailable, so failures resolve to an empty list (never an error state). */
function useFormOptions(enabled = true) {
  return useQuery({
    queryKey: ['webhook-filter-forms'],
    queryFn: () => api.get<{ items: Option[] }>('/forms').catch(() => ({ items: [] as Option[] })),
    select: (d) => (Array.isArray(d?.items) ? d.items : []).filter((f) => f && f.id).map((f) => ({ id: f.id, name: f.name || f.id })),
    staleTime: 60_000,
    retry: false,
    enabled,
  });
}

function hasFilters(f: EndpointFilters | null | undefined) {
  return !!(f?.agentIds?.length || f?.formIds?.length || f?.nodeIds?.length);
}

function MultiPicker({ label, icon: Icon, options, value, onChange, loading, emptyNote }: { label: string; icon: LucideIcon; options: Option[]; value: string[]; onChange: (v: string[]) => void; loading?: boolean; emptyNote: string }) {
  // Keep selected ids that no longer resolve (deleted agent/form) visible so they can be removed.
  const unknown = value.filter((id) => !options.some((o) => o.id === id));
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink-700">
        <Icon size={14} className="text-ink-400" aria-hidden />
        {label}
        {value.length > 0 && <span className="text-xs font-normal text-ink-500">({value.length} selected)</span>}
      </legend>
      {loading ? (
        <Skeleton className="h-20" />
      ) : options.length === 0 && unknown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-ink-200 px-3 py-2.5 text-xs text-ink-500">{emptyNote}</p>
      ) : (
        <div className="vp-scroll max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-ink-200 bg-white p-2.5">
          {options.map((o) => (
            <div key={o.id} className="min-w-0">
              <Checkbox checked={value.includes(o.id)} onChange={(on) => onChange(on ? [...value, o.id] : value.filter((x) => x !== o.id))} label={<span className="break-all">{o.name}</span>} />
            </div>
          ))}
          {unknown.map((id) => (
            <div key={id} className="min-w-0">
              <Checkbox checked onChange={() => onChange(value.filter((x) => x !== id))} label={<span className="break-all font-mono text-xs text-ink-500">{id} (not found)</span>} />
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function ChipInput({ id, value, onChange, placeholder }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const next = [...value];
    for (const p of parts) if (!next.includes(p)) next.push(p);
    onChange(next.slice(0, 50));
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1));
  };
  return (
    <div>
      <div className="flex gap-2">
        <Input id={id} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={add} placeholder={placeholder} className="font-mono" />
        <Button type="button" variant="outline" onClick={add} disabled={!draft.trim()}>
          Add
        </Button>
      </div>
      {value.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {value.map((v) => (
            <li key={v} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-ink-100 py-0.5 pl-2 pr-0.5 font-mono text-xs text-ink-700">
              <span className="break-all">{v}</span>
              <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))} className="rounded-md p-0.5 text-ink-400 hover:bg-ink-200 hover:text-ink-800">
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FiltersEditor({ value, onChange }: { value: EndpointFilters; onChange: (v: EndpointFilters) => void }) {
  const agents = useAgentOptions();
  const forms = useFormOptions();
  const showFormPicker = (forms.data?.length ?? 0) > 0 || (value.formIds?.length ?? 0) > 0;
  return (
    <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
            <Filter size={14} aria-hidden /> Filters
          </div>
          <p className="text-xs text-ink-500">Only deliver events that match every filter you set. Leave all empty to receive every selected event.</p>
        </div>
        {hasFilters(value) && (
          <button type="button" className="text-xs font-medium text-ink-500 hover:underline" onClick={() => onChange({ agentIds: [], formIds: [], nodeIds: [] })}>
            Clear filters
          </button>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <MultiPicker
          label="Agents"
          icon={Bot}
          options={agents.data ?? []}
          loading={agents.isLoading}
          value={value.agentIds ?? []}
          onChange={(agentIds) => onChange({ ...value, agentIds })}
          emptyNote={agents.error ? 'Agents could not be loaded.' : 'No agents in this workspace yet.'}
        />
        {forms.isLoading ? (
          <Skeleton className="h-20" />
        ) : showFormPicker ? (
          <MultiPicker label="Forms" icon={FileText} options={forms.data ?? []} value={value.formIds ?? []} onChange={(formIds) => onChange({ ...value, formIds })} emptyNote="No forms available." />
        ) : (
          <div className="min-w-0">
            <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink-700">
              <FileText size={14} className="text-ink-400" aria-hidden /> Forms
            </div>
            <p className="rounded-xl border border-dashed border-ink-200 px-3 py-2.5 text-xs text-ink-500">No forms available.</p>
          </div>
        )}
      </div>
      <div className="mt-4">
        <label htmlFor="webhook-node-ids" className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink-700">
          <GitBranch size={14} className="text-ink-400" aria-hidden /> Flow node IDs
        </label>
        <ChipInput id="webhook-node-ids" value={value.nodeIds ?? []} onChange={(nodeIds) => onChange({ ...value, nodeIds })} placeholder="e.g. node_qualify" />
        <p className="mt-1.5 text-xs text-ink-500">Press Enter or comma to add. Matches the flow node that produced the event.</p>
      </div>
    </div>
  );
}

function FilterBadges({ filters, agents, forms }: { filters: EndpointFilters | null | undefined; agents: Option[]; forms: Option[] }) {
  if (!filters || !hasFilters(filters)) return null;
  const name = (list: Option[], id: string) => list.find((o) => o.id === id)?.name ?? `${id.slice(0, 8)}…`;
  const chip = 'max-w-full !whitespace-normal break-all';
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400">
        <Filter size={11} aria-hidden /> Only
      </span>
      {filters.agentIds?.map((id) => (
        <Badge key={`a${id}`} tone="brand" icon={Bot} className={chip}>
          {name(agents, id)}
        </Badge>
      ))}
      {filters.formIds?.map((id) => (
        <Badge key={`f${id}`} tone="cyan" icon={FileText} className={chip}>
          {name(forms, id)}
        </Badge>
      ))}
      {filters.nodeIds?.map((id) => (
        <Badge key={`n${id}`} tone="amber" icon={GitBranch} className={`${chip} font-mono`}>
          {id}
        </Badge>
      ))}
    </div>
  );
}

function EndpointModal({ open, onClose, endpoint, onCreated }: { open: boolean; onClose: () => void; endpoint: Endpoint | null; onCreated: (secret: string) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(endpoint?.url ?? '');
  const [description, setDescription] = useState(endpoint?.description ?? '');
  const [events, setEvents] = useState<string[]>(endpoint?.enabledEvents ?? ['call.completed', 'lead.qualified']);
  const [active, setActive] = useState(endpoint?.isActive ?? true);
  const [filters, setFilters] = useState<EndpointFilters>({ agentIds: endpoint?.filters?.agentIds ?? [], formIds: endpoint?.filters?.formIds ?? [], nodeIds: endpoint?.filters?.nodeIds ?? [] });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const cleanFilters: EndpointFilters = {};
      if (filters.agentIds?.length) cleanFilters.agentIds = filters.agentIds;
      if (filters.formIds?.length) cleanFilters.formIds = filters.formIds;
      if (filters.nodeIds?.length) cleanFilters.nodeIds = filters.nodeIds;
      const body = { url: url.trim(), description, enabledEvents: events, isActive: active, filters: cleanFilters };
      return endpoint ? api.patch(`/webhook-endpoints/${endpoint.id}`, body) : api.post<{ secret: string }>('/webhook-endpoints', body);
    },
    onSuccess: (res: any) => {
      qc.invalidateQueries({ queryKey: ['webhook-endpoints'] });
      qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(endpoint ? 'Endpoint updated' : 'Endpoint created');
      onClose();
      if (!endpoint && res?.secret) onCreated(res.secret);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const toggle = (e: string) => setEvents((cur) => (cur.includes(e) ? cur.filter((x) => x !== e) : [...cur, e]));
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={Webhook}
      title={endpoint ? 'Edit webhook endpoint' : 'Add webhook endpoint'}
      description="VoxPilot sends signed HTTPS POST requests for the events you choose."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!url || !events.length} onClick={() => save.mutate()}>
            {endpoint ? 'Save changes' : 'Create endpoint'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Endpoint URL" required hint="Must be publicly reachable. Private, loopback and cloud-metadata addresses are rejected." error={error}>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://crm.example.com/hooks/voxpilot" invalid={!!error} />
        </Field>
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. HubSpot sync" />
        </Field>
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-ink-700">Events ({events.length})</span>
            <div className="flex gap-2 text-xs font-medium">
              <button type="button" className="text-brand-700 hover:underline" onClick={() => setEvents([...WEBHOOK_EVENTS])}>
                Select all
              </button>
              <button type="button" className="text-ink-500 hover:underline" onClick={() => setEvents([])}>
                Clear
              </button>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(EVENT_GROUPS).map(([group, list]) => (
              <div key={group} className="rounded-xl border border-ink-200 p-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-400">{group.replace('_', ' ')}</div>
                <div className="space-y-1.5">
                  {list.map((e) => (
                    <div key={e} title={WEBHOOK_EVENT_DESCRIPTIONS[e]}>
                      <Checkbox checked={events.includes(e)} onChange={() => toggle(e)} label={<span className="font-mono text-xs">{e}</span>} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <FiltersEditor value={filters} onChange={setFilters} />
        <Switch checked={active} onChange={setActive} label="Active" description="Inactive endpoints keep their configuration but receive no deliveries." />
      </div>
    </Modal>
  );
}

function DeliveryDrawer({ delivery, onClose, canManage }: { delivery: Delivery | null; onClose: () => void; canManage: boolean }) {
  const qc = useQueryClient();
  const replay = useMutation({
    mutationFn: (id: string) => api.post(`/webhook-deliveries/${id}/replay`, {}, { 'Idempotency-Key': crypto.randomUUID() }),
    onSuccess: () => {
      toast.success('Replay queued');
      setTimeout(() => qc.invalidateQueries({ queryKey: ['webhook-deliveries'] }), 1500);
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Drawer
      open={!!delivery}
      onClose={onClose}
      title={delivery?.eventType}
      description={delivery && <span className="font-mono text-xs">{delivery.id}</span>}
      footer={
        canManage && delivery ? (
          <Button icon={RotateCcw} loading={replay.isPending} onClick={() => replay.mutate(delivery.id)}>
            Replay delivery
          </Button>
        ) : undefined
      }
    >
      {delivery && (
        <div className="space-y-5">
          <div className="rounded-xl border border-ink-200 px-4">
            <StatRow label="Status" value={<StatusBadge status={delivery.status} />} />
            <StatRow label="Endpoint" value={<span className="break-all font-mono text-xs">{delivery.url}</span>} />
            <StatRow label="Attempts" value={delivery.attemptCount} />
            <StatRow label="Response" value={delivery.responseStatus ?? '—'} />
            <StatRow label="Created" value={fmtDateTime(delivery.createdAt)} />
            <StatRow label="Last attempt" value={fmtDateTime(delivery.lastAttemptAt)} />
            {delivery.nextAttemptAt && <StatRow label="Next retry" value={fmtDateTime(delivery.nextAttemptAt)} />}
            {delivery.replayOf && <StatRow label="Replay of" value={<span className="font-mono text-xs">{delivery.replayOf.slice(0, 8)}…</span>} />}
          </div>
          {delivery.error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{delivery.error}</div>}
          <div>
            <div className="mb-2 text-sm font-semibold text-ink-900">Request payload</div>
            <JsonBlock value={delivery.payload} />
          </div>
          <div>
            <div className="mb-2 text-sm font-semibold text-ink-900">Response body</div>
            {delivery.responseBody ? <JsonBlock value={delivery.responseBody} /> : <p className="text-sm text-ink-500">No response body recorded.</p>}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export function WebhooksTab() {
  const { can } = useAuth();
  const canManage = can('integrations.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Endpoint | null | 'new'>(null);
  const [secret, setSecret] = useState<{ title: string; value: string } | null>(null);
  const [page, setPage] = useState(1);
  const [endpointFilter, setEndpointFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selected, setSelected] = useState<Delivery | null>(null);

  const endpoints = useQuery({ queryKey: ['webhook-endpoints'], queryFn: () => api.get<{ items: Endpoint[] }>('/webhook-endpoints') });
  // Resolve agent / form names for filter badges only when some endpoint actually uses them.
  const anyAgentFilter = !!endpoints.data?.items.some((e) => e.filters?.agentIds?.length);
  const anyFormFilter = !!endpoints.data?.items.some((e) => e.filters?.formIds?.length);
  const agentOptions = useAgentOptions(anyAgentFilter);
  const formOptions = useFormOptions(anyFormFilter);
  const deliveries = useQuery({
    queryKey: ['webhook-deliveries', page, endpointFilter, statusFilter],
    queryFn: () => api.get<Paged<Delivery>>('/webhook-deliveries', { page, pageSize: 15, endpointId: endpointFilter, status: statusFilter }),
    refetchInterval: 15_000,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['webhook-endpoints'] });
    qc.invalidateQueries({ queryKey: ['webhook-deliveries'] });
  };
  const toggle = useMutation({
    mutationFn: (e: Endpoint) => api.patch(`/webhook-endpoints/${e.id}`, { isActive: !e.isActive }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const act = async (fn: () => Promise<unknown>, success: string) => {
    try {
      await fn();
      toast.success(success);
      invalidate();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="space-y-6">
      <Card padded={false}>
        <div className="p-5 pb-0">
          <CardHeader
            title="Webhook endpoints"
            description="Every request is signed with HMAC-SHA256 in the VoxPilot-Signature header and retried with exponential backoff."
            icon={Webhook}
            actions={
              canManage && (
                <Button icon={Plus} onClick={() => setEditing('new')}>
                  Add endpoint
                </Button>
              )
            }
          />
        </div>
        {endpoints.isLoading ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : endpoints.error ? (
          <ErrorState error={endpoints.error} onRetry={() => endpoints.refetch()} />
        ) : !endpoints.data?.items.length ? (
          <EmptyState icon={Webhook} title="No webhook endpoints yet" description="Send call outcomes, qualified leads and appointments to your CRM or automation tools in real time." action={canManage && <Button icon={Plus} onClick={() => setEditing('new')}>Add your first endpoint</Button>} />
        ) : (
          <ul className="divide-y divide-ink-100 border-t border-ink-100">
            {endpoints.data.items.map((e) => (
              <li key={e.id} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all font-mono text-sm font-medium text-ink-900">{e.url}</span>
                    {e.isActive ? <Badge tone="green" dot>Active</Badge> : <Badge tone="gray" dot>Inactive</Badge>}
                    {e.failureCount > 0 && <Badge tone="red">{e.failureCount} consecutive failures</Badge>}
                  </div>
                  {e.description && <p className="mt-0.5 text-sm text-ink-500">{e.description}</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {e.enabledEvents.map((ev) => (
                      <span key={ev} className="rounded-md bg-ink-100 px-1.5 py-0.5 font-mono text-[11px] text-ink-600">
                        {ev}
                      </span>
                    ))}
                  </div>
                  <FilterBadges filters={e.filters} agents={agentOptions.data ?? []} forms={formOptions.data ?? []} />
                  <p className="mt-1.5 text-xs text-ink-400">Last delivery {e.lastDeliveryAt ? fmtRelative(e.lastDeliveryAt) : 'never'} · created {fmtRelative(e.createdAt)}</p>
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Switch size="sm" checked={e.isActive} onChange={() => toggle.mutate(e)} />
                    <Button size="sm" variant="outline" icon={Send} onClick={() => act(() => api.post(`/webhook-endpoints/${e.id}/test`), 'Test event queued — check deliveries below')}>
                      Test
                    </Button>
                    <Dropdown
                      trigger={<IconButton icon={MoreHorizontal} label="Endpoint actions" />}
                      items={[
                        { label: 'Edit', icon: Pencil, onClick: () => setEditing(e) },
                        {
                          label: 'Rotate signing secret',
                          icon: RefreshCw,
                          onClick: async () => {
                            if (!(await confirm({ title: 'Rotate signing secret?', message: 'The current secret stops working immediately. Update your receiver with the new secret.', confirmLabel: 'Rotate' }))) return;
                            try {
                              const r = await api.post<{ secret: string }>(`/webhook-endpoints/${e.id}/rotate-secret`);
                              setSecret({ title: 'New signing secret', value: r.secret });
                            } catch (err) {
                              toast.error(errorMessage(err));
                            }
                          },
                        },
                        { divider: true, label: '' },
                        {
                          label: 'Delete',
                          icon: Trash2,
                          danger: true,
                          onClick: async () => {
                            if (await confirm({ title: 'Delete endpoint?', message: 'Pending deliveries to this endpoint will be discarded.', confirmLabel: 'Delete', tone: 'danger' }))
                              act(() => api.delete(`/webhook-endpoints/${e.id}`), 'Endpoint deleted');
                          },
                        },
                      ]}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card padded={false}>
        <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-[15px] font-semibold text-ink-900">Delivery history</h3>
            <p className="text-sm text-ink-500">Failed deliveries retry up to 6 times. Replays are idempotent per request.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Select
              value={endpointFilter}
              onChange={(e) => {
                setEndpointFilter(e.target.value);
                setPage(1);
              }}
              className="sm:!w-48"
              aria-label="Filter by endpoint"
            >
              <option value="">All endpoints</option>
              {endpoints.data?.items.map((e) => (
                <option key={e.id} value={e.id}>
                  {(() => { try { return new URL(e.url).hostname; } catch { return e.url; } })()}
                </option>
              ))}
            </Select>
            <Select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="sm:!w-36"
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="succeeded">Succeeded</option>
              <option value="retrying">Retrying</option>
              <option value="failed">Failed</option>
              <option value="pending">Pending</option>
            </Select>
          </div>
        </div>
        {deliveries.error ? (
          <ErrorState error={deliveries.error} onRetry={() => deliveries.refetch()} />
        ) : (
          <>
            <DataTable
              rows={deliveries.data?.items}
              loading={deliveries.isLoading}
              rowKey={(d) => d.id}
              onRowClick={setSelected}
              empty={<EmptyState icon={Send} title="No deliveries yet" description="Deliveries appear here as events fire." />}
              columns={[
                { key: 'event', header: 'Event', cell: (d) => <span className="font-mono text-xs font-medium text-ink-900">{d.eventType}</span> },
                { key: 'status', header: 'Status', cell: (d) => <StatusBadge status={d.status} /> },
                { key: 'endpoint', header: 'Endpoint', cell: (d) => <span className="block max-w-[220px] truncate text-xs text-ink-500">{d.url}</span> },
                { key: 'attempts', header: 'Attempts', align: 'center', cell: (d) => d.attemptCount },
                { key: 'code', header: 'Response', cell: (d) => (d.responseStatus ? <Badge tone={d.responseStatus < 300 ? 'green' : 'red'}>{d.responseStatus}</Badge> : <span className="text-ink-400">—</span>) },
                { key: 'error', header: 'Error', cell: (d) => <span className="block max-w-[220px] truncate text-xs text-red-600">{d.error ?? ''}</span> },
                { key: 'time', header: 'Time', cell: (d) => <span className="whitespace-nowrap text-xs">{fmtDateTime(d.lastAttemptAt ?? d.createdAt)}</span> },
              ]}
            />
            {deliveries.data && <Pagination page={page} pageCount={deliveries.data.pageCount} total={deliveries.data.total} pageSize={15} onPage={setPage} />}
          </>
        )}
      </Card>

      {editing && <EndpointModal open onClose={() => setEditing(null)} endpoint={editing === 'new' ? null : editing} onCreated={(s) => setSecret({ title: 'Webhook signing secret', value: s })} />}
      <SecretOnceModal open={!!secret} onClose={() => setSecret(null)} title={secret?.title ?? ''} secret={secret?.value ?? null} description="Use this secret to verify the VoxPilot-Signature header on every request." />
      <DeliveryDrawer delivery={selected} onClose={() => setSelected(null)} canManage={canManage} />
    </div>
  );
}
