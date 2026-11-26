import { z } from 'zod';

/**
 * Flow agents: a directed graph of nodes executed turn by turn.
 * Edges leave a node through a named handle (`sourceHandle`): "next" for linear nodes,
 * a branch id for conditions, "success" / "error" for API calls, "submitted" for forms.
 */
export const FLOW_NODE_TYPES = [
  'start',
  'message',
  'question',
  'condition',
  'ai',
  'form',
  'api_call',
  'tool',
  'transfer',
  'end',
  'appointment',
  'webhook',
  'delay',
  'play_audio',
  'send_email',
  'send_whatsapp',
] as const;
export type FlowNodeType = (typeof FLOW_NODE_TYPES)[number];

/** `short` is the one-line description shown in the Flow Builder's ADD NODES palette. */
export const FLOW_NODE_META: Record<FlowNodeType, { label: string; short: string; description: string; handles: string[] }> = {
  start: { label: 'Start', short: 'Entry point', description: 'Entry point. Speaks the greeting.', handles: ['next'] },
  message: { label: 'Message', short: 'Send a message', description: 'Say something, then continue.', handles: ['next'] },
  question: { label: 'Question', short: 'Ask a question', description: 'Ask, wait for the answer and save it to a variable.', handles: ['next'] },
  condition: { label: 'Condition', short: 'Branch logic', description: 'Branch on variables or what the caller said.', handles: ['else'] },
  ai: { label: 'AI conversation', short: 'Free AI dialogue', description: 'Let the LLM converse freely for a few turns with its own instructions.', handles: ['next'] },
  form: { label: 'Form', short: 'Collect data', description: 'Collect every field of a form, then submit it.', handles: ['submitted'] },
  api_call: { label: 'API request', short: 'Call an API', description: 'Call an HTTPS endpoint and map the JSON response into variables.', handles: ['success', 'error'] },
  tool: { label: 'Tool', short: 'Run an action', description: 'Schedule a callback, tag the contact, update the lead stage, reschedule or cancel…', handles: ['next'] },
  transfer: { label: 'Transfer', short: 'Transfer call', description: 'Hand the call to a human phone number.', handles: [] },
  end: { label: 'End call', short: 'Say goodbye & hang up', description: 'Say goodbye and hang up.', handles: [] },
  appointment: { label: 'Appointment', short: 'Book appointment', description: 'Check live availability, offer the nearest free times and book the one the caller picks.', handles: ['next', 'failed'] },
  webhook: { label: 'Webhook', short: 'Trigger webhook', description: 'POST the flow variables and caller details as signed JSON to your URL.', handles: ['next'] },
  delay: { label: 'Delay', short: 'Wait', description: 'Pause for a few seconds, optionally saying a filler line first.', handles: ['next'] },
  play_audio: { label: 'Play Audio', short: 'Play audio file', description: 'Play an uploaded MP3/WAV file or an HTTPS audio URL to the caller.', handles: ['next'] },
  send_email: { label: 'Send Email', short: 'Send an email', description: 'Email your team or the caller, with {{variables}} in the subject and body.', handles: ['next'] },
  send_whatsapp: { label: 'Send WhatsApp', short: 'Send WhatsApp message', description: 'Send an approved WhatsApp template or a message to the caller.', handles: ['next'] },
};

/** Order of the Flow Builder's ADD NODES palette (Start is added automatically; VoxPilot extras last). */
export const FLOW_PALETTE: FlowNodeType[] = ['message', 'question', 'condition', 'appointment', 'form', 'webhook', 'transfer', 'delay', 'play_audio', 'send_email', 'send_whatsapp', 'end', 'ai', 'api_call', 'tool'];

/** Delay node upper bound (seconds). */
export const FLOW_DELAY_MAX_SEC = 60;
/** Upload limit for Play Audio files. */
export const FLOW_AUDIO_MAX_BYTES = 5 * 1024 * 1024;
export const FLOW_AUDIO_MIME_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave'] as const;
/** Send Email nodes: at most this many emails per execution (guards against loops). */
export const FLOW_MAX_EMAILS_PER_RUN = 5;
/** Webhook nodes: at most this many webhook requests per execution. */
export const FLOW_MAX_WEBHOOKS_PER_RUN = 10;

/**
 * Ordered playback instructions produced by a flow turn. Phone pipelines render them as
 * <Say>/<Play>/<Pause>; the test console shows pauses and an audio player.
 * `key` is a private storage key (resolved to a signed URL by the channel), `url` an HTTPS URL.
 */
export type FlowCue = { kind: 'say'; text: string } | { kind: 'pause'; seconds: number } | { kind: 'play'; key?: string; url?: string; mimeType?: string; label?: string };

export const FLOW_CONDITION_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'gt', 'lt', 'is_yes', 'is_no', 'is_empty', 'is_not_empty', 'matches_any'] as const;
export type FlowConditionOp = (typeof FLOW_CONDITION_OPS)[number];

export const FLOW_QUESTION_VALIDATIONS = ['any', 'yes_no', 'number', 'email', 'phone', 'date', 'choice'] as const;

