import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, History, MoreHorizontal, Pencil, Play, Plus, Trash2, Workflow as WorkflowIcon, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import {
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
  WEBHOOK_EVENT_DESCRIPTIONS,
  WORKFLOW_ACTIONS,
  WORKFLOW_ACTION_LABELS,
  WORKFLOW_CONDITION_FIELDS,
  WORKFLOW_CONDITION_OPS,
  WORKFLOW_TRIGGERS,
  WORKFLOW_TRIGGER_LABELS,
  SHEET_COLUMN_SUGGESTIONS,
  templateVariableCount,
  type WorkflowActionType,
  type WorkflowConditionOp,
} from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Drawer, Dropdown, EmptyState, ErrorState, Field, IconButton, Input, Segmented, Select, Skeleton, StatusBadge, Switch, Textarea, useConfirm } from '../../components/ui';
import { JsonBlock } from './integrations-shared';

interface Condition {
  field: string;
  op: WorkflowConditionOp;
  value?: string | number | boolean;
}
interface Action {
  type: WorkflowActionType;
  config: Record<string, any>;
}
interface Workflow {
  id: string;
  name: string;
  description: string;
  trigger: string;
  isActive: boolean;
  version: number;
  definition: { match: 'all' | 'any'; conditions: Condition[]; actions: Action[] };
  updatedAt: string;
  stats: { total: number; succeeded: number; failed: number; lastRunAt: string | null };
}

const OP_LABELS: Record<WorkflowConditionOp, string> = { eq: 'equals', neq: 'does not equal', gt: 'is greater than', gte: 'is at least', lt: 'is less than', lte: 'is at most', contains: 'contains', exists: 'is set' };

const DEFAULT_CONFIG: Record<WorkflowActionType, Record<string, any>> = {
  send_webhook: { url: '' },
  create_task: { title: 'Follow up with {{name}}', dueInHours: 24, taskType: 'follow_up' },
  update_lead_stage: { stage: 'qualified' },
  add_tag: { tag: '' },
  add_to_suppression: { reason: 'Requested do-not-call' },
  send_whatsapp: { templateId: '', templateVars: [], body: '' },
  append_google_sheet: { spreadsheetId: '', sheetName: 'Sheet1', columns: [{ header: 'Date', path: '$event.createdAt' }, { header: 'Name', path: 'contact.firstName' }, { header: 'Phone', path: 'contact.phone' }] },
};

interface WaTemplateOption {
  id: string;
  name: string;
  language: string;
  status: string;
  body: string;
  variableCount: number;
}

