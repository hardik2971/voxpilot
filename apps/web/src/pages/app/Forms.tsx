import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, ArrowDown, ArrowLeft, ArrowUp, Bot, CheckCheck, ClipboardList, Copy, Download, FileSpreadsheet, Inbox, MoreHorizontal, Pencil, Phone, Plus, Save, Trash2, Workflow } from 'lucide-react';
import { FORM_FIELD_TYPE_LABELS, FORM_FIELD_TYPES, FORM_SUBMISSION_SOURCES, LEAD_STAGES, type FormFieldType, type GoogleSheetTarget } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime, fmtRelative, formatNumber, fullName, titleCase } from '../../lib/format';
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
  PageHeader,
  Pagination,
  PermissionDenied,
  Segmented,
  Select,
  Skeleton,
  StatRow,
  Switch,
  Textarea,
  useConfirm,
} from '../../components/ui';
import { SheetPicker } from './integrations-google';

interface FormField {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options?: string[];
  prompt?: string;
}
interface Routing {
  successMessage: string;
  addTags: string[];
  leadStage: string | null;
  transferNumber: string;
  notifyEmails: string[];
  createTask: boolean;
}
interface FormRow {
  id: string;
  name: string;
  description: string;
  fields: FormField[];
  settings: Routing;
  googleSheet: GoogleSheetTarget | null;
  isActive: boolean;
  submissionCount: number;
  lastSubmissionAt: string | null;
  submissions30d: number;
  newCount: number;
  updatedAt: string;
  usedByAgents?: { id: string; name: string }[];
}
interface Submission {
  id: string;
  formId: string;
  callId: string | null;
  contactId: string | null;
  agentId: string | null;
  nodeId: string | null;
  source: string;
  status: string;
  data: Record<string, unknown>;
  routedTo: string | null;
  createdAt: string;
  contact: { id: string; firstName: string | null; lastName: string | null; phone: string; email: string | null } | null;
}

const DEFAULT_ROUTING: Routing = { successMessage: 'Thank you, I have recorded that.', addTags: [], leadStage: null, transferNumber: '', notifyEmails: [], createTask: false };
const SOURCE_LABEL: Record<string, string> = { call: 'Call', widget: 'Website widget', api: 'API', manual: 'Manual', flow: 'Flow' };
const STATUS_TONE: Record<string, 'blue' | 'green' | 'gray'> = { new: 'blue', reviewed: 'green', archived: 'gray' };

function slugKey(label: string, taken: string[]) {
  let base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  if (!/^[a-z]/.test(base)) base = `field_${base}`.slice(0, 36);
  let key = base || 'field';
  let i = 2;
  while (taken.includes(key)) key = `${base}_${i++}`;
  return key;
}