export const FLOW_TOOLS = ['book_appointment', 'schedule_callback', 'add_tag', 'update_lead_stage', 'send_whatsapp', 'add_to_dnc', 'check_availability', 'reschedule_appointment', 'cancel_appointment'] as const;
/** Scheduling tool nodes set {{booking_status}} (booked | unavailable | rescheduled | cancelled | not_found | available | failed) and {{appointment_time}}. */
export const FLOW_SCHEDULING_TOOLS = ['book_appointment', 'check_availability', 'reschedule_appointment', 'cancel_appointment'] as const;

const varName = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _');

export const flowRuleSchema = z.object({
  variable: z.string().max(60), // variable name or "last_utterance"
  op: z.enum(FLOW_CONDITION_OPS),
  value: z.string().max(500).default(''),
});

export const flowNodeDataSchema = z
  .object({
    label: z.string().max(80).optional(),
    text: z.string().max(2000).optional(), // message / question / end / transfer prompt
    variable: varName.optional(), // question
    validation: z.enum(FLOW_QUESTION_VALIDATIONS).optional(),
    choices: z.array(z.string().max(80)).max(12).optional(),
    retries: z.number().int().min(0).max(5).optional(),
    retryText: z.string().max(500).optional(),
    branches: z
      .array(z.object({ id: z.string().max(40), label: z.string().max(80), match: z.enum(['all', 'any']).default('all'), rules: z.array(flowRuleSchema).max(10) }))
      .max(10)
      .optional(),
    instructions: z.string().max(4000).optional(), // ai
    maxTurns: z.number().int().min(1).max(20).optional(),
    exitWhen: z.string().max(500).optional(),
    formId: z.string().uuid().optional(), // form
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(), // api_call
    url: z.string().max(2000).optional(),
    /** `secret` headers are encrypted at rest and returned masked (FLOW_SECRET_MASK). */
    headers: z.array(z.object({ key: z.string().max(100), value: z.string().max(1000), secret: z.boolean().optional() })).max(20).optional(),
    body: z.string().max(10000).optional(),
    timeoutMs: z.number().int().min(500).max(15000).optional(),
    saveAs: z.array(z.object({ variable: varName, path: z.string().max(200) })).max(20).optional(),
    tool: z.enum(FLOW_TOOLS).optional(), // tool
    config: z.record(z.string(), z.any()).optional(),
    number: z.string().max(32).optional(), // transfer
    // appointment
    whenVariable: varName.optional(),
    durationMin: z.number().int().min(5).max(480).optional(),
    title: z.string().max(200).optional(),
    // webhook (`secret` is the HMAC signing secret: encrypted at rest, returned masked)
    secret: z.string().max(500).optional(),
    wait: z.boolean().optional(),
    // delay
    seconds: z.number().int().min(1).max(FLOW_DELAY_MAX_SEC).optional(),
    // play_audio
    audioUrl: z.string().max(2000).optional(),
    audioKey: z.string().max(300).optional(),
    audioName: z.string().max(200).optional(),
    audioMime: z.string().max(60).optional(),
    // send_email (`body` is shared with api_call)
    to: z.string().max(500).optional(),
    subject: z.string().max(200).optional(),
  })
  .passthrough();

export const flowNodeSchema = z.object({
  id: z.string().min(1).max(60),
  type: z.enum(FLOW_NODE_TYPES),
  position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
  data: flowNodeDataSchema.default({}),
});

export const flowEdgeSchema = z.object({
  id: z.string().min(1).max(120),
  source: z.string().min(1).max(60),
  target: z.string().min(1).max(60),
  sourceHandle: z.string().max(40).nullable().optional(),
  label: z.string().max(80).optional(),
});

export const flowSchema = z.object({
  nodes: z.array(flowNodeSchema).max(200).default([]),
  edges: z.array(flowEdgeSchema).max(400).default([]),
  variables: z.array(z.object({ name: varName, defaultValue: z.string().max(500).default('') })).max(50).default([]),
});
export type Flow = z.infer<typeof flowSchema>;
export type FlowNode = z.infer<typeof flowNodeSchema>;
export type FlowEdge = z.infer<typeof flowEdgeSchema>;

/** Incoming (receptionist) agents route callers to departments by intent keywords. */
export const incomingRouteSchema = z.object({
  id: z.string().max(40),
  label: z.string().max(80),
  keywords: z.array(z.string().max(60)).max(20).default([]),
  action: z.enum(['transfer', 'form', 'message', 'voicemail']).default('transfer'),
  number: z.string().max(32).default(''),
  formId: z.string().uuid().nullable().default(null),
  message: z.string().max(1000).default(''),
});
export const incomingConfigSchema = z.object({
  routes: z.array(incomingRouteSchema).max(20).default([]),
  menuPrompt: z.string().max(1000).default(''),
  businessHoursOnly: z.boolean().default(false),
  afterHoursMessage: z.string().max(1000).default(''),
  takeMessageWhenUnavailable: z.boolean().default(true),
});
export type IncomingConfig = z.infer<typeof incomingConfigSchema>;

// ---------------------------------------------------------------- Runtime state

/** Placeholder returned instead of a stored secret header value. Sending it back keeps the stored value. */
export const FLOW_SECRET_MASK = '••••••••';

/** Variables every flow can read without declaring them. */
export const FLOW_BUILTIN_VARIABLES = ['first_name', 'last_name', 'company', 'agent_name', 'contact_company', 'last_utterance'] as const;