function WhatsAppActionConfig({ config: c, onChange }: { config: Record<string, any>; onChange: (c: Record<string, any>) => void }) {
  const templates = useQuery({ queryKey: ['wa-templates'], queryFn: () => api.get<{ items: WaTemplateOption[] }>('/whatsapp/templates'), staleTime: 10_000 });
  const [mode, setMode] = useState<'template' | 'text'>(c.templateId || !c.body ? 'template' : 'text');
  const tpl = templates.data?.items.find((t) => t.id === c.templateId);
  const count = tpl ? tpl.variableCount || templateVariableCount(tpl.body) : 0;
  const vars: string[] = Array.isArray(c.templateVars) ? c.templateVars : [];
  return (
    <div className="space-y-2">
      <Segmented
        size="sm"
        value={mode}
        onChange={(m) => {
          setMode(m);
          onChange(m === 'template' ? { templateId: '', templateVars: [], body: '' } : { templateId: '', templateVars: [], body: 'Thanks {{first_name}}! ' });
        }}
        options={[
          { value: 'template', label: 'Approved template' },
          { value: 'text', label: 'Free text (24h window)' },
        ]}
      />
      {mode === 'template' ? (
        <>
          <Select
            value={c.templateId ?? ''}
            onChange={(e) => {
              const t = templates.data?.items.find((x) => x.id === e.target.value);
              const n = t ? t.variableCount || templateVariableCount(t.body) : 0;
              onChange({ templateId: e.target.value, templateVars: Array.from({ length: n }, (_, i) => vars[i] ?? (i === 0 ? '{{first_name}}' : '')), body: '' });
            }}
            aria-label="WhatsApp template"
          >
            <option value="">{templates.isLoading ? 'Loading templates…' : 'Choose a template…'}</option>
            {templates.data?.items.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.language}){t.status !== 'approved' ? ` — ${t.status}` : ''}
              </option>
            ))}
          </Select>
          {templates.data && !templates.data.items.length && <p className="text-xs text-ink-500">No WhatsApp templates yet — create one under WhatsApp → Templates.</p>}
          {tpl && tpl.status !== 'approved' && <p className="text-xs text-amber-700">This template is {tpl.status}; runs will fail until it is approved.</p>}
          {tpl && <p className="whitespace-pre-wrap break-words rounded-lg bg-white px-2.5 py-1.5 text-xs text-ink-600 ring-1 ring-ink-200">{tpl.body}</p>}
          {count > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {Array.from({ length: count }, (_, i) => (
                <Input
                  key={i}
                  value={vars[i] ?? ''}
                  onChange={(e) => onChange({ ...c, templateVars: Array.from({ length: count }, (_, j) => (j === i ? e.target.value : (vars[j] ?? ''))) })}
                  placeholder={i === 0 ? '{{first_name}}' : '{{startsAt}}'}
                  aria-label={`Value for {{${i + 1}}}`}
                />
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <Textarea rows={3} value={c.body ?? ''} maxLength={4096} onChange={(e) => onChange({ templateId: '', templateVars: [], body: e.target.value })} aria-label="WhatsApp message" />
          <p className="text-xs text-amber-700">Free text only sends if the contact messaged you in the last 24 hours (e.g. on “WhatsApp message received”). Otherwise the run fails — use a template.</p>
        </>
      )}
      <p className="text-xs text-ink-500">Sent to the event’s contact. Suppressed contacts and revoked consent are always skipped with an error.</p>
    </div>
  );
}

function SheetActionConfig({ config: c, onChange }: { config: Record<string, any>; onChange: (c: Record<string, any>) => void }) {
  const columns: { header: string; path: string }[] = Array.isArray(c.columns) ? c.columns : [];
  const setCols = (cols: { header: string; path: string }[]) => onChange({ ...c, columns: cols });
  const listId = useId();
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-[1fr_150px]">
        <Input
          value={c.spreadsheetId ?? ''}
          onChange={(e) => {
            const v = e.target.value.trim();
            const m = v.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
            onChange({ ...c, spreadsheetId: m ? m[1] : v });
          }}
          placeholder="Spreadsheet URL or ID"
          aria-label="Spreadsheet ID"
        />
        <Input value={c.sheetName ?? ''} onChange={(e) => onChange({ ...c, sheetName: e.target.value })} placeholder="Sheet1" aria-label="Sheet (tab) name" />
      </div>
      <div className="text-xs font-semibold text-ink-500">Columns</div>
      <datalist id={listId}>
        {SHEET_COLUMN_SUGGESTIONS.map((s) => (
          <option key={s.path} value={s.path}>
            {s.label}
          </option>
        ))}
      </datalist>
      {columns.map((col, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
          <Input value={col.header} onChange={(e) => setCols(columns.map((x, j) => (j === i ? { ...x, header: e.target.value } : x)))} placeholder="Header" aria-label="Column header" />
          <Input list={listId} value={col.path} onChange={(e) => setCols(columns.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))} placeholder="contact.phone" aria-label="Event field" />
          <IconButton icon={X} label="Remove column" size="sm" disabled={columns.length === 1} onClick={() => setCols(columns.filter((_, j) => j !== i))} />
        </div>
      ))}
      <Button size="xs" variant="ghost" icon={Plus} disabled={columns.length >= 30} onClick={() => setCols([...columns, { header: '', path: '' }])}>
        Column
      </Button>
      <p className="text-xs text-ink-500">Appends one row per event to a sheet in your connected Google account. Fields are dot-paths from the event, e.g. contact.phone, call.disposition, $event.createdAt.</p>
    </div>
  );
}