function displayValue(v: unknown) {
  if (v === null || v === undefined || v === '') return <span className="text-ink-400">—</span>;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

function SubmissionStatus({ status }: { status: string }) {
  return (
    <Badge tone={STATUS_TONE[status] ?? 'gray'} dot>
      {titleCase(status)}
    </Badge>
  );
}

// ------------------------------------------------------------------ List

function FormsList({ onOpen }: { onOpen: (id: string, view: 'edit' | 'submissions') => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('forms.manage');
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['forms'], queryFn: () => api.get<{ items: FormRow[] }>('/forms') });
  const duplicate = useMutation({
    mutationFn: (id: string) => api.post<FormRow>(`/forms/${id}/duplicate`),
    onSuccess: (f) => {
      qc.invalidateQueries({ queryKey: ['forms'] });
      toast.success(`Created “${f.name}” (inactive until you enable it)`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/forms/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['forms'] });
      toast.success('Form deleted');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div>
      <PageHeader
        title="Forms"
        description="Structured answers your agents capture on calls, in the website widget, in flows or via the API — routed to tags, lead stages, tasks, webhooks and Google Sheets."
        actions={
          manage && (
            <Button icon={Plus} onClick={() => onOpen('new', 'edit')}>
              New form
            </Button>
          )
        }
      />
      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-48" />
          ))}
        </div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.items.length ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title="No forms yet"
            description="Create a form, then attach it to a prompt or incoming agent (Agent → Forms) or a flow form node. Answers are extracted from the conversation automatically."
            action={
              manage && (
                <Button icon={Plus} onClick={() => onOpen('new', 'edit')}>
                  Create your first form
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data.items.map((f) => (
            <Card key={f.id} className="flex min-w-0 flex-col">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <ClipboardList size={19} />
                </span>
                <div className="min-w-0 flex-1">
                  <button className="block max-w-full truncate text-left font-semibold text-ink-900 hover:text-brand-700" onClick={() => onOpen(f.id, 'submissions')}>
                    {f.name}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {f.isActive ? <Badge tone="green" dot>Active</Badge> : <Badge tone="gray">Inactive</Badge>}
                    <Badge tone="gray">{f.fields.length} fields</Badge>
                    {f.googleSheet && (
                      <Badge tone="green" icon={FileSpreadsheet}>
                        Sheets
                      </Badge>
                    )}
                  </div>
                </div>
                <Dropdown
                  trigger={<IconButton icon={MoreHorizontal} label="Form actions" size="sm" />}
                  items={[
                    { label: 'View submissions', icon: Inbox, onClick: () => onOpen(f.id, 'submissions') },
                    ...(manage
                      ? [
                          { label: 'Edit form', icon: Pencil, onClick: () => onOpen(f.id, 'edit') },
                          { label: 'Duplicate', icon: Copy, onClick: () => duplicate.mutate(f.id) },
                          { label: 'Delete', icon: Trash2, danger: true, divider: true, onClick: async () => (await confirm({ title: `Delete “${f.name}”?`, message: `Its ${f.submissionCount} submission(s) are deleted too. Agents that reference it stop filling it.`, tone: 'danger', confirmLabel: 'Delete form' })) && remove.mutate(f.id) },
                        ]
                      : []),
                  ]}
                />
              </div>
              {f.description && <p className="mt-3 line-clamp-2 text-sm text-ink-500">{f.description}</p>}
              <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-ink-50 p-3 text-center">
                <div>
                  <div className="font-display text-lg font-bold text-ink-950">{formatNumber(f.submissionCount)}</div>
                  <div className="text-[11px] text-ink-500">Total</div>
                </div>
                <div>
                  <div className="font-display text-lg font-bold text-ink-950">{formatNumber(f.submissions30d)}</div>
                  <div className="text-[11px] text-ink-500">30 days</div>
                </div>
                <div>
                  <div className="font-display text-lg font-bold text-brand-700">{formatNumber(f.newCount)}</div>
                  <div className="text-[11px] text-ink-500">New</div>
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2 text-xs text-ink-500">
                <span className="truncate">Last submission {f.lastSubmissionAt ? fmtRelative(f.lastSubmissionAt) : 'never'}</span>
                <Button size="xs" variant="ghost" onClick={() => onOpen(f.id, 'submissions')}>
                  Submissions
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Builder

function FieldEditor({ field, index, count, taken, onChange, onMove, onRemove, disabled }: { field: FormField; index: number; count: number; taken: string[]; onChange: (f: FormField) => void; onMove: (dir: -1 | 1) => void; onRemove: () => void; disabled?: boolean }) {
  const [optionsText, setOptionsText] = useState((field.options ?? []).join('\n'));
  const keyClash = taken.includes(field.key);
  const keyInvalid = !/^[a-z][a-z0-9_]{0,39}$/.test(field.key);
  return (
    <div className="rounded-xl border border-ink-200 p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-ink-100 px-1.5 text-xs font-semibold text-ink-600">{index + 1}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-800">{field.label || 'Untitled field'}</span>
        <IconButton icon={ArrowUp} label="Move up" size="sm" disabled={disabled || index === 0} onClick={() => onMove(-1)} />
        <IconButton icon={ArrowDown} label="Move down" size="sm" disabled={disabled || index === count - 1} onClick={() => onMove(1)} />
        <IconButton icon={Trash2} label="Remove field" size="sm" disabled={disabled || count === 1} onClick={onRemove} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Label" required>
          <Input value={field.label} maxLength={80} disabled={disabled} onChange={(e) => onChange({ ...field, label: e.target.value })} placeholder="e.g. Roof type" />
        </Field>
        <Field label="Key" hint="Used in webhooks, exports and Sheets." error={keyClash ? 'Key already used' : keyInvalid ? 'Lowercase letters, digits and _' : null}>
          <Input value={field.key} maxLength={40} disabled={disabled} invalid={keyClash || keyInvalid} onChange={(e) => onChange({ ...field, key: e.target.value.toLowerCase() })} className="font-mono" />
        </Field>
        <Field label="Type">
          <Select value={field.type} disabled={disabled} onChange={(e) => onChange({ ...field, type: e.target.value as FormFieldType })}>
            {FORM_FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {FORM_FIELD_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex items-end pb-2">
          <Checkbox checked={field.required} disabled={disabled} onChange={(v) => onChange({ ...field, required: v })} label="Required — submit only when answered" />
        </div>
        {field.type === 'select' && (
          <Field label="Options" hint="One per line." className="sm:col-span-2" error={!(field.options ?? []).length ? 'Add at least one option' : null}>
            <Textarea
              rows={3}
              value={optionsText}
              disabled={disabled}
              onChange={(e) => {
                setOptionsText(e.target.value);
                onChange({ ...field, options: e.target.value.split('\n').map((o) => o.trim()).filter(Boolean).slice(0, 30) });
              }}
            />
          </Field>
        )}
        <Field label="Agent prompt" hint="How the agent asks for this on a call. Defaults to the label." className="sm:col-span-2">
          <Input value={field.prompt ?? ''} maxLength={300} disabled={disabled} onChange={(e) => onChange({ ...field, prompt: e.target.value })} placeholder={`e.g. Could you tell me your ${field.label.toLowerCase() || 'answer'}?`} />
        </Field>
      </div>
    </div>
  );
}

function listToText(list: string[]) {
  return list.join(', ');
}
function textToList(text: string) {
  return text
    .split(/[,\n]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function FormBuilder({ id, onDone, onSubmissions }: { id: string | null; onDone: () => void; onSubmissions: (id: string) => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('forms.manage');
  const existing = useQuery({ queryKey: ['form', id], queryFn: () => api.get<FormRow>(`/forms/${id}`), enabled: !!id });
  const [draft, setDraft] = useState<{ name: string; description: string; isActive: boolean; fields: FormField[]; settings: Routing; googleSheet: GoogleSheetTarget | null } | null>(
    id ? null : { name: '', description: '', isActive: true, fields: [{ key: 'full_name', label: 'Full name', type: 'text', required: true }], settings: DEFAULT_ROUTING, googleSheet: null },
  );
  const [tagsText, setTagsText] = useState('');
  const [emailsText, setEmailsText] = useState('');
  const [fieldIds, setFieldIds] = useState<number[]>(id ? [] : [0]);
  const [nextFieldId, setNextFieldId] = useState(1);

  useEffect(() => {
    if (existing.data && !draft) {
      const f = existing.data;
      setDraft({ name: f.name, description: f.description, isActive: f.isActive, fields: f.fields, settings: { ...DEFAULT_ROUTING, ...f.settings }, googleSheet: f.googleSheet });
      setTagsText(listToText(f.settings?.addTags ?? []));
      setEmailsText(listToText(f.settings?.notifyEmails ?? []));
      setFieldIds(f.fields.map((_, i) => i));
      setNextFieldId(f.fields.length);
    }
  }, [existing.data, draft]);

  const save = useMutation({
    mutationFn: () => {
      const body = { ...draft!, settings: { ...draft!.settings, addTags: textToList(tagsText), notifyEmails: textToList(emailsText) } };
      return id ? api.patch<FormRow>(`/forms/${id}`, body) : api.post<FormRow>('/forms', body);
    },
    onSuccess: (f) => {
      qc.invalidateQueries({ queryKey: ['forms'] });
      qc.invalidateQueries({ queryKey: ['form', f.id] });
      toast.success(id ? 'Form saved' : 'Form created');
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (id && existing.isLoading) return <Skeleton className="h-96" />;
  if (id && existing.error) return <ErrorState error={existing.error} onRetry={() => existing.refetch()} />;
  if (!draft) return <Skeleton className="h-96" />;

  const setField = (i: number, f: FormField) => setDraft({ ...draft, fields: draft.fields.map((x, j) => (j === i ? f : x)) });
  const move = (i: number, dir: -1 | 1) => {
    const fields = [...draft.fields];
    const ids = [...fieldIds];
    [fields[i], fields[i + dir]] = [fields[i + dir]!, fields[i]!];
    [ids[i], ids[i + dir]] = [ids[i + dir]!, ids[i]!];
    setDraft({ ...draft, fields });
    setFieldIds(ids);
  };
  const addField = () => {
    const key = slugKey('new_field', draft.fields.map((f) => f.key));
    setDraft({ ...draft, fields: [...draft.fields, { key, label: '', type: 'text', required: false }] });
    setFieldIds([...fieldIds, nextFieldId]);
    setNextFieldId(nextFieldId + 1);
  };
  const keys = draft.fields.map((f) => f.key);
  const invalid = draft.name.trim().length < 2 || draft.fields.some((f, i) => !f.label.trim() || !/^[a-z][a-z0-9_]{0,39}$/.test(f.key) || keys.indexOf(f.key) !== i || (f.type === 'select' && !(f.options ?? []).length));
  const disabled = !manage;

  return (
    <div>
      <PageHeader
        title={id ? `Edit ${existing.data?.name ?? 'form'}` : 'New form'}
        breadcrumbs={[{ label: 'Forms', to: '/app/forms' }, { label: id ? 'Edit' : 'New' }]}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon={ArrowLeft} onClick={onDone}>
              Back
            </Button>
            {id && (
              <Button variant="outline" icon={Inbox} onClick={() => onSubmissions(id)}>
                Submissions
              </Button>
            )}
            {manage && (
              <Button icon={Save} loading={save.isPending} disabled={invalid} onClick={() => save.mutate()}>
                {id ? 'Save form' : 'Create form'}
              </Button>
            )}
          </div>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader icon={ClipboardList} title="Details" />
            <div className="space-y-4">
              <Field label="Name" required>
                <Input value={draft.name} maxLength={120} disabled={disabled} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Solar site survey" />
              </Field>
              <Field label="Description">
                <Textarea rows={2} value={draft.description} maxLength={500} disabled={disabled} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </Field>
              <Switch checked={draft.isActive} disabled={disabled} onChange={(v) => setDraft({ ...draft, isActive: v })} label="Active" description="Inactive forms are not asked on calls and reject submissions." />
            </div>
          </Card>
          <Card>
            <CardHeader
              title="Fields"
              description="Agents ask these during the conversation; answers are validated by type before they are saved."
              actions={
                manage && (
                  <Button size="sm" variant="secondary" icon={Plus} disabled={draft.fields.length >= 30} onClick={addField}>
                    Add field
                  </Button>
                )
              }
            />
            <div className="space-y-3">
              {draft.fields.map((f, i) => (
                <FieldEditor
                  key={fieldIds[i] ?? i}
                  field={f}
                  index={i}
                  count={draft.fields.length}
                  taken={keys.filter((_, j) => j !== i)}
                  disabled={disabled}
                  onChange={(nf) => {
                    // Auto-derive the key from the label while it still looks auto-generated.
                    if (nf.label !== f.label && (/^new_field(_\d+)?$/.test(f.key) || f.key === slugKey(f.label, keys.filter((_, j) => j !== i)))) nf = { ...nf, key: slugKey(nf.label, keys.filter((_, j) => j !== i)) };
                    setField(i, nf);
                  }}
                  onMove={(dir) => move(i, dir)}
                  onRemove={() => {
                    setDraft({ ...draft, fields: draft.fields.filter((_, j) => j !== i) });
                    setFieldIds(fieldIds.filter((_, j) => j !== i));
                  }}
                />
              ))}
            </div>
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader icon={Workflow} title="Routing" description="What happens after each submission." />
            <div className="space-y-4">
              <Field label="Success message" hint="Spoken by the agent after the form is submitted.">
                <Textarea rows={2} maxLength={500} value={draft.settings.successMessage} disabled={disabled} onChange={(e) => setDraft({ ...draft, settings: { ...draft.settings, successMessage: e.target.value } })} />
              </Field>
              <Field label="Add tags to the contact" hint="Comma separated.">
                <Input value={tagsText} disabled={disabled} onChange={(e) => setTagsText(e.target.value)} placeholder="site-survey, hot-lead" />
              </Field>
              <Field label="Move lead to stage">
                <Select value={draft.settings.leadStage ?? ''} disabled={disabled} onChange={(e) => setDraft({ ...draft, settings: { ...draft.settings, leadStage: e.target.value || null } })}>
                  <option value="">Don’t change</option>
                  {LEAD_STAGES.map((s) => (
                    <option key={s} value={s}>
                      {titleCase(s)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Transfer number" hint="Returned to the agent/flow so the caller can be transferred after submitting.">
                <Input value={draft.settings.transferNumber} maxLength={32} disabled={disabled} onChange={(e) => setDraft({ ...draft, settings: { ...draft.settings, transferNumber: e.target.value } })} placeholder="+14155550100" icon={Phone} />
              </Field>
              <Field label="Email notifications" hint="Comma separated, up to 10.">
                <Input value={emailsText} disabled={disabled} onChange={(e) => setEmailsText(e.target.value)} placeholder="sales@example.com" />
              </Field>
              <Switch checked={draft.settings.createTask} disabled={disabled} onChange={(v) => setDraft({ ...draft, settings: { ...draft.settings, createTask: v } })} label="Create a follow-up task" description="Due 24 hours after the submission." />
            </div>
          </Card>
          <Card>
            <CardHeader icon={FileSpreadsheet} title="Google Sheet" description="Append every submission as a row in real time." />
            <SheetPicker value={draft.googleSheet} disabled={disabled} onChange={(v) => setDraft({ ...draft, googleSheet: v })} />
          </Card>
          {id && existing.data?.usedByAgents && (
            <Card>
              <CardHeader icon={Bot} title="Used by agents" />
              {existing.data.usedByAgents.length ? (
                <ul className="space-y-1.5 text-sm">
                  {existing.data.usedByAgents.map((a) => (
                    <li key={a.id}>
                      <Link to={`/app/agents/${a.id}`} className="font-medium text-brand-700 hover:underline">
                        {a.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-500">No prompt or incoming agent lists this form yet. Add it in the agent’s settings, or use a form node in a flow.</p>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Submissions

function ManualSubmissionModal({ form, open, onClose }: { form: FormRow; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const save = useMutation({
    mutationFn: () => {
      const data: Record<string, string | boolean | null> = {};
      for (const f of form.fields) {
        const v = values[f.key];
        data[f.key] = v === undefined || v === '' ? null : v;
      }
      return api.post(`/forms/${form.id}/submissions`, { data });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['form-submissions', form.id] });
      qc.invalidateQueries({ queryKey: ['forms'] });
      toast.success('Submission added');
      setValues({});
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add submission"
      description={`Record a ${form.name} entry manually. Routing, webhooks and Sheets sync run as usual.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Submit
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {form.fields.map((f) => (
          <Field key={f.key} label={f.label} required={f.required}>
            {f.type === 'boolean' ? (
              <Select value={values[f.key] === undefined ? '' : String(values[f.key])} onChange={(e) => setValues({ ...values, [f.key]: e.target.value === '' ? '' : e.target.value === 'true' })}>
                <option value="">—</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            ) : f.type === 'select' ? (
              <Select value={String(values[f.key] ?? '')} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                <option value="">—</option>
                {(f.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </Select>
            ) : f.type === 'textarea' ? (
              <Textarea rows={3} value={String(values[f.key] ?? '')} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
            ) : (
              <Input
                type={f.type === 'number' ? 'number' : f.type === 'email' ? 'email' : f.type === 'date' ? 'date' : f.type === 'phone' ? 'tel' : 'text'}
                value={String(values[f.key] ?? '')}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            )}
          </Field>
        ))}
      </div>
    </Modal>
  );
}

function SubmissionDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const q = useQuery({
    queryKey: ['form-submission', id],
    queryFn: () => api.get<Submission & { form: { id: string; name: string; fields: FormField[] }; call: { id: string; status: string; direction: string; startedAt: string | null } | null; agent: { id: string; name: string } | null }>(`/form-submissions/${id}`),
    enabled: !!id,
  });
  const setStatus = useMutation({
    mutationFn: (status: string) => api.patch(`/form-submissions/${id}`, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['form-submission', id] });
      qc.invalidateQueries({ queryKey: ['form-submissions'] });
      qc.invalidateQueries({ queryKey: ['forms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = q.data;
  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      title={s ? s.form.name : 'Submission'}
      description={s ? `${SOURCE_LABEL[s.source] ?? s.source} · ${fmtDateTime(s.createdAt)}` : undefined}
      footer={
        s &&
        can('forms.manage') && (
          <div className="flex flex-wrap justify-end gap-2">
            {s.status !== 'new' && (
              <Button size="sm" variant="outline" loading={setStatus.isPending && setStatus.variables === 'new'} onClick={() => setStatus.mutate('new')}>
                Mark as new
              </Button>
            )}
            {s.status !== 'archived' && (
              <Button size="sm" variant="outline" icon={Archive} loading={setStatus.isPending && setStatus.variables === 'archived'} onClick={() => setStatus.mutate('archived')}>
                Archive
              </Button>
            )}
            {s.status !== 'reviewed' && (
              <Button size="sm" icon={CheckCheck} loading={setStatus.isPending && setStatus.variables === 'reviewed'} onClick={() => setStatus.mutate('reviewed')}>
                Mark reviewed
              </Button>
            )}
          </div>
        )
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-64" />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : s ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <SubmissionStatus status={s.status} />
            <Badge tone="brand">{SOURCE_LABEL[s.source] ?? s.source}</Badge>
            {s.nodeId && <Badge tone="gray">Node {s.nodeId}</Badge>}
          </div>
          <div>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-400">Answers</h4>
            <div className="divide-y divide-ink-100 rounded-xl border border-ink-200">
              {s.form.fields.map((f) => (
                <div key={f.key} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:gap-4">
                  <span className="text-sm text-ink-500 sm:w-44 sm:shrink-0">{f.label}</span>
                  <span className="min-w-0 break-words text-sm font-medium text-ink-900">{displayValue(s.data[f.key])}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <StatRow label="Contact" value={s.contact ? <Link className="font-medium text-brand-700 hover:underline" to={`/app/contacts/${s.contact.id}`}>{fullName(s.contact, s.contact.phone)}</Link> : '—'} />
            <StatRow label="Phone" value={s.contact?.phone ?? '—'} />
            <StatRow label="Call" value={s.call ? <Link className="font-medium text-brand-700 hover:underline" to={`/app/calls/${s.call.id}`}>{titleCase(s.call.direction)} call · {titleCase(s.call.status)}</Link> : '—'} />
            <StatRow label="Agent" value={s.agent ? <Link className="font-medium text-brand-700 hover:underline" to={`/app/agents/${s.agent.id}`}>{s.agent.name}</Link> : '—'} />
            <StatRow label="Routed to" value={s.routedTo ?? '—'} />
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}

function Submissions({ id, onBack, onEdit }: { id: string; onBack: () => void; onEdit: () => void }) {
  const { can } = useAuth();
  const form = useQuery({ queryKey: ['form', id], queryFn: () => api.get<FormRow>(`/forms/${id}`) });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'all' | 'new' | 'reviewed' | 'archived'>('all');
  const [source, setSource] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const query = useMemo(
    () => ({ status: status === 'all' ? undefined : status, source: source || undefined, from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined, to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined }),
    [status, source, from, to],
  );
  const subs = useQuery({ queryKey: ['form-submissions', id, page, query], queryFn: () => api.get<Paged<Submission>>(`/forms/${id}/submissions`, { page, pageSize: 25, ...query }) });
  useEffect(() => setPage(1), [query]);

  if (form.isLoading) return <Skeleton className="h-96" />;
  if (form.error) return <ErrorState error={form.error} onRetry={() => form.refetch()} />;
  const f = form.data!;
  const preview = f.fields.slice(0, 3);

  const exportCsv = async () => {
    setExporting(true);
    try {
      await api.download(`/forms/${id}/submissions/export.csv`, query, `${f.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-submissions.csv`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title={f.name}
        description={f.description || `${f.fields.length} fields · ${formatNumber(f.submissionCount)} submissions`}
        breadcrumbs={[{ label: 'Forms', to: '/app/forms' }, { label: 'Submissions' }]}
        badge={f.isActive ? <Badge tone="green" dot>Active</Badge> : <Badge tone="gray">Inactive</Badge>}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" icon={ArrowLeft} onClick={onBack}>
              Back
            </Button>
            <Button variant="outline" icon={Download} loading={exporting} onClick={exportCsv}>
              Export CSV
            </Button>
            {can('forms.manage') && (
              <>
                <Button variant="outline" icon={Pencil} onClick={onEdit}>
                  Edit form
                </Button>
                <Button icon={Plus} disabled={!f.isActive} onClick={() => setAdding(true)}>
                  Add
                </Button>
              </>
            )}
          </div>
        }
      />
      <Card padded={false}>
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 lg:flex-row lg:items-end">
          <Segmented
            size="sm"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'All' },
              { value: 'new', label: 'New' },
              { value: 'reviewed', label: 'Reviewed' },
              { value: 'archived', label: 'Archived' },
            ]}
          />
          <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
            <Select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
              <option value="">All sources</option>
              {FORM_SUBMISSION_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s] ?? s}
                </option>
              ))}
            </Select>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </div>
        </div>
        {subs.error ? (
          <ErrorState error={subs.error} onRetry={() => subs.refetch()} className="m-5" />
        ) : (
          <DataTable<Submission>
            rows={subs.data?.items}
            loading={subs.isLoading}
            rowKey={(r) => r.id}
            onRowClick={(r) => setOpen(r.id)}
            empty={<EmptyState icon={Inbox} title="No submissions match" description="Submissions from calls, the widget, flows, the API or manual entry appear here." />}
            columns={[
              { key: 'when', header: 'Submitted', cell: (r) => <span className="whitespace-nowrap text-ink-600" title={fmtDateTime(r.createdAt)}>{fmtRelative(r.createdAt)}</span> },
              { key: 'contact', header: 'Contact', cell: (r) => (r.contact ? <span className="font-medium text-ink-900">{fullName(r.contact, r.contact.phone)}</span> : <span className="text-ink-400">Unknown</span>) },
              ...preview.map((pf) => ({ key: `f_${pf.key}`, header: pf.label, cell: (r: Submission) => <span className="line-clamp-1 max-w-[220px] text-ink-700">{displayValue(r.data[pf.key])}</span> })),
              { key: 'source', header: 'Source', cell: (r) => <Badge tone="brand">{SOURCE_LABEL[r.source] ?? r.source}</Badge> },
              { key: 'status', header: 'Status', cell: (r) => <SubmissionStatus status={r.status} /> },
            ]}
          />
        )}
        {subs.data && subs.data.pageCount > 1 && (
          <div className="border-t border-ink-100 px-4 py-3">
            <Pagination page={subs.data.page} pageCount={subs.data.pageCount} total={subs.data.total} pageSize={subs.data.pageSize} onPage={setPage} />
          </div>
        )}
      </Card>
      <SubmissionDrawer id={open} onClose={() => setOpen(null)} />
      {adding && <ManualSubmissionModal form={f} open={adding} onClose={() => setAdding(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Page

export default function Forms() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const formId = params.get('form');
  const view = params.get('view') === 'edit' ? 'edit' : 'submissions';
  const open = (id: string, v: 'edit' | 'submissions') => setParams({ form: id, view: v });
  const back = () => setParams({});

  if (!can('forms.view')) return <PermissionDenied what="forms" />;
  if (!formId) return <FormsList onOpen={open} />;
  if (view === 'edit' || formId === 'new') {
    if (formId === 'new' && !can('forms.manage')) return <PermissionDenied what="form editing" />;
    return <FormBuilder key={formId} id={formId === 'new' ? null : formId} onDone={back} onSubmissions={(id) => open(id, 'submissions')} />;
  }
  return <Submissions key={formId} id={formId} onBack={back} onEdit={() => open(formId, 'edit')} />;
}