/**
 * Per-conversation execution state. Stored in calls.flow_state for real calls and round-tripped
 * by the test console. Everything is plain strings so it is safe to echo back to the browser.
 */
export const flowStateSchema = z.object({
  v: z.literal(1).default(1),
  executionId: z.string().uuid().nullable().default(null),
  currentNodeId: z.string().max(60).nullable().default(null),
  awaiting: z
    .object({
      nodeId: z.string().max(60),
      kind: z.enum(['question', 'ai', 'form', 'message_taking', 'slot_choice']),
      attempts: z.number().int().min(0).max(50).default(0),
      turns: z.number().int().min(0).max(50).default(0),
      fieldIndex: z.number().int().min(0).max(100).default(0),
      formData: z.record(z.string().max(60), z.string().max(2000)).default({}),
    })
    .nullable()
    .default(null),
  variables: z
    .record(z.string().max(60), z.string().max(2000))
    .default({})
    .refine((v) => Object.keys(v).length <= 120, 'Too many variables'),
  status: z.enum(['running', 'completed', 'transferred', 'failed']).default('running'),
  pendingActions: z
    .array(z.object({ action: z.enum(['book_appointment', 'callback', 'dnc']), when: z.string().max(300).optional() }))
    .max(10)
    .default([]),
  aiHistory: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(1000) }))
    .max(20)
    .default([]),
  path: z.array(z.string().max(60)).max(200).default([]),
  /** Incoming agents: the route currently being handled (form or message taking). */
  incomingRouteId: z.string().max(40).nullable().default(null),
  /** Per-execution side-effect counters (emails, webhooks) used for rate limiting. */
  counters: z.record(z.string().max(40), z.number().int().min(0).max(100000)).default({}),
});
export type FlowState = z.infer<typeof flowStateSchema>;

export interface FlowStepEntry {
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

// ---------------------------------------------------------------- Helpers & validation

export function flowNodeLabel(node: Pick<FlowNode, 'type' | 'data' | 'id'>): string {
  const l = node.data?.label?.trim();
  return l || `${FLOW_NODE_META[node.type]?.label ?? node.type} (${node.id})`;
}

/** Output handles a node exposes. Conditions get one per branch plus "else". */
export function flowNodeHandles(node: Pick<FlowNode, 'type' | 'data'>): string[] {
  if (node.type === 'condition') return [...(node.data?.branches ?? []).map((b) => b.id), 'else'];
  if (node.type === 'webhook') return node.data?.wait ? ['next', 'error'] : ['next'];
  return FLOW_NODE_META[node.type]?.handles ?? [];
}

/** Handle used when an edge has no sourceHandle (single-output nodes). */
export function defaultHandle(node: Pick<FlowNode, 'type' | 'data'>): string | null {
  const h = flowNodeHandles(node);
  return h.length === 1 ? h[0]! : null;
}

export interface FlowIssue {
  nodeId: string | null;
  message: string;
}
export interface FlowValidation {
  ok: boolean;
  errors: FlowIssue[];
  warnings: FlowIssue[];
}

const URL_TEMPLATE_RX = /^https?:\/\/[^\s]+$/i;
const HTTPS_RX = /^https:\/\/[^\s]+$/i;
const EMAIL_RX = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
const VAR_TOKEN_RX = /^\{\{\s*[a-z][a-z0-9_]{0,39}\s*\}\}$/i;

/** Split a Send Email "to" field into recipients (comma/semicolon separated addresses or {{variables}}). */
export function emailRecipients(to: string | undefined | null): string[] {
  return (to ?? '')
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean);
}
export const isEmailAddress = (v: string) => EMAIL_RX.test(v.trim());
const PHONE_RX = /^\+?[0-9]{6,15}$/;
const STAGES = ['new', 'contacted', 'qualified', 'appointment', 'converted', 'lost'];