function ActionConfig({ action, onChange }: { action: Action; onChange: (c: Record<string, any>) => void }) {
  const c = action.config;
  const set = (k: string, v: unknown) => onChange({ ...c, [k]: v });
  switch (action.type) {
    case 'send_webhook':
      return <Input value={c.url ?? ''} onChange={(e) => set('url', e.target.value)} placeholder="https://hooks.example.com/voxpilot" aria-label="Webhook URL" />;
    case 'create_task':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_110px_140px]">
          <Input value={c.title ?? ''} onChange={(e) => set('title', e.target.value)} placeholder="Call {{name}} back" aria-label="Task title" />
          <Input type="number" min={1} value={c.dueInHours ?? 24} onChange={(e) => set('dueInHours', Number(e.target.value))} aria-label="Due in hours" />
          <Select value={c.taskType ?? 'follow_up'} onChange={(e) => set('taskType', e.target.value)} aria-label="Task type">
            <option value="callback">Callback</option>
            <option value="follow_up">Follow-up</option>
            <option value="review">Review</option>
          </Select>
        </div>
      );
    case 'update_lead_stage':
      return (
        <Select value={c.stage ?? 'qualified'} onChange={(e) => set('stage', e.target.value)} aria-label="Lead stage">
          {LEAD_STAGES.map((s) => (
            <option key={s} value={s}>
              {LEAD_STAGE_LABELS[s]}
            </option>
          ))}
        </Select>
      );
    case 'add_tag':
      return <Input value={c.tag ?? ''} onChange={(e) => set('tag', e.target.value)} placeholder="hot-lead" aria-label="Tag" />;
    case 'add_to_suppression':
      return <Input value={c.reason ?? ''} onChange={(e) => set('reason', e.target.value)} placeholder="Reason" aria-label="Suppression reason" />;
    case 'send_whatsapp':
      return <WhatsAppActionConfig config={c} onChange={onChange} />;
    case 'append_google_sheet':
      return <SheetActionConfig config={c} onChange={onChange} />;
  }
}

