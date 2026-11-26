import { useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Lock, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../../../lib/api';
import { FLOW_AUDIO_MAX_BYTES, FLOW_DELAY_MAX_SEC, FLOW_MAX_EMAILS_PER_RUN, FLOW_CONDITION_OPS, FLOW_NODE_META, FLOW_QUESTION_VALIDATIONS, FLOW_SECRET_MASK, FLOW_TOOLS, LEAD_STAGES, type FlowIssue, type FlowNode } from '@voxpilot/shared';
import { Button, Field, Input, Select, Switch, Textarea } from '../../../../components/ui';
import { cn } from '../../../../lib/format';
import { NODE_STYLE, TOOL_LABELS } from './FlowNodes';

type Data = FlowNode['data'];

const OP_LABELS: Record<string, string> = {
  equals: 'equals',
  not_equals: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  gt: 'is greater than',
  lt: 'is less than',
  is_yes: 'is yes',
  is_no: 'is no',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  matches_any: 'matches any of (comma list)',
};
const NO_VALUE_OPS = new Set(['is_yes', 'is_no', 'is_empty', 'is_not_empty']);
const VALIDATION_LABELS: Record<string, string> = { any: 'Any answer', yes_no: 'Yes / no', number: 'Number', email: 'Email address', phone: 'Phone number', date: 'Day & time', choice: 'Multiple choice' };

const toVar = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '').slice(0, 40);
const rid = () => Math.random().toString(36).slice(2, 7);

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl border border-ink-200 p-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">{title}</div>
      {children}
    </div>
  );
}