/** Structural + data validation used on save (shown inline) and publish (errors block). */
export function validateFlow(flow: Flow | null | undefined, opts: { greeting?: string } = {}): FlowValidation {
  const errors: FlowIssue[] = [];
  const warnings: FlowIssue[] = [];
  const err = (nodeId: string | null, message: string) => errors.push({ nodeId, message });
  const warn = (nodeId: string | null, message: string) => warnings.push({ nodeId, message });
  if (!flow || !flow.nodes.length) {
    err(null, 'The flow is empty — add a Start node');
    return { ok: false, errors, warnings };
  }
  const byId = new Map<string, FlowNode>();
  for (const n of flow.nodes) {
    if (byId.has(n.id)) err(n.id, `Two nodes share the id "${n.id}"`);
    byId.set(n.id, n);
  }
  const starts = flow.nodes.filter((n) => n.type === 'start');
  if (starts.length === 0) err(null, 'Add a Start node — every flow needs exactly one');
  if (starts.length > 1) err(starts[1]!.id, `Only one Start node is allowed (found ${starts.length}: ${starts.map(flowNodeLabel).join(', ')})`);

  const out = new Map<string, Map<string, string>>(); // nodeId -> handle -> target
  const edgeIds = new Set<string>();
  for (const e of flow.edges) {
    if (edgeIds.has(e.id)) err(null, `Duplicate connection id "${e.id}"`);
    edgeIds.add(e.id);
    const src = byId.get(e.source);
    const tgt = byId.get(e.target);
    if (!src) {
      err(null, `A connection starts at a node that no longer exists ("${e.source}")`);
      continue;
    }
    if (!tgt) {
      err(src.id, `"${flowNodeLabel(src)}" connects to a node that no longer exists ("${e.target}")`);
      continue;
    }
    if (tgt.type === 'start') err(src.id, `"${flowNodeLabel(src)}" cannot connect back into the Start node`);
    const handle = e.sourceHandle || defaultHandle(src);
    if (!handle || !flowNodeHandles(src).includes(handle)) {
      err(src.id, `"${flowNodeLabel(src)}" has a connection from an unknown output "${e.sourceHandle ?? ''}"`);
      continue;
    }
    const m = out.get(src.id) ?? new Map<string, string>();
    if (m.has(handle)) err(src.id, `"${flowNodeLabel(src)}" has more than one connection from its "${handle}" output`);
    m.set(handle, tgt.id);
    out.set(src.id, m);
  }

  const definedVars = new Set<string>([...FLOW_BUILTIN_VARIABLES, ...(flow.variables ?? []).map((v) => v.name)]);
  for (const n of flow.nodes) {
    if (n.type === 'question' && n.data.variable) definedVars.add(n.data.variable);
    for (const s of n.data.saveAs ?? []) definedVars.add(s.variable);
    if (n.type === 'api_call') definedVars.add('api_status');
    if ((n.type === 'tool' && (FLOW_SCHEDULING_TOOLS as readonly string[]).includes(n.data.tool ?? '')) || n.type === 'appointment') for (const v of ['booking_status', 'appointment_time', 'appointment_options']) definedVars.add(v);
    if (n.type === 'webhook') definedVars.add('webhook_status');
    if (n.type === 'send_email') definedVars.add('email_status');
  }

  for (const n of flow.nodes) {
    const label = `"${flowNodeLabel(n)}"`;
    const d = n.data ?? {};
    const handles = out.get(n.id) ?? new Map<string, string>();
    const needs = (h: string, what = 'an outgoing connection') => {
      if (!handles.has(h)) err(n.id, `${label} needs ${what}`);
    };
    switch (n.type) {
      case 'start':
        if (!d.text?.trim() && !opts.greeting?.trim()) err(n.id, `${label} needs a greeting`);
        needs('next');
        break;
      case 'message':
        if (!d.text?.trim()) err(n.id, `${label} needs text to say`);
        needs('next');
        break;
      case 'question':
        if (!d.text?.trim()) err(n.id, `${label} needs the question to ask`);
        if (!d.variable) err(n.id, `${label} needs a variable to save the answer to`);
        if (d.validation === 'choice' && !(d.choices ?? []).filter((c) => c.trim()).length) err(n.id, `${label} uses multiple choice but has no choices`);
        needs('next');
        break;
      case 'condition': {
        const branches = d.branches ?? [];
        if (!branches.length) err(n.id, `${label} needs at least one branch`);
        const ids = new Set<string>();
        for (const b of branches) {
          const bl = `branch "${b.label || b.id}"`;
          if (ids.has(b.id)) err(n.id, `${label} has two branches with the id "${b.id}"`);
          if (b.id === 'else') err(n.id, `${label}: "else" is reserved — rename ${bl}`);
          ids.add(b.id);
          if (!b.rules.length) err(n.id, `${label}: ${bl} has no rules`);
          for (const r of b.rules) {
            if (!r.variable) err(n.id, `${label}: ${bl} has a rule without a variable`);
            else if (!definedVars.has(r.variable)) warn(n.id, `${label}: ${bl} reads "${r.variable}", which no node sets`);
          }
          if (!handles.has(b.id)) warn(n.id, `${label}: ${bl} is not connected — matching callers will end the call`);
        }
        if (!handles.size) err(n.id, `${label} needs at least one outgoing connection`);
        else if (!handles.has('else')) warn(n.id, `${label} has no "else" connection — callers matching no branch will end the call`);
        break;
      }
      case 'ai':
        if (!d.instructions?.trim()) err(n.id, `${label} needs instructions for the AI`);
        needs('next');
        break;
      case 'form':
        if (!d.formId) err(n.id, `${label} needs a form`);
        needs('submitted', 'a connection from its "submitted" output');
        break;
      case 'api_call':
        if (!d.url?.trim()) err(n.id, `${label} needs a URL`);
        else if (!URL_TEMPLATE_RX.test(d.url.trim())) err(n.id, `${label}: URL must start with https:// (or http://)`);
        needs('success', 'a connection from its "success" output');
        if (!handles.has('error')) warn(n.id, `${label} has no "error" connection — a failed request will end the call`);
        for (const h of d.headers ?? []) if (!h.key.trim()) err(n.id, `${label} has a header without a name`);
        break;
      case 'tool': {
        if (!d.tool) err(n.id, `${label} needs a tool`);
        const cfg = (d.config ?? {}) as Record<string, unknown>;
        if (d.tool === 'add_tag' && !String(cfg.tag ?? '').trim()) err(n.id, `${label} needs a tag to add`);
        if (d.tool === 'update_lead_stage' && !STAGES.includes(String(cfg.stage ?? ''))) err(n.id, `${label} needs a lead stage`);
        if (d.tool === 'send_whatsapp' && !String(cfg.templateName ?? '').trim() && !String(cfg.body ?? '').trim()) err(n.id, `${label} needs a WhatsApp template or message body`);
        needs('next');
        break;
      }
      case 'appointment':
        needs('next', 'a connection from its "booked" output');
        if (d.whenVariable && !definedVars.has(d.whenVariable)) warn(n.id, `${label} reads the time from "${d.whenVariable}", which no node sets — the caller will be asked`);
        break;
      case 'webhook':
        if (!d.url?.trim()) err(n.id, `${label} needs a URL`);
        else if (!HTTPS_RX.test(d.url.trim())) err(n.id, `${label}: webhook URL must start with https://`);
        for (const h of d.headers ?? []) if (!h.key.trim()) err(n.id, `${label} has a header without a name`);
        needs('next');
        if (d.wait && !handles.has('error')) warn(n.id, `${label} waits for the response but has no "error" connection — a failed request will end the call`);
        break;
      case 'delay':
        if (!d.seconds || d.seconds < 1 || d.seconds > FLOW_DELAY_MAX_SEC) err(n.id, `${label} needs a wait between 1 and ${FLOW_DELAY_MAX_SEC} seconds`);
        needs('next');
        break;
      case 'play_audio':
        if (!d.audioKey && !d.audioUrl?.trim()) err(n.id, `${label} needs an uploaded audio file or an HTTPS audio URL`);
        else if (!d.audioKey && !HTTPS_RX.test(d.audioUrl!.trim())) err(n.id, `${label}: audio URL must start with https://`);
        needs('next');
        break;
      case 'send_email': {
        const rcpt = emailRecipients(d.to);
        if (!rcpt.length) err(n.id, `${label} needs a recipient (an email address or a variable such as {{email}})`);
        if (rcpt.length > 5) err(n.id, `${label} can send to at most 5 recipients`);
        for (const r of rcpt) if (!EMAIL_RX.test(r) && !VAR_TOKEN_RX.test(r)) err(n.id, `${label}: "${r}" is not a valid email address or {{variable}}`);
        if (!d.subject?.trim()) err(n.id, `${label} needs a subject`);
        if (!d.body?.trim()) err(n.id, `${label} needs a message body`);
        needs('next');
        break;
      }
      case 'send_whatsapp': {
        const wcfg = (d.config ?? {}) as Record<string, unknown>;
        if (!String(wcfg.templateName ?? '').trim() && !String(wcfg.body ?? '').trim()) err(n.id, `${label} needs a WhatsApp template or message body`);
        needs('next');
        break;
      }
      case 'transfer':
        if (!d.number?.trim()) err(n.id, `${label} needs a phone number to transfer to`);
        else if (!PHONE_RX.test(d.number.replace(/[\s().-]/g, ''))) err(n.id, `${label}: "${d.number}" is not a valid phone number (use E.164, e.g. +14155550123)`);
        break;
      case 'end':
        break;
    }
  }

  // Reachability from the start node.
  const start = starts[0];
  if (start) {
    const seen = new Set<string>([start.id]);
    const queue = [start.id];
    while (queue.length) {
      const id = queue.shift()!;
      for (const t of out.get(id)?.values() ?? []) {
        if (!seen.has(t)) {
          seen.add(t);
          queue.push(t);
        }
      }
    }
    for (const n of flow.nodes) if (!seen.has(n.id)) warn(n.id, `"${flowNodeLabel(n)}" can never be reached from Start`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** Every caller-facing text in a flow (used for banned-word moderation). */
export function flowTexts(flow: Flow | null | undefined): string[] {
  if (!flow) return [];
  const texts: string[] = [];
  for (const n of flow.nodes) {
    const d = n.data ?? {};
    texts.push(d.text ?? '', d.retryText ?? '', d.instructions ?? '', ...(d.choices ?? []), ...(n.type === 'send_email' ? [d.subject ?? '', d.body ?? ''] : []));
    const cfg = (d.config ?? {}) as Record<string, unknown>;
    if (typeof cfg.body === 'string') texts.push(cfg.body);
  }
  return texts.filter((t) => t.trim());
}

// ---------------------------------------------------------------- Templates

export interface FlowTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  direction: 'inbound' | 'outbound' | 'both';
  flow: Flow;
}

type NodeSpec = [id: string, type: FlowNodeType, x: number, y: number, data: FlowNode['data']];
function build(nodes: NodeSpec[], edges: [source: string, target: string, handle?: string][], variables: Flow['variables'] = []): Flow {
  return {
    nodes: nodes.map(([id, type, x, y, data]) => ({ id, type, position: { x, y }, data })),
    edges: edges.map(([source, target, handle]) => ({ id: `e_${source}_${handle ?? 'next'}_${target}`, source, target, sourceHandle: handle ?? null })),
    variables,
  };
}

/** Minimal flow for a brand-new flow agent. */
export function starterFlow(): Flow {
  return build(
    [
      ['start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}}.' }],
      ['ask', 'question', 0, 170, { label: 'How can we help?', text: 'How can I help you today?', variable: 'reason', validation: 'any', retries: 1 }],
      ['end', 'end', 0, 340, { label: 'Goodbye', text: 'Thanks! A member of our team will follow up shortly. Have a great day.' }],
    ],
    [
      ['start', 'ask'],
      ['ask', 'end'],
    ],
  );
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: 'flow-real-estate-site-visit',
    name: 'Real Estate Site Visit Booking',
    category: 'Real estate',
    description: 'Qualifies a property enquiry (name, phone, 2 or 3 BHK), books a site visit against live availability, confirms it and emails the sales team.',
    direction: 'both',
    flow: build(
      [
        ['welcome', 'start', 0, 0, { label: 'Welcome', text: 'Hi {{first_name}}, thank you for your interest in Sample Heights by {{company}}. I can book your site visit in under a minute.' }],
        ['full_name', 'question', 0, 150, { label: 'Full Name', text: 'May I have your full name please?', variable: 'full_name', validation: 'any', retries: 1 }],
        ['phone', 'question', 0, 300, { label: 'Phone Number', text: "And what's the best phone number to reach you?", variable: 'phone', validation: 'phone', retries: 2, retryText: 'Sorry, could you repeat the phone number, digit by digit?' }],
        ['home_type', 'question', 0, 450, { label: 'Service Type', text: 'Which home are you looking for, a 2 BHK or a 3 BHK?', variable: 'home_type', validation: 'choice', choices: ['2 BHK', '3 BHK'], retries: 2, retryText: 'Sorry, was that a 2 BHK or a 3 BHK?' }],
        ['book', 'appointment', 0, 600, { label: 'Book Appointment', text: 'When would you like to visit the site?', title: 'Site visit: {{full_name}} ({{home_type}})', durationMin: 60, retries: 2 }],
        ['confirm', 'message', 0, 750, { label: 'Confirmation', text: 'Perfect! Your site visit is confirmed for {{appointment_time}}. You will receive the location details shortly.' }],
        [
          'notify',
          'send_email',
          0,
          900,
          {
            label: 'Notify Team',
            to: 'sales@example.com',
            subject: 'New site visit: {{full_name}} ({{home_type}})',
            body: 'A new site visit was booked by the voice agent.\n\nName: {{full_name}}\nPhone: {{phone}}\nHome type: {{home_type}}\nVisit: {{appointment_time}}\nBooking status: {{booking_status}}',
          },
        ],
        ['end', 'end', 0, 1050, { label: 'End', text: 'Thank you, {{full_name}}. We look forward to showing you around. Have a great day!' }],
      ],
      [
        ['welcome', 'full_name'],
        ['full_name', 'phone'],
        ['phone', 'home_type'],
        ['home_type', 'book'],
        ['book', 'confirm', 'next'],
        ['confirm', 'notify'],
        ['notify', 'end'],
      ],
    ),
  },
  {
    id: 'flow-clinic-booking',
    name: 'Clinic appointment booking',
    category: 'Healthcare',
    description: 'Takes the patient name and reason for the visit, books the next free slot, confirms on WhatsApp and hands failed bookings to the front desk.',
    direction: 'inbound',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Thank you for calling {{company}}. This is {{agent_name}}, I can book your appointment.' }],
        ['patient', 'question', 0, 150, { label: 'Patient name', text: 'May I have the patient’s full name?', variable: 'patient_name', validation: 'any', retries: 1 }],
        ['reason', 'question', 0, 300, { label: 'Reason for visit', text: 'And what is the reason for the visit: a check-up, a follow-up or something new?', variable: 'visit_reason', validation: 'any', retries: 1 }],
        ['book', 'appointment', 0, 450, { label: 'Book visit', text: 'When would you like to come in?', title: 'Clinic visit: {{patient_name}} ({{visit_reason}})', durationMin: 20, retries: 2 }],
        ['confirm', 'message', -220, 600, { label: 'Confirmation', text: 'You are booked for {{appointment_time}}. Please arrive ten minutes early.' }],
        ['wa', 'send_whatsapp', -220, 750, { label: 'WhatsApp confirmation', config: { body: 'Hi {{patient_name}}, your visit at {{company}} is confirmed for {{appointment_time}}. Reply here if you need to change it.' } }],
        ['end', 'end', -220, 900, { label: 'Goodbye', text: 'We have sent you a confirmation on WhatsApp. See you soon!' }],
        ['desk', 'transfer', 220, 600, { label: 'Front desk', text: 'Let me connect you with our front desk to find a time.', number: '+14155550120' }],
      ],
      [
        ['start', 'patient'],
        ['patient', 'reason'],
        ['reason', 'book'],
        ['book', 'confirm', 'next'],
        ['book', 'desk', 'failed'],
        ['confirm', 'wa'],
        ['wa', 'end'],
      ],
    ),
  },
  {
    id: 'flow-lead-follow-up-whatsapp',
    name: 'Lead follow-up with WhatsApp',
    category: 'Sales',
    description: 'Follows up on an enquiry, emails the brochure to interested leads, sends the details on WhatsApp and pauses politely for the rest.',
    direction: 'outbound',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}}, following up on your enquiry.' }],
        ['interest', 'question', 0, 150, { label: 'Still interested?', text: 'Would you like me to send you our brochure and pricing?', variable: 'interested', validation: 'yes_no', retries: 1 }],
        ['c_interest', 'condition', 0, 300, { label: 'Interested?', branches: [{ id: 'yes', label: 'Interested', match: 'all', rules: [{ variable: 'interested', op: 'is_yes', value: '' }] }] }],
        ['email', 'question', -220, 450, { label: 'Email address', text: 'Great! What is the best email address for you?', variable: 'email', validation: 'email', retries: 2 }],
        ['hold', 'delay', -220, 600, { label: 'One moment', text: 'One moment while I send that over.', seconds: 2 }],
        ['send', 'send_email', -220, 750, { label: 'Email brochure', to: '{{email}}', subject: 'Your {{company}} brochure', body: 'Hi {{first_name}},\n\nThanks for your time today. As promised, here are our brochure and pricing.\n\nBest regards,\n{{agent_name}}' }],
        ['wa', 'send_whatsapp', -220, 900, { label: 'WhatsApp follow-up', config: { body: 'Hi {{first_name}}, {{agent_name}} from {{company}} here. I just emailed you our brochure. Any questions, reply here!' } }],
        ['end_yes', 'end', -220, 1050, { label: 'Sent', text: 'Done! You will find it in your inbox and on WhatsApp. Thanks, {{first_name}}!' }],
        ['end_no', 'end', 220, 450, { label: 'Polite exit', text: 'No problem at all. Thanks for your time, {{first_name}}. Have a great day!' }],
      ],
      [
        ['start', 'interest'],
        ['interest', 'c_interest'],
        ['c_interest', 'email', 'yes'],
        ['c_interest', 'end_no', 'else'],
        ['email', 'hold'],
        ['hold', 'send'],
        ['send', 'wa'],
        ['wa', 'end_yes'],
      ],
    ),
  },
  {
    id: 'flow-lead-qualification',
    name: 'Lead qualification flow',
    category: 'Sales',
    description: 'Confirms interest, captures budget and timeline, books hot leads and schedules callbacks for the rest.',
    direction: 'outbound',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}}. You recently asked about our services.' }],
        ['interest', 'question', 0, 170, { label: 'Still interested?', text: 'Are you still looking for help with this?', variable: 'interested', validation: 'yes_no', retries: 1, retryText: 'Sorry, was that a yes or a no?' }],
        ['c_interest', 'condition', 0, 340, { label: 'Interested?', branches: [{ id: 'no', label: 'Not interested', match: 'all', rules: [{ variable: 'interested', op: 'is_no', value: '' }] }] }],
        ['end_no', 'end', 340, 510, { label: 'Polite exit', text: 'No problem at all. Thanks for your time, {{first_name}}. Have a great day!' }],
        ['budget', 'question', 0, 510, { label: 'Monthly budget', text: 'Great. Roughly what monthly budget do you have in mind?', variable: 'budget', validation: 'number', retries: 2, retryText: 'Just a rough number is fine, for example 500 dollars a month.' }],
        ['timeline', 'question', 0, 680, { label: 'Timeline', text: 'And when would you like to get started: this month, this quarter, or later?', variable: 'timeline', validation: 'choice', choices: ['this month', 'this quarter', 'later'], retries: 1 }],
        ['c_hot', 'condition', 0, 850, { label: 'Hot lead?', branches: [{ id: 'hot', label: 'Budget 500+ and soon', match: 'all', rules: [{ variable: 'budget', op: 'gt', value: '499' }, { variable: 'timeline', op: 'not_equals', value: 'later' }] }] }],
        ['when', 'question', -300, 1020, { label: 'Preferred time', text: 'You sound like a great fit. What day and time works for a 20-minute consultation?', variable: 'preferred_time', validation: 'date', retries: 2, retryText: 'Which day works best, for example tomorrow at 2pm?' }],
        ['book', 'tool', -300, 1190, { label: 'Book consultation', tool: 'book_appointment', config: { whenVariable: 'preferred_time' } }],
        ['end_booked', 'end', -300, 1360, { label: 'Booked', text: "You're all set for {{preferred_time}}. You'll get a confirmation shortly. Thanks, {{first_name}}!" }],
        ['callback', 'tool', 300, 1020, { label: 'Schedule callback', tool: 'schedule_callback', config: {} }],
        ['end_cb', 'end', 300, 1190, { label: 'Callback promised', text: 'Thanks! A specialist will call you back with options that fit. Have a great day.' }],
      ],
      [
        ['start', 'interest'],
        ['interest', 'c_interest'],
        ['c_interest', 'end_no', 'no'],
        ['c_interest', 'budget', 'else'],
        ['budget', 'timeline'],
        ['timeline', 'c_hot'],
        ['c_hot', 'when', 'hot'],
        ['c_hot', 'callback', 'else'],
        ['when', 'book'],
        ['book', 'end_booked'],
        ['callback', 'end_cb'],
      ],
    ),
  },
  {
    id: 'flow-appointment-booking',
    name: 'Appointment booking flow',
    category: 'Scheduling',
    description: 'Asks for a preferred time, confirms it back to the caller and books the appointment.',
    direction: 'both',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}}, calling to schedule your appointment.' }],
        ['when', 'question', 0, 170, { label: 'Preferred time', text: 'What day and time would suit you best?', variable: 'preferred_time', validation: 'date', retries: 2, retryText: 'Could you give me a day and a time, for example Thursday at 10am?' }],
        ['confirm', 'question', 0, 340, { label: 'Confirm time', text: 'Just to confirm: {{preferred_time}}. Is that right?', variable: 'confirmed', validation: 'yes_no', retries: 1 }],
        ['c_confirm', 'condition', 0, 510, { label: 'Confirmed?', branches: [{ id: 'yes', label: 'Confirmed', match: 'all', rules: [{ variable: 'confirmed', op: 'is_yes', value: '' }] }] }],
        ['book', 'tool', -260, 680, { label: 'Book appointment', tool: 'book_appointment', config: { whenVariable: 'preferred_time' } }],
        ['end', 'end', -260, 850, { label: 'Booked', text: 'Perfect, you are booked for {{preferred_time}}. We look forward to seeing you!' }],
        ['retry', 'message', 260, 680, { label: 'Try again', text: "No problem, let's pick another time." }],
      ],
      [
        ['start', 'when'],
        ['when', 'confirm'],
        ['confirm', 'c_confirm'],
        ['c_confirm', 'book', 'yes'],
        ['c_confirm', 'retry', 'else'],
        ['retry', 'when'],
        ['book', 'end'],
      ],
    ),
  },
  {
    id: 'flow-customer-survey',
    name: 'Customer survey flow',
    category: 'Research',
    description: 'NPS-style 0 to 10 score, a follow-up question for detractors, tags the contact and thanks them.',
    direction: 'outbound',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is {{agent_name}} from {{company}} with two quick questions about your recent experience.' }],
        ['score', 'question', 0, 170, { label: 'NPS score', text: 'On a scale from 0 to 10, how likely are you to recommend us to a friend?', variable: 'nps_score', validation: 'number', retries: 2, retryText: 'Just a number from 0 to 10, please.' }],
        ['c_score', 'condition', 0, 340, { label: 'Promoter?', branches: [{ id: 'promoter', label: 'Score 9 or 10', match: 'all', rules: [{ variable: 'nps_score', op: 'gt', value: '8' }] }] }],
        ['thanks', 'message', -260, 510, { label: 'Promoter thanks', text: 'That is wonderful to hear, thank you!' }],
        ['improve', 'question', 260, 510, { label: 'What to improve', text: 'Thanks for being honest. What is one thing we could do better?', variable: 'feedback', validation: 'any', retries: 1 }],
        ['tag', 'tool', 0, 680, { label: 'Tag contact', tool: 'add_tag', config: { tag: 'survey-completed' } }],
        ['end', 'end', 0, 850, { label: 'Thank you', text: 'Thank you, {{first_name}}. Your feedback really helps us improve. Have a great day!' }],
      ],
      [
        ['start', 'score'],
        ['score', 'c_score'],
        ['c_score', 'thanks', 'promoter'],
        ['c_score', 'improve', 'else'],
        ['thanks', 'tag'],
        ['improve', 'tag'],
        ['tag', 'end'],
      ],
    ),
  },
  {
    id: 'flow-receptionist',
    name: 'Receptionist routing flow',
    category: 'Support',
    description: 'Answers the line, asks the reason for the call and routes to Sales, Support or Billing, or lets the AI help.',
    direction: 'inbound',
    flow: build(
      [
        ['start', 'start', 0, 0, { label: 'Greeting', text: 'Thanks for calling {{company}}, this is {{agent_name}}.' }],
        ['reason', 'question', 0, 170, { label: 'Reason for calling', text: 'Are you calling about sales, support or billing?', variable: 'reason', validation: 'any', retries: 1 }],
        [
          'route',
          'condition',
          0,
          340,
          {
            label: 'Route',
            branches: [
              { id: 'sales', label: 'Sales', match: 'any', rules: [{ variable: 'reason', op: 'matches_any', value: 'sales, buy, price, pricing, quote' }] },
              { id: 'support', label: 'Support', match: 'any', rules: [{ variable: 'reason', op: 'matches_any', value: 'support, help, broken, problem, issue, repair' }] },
              { id: 'billing', label: 'Billing', match: 'any', rules: [{ variable: 'reason', op: 'matches_any', value: 'billing, bill, invoice, payment, refund' }] },
            ],
          },
        ],
        ['t_sales', 'transfer', -450, 530, { label: 'Sales team', text: 'Connecting you with our sales team now.', number: '+14155550111' }],
        ['t_support', 'transfer', -150, 530, { label: 'Support team', text: 'Connecting you with support now.', number: '+14155550112' }],
        ['t_billing', 'transfer', 150, 530, { label: 'Billing team', text: 'Connecting you with billing now.', number: '+14155550113' }],
        ['ai', 'ai', 450, 530, { label: 'AI help', text: 'I can help with that. What would you like to know?', instructions: 'Answer the caller question using the knowledge base. Keep it short. If they need a person, say a team member will call back.', maxTurns: 3, exitWhen: 'thanks, that is all, bye' }],
        ['end', 'end', 450, 700, { label: 'Goodbye', text: 'Thanks for calling {{company}}. Have a wonderful day!' }],
      ],
      [
        ['start', 'reason'],
        ['reason', 'route'],
        ['route', 't_sales', 'sales'],
        ['route', 't_support', 'support'],
        ['route', 't_billing', 'billing'],
        ['route', 'ai', 'else'],
        ['ai', 'end'],
      ],
    ),
  },
];