function WorkflowBuilder({ open, onClose, workflow }: { open: boolean; onClose: () => void; workflow: Workflow | null }) {
  const qc = useQueryClient();
  const [name, setName] = useState(workflow?.name ?? '');
  const [description, setDescription] = useState(workflow?.description ?? '');
  const [trigger, setTrigger] = useState<string>(workflow?.trigger ?? 'lead.qualified');
  const [match, setMatch] = useState<'all' | 'any'>(workflow?.definition.match ?? 'all');
  const [conditions, setConditions] = useState<Condition[]>(workflow?.definition.conditions ?? []);
  const [actions, setActions] = useState<Action[]>(workflow?.definition.actions ?? [{ type: 'create_task', config: { ...DEFAULT_CONFIG.create_task } }]);
  const [isActive, setActive] = useState(workflow?.isActive ?? true);

  const save = useMutation({
    mutationFn: () => {
      const conds = conditions.map((c) => {
        if (c.op === 'exists') return { field: c.field, op: c.op };
        const raw = String(c.value ?? '');
        const v = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && !Number.isNaN(Number(raw)) && ['gt', 'gte', 'lt', 'lte'].includes(c.op) ? Number(raw) : raw;
        return { field: c.field, op: c.op, value: v };
      });
      const body = { name, description, trigger, match, conditions: conds, actions, isActive };
      return workflow ? api.patch(`/workflows/${workflow.id}`, body) : api.post('/workflows', body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workflows'] });
      qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success(workflow ? 'Workflow saved — new version created if logic changed' : 'Workflow created');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="max-w-2xl"
      title={workflow ? `Edit “${workflow.name}”` : 'New workflow'}
      description="When an event fires and conditions match, VoxPilot runs your actions in order."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={name.trim().length < 2 || !actions.length} onClick={() => save.mutate()}>
            {workflow ? 'Save workflow' : 'Create workflow'}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required className="sm:col-span-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Hot lead → follow-up task" />
          </Field>
          <Field label="Description" className="sm:col-span-2">
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this automation does and why" />
          </Field>
        </div>

        <section className="rounded-2xl border border-brand-200 bg-brand-50/40 p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-brand-800">
            <Zap size={16} /> When this happens
          </div>
          <Select value={trigger} onChange={(e) => setTrigger(e.target.value)} aria-label="Trigger event">
            {WORKFLOW_TRIGGERS.map((t) => (
              <option key={t} value={t}>
                {WORKFLOW_TRIGGER_LABELS[t] ?? t} — {WEBHOOK_EVENT_DESCRIPTIONS[t]}
              </option>
            ))}
          </Select>
        </section>

        <section className="rounded-2xl border border-ink-200 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <GitBranch size={16} className="text-brand-600" /> Only if
              <Segmented size="sm" value={match} onChange={setMatch} options={[{ value: 'all', label: 'all match' }, { value: 'any', label: 'any match' }]} />
            </div>
            <Button size="xs" variant="secondary" icon={Plus} onClick={() => setConditions((c) => [...c, { field: 'insights.leadTemperature', op: 'eq', value: 'hot' }])}>
              Condition
            </Button>
          </div>
          {!conditions.length && <p className="text-sm text-ink-500">No conditions — runs on every {trigger} event.</p>}
          <div className="space-y-2">
            {conditions.map((c, i) => (
              <div key={i} className="grid items-center gap-2 sm:grid-cols-[1fr_150px_1fr_auto]">
                <Select value={c.field} onChange={(e) => setConditions((all) => all.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))} aria-label="Field">
                  {WORKFLOW_CONDITION_FIELDS.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.label}
                    </option>
                  ))}
                </Select>
                <Select value={c.op} onChange={(e) => setConditions((all) => all.map((x, j) => (j === i ? { ...x, op: e.target.value as WorkflowConditionOp } : x)))} aria-label="Operator">
                  {WORKFLOW_CONDITION_OPS.map((o) => (
                    <option key={o} value={o}>
                      {OP_LABELS[o]}
                    </option>
                  ))}
                </Select>
                {c.op === 'exists' ? <span /> : <Input value={String(c.value ?? '')} onChange={(e) => setConditions((all) => all.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder="value" aria-label="Value" />}
                <IconButton icon={X} label="Remove condition" size="sm" onClick={() => setConditions((all) => all.filter((_, j) => j !== i))} />
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-ink-200 p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-900">
              <Play size={16} className="text-brand-600" /> Then do
            </div>
            <Button size="xs" variant="secondary" icon={Plus} onClick={() => setActions((a) => [...a, { type: 'add_tag', config: { ...DEFAULT_CONFIG.add_tag } }])}>
              Action
            </Button>
          </div>
          <ol className="space-y-3">
            {actions.map((a, i) => (
              <li key={i} className="rounded-xl bg-ink-50 p-3">
                <div className="mb-2 flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-bold text-white">{i + 1}</span>
                  <Select
                    value={a.type}
                    onChange={(e) => {
                      const type = e.target.value as WorkflowActionType;
                      setActions((all) => all.map((x, j) => (j === i ? { type, config: { ...DEFAULT_CONFIG[type] } } : x)));
                    }}
                    aria-label="Action type"
                  >
                    {WORKFLOW_ACTIONS.map((t) => (
                      <option key={t} value={t}>
                        {WORKFLOW_ACTION_LABELS[t]}
                      </option>
                    ))}
                  </Select>
                  <IconButton icon={X} label="Remove action" size="sm" disabled={actions.length === 1} onClick={() => setActions((all) => all.filter((_, j) => j !== i))} />
                </div>
                <ActionConfig action={a} onChange={(config) => setActions((all) => all.map((x, j) => (j === i ? { ...x, config } : x)))} />
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-ink-500">
            Use {'{{name}}'} in task titles to insert the contact’s name. WhatsApp messages also accept {'{{first_name}}'}, {'{{phone}}'} and event fields such as {'{{startsAt}}'} or {'{{message.body}}'}.
          </p>
          {trigger === 'call.completed' && <p className="mt-1 text-xs text-ink-500">Tip: for incoming-call workflows add the condition “Call direction (inbound / outbound) equals inbound”.</p>}
        </section>

        <Switch checked={isActive} onChange={setActive} label="Active" description="Inactive workflows keep their history but don’t run." />
        <Callout tone="blue" title="Safe by design">
          Each workflow runs at most once per event (idempotent), and workflow-triggered events can chain at most 3 levels deep to prevent infinite loops. Changing conditions or actions creates a new version.
        </Callout>
      </div>
    </Drawer>
  );
}

function RunsDrawer({ workflow, onClose }: { workflow: Workflow | null; onClose: () => void }) {
  const runs = useQuery({
    queryKey: ['workflow-runs', workflow?.id],
    queryFn: () => api.get<{ items: any[]; versions: any[] }>(`/workflows/${workflow!.id}/runs`),
    enabled: !!workflow,
    refetchInterval: 5000,
  });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Drawer open={!!workflow} onClose={onClose} width="max-w-2xl" title={workflow ? `Runs · ${workflow.name}` : ''} description="Most recent 50 executions with inputs, outputs and errors.">
      {runs.isLoading ? (
        <Skeleton className="h-40" />
      ) : runs.error ? (
        <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
      ) : (
        <div className="space-y-6">
          {!runs.data?.items.length ? (
            <EmptyState icon={History} title="No runs yet" description="Runs appear when the trigger event fires — or use Test." />
          ) : (
            <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
              {runs.data.items.map((r) => (
                <li key={r.id} className="px-4 py-3">
                  <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <StatusBadge status={r.status} />
                    <span className="text-sm text-ink-700">v{r.workflowVersion}</span>
                    <span className="ml-auto text-xs text-ink-500">{fmtDateTime(r.createdAt)}</span>
                  </button>
                  {r.error && <p className="mt-1.5 text-xs text-red-600">{r.error}</p>}
                  {open === r.id && (
                    <div className="mt-3 grid gap-3">
                      <div>
                        <div className="mb-1 text-xs font-semibold text-ink-500">Input</div>
                        <JsonBlock value={r.input} />
                      </div>
                      <div>
                        <div className="mb-1 text-xs font-semibold text-ink-500">Output</div>
                        <JsonBlock value={r.output} />
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!!runs.data?.versions.length && (
            <div>
              <h4 className="mb-2 text-sm font-semibold text-ink-900">Version history</h4>
              <ul className="space-y-2">
                {runs.data.versions.map((v) => (
                  <li key={v.id} className="flex items-center justify-between rounded-xl bg-ink-50 px-4 py-2.5 text-sm">
                    <span className="font-medium">Version {v.version}</span>
                    <span className="text-xs text-ink-500">
                      {v.definition?.conditions?.length ?? 0} conditions · {v.definition?.actions?.length ?? 0} actions · {fmtDateTime(v.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}

export function WorkflowsTab() {
  const { can } = useAuth();
  const canManage = can('workflows.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Workflow | null | 'new'>(null);
  const [runsFor, setRunsFor] = useState<Workflow | null>(null);
  const flows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<{ items: Workflow[] }>('/workflows') });
  const toggle = useMutation({
    mutationFn: (w: Workflow) => api.patch(`/workflows/${w.id}`, { isActive: !w.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['workflows'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = async (w: Workflow) => {
    try {
      await api.post(`/workflows/${w.id}/test`, {});
      toast.success('Test event fired — results appear in Runs');
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: ['workflows'] });
        qc.invalidateQueries({ queryKey: ['workflow-runs', w.id] });
      }, 2000);
      setRunsFor(w);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const remove = async (w: Workflow) => {
    if (!(await confirm({ title: `Delete “${w.name}”?`, message: 'Its run history will be deleted too.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    try {
      await api.delete(`/workflows/${w.id}`);
      qc.invalidateQueries({ queryKey: ['workflows'] });
      toast.success('Workflow deleted');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Card padded={false}>
      <div className="p-5 pb-0">
        <CardHeader icon={WorkflowIcon} title="Workflow automation" description="Turn call outcomes into tasks, tags, pipeline moves and webhooks — automatically." actions={canManage && <Button icon={Plus} onClick={() => setEditing('new')}>New workflow</Button>} />
      </div>
      {flows.isLoading ? (
        <div className="grid gap-3 p-5 md:grid-cols-2">
          <Skeleton className="h-36" />
          <Skeleton className="h-36" />
        </div>
      ) : flows.error ? (
        <ErrorState error={flows.error} onRetry={() => flows.refetch()} />
      ) : !flows.data?.items.length ? (
        <EmptyState icon={WorkflowIcon} title="No workflows yet" description="Example: when a lead is qualified as hot, create a follow-up task and tag the contact." action={canManage && <Button icon={Plus} onClick={() => setEditing('new')}>Create workflow</Button>} />
      ) : (
        <div className="grid gap-4 p-5 md:grid-cols-2">
          {flows.data.items.map((w) => (
            <div key={w.id} className="flex flex-col rounded-2xl border border-ink-200 p-4 transition hover:border-brand-300 hover:shadow-[var(--shadow-card)]">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white">
                  <Zap size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h4 className="truncate font-semibold text-ink-900">{w.name}</h4>
                    <Badge tone="gray">v{w.version}</Badge>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-sm text-ink-500">{w.description || 'No description'}</p>
                </div>
                {canManage && <Switch size="sm" checked={w.isActive} onChange={() => toggle.mutate(w)} />}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded-md bg-brand-50 px-1.5 py-0.5 font-mono text-brand-700">{w.trigger}</span>
                <span className="text-ink-400">→</span>
                <span className="text-ink-600">
                  {w.definition.conditions.length ? `${w.definition.conditions.length} condition${w.definition.conditions.length > 1 ? 's' : ''} (${w.definition.match})` : 'always'}
                </span>
                <span className="text-ink-400">→</span>
                {w.definition.actions.map((a, i) => (
                  <Badge key={i} tone="brand">
                    {WORKFLOW_ACTION_LABELS[a.type] ?? a.type}
                  </Badge>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-ink-100 pt-3 text-xs text-ink-500">
                <span>
                  <b className="text-emerald-600">{w.stats.succeeded}</b> succeeded · <b className={w.stats.failed ? 'text-red-600' : ''}>{w.stats.failed}</b> failed · last run {w.stats.lastRunAt ? fmtRelative(w.stats.lastRunAt) : 'never'}
                </span>
                <div className="flex items-center gap-1">
                  <Button size="xs" variant="ghost" icon={History} onClick={() => setRunsFor(w)}>
                    Runs
                  </Button>
                  {canManage && (
                    <Dropdown
                      trigger={<IconButton icon={MoreHorizontal} label="Workflow actions" size="sm" />}
                      items={[
                        { label: 'Edit', icon: Pencil, onClick: () => setEditing(w) },
                        { label: 'Send test event', icon: Play, onClick: () => test(w) },
                        { divider: true, label: '' },
                        { label: 'Delete', icon: Trash2, danger: true, onClick: () => remove(w) },
                      ]}
                    />
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {editing && <WorkflowBuilder open onClose={() => setEditing(null)} workflow={editing === 'new' ? null : editing} />}
      <RunsDrawer workflow={runsFor} onClose={() => setRunsFor(null)} />
    </Card>
  );
}