export function FlowInspector({
  node,
  issues,
  variables,
  forms,
  formsError,
  flowId,
  ro,
  onChange,
  onDelete,
  onDuplicate,
  onRemoveHandle,
}: {
  node: FlowNode;
  issues: FlowIssue[];
  variables: string[];
  forms: { id: string; name: string }[] | undefined;
  formsError: boolean;
  /** Flow (agent) id — needed for Play Audio uploads. */
  flowId?: string;
  ro: boolean;
  onChange: (data: Data) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onRemoveHandle: (handle: string) => void;
}) {
  const d = node.data ?? {};
  const set = (patch: Partial<Data>) => onChange({ ...d, ...patch });
  const cfg = (d.config ?? {}) as Record<string, any>;
  const setCfg = (patch: Record<string, unknown>) => set({ config: { ...cfg, ...patch } });
  const style = NODE_STYLE[node.type];
  const Icon = style.icon;
  const varList = <datalist id="flow-vars">{variables.map((v) => <option key={v} value={v} />)}</datalist>;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2.5">
        <span className={cn('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', style.chip)}>
          <Icon size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-ink-900">{FLOW_NODE_META[node.type].label}</div>
          <div className="truncate text-xs text-ink-500">{FLOW_NODE_META[node.type].description}</div>
        </div>
      </div>
      {issues.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          {issues.map((i, k) => (
            <li key={k}>{i.message}</li>
          ))}
        </ul>
      )}
      {varList}
      <fieldset disabled={ro} className="space-y-4">
        <Field label="Label" hint="Shown on the canvas and in execution logs.">
          <Input value={d.label ?? ''} maxLength={80} onChange={(e) => set({ label: e.target.value })} />
        </Field>

        {['start', 'message', 'question', 'end', 'transfer', 'ai', 'appointment', 'delay', 'play_audio'].includes(node.type) && (
          <Field
            label={node.type === 'question' ? 'Question' : node.type === 'ai' ? 'Opening line (optional)' : node.type === 'start' ? 'Greeting' : node.type === 'appointment' ? 'Ask for a time (when no time is known yet)' : node.type === 'delay' ? 'Filler line before waiting (optional)' : node.type === 'play_audio' ? 'Say before the audio (optional)' : 'What the agent says'}
            hint="Use {{first_name}}, {{company}} or any flow variable, e.g. {{monthly_bill}}."
          >
            <Textarea rows={3} maxLength={2000} value={d.text ?? ''} onChange={(e) => set({ text: e.target.value })} />
          </Field>
        )}

        {node.type === 'question' && (
          <Group title="Answer">
            <Field label="Save answer to variable" required>
              <Input value={d.variable ?? ''} className="font-mono text-xs" placeholder="e.g. monthly_bill" onChange={(e) => set({ variable: toVar(e.target.value) || undefined })} />
            </Field>
            <Field label="Validation">
              <Select value={d.validation ?? 'any'} onChange={(e) => set({ validation: e.target.value as Data['validation'] })} options={FLOW_QUESTION_VALIDATIONS.map((v) => ({ value: v, label: VALIDATION_LABELS[v] ?? v }))} />
            </Field>
            {d.validation === 'choice' && (
              <Field label="Choices" hint="Comma-separated. Callers can also say “the second one”.">
                <Input
                  value={(d.choices ?? []).join(', ')}
                  onChange={(e) =>
                    set({
                      choices: e.target.value
                        .split(',')
                        .map((c) => c.trimStart())
                        .slice(0, 12),
                    })
                  }
                />
              </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-[110px_1fr]">
              <Field label="Retries">
                <Input type="number" min={0} max={5} value={d.retries ?? 2} onChange={(e) => set({ retries: Math.max(0, Math.min(5, Number(e.target.value) || 0)) })} />
              </Field>
              <Field label="Retry prompt" hint="Said when the answer is not valid.">
                <Input value={d.retryText ?? ''} maxLength={500} placeholder="Sorry, could you repeat that?" onChange={(e) => set({ retryText: e.target.value })} />
              </Field>
            </div>
          </Group>
        )}

        {node.type === 'condition' && (
          <div className="space-y-3">
            {(d.branches ?? []).map((b, bi) => {
              const setBranch = (patch: Partial<typeof b>) => set({ branches: (d.branches ?? []).map((x, j) => (j === bi ? { ...x, ...patch } : x)) });
              return (
                <Group key={b.id} title={`Branch ${bi + 1}`}>
                  <div className="flex gap-2">
                    <Input value={b.label} placeholder="Branch name" aria-label="Branch name" onChange={(e) => setBranch({ label: e.target.value })} />
                    <Select className="w-28 shrink-0" aria-label="Match" value={b.match} onChange={(e) => setBranch({ match: e.target.value as 'all' | 'any' })} options={[{ value: 'all', label: 'All rules' }, { value: 'any', label: 'Any rule' }]} />
                    {!ro && (
                      <Button
                        variant="ghost"
                        icon={Trash2}
                        aria-label="Remove branch"
                        onClick={() => {
                          onRemoveHandle(b.id);
                          set({ branches: (d.branches ?? []).filter((_, j) => j !== bi) });
                        }}
                      />
                    )}
                  </div>
                  {b.rules.map((r, ri) => {
                    const setRule = (patch: Partial<typeof r>) => setBranch({ rules: b.rules.map((x, j) => (j === ri ? { ...x, ...patch } : x)) });
                    return (
                      <div key={ri} className="grid gap-2 rounded-lg bg-ink-50 p-2">
                        <Input list="flow-vars" value={r.variable} className="font-mono text-xs" placeholder="variable or last_utterance" aria-label="Variable" onChange={(e) => setRule({ variable: e.target.value.trim() })} />
                        <div className="flex gap-2">
                          <Select aria-label="Operator" value={r.op} onChange={(e) => setRule({ op: e.target.value as typeof r.op })} options={FLOW_CONDITION_OPS.map((o) => ({ value: o, label: OP_LABELS[o] ?? o }))} />
                          {!ro && <Button variant="ghost" size="sm" icon={Trash2} aria-label="Remove rule" onClick={() => setBranch({ rules: b.rules.filter((_, j) => j !== ri) })} />}
                        </div>
                        {!NO_VALUE_OPS.has(r.op) && <Input value={r.value} placeholder="Value" aria-label="Value" onChange={(e) => setRule({ value: e.target.value })} />}
                      </div>
                    );
                  })}
                  {!ro && b.rules.length < 10 && (
                    <Button size="xs" variant="outline" icon={Plus} onClick={() => setBranch({ rules: [...b.rules, { variable: variables[0] ?? 'last_utterance', op: 'equals', value: '' }] })}>
                      Add rule
                    </Button>
                  )}
                </Group>
              );
            })}
            {!ro && (d.branches?.length ?? 0) < 10 && (
              <Button size="sm" variant="outline" icon={Plus} onClick={() => set({ branches: [...(d.branches ?? []), { id: `b_${rid()}`, label: `Branch ${(d.branches?.length ?? 0) + 1}`, match: 'all', rules: [{ variable: variables[0] ?? 'last_utterance', op: 'equals', value: '' }] }] })}>
                Add branch
              </Button>
            )}
            <p className="text-xs text-ink-500">Branches are checked top to bottom; the first match wins. Callers matching none follow the Else output.</p>
          </div>
        )}

        {node.type === 'ai' && (
          <Group title="AI behaviour">
            <Field label="Instructions" required hint="What the AI should achieve in this step. Platform safety rules always apply.">
              <Textarea rows={5} maxLength={4000} value={d.instructions ?? ''} onChange={(e) => set({ instructions: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-[110px_1fr]">
              <Field label="Max turns">
                <Input type="number" min={1} max={20} value={d.maxTurns ?? 3} onChange={(e) => set({ maxTurns: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
              </Field>
              <Field label="Exit when caller says" hint="Comma-separated keywords.">
                <Input value={d.exitWhen ?? ''} maxLength={500} placeholder="that's all, thanks, bye" onChange={(e) => set({ exitWhen: e.target.value })} />
              </Field>
            </div>
          </Group>
        )}

        {node.type === 'form' && (
          <Field label="Form" required hint={formsError ? 'Forms are not available yet in this workspace.' : 'The agent asks each field in order, then submits the form.'}>
            <Select value={d.formId ?? ''} onChange={(e) => set({ formId: e.target.value || undefined })} options={[{ value: '', label: forms ? 'Choose a form…' : 'Loading forms…' }, ...(forms ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
          </Field>
        )}

        {node.type === 'api_call' && (
          <Group title="Request">
            <div className="flex gap-2">
              <Select className="w-28 shrink-0" aria-label="Method" value={d.method ?? 'GET'} onChange={(e) => set({ method: e.target.value as Data['method'] })} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m }))} />
              <Input value={d.url ?? ''} maxLength={2000} className="font-mono text-xs" placeholder="https://api.example.com/leads?phone={{phone}}" aria-label="URL" onChange={(e) => set({ url: e.target.value })} />
            </div>
            <HeaderEditor d={d} set={set} ro={ro} />
            {!['GET', 'DELETE'].includes(d.method ?? 'GET') && (
              <Field label="JSON body" hint="Variables are JSON-escaped automatically.">
                <Textarea rows={4} className="font-mono text-xs" maxLength={10000} value={d.body ?? ''} placeholder={'{ "phone": "{{phone}}", "bill": "{{monthly_bill}}" }'} onChange={(e) => set({ body: e.target.value })} />
              </Field>
            )}
            <Field label="Timeout (ms)">
              <Input type="number" min={500} max={15000} step={500} value={d.timeoutMs ?? 5000} onChange={(e) => set({ timeoutMs: Math.max(500, Math.min(15000, Number(e.target.value) || 5000)) })} />
            </Field>
            <div className="space-y-2">
              <div className="text-xs font-medium text-ink-700">Save from the JSON response</div>
              {(d.saveAs ?? []).map((sv, i) => (
                <div key={i} className="flex gap-2">
                  <Input value={sv.variable} placeholder="variable" className="font-mono text-xs" aria-label="Variable" onChange={(e) => set({ saveAs: (d.saveAs ?? []).map((x, j) => (j === i ? { ...x, variable: toVar(e.target.value) } : x)) })} />
                  <Input value={sv.path} placeholder="data.plan.name" className="font-mono text-xs" aria-label="JSON path" onChange={(e) => set({ saveAs: (d.saveAs ?? []).map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} />
                  {!ro && <Button variant="ghost" size="sm" icon={Trash2} aria-label="Remove mapping" onClick={() => set({ saveAs: (d.saveAs ?? []).filter((_, j) => j !== i) })} />}
                </div>
              ))}
              {!ro && (d.saveAs?.length ?? 0) < 20 && (
                <Button size="xs" variant="outline" icon={Plus} onClick={() => set({ saveAs: [...(d.saveAs ?? []), { variable: `api_value_${(d.saveAs?.length ?? 0) + 1}`, path: '' }] })}>
                  Add mapping
                </Button>
              )}
            </div>
            <p className="text-xs text-ink-500">Requests to private, loopback or cloud-metadata addresses are blocked. Redirects are not followed. The HTTP status is saved to {'{{api_status}}'}.</p>
          </Group>
        )}

        {node.type === 'tool' && (
          <Group title="Tool">
            <Select aria-label="Tool" value={d.tool ?? ''} onChange={(e) => set({ tool: (e.target.value || undefined) as Data['tool'], config: {} })} options={[{ value: '', label: 'Choose a tool…' }, ...FLOW_TOOLS.map((t) => ({ value: t, label: TOOL_LABELS[t] ?? t }))]} />
            {d.tool === 'schedule_callback' && (
              <Field label="Time comes from variable" hint="Usually a Day & time question. Created after the call by post-call processing.">
                <Input list="flow-vars" className="font-mono text-xs" value={cfg.whenVariable ?? ''} placeholder="preferred_time" onChange={(e) => setCfg({ whenVariable: toVar(e.target.value) })} />
              </Field>
            )}
            {(d.tool === 'book_appointment' || d.tool === 'reschedule_appointment' || d.tool === 'check_availability') && (
              <>
                <Field label="Time comes from variable" hint={d.tool === 'check_availability' ? 'Optional day/time to check around; empty = next free slots.' : 'Usually a Day & time question. Checked live against existing bookings and Google Calendar.'}>
                  <Input list="flow-vars" className="font-mono text-xs" value={cfg.whenVariable ?? ''} placeholder="preferred_time" onChange={(e) => setCfg({ whenVariable: toVar(e.target.value) })} />
                </Field>
                <p className="text-xs text-ink-500">
                  {d.tool === 'check_availability'
                    ? 'Speaks the free slots (or saves them to {{appointment_options}} when this node has text).'
                    : 'If the time is taken or outside the booking rules, the agent offers the nearest free times and books the one the caller picks.'}{' '}
                  Sets {'{{booking_status}}'} and {'{{appointment_time}}'} for later conditions. Rules: Settings → Booking rules.
                </p>
              </>
            )}
            {d.tool === 'cancel_appointment' && (
              <>
                <Field label="Reason from variable" hint="Optional; defaults to what the caller just said.">
                  <Input list="flow-vars" className="font-mono text-xs" value={cfg.reasonVariable ?? ''} placeholder="cancel_reason" onChange={(e) => setCfg({ reasonVariable: toVar(e.target.value) })} />
                </Field>
                <p className="text-xs text-ink-500">Cancels the caller’s next upcoming appointment (matched by their phone/contact only). Sets {'{{booking_status}}'} to cancelled or not_found.</p>
              </>
            )}
            {d.tool === 'add_tag' && (
              <Field label="Tag" required>
                <Input value={cfg.tag ?? ''} maxLength={40} placeholder="hot-lead" onChange={(e) => setCfg({ tag: e.target.value })} />
              </Field>
            )}
            {d.tool === 'update_lead_stage' && (
              <Field label="Lead stage" required>
                <Select value={cfg.stage ?? ''} onChange={(e) => setCfg({ stage: e.target.value })} options={[{ value: '', label: 'Choose…' }, ...LEAD_STAGES.map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))]} />
              </Field>
            )}
            {d.tool === 'send_whatsapp' && (
              <>
                <Field label="Approved template name" hint="Required outside the 24-hour customer service window.">
                  <Input value={cfg.templateName ?? ''} placeholder="appointment_confirmation" onChange={(e) => setCfg({ templateName: e.target.value })} />
                </Field>
                <Field label="Or message body">
                  <Textarea rows={3} maxLength={1000} value={cfg.body ?? ''} placeholder="Hi {{first_name}}, here is your booking link…" onChange={(e) => setCfg({ body: e.target.value })} />
                </Field>
              </>
            )}
            {d.tool === 'add_to_dnc' && (
              <Field label="Reason">
                <Input value={cfg.reason ?? ''} maxLength={200} placeholder="Requested during call" onChange={(e) => setCfg({ reason: e.target.value })} />
              </Field>
            )}
            <Field label="Say after running (optional)">
              <Input value={d.text ?? ''} maxLength={500} onChange={(e) => set({ text: e.target.value })} />
            </Field>
            <p className="text-xs text-ink-500">Test console runs simulate tools; live calls apply them to the contact.</p>
          </Group>
        )}

        <NewNodeFields node={node} set={set} setCfg={setCfg} cfg={cfg} ro={ro} flowId={flowId} headers={<HeaderEditor d={d} set={set} ro={ro} />} />

        {node.type === 'transfer' && (
          <Field label="Transfer to" required hint="E.164 phone number of the person or team.">
            <Input value={d.number ?? ''} maxLength={32} placeholder="+14155550123" onChange={(e) => set({ number: e.target.value })} />
          </Field>
        )}
      </fieldset>

      {!ro && (
        <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
          <Button size="sm" variant="outline" icon={Copy} onClick={onDuplicate} disabled={node.type === 'start'}>
            Duplicate
          </Button>
          <Button size="sm" variant="danger" icon={Trash2} onClick={onDelete}>
            Delete node
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- shared header editor (API request + Webhook)

function HeaderEditor({ d, set, ro }: { d: Data; set: (patch: Partial<Data>) => void; ro: boolean }) {
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-ink-700">Headers</div>
      {(d.headers ?? []).map((h, i) => {
        const setH = (patch: Partial<typeof h>) => set({ headers: (d.headers ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)) });
        return (
          <div key={i} className="space-y-1.5 rounded-lg bg-ink-50 p-2">
            <div className="flex gap-2">
              <Input value={h.key} placeholder="Header" className="font-mono text-xs" aria-label="Header name" onChange={(e) => setH({ key: e.target.value })} />
              {!ro && <Button variant="ghost" size="sm" icon={Trash2} aria-label="Remove header" onClick={() => set({ headers: (d.headers ?? []).filter((_, j) => j !== i) })} />}
            </div>
            <Input
              value={h.value}
              type={h.secret ? 'password' : 'text'}
              placeholder={h.secret ? 'Secret value (stored encrypted)' : 'Value'}
              className="font-mono text-xs"
              aria-label="Header value"
              onFocus={(e) => h.secret && h.value === FLOW_SECRET_MASK && e.currentTarget.select()}
              onChange={(e) => setH({ value: e.target.value })}
            />
            <Switch size="sm" checked={!!h.secret} onChange={(v) => setH({ secret: v, value: v ? h.value : h.value === FLOW_SECRET_MASK ? '' : h.value })} label={<span className="inline-flex items-center gap-1 text-xs"><Lock size={12} /> Secret (encrypted, never shown again)</span>} />
          </div>
        );
      })}
      {!ro && (d.headers?.length ?? 0) < 20 && (
        <Button size="xs" variant="outline" icon={Plus} onClick={() => set({ headers: [...(d.headers ?? []), { key: '', value: '' }] })}>
          Add header
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Appointment, Webhook, Delay, Play Audio, Send Email, Send WhatsApp

function AudioPicker({ d, set, ro, flowId }: { d: Data; set: (patch: Partial<Data>) => void; ro: boolean; flowId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const preview = useQuery({
    queryKey: ['flow-audio-url', flowId, d.audioKey],
    queryFn: () => api.get<{ url: string }>(`/flows/${flowId}/audio-url`, { key: d.audioKey }),
    enabled: !!flowId && !!d.audioKey,
    staleTime: 30 * 60_000,
    retry: false,
  });
  const upload = async (file: File) => {
    if (!flowId) return;
    if (file.size > FLOW_AUDIO_MAX_BYTES) return toast.error(`Audio files can be at most ${FLOW_AUDIO_MAX_BYTES / 1024 / 1024} MB`);
    const form = new FormData();
    form.append('file', file);
    setBusy(true);
    try {
      const r = await api.upload<{ key: string; name: string; mimeType: string }>(`/flows/${flowId}/audio`, form);
      set({ audioKey: r.key, audioName: r.name, audioMime: r.mimeType, audioUrl: undefined });
      toast.success('Audio uploaded — save the flow to keep it');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const src = d.audioKey ? preview.data?.url : d.audioUrl?.startsWith('https://') ? d.audioUrl : undefined;
  return (
    <Group title="Audio">
      {d.audioKey ? (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-800">
          <span className="truncate font-medium">{d.audioName || 'Uploaded file'}</span>
          {!ro && (
            <button type="button" className="shrink-0 font-semibold hover:underline" onClick={() => set({ audioKey: undefined, audioName: undefined, audioMime: undefined })}>
              Remove
            </button>
          )}
        </div>
      ) : (
        <Field label="HTTPS audio URL" hint="Or upload a file below. Private / internal hosts are refused on calls.">
          <Input value={d.audioUrl ?? ''} maxLength={2000} className="font-mono text-xs" placeholder="https://cdn.example.com/welcome.mp3" onChange={(e) => set({ audioUrl: e.target.value, audioName: undefined })} />
        </Field>
      )}
      {!ro && flowId && (
        <>
          <input
            ref={input}
            type="file"
            accept="audio/mpeg,audio/mp3,audio/wav,.mp3,.wav"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
              e.target.value = '';
            }}
          />
          <Button size="xs" variant="outline" icon={Upload} loading={busy} onClick={() => input.current?.click()}>
            {d.audioKey ? 'Replace file' : 'Upload MP3 / WAV'}
          </Button>
        </>
      )}
      {src && <audio controls preload="none" src={src} className="h-9 w-full" />}
      <p className="text-xs text-ink-500">Max {FLOW_AUDIO_MAX_BYTES / 1024 / 1024} MB. Plays on phone calls through the carrier (Twilio / Plivo); the test console shows a player.</p>
    </Group>
  );
}

function NewNodeFields({ node, set, setCfg, cfg, ro, flowId, headers }: { node: FlowNode; set: (patch: Partial<Data>) => void; setCfg: (patch: Record<string, unknown>) => void; cfg: Record<string, any>; ro: boolean; flowId?: string; headers: ReactNode }) {
  const d = node.data ?? {};
  switch (node.type) {
    case 'appointment':
      return (
        <Group title="Booking">
          <Field label="Time comes from variable (optional)" hint="E.g. a Day & time question. Empty = the agent asks and offers the next free times.">
            <Input list="flow-vars" className="font-mono text-xs" value={d.whenVariable ?? ''} placeholder="preferred_time" onChange={(e) => set({ whenVariable: toVar(e.target.value) || undefined })} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
            <Field label="Duration (min)" hint="Empty = booking rules">
              <Input type="number" min={5} max={480} value={d.durationMin ?? ''} onChange={(e) => set({ durationMin: e.target.value ? Math.max(5, Math.min(480, Number(e.target.value) || 30)) : undefined })} />
            </Field>
            <Field label="Appointment title" hint="Variables allowed.">
              <Input value={d.title ?? ''} maxLength={200} placeholder="Site visit: {{full_name}}" onChange={(e) => set({ title: e.target.value })} />
            </Field>
          </div>
          <Field label="Retries when the time is taken">
            <Input type="number" min={0} max={5} value={d.retries ?? 2} onChange={(e) => set({ retries: Math.max(0, Math.min(5, Number(e.target.value) || 0)) })} />
          </Field>
          <p className="text-xs text-ink-500">Checks live availability (booking rules, existing bookings, Google Calendar), offers the nearest free times when a slot is taken and books the one the caller picks. Sets {'{{booking_status}}'} and {'{{appointment_time}}'}. “Booked” continues; “Failed” (optional) runs when no time is agreed — unconnected, the flow continues and a callback is created.</p>
        </Group>
      );
    case 'webhook':
      return (
        <Group title="Request">
          <Field label="POST to URL" required>
            <Input value={d.url ?? ''} maxLength={2000} className="font-mono text-xs" placeholder="https://hooks.example.com/voxpilot" onChange={(e) => set({ url: e.target.value })} />
          </Field>
          <Switch checked={!!d.wait} onChange={(v) => set({ wait: v })} label="Wait for the response" description="Adds an Error output. Off = fire-and-forget on live calls (the call never waits)." />
          <Field label="Signing secret (optional)" hint="Adds VoxPilot-Signature: t=…,v1=HMAC-SHA256(secret, `${t}.${body}`). Stored encrypted.">
            <Input
              type="password"
              value={d.secret ?? ''}
              maxLength={500}
              className="font-mono text-xs"
              placeholder="whsec_…"
              onFocus={(e) => d.secret === FLOW_SECRET_MASK && e.currentTarget.select()}
              onChange={(e) => set({ secret: e.target.value || undefined })}
            />
          </Field>
          {headers}
          <Field label="Timeout (ms)">
            <Input type="number" min={500} max={15000} step={500} value={d.timeoutMs ?? 5000} onChange={(e) => set({ timeoutMs: Math.max(500, Math.min(15000, Number(e.target.value) || 5000)) })} />
          </Field>
          <p className="text-xs text-ink-500">Body: JSON with the flow, node, call, contact and every flow variable. Private, loopback and metadata hosts are blocked; redirects are not followed. The status is saved to {'{{webhook_status}}'}.</p>
        </Group>
      );
    case 'delay':
      return (
        <Field label="Wait (seconds)" required hint={`1–${FLOW_DELAY_MAX_SEC} seconds of silence on phone calls (Twilio <Pause>, Plivo <Wait>).`}>
          <Input type="number" min={1} max={FLOW_DELAY_MAX_SEC} value={d.seconds ?? 2} onChange={(e) => set({ seconds: Math.max(1, Math.min(FLOW_DELAY_MAX_SEC, Number(e.target.value) || 1)) })} />
        </Field>
      );
    case 'play_audio':
      return <AudioPicker d={d} set={set} ro={ro} flowId={flowId} />;
    case 'send_email':
      return (
        <Group title="Email">
          <Field label="To" required hint="Addresses or variables, comma-separated (max 5), e.g. sales@acme.com, {{email}}">
            <Input list="flow-vars" value={d.to ?? ''} maxLength={500} placeholder="sales@yourcompany.com" onChange={(e) => set({ to: e.target.value })} />
          </Field>
          <Field label="Subject" required>
            <Input value={d.subject ?? ''} maxLength={200} placeholder="New lead: {{full_name}}" onChange={(e) => set({ subject: e.target.value })} />
          </Field>
          <Field label="Message" required hint="Plain text; {{variables}} are filled in and safely escaped.">
            <Textarea rows={5} maxLength={5000} value={d.body ?? ''} onChange={(e) => set({ body: e.target.value })} />
          </Field>
          <p className="text-xs text-ink-500">Sent through the workspace email service. At most {FLOW_MAX_EMAILS_PER_RUN} emails per conversation; the test console only previews them. Sets {'{{email_status}}'}.</p>
        </Group>
      );
    case 'send_whatsapp':
      return (
        <Group title="WhatsApp">
          <Field label="Approved template name" hint="Required outside the 24-hour customer service window.">
            <Input value={cfg.templateName ?? ''} placeholder="appointment_confirmation" onChange={(e) => setCfg({ templateName: e.target.value })} />
          </Field>
          <Field label="Template variables" hint="Comma-separated, in order — e.g. {{first_name}}, {{appointment_time}}">
            <Input
              value={Array.isArray(cfg.templateVars) ? cfg.templateVars.join(', ') : ''}
              onChange={(e) =>
                setCfg({
                  templateVars: e.target.value
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean)
                    .slice(0, 10),
                })
              }
            />
          </Field>
          <Field label="Or message body">
            <Textarea rows={3} maxLength={1000} value={cfg.body ?? ''} placeholder="Hi {{first_name}}, your visit is confirmed for {{appointment_time}}." onChange={(e) => setCfg({ body: e.target.value })} />
          </Field>
          <p className="text-xs text-ink-500">Sent to the caller’s number through Messaging (same as the WhatsApp tool). The test console simulates it.</p>
        </Group>
      );
    default:
      return null;
  }
}
