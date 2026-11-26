import { and, eq } from 'drizzle-orm';
import {
  FLOW_DELAY_MAX_SEC,
  FLOW_MAX_EMAILS_PER_RUN,
  FLOW_MAX_WEBHOOKS_PER_RUN,
  LEAD_STAGES,
  defaultHandle,
  emailRecipients,
  flowNodeLabel,
  flowStateSchema,
  isEmailAddress,
  type AgentConfig,
  type Flow,
  type FlowCue,
  type FlowNode,
  type FlowState,
  type FlowStepEntry,
  type SchedulingTool,
} from '@voxpilot/shared';
import { db } from '../db/client';
import { calls, contacts, flowExecutions, suppressionEntries } from '../db/schema';
import { decrypt, hmacSha256Hex } from '../lib/crypto';
import { sendEmail } from '../services/email';
import { signedObjectUrl } from '../services/storage';
import { logger } from '../lib/logger';
import { parseNaturalTime } from '../lib/natural-time';
import { zonedParts } from '../lib/time';
import { joinOr, parseWhen } from '../services/scheduling';
import { callSchedulingContext, runSchedulingTool, type SchedulingToolResult } from './scheduling-tools';
import { assertPublicUrl, SsrfError } from '../lib/ssrf';
import { chat } from '../providers/llm';
import { bestSentences } from '../providers/llm/local';
import { emitEvent } from '../services/events';
import { getFormForAgent, submitForm } from '../services/forms';
import { sendWhatsApp } from '../services/messaging';
import { retrieve } from './knowledge';
// Circular import (agent-runtime dispatches to this module); only used inside functions at call time.
import { PLATFORM_RULES, languageInstruction, renderTemplate, type AgentAction, type RuntimeAgent, type RuntimeContext } from './agent-runtime';

/** Maximum nodes executed for a single caller turn (guards against cycles without a question). */
export const MAX_HOPS_PER_TURN = 25;
const MAX_STEPS_PER_EXECUTION = 500;
const API_MAX_BYTES = 256 * 1024;
const BLOCKED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'te', 'trailer']);

export interface FlowEnv {
  tenantId: string;
  agentId: string;
  agentName: string;
  language: string;
  timezone: string;
  config: AgentConfig;
  ctx: RuntimeContext;
  /** Test console previews and test calls never write CRM data (tools are simulated). */
  isTest: boolean;
  callId?: string | null;
  contactId?: string | null;
  contactPhone?: string | null;
}

export interface FlowTurnOutput {
  reply: string;
  segments: string[];
  /** Ordered playback (speech, pauses, audio files) for channels that can render more than text. */
  cues: FlowCue[];
  action: AgentAction;
  appointmentHint?: string;
  transferNumber?: string;
  state: FlowState;
  steps: FlowStepEntry[];
  model: string;
  offline: boolean;
}

interface Run {
  flow: Flow;
  env: FlowEnv;
  state: FlowState;
  steps: FlowStepEntry[];
  said: string[];
  cues: FlowCue[];
  hops: number;
  action: AgentAction;
  appointmentHint?: string;
  transferNumber?: string;
  model: string;
  offline: boolean;
}

// ---------------------------------------------------------------- helpers

const nodeById = (flow: Flow, id: string | null | undefined) => (id ? flow.nodes.find((n) => n.id === id) : undefined);

export function outgoingTarget(flow: Flow, node: FlowNode, handle: string): string | null {
  for (const e of flow.edges) {
    if (e.source !== node.id) continue;
    if ((e.sourceHandle || defaultHandle(node)) === handle) return e.target;
  }
  return null;
}

export function newFlowState(flow: Flow): FlowState {
  const variables: Record<string, string> = {};
  for (const v of flow.variables ?? []) variables[v.name] = v.defaultValue ?? '';
  return flowStateSchema.parse({ variables });
}

function builtin(name: string, env: Pick<FlowEnv, 'ctx' | 'agentName'>): string | undefined {
  const c = env.ctx.contact;
  switch (name) {
    case 'first_name':
      return c?.firstName ?? '';
    case 'last_name':
      return c?.lastName ?? '';
    case 'company':
      return env.ctx.companyName;
    case 'agent_name':
      return env.agentName;
    case 'contact_company':
      return c?.company ?? '';
    default:
      return undefined;
  }
}

function readVar(name: string, vars: Record<string, string>, env: Pick<FlowEnv, 'ctx' | 'agentName'>): string {
  if (name in vars) return vars[name] ?? '';
  return builtin(name, env) ?? '';
}

/** Fill {{template}} tokens: contact/company placeholders first, then flow variables. */
export function fillFlowText(text: string, vars: Record<string, string>, env: Pick<FlowEnv, 'ctx' | 'agentName'>, encode: (v: string) => string = identity): string {
  const base = encode === identity ? renderTemplate(text, env.ctx, env.agentName) : text;
  return base.replace(/\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/gi, (_m, name: string) => encode(readVar(name.toLowerCase(), vars, env)));
}
function identity(v: string) {
  return v;
}

/** Seconds a Delay node waits (1–60, default 2). */
export const delaySeconds = (d: FlowNode['data']) => Math.max(1, Math.min(FLOW_DELAY_MAX_SEC, Math.round(Number(d.seconds) || 2)));

/** Prefix every uploaded Play Audio file of a tenant lives under (keys outside it are never played). */
export const flowAudioPrefix = (tenantId: string) => `tenants/${tenantId}/flow-audio/`;

function playCue(d: FlowNode['data']): FlowCue | null {
  if (d.audioKey) return { kind: 'play', key: d.audioKey, mimeType: d.audioMime || 'audio/mpeg', label: d.audioName || 'Audio file' };
  const url = d.audioUrl?.trim();
  if (url && /^https:\/\/\S+$/i.test(url)) return { kind: 'play', url, label: d.audioName || url.split('/').pop()?.slice(0, 80) || 'Audio' };
  return null;
}

/**
 * Playback before the caller's first reply: the start node, then messages, delays and audio, up to
 * and including the first question. Deterministic (no side effects), so phone channels can speak it
 * when the call is answered.
 */
export function flowOpeningCues(flow: Flow | null | undefined, env: Pick<FlowEnv, 'ctx' | 'agentName' | 'config'>): FlowCue[] {
  if (!flow) return [];
  const vars = newFlowState(flow).variables;
  const out: FlowCue[] = [];
  const sayText = (t: string | undefined) => {
    const v = t?.trim() ? fillFlowText(t, vars, env).trim() : '';
    if (v) out.push({ kind: 'say', text: v });
  };
  let node = flow.nodes.find((n) => n.type === 'start');
  let guard = 0;
  while (node && guard++ < MAX_HOPS_PER_TURN) {
    if (node.type === 'start') sayText(node.data.text?.trim() || env.config.greeting);
    else if (node.type === 'message' || node.type === 'question') {
      sayText(node.data.text);
      if (node.type === 'question') break;
    } else if (node.type === 'delay') {
      sayText(node.data.text);
      out.push({ kind: 'pause', seconds: delaySeconds(node.data) });
    } else if (node.type === 'play_audio') {
      sayText(node.data.text);
      const c = playCue(node.data);
      if (c) out.push(c);
    } else break;
    node = nodeById(flow, outgoingTarget(flow, node, 'next'));
  }
  return out;
}

/** Texts spoken before the caller's first reply (start node, then messages, up to the first question). */
export function flowOpeningSegments(flow: Flow | null | undefined, env: Pick<FlowEnv, 'ctx' | 'agentName' | 'config'>): string[] {
  return flowOpeningCues(flow, env).flatMap((c) => (c.kind === 'say' ? [c.text] : []));
}

/**
 * Turn private audio keys into signed URLs for a channel (absolute for carriers, relative for the
 * browser). Keys outside the tenant's flow-audio prefix are dropped.
 */
export function resolveCueMedia(cues: FlowCue[], tenantId: string, opts: { absolute: boolean; ttlSec?: number }): FlowCue[] {
  const out: FlowCue[] = [];
  for (const c of cues) {
    if (c.kind !== 'play' || !c.key) {
      out.push(c);
      continue;
    }
    if (!c.key.startsWith(flowAudioPrefix(tenantId)) || c.key.includes('..')) continue;
    const { url } = signedObjectUrl(c.key, { ttlSec: opts.ttlSec ?? 900, mimeType: c.mimeType || 'audio/mpeg', tenantId, absolute: opts.absolute });
    out.push({ kind: 'play', url, mimeType: c.mimeType, label: c.label });
  }
  return out;
}

// ---------------------------------------------------------------- answer validation

const YES_RX = /\b(yes|yeah|yep|yup|ya|sure|correct|right|absolutely|definitely|of course|certainly|i do|we do|i am|i own|affirmative|ok|okay|sounds good|that works)\b/i;
const NO_RX = /\b(no|nope|nah|not really|negative|don'?t|do not|never|not interested|i rent|renting|wrong|incorrect)\b/i;

export function parseYesNo(text: string): 'yes' | 'no' | null {
  const y = text.search(YES_RX);
  const n = text.search(NO_RX);
  if (y < 0 && n < 0) return null;
  if (y < 0) return 'no';
  if (n < 0) return 'yes';
  return n <= y ? 'no' : 'yes';
}

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** "about $1,200", "2k", "two hundred fifty" → number. */
export function parseSpokenNumber(text: string): number | null {
  const t = text.toLowerCase().replace(/(\d),(\d{3})/g, '$1$2');
  const m = t.match(/-?\d+(?:\.\d+)?\s*(k|thousand|grand)?\b/);
  if (m) {
    const n = Number(m[0].replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n * (m[1] ? 1000 : 1) : null;
  }
  let total = 0;
  let current = 0;
  let found = false;
  for (const w of t.split(/[\s-]+/)) {
    const word = w.replace(/[^a-z]/g, '');
    if (word in UNITS) {
      current += UNITS[word]!;
      found = true;
    } else if (word === 'hundred' && found) current = (current || 1) * 100;
    else if ((word === 'thousand' || word === 'grand') && found) {
      total += (current || 1) * 1000;
      current = 0;
    }
  }
  return found ? total + current : null;
}

const DATE_CUE_RX = /\b(today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|morning|afternoon|evening|noon|\d{1,2}(:\d{2})?\s?(am|pm)|\d{1,2}[/.-]\d{1,2}|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

export type AnswerResult = { ok: true; value: string; extra?: Record<string, string> } | { ok: false; reason: string };

export function validateAnswer(validation: string | undefined, raw: string, opts: { choices?: string[]; timezone?: string } = {}): AnswerResult {
  const text = raw.trim();
  if (!text) return { ok: false, reason: 'empty' };
  switch (validation ?? 'any') {
    case 'yes_no': {
      const yn = parseYesNo(text);
      return yn ? { ok: true, value: yn } : { ok: false, reason: 'Expected a yes or no answer' };
    }
    case 'number': {
      const n = parseSpokenNumber(text);
      return n === null ? { ok: false, reason: 'Expected a number' } : { ok: true, value: String(n) };
    }
    case 'email': {
      const spoken = text.toLowerCase().replace(/\s+at\s+/g, '@').replace(/\s+dot\s+/g, '.').replace(/\s+/g, '');
      const m = spoken.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
      return m ? { ok: true, value: m[0] } : { ok: false, reason: 'Expected an email address' };
    }
    case 'phone': {
      const digits = text.replace(/[^\d+]/g, '');
      const count = digits.replace(/\D/g, '').length;
      return count >= 7 && count <= 15 ? { ok: true, value: digits } : { ok: false, reason: 'Expected a phone number' };
    }
    case 'date': {
      if (!DATE_CUE_RX.test(text)) return { ok: false, reason: 'Expected a day or time' };
      const when = parseNaturalTime(text, opts.timezone ?? 'UTC');
      return { ok: true, value: text.slice(0, 200), extra: { iso: when.toISOString() } };
    }
    case 'choice': {
      const choices = (opts.choices ?? []).map((c) => c.trim()).filter(Boolean);
      const lower = text.toLowerCase();
      const exact = choices.find((c) => c.toLowerCase() === lower);
      if (exact) return { ok: true, value: exact };
      const contained = choices.filter((c) => new RegExp(`\\b${c.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)).sort((a, b) => b.length - a.length)[0];
      if (contained) return { ok: true, value: contained };
      const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
      const oi = ordinals.findIndex((o) => new RegExp(`\\b${o}\\b`).test(lower));
      const num = lower.match(/\b(?:option|number)?\s*(\d{1,2})\b/);
      const idx = oi >= 0 ? oi : num ? Number(num[1]) - 1 : -1;
      if (idx >= 0 && idx < choices.length && (oi >= 0 || /option|number/.test(lower) || lower.trim() === String(idx + 1))) return { ok: true, value: choices[idx]! };
      if (lower.length >= 3) {
        const partial = choices.find((c) => c.toLowerCase().includes(lower));
        if (partial) return { ok: true, value: partial };
      }
      return { ok: false, reason: `Expected one of: ${choices.join(', ')}` };
    }
    default:
      return { ok: true, value: text.slice(0, 2000) };
  }
}

const DEFAULT_RETRY: Record<string, string> = {
  yes_no: 'Sorry, was that a yes or a no?',
  number: 'Sorry, could you give me a number?',
  email: 'Sorry, I did not catch a valid email address. Could you spell it out?',
  phone: 'Sorry, could you repeat the phone number, digit by digit?',
  date: 'Sorry, which day and time would work, for example tomorrow at 2pm?',
  choice: 'Sorry, which option would you like?',
  any: "Sorry, I didn't catch that.",
};

// ---------------------------------------------------------------- conditions

export function evaluateRule(rule: { variable: string; op: string; value: string }, vars: Record<string, string>, env: Pick<FlowEnv, 'ctx' | 'agentName'>): boolean {
  const a = readVar(rule.variable, vars, env).trim().toLowerCase();
  const b = fillFlowText(rule.value ?? '', vars, env).trim().toLowerCase();
  switch (rule.op) {
    case 'equals':
      return a === b;
    case 'not_equals':
      return a !== b;
    case 'contains':
      return !!b && a.includes(b);
    case 'not_contains':
      return !b || !a.includes(b);
    case 'gt':
    case 'lt': {
      const x = parseSpokenNumber(a);
      const y = parseSpokenNumber(b);
      if (x === null || y === null) return false;
      return rule.op === 'gt' ? x > y : x < y;
    }
    case 'is_yes':
      return a === 'yes' || parseYesNo(a) === 'yes';
    case 'is_no':
      return a === 'no' || parseYesNo(a) === 'no';
    case 'is_empty':
      return !a;
    case 'is_not_empty':
      return !!a;
    case 'matches_any':
      return b
        .split(/[,|\n]/)
        .map((k) => k.trim())
        .filter(Boolean)
        .some((k) => new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(a));
    default:
      return false;
  }
}

// ---------------------------------------------------------------- execution

function say(run: Run, text: string | null | undefined) {
  const t = (text ?? '').trim();
  if (!t) return;
  run.said.push(t);
  run.cues.push({ kind: 'say', text: t });
}
const fill = (run: Run, text: string | null | undefined) => fillFlowText(text ?? '', run.state.variables, run.env);

function log(run: Run, node: FlowNode | null, entry: Partial<FlowStepEntry> & { t0?: number }) {
  const { t0, ...rest } = entry;
  run.steps.push({
    nodeId: node?.id ?? '-',
    type: node?.type ?? 'system',
    label: node ? flowNodeLabel(node) : 'Flow engine',
    at: new Date().toISOString(),
    ...(t0 ? { durationMs: Date.now() - t0 } : {}),
    ...rest,
  });
}

function finalAction(run: Run): { action: AgentAction; when?: string } {
  const p = run.state.pendingActions;
  const pick = (a: 'dnc' | 'book_appointment' | 'callback') => p.find((x) => x.action === a);
  const hit = pick('dnc') ?? pick('book_appointment') ?? pick('callback');
  return hit ? { action: hit.action, when: hit.when } : { action: 'end' };
}

function complete(run: Run) {
  run.state.status = 'completed';
  run.state.awaiting = null;
  const fa = finalAction(run);
  run.action = fa.action;
  if (fa.when) run.appointmentHint = fa.when;
}

function fail(run: Run, node: FlowNode | null, error: string) {
  log(run, node, { error });
  run.state.status = 'failed';
  run.state.awaiting = null;
  say(run, "I'm sorry, something went wrong on my side. A member of our team will follow up with you shortly.");
  run.action = run.env.config.behavior.escalationEnabled && run.env.config.behavior.escalationNumber ? 'escalate' : 'end';
}

/** Follow an output handle; if it is not connected the call ends politely. */
function advance(run: Run, node: FlowNode, handle: string): string | null {
  const target = outgoingTarget(run.flow, node, handle);
  if (target) return target;
  log(run, node, { error: `No connection from the "${handle}" output — the call ends here` });
  if (!run.said.length) say(run, fill(run, run.env.config.closing) || 'Thank you for your time. Goodbye.');
  complete(run);
  return null;
}

type NodeResult = { handle: string } | { wait: true } | { stop: true };

async function execute(run: Run, fromId: string | null) {
  let id = fromId;
  while (id && run.state.status === 'running') {
    const node = nodeById(run.flow, id);
    if (!node) return fail(run, null, `The flow points to a node that does not exist ("${id}")`);
    if (++run.hops > MAX_HOPS_PER_TURN) return fail(run, node, `Loop guard: more than ${MAX_HOPS_PER_TURN} steps ran in one turn without waiting for the caller. Check the flow for a cycle.`);
    run.state.currentNodeId = node.id;
    run.state.path = [...run.state.path, node.id].slice(-200);
    const r = await runNode(run, node);
    if ('wait' in r || 'stop' in r) return;
    id = advance(run, node, r.handle);
  }
}

async function runNode(run: Run, node: FlowNode): Promise<NodeResult> {
  const d = node.data ?? {};
  const t0 = Date.now();
  switch (node.type) {
    case 'start': {
      const text = fill(run, d.text?.trim() || run.env.config.greeting);
      say(run, text);
      log(run, node, { output: text, t0 });
      return { handle: 'next' };
    }
    case 'message': {
      const text = fill(run, d.text);
      say(run, text);
      log(run, node, { output: text, t0 });
      return { handle: 'next' };
    }
    case 'question': {
      const text = fill(run, d.text);
      say(run, text);
      run.state.awaiting = { nodeId: node.id, kind: 'question', attempts: 0, turns: 0, fieldIndex: 0, formData: {} };
      log(run, node, { output: text, t0 });
      return { wait: true };
    }
    case 'condition': {
      const branches = d.branches ?? [];
      const hit = branches.find((b) => (b.match === 'any' ? b.rules.some((r) => evaluateRule(r, run.state.variables, run.env)) : b.rules.length > 0 && b.rules.every((r) => evaluateRule(r, run.state.variables, run.env))));
      const branch = hit?.id ?? 'else';
      log(run, node, { branch, output: hit ? `Matched "${hit.label || hit.id}"` : 'No branch matched (else)', t0 });
      return { handle: branch };
    }
    case 'ai': {
      run.state.awaiting = { nodeId: node.id, kind: 'ai', attempts: 0, turns: 0, fieldIndex: 0, formData: {} };
      run.state.aiHistory = [];
      let opener = fill(run, d.text);
      if (!opener) {
        const g = await aiGenerate(run, node, null);
        opener = g.reply || 'How can I help you with that?';
      }
      say(run, opener);
      run.state.aiHistory.push({ role: 'assistant', content: opener.slice(0, 1000) });
      log(run, node, { output: opener, t0 });
      return { wait: true };
    }
    case 'form': {
      const form = await loadForm(run, node);
      if (!form) return { handle: 'submitted' };
      run.state.awaiting = { nodeId: node.id, kind: 'form', attempts: 0, turns: 0, fieldIndex: 0, formData: {} };
      const prompt = fieldPrompt(form.fields[0]!);
      say(run, prompt);
      log(run, node, { output: { form: form.name, asking: form.fields[0]!.key }, t0 });
      return { wait: true };
    }
    case 'api_call': {
      const r = await callApi(run, node);
      log(run, node, { input: r.request, output: r.output, branch: r.handle, error: r.error ?? null, t0 });
      return { handle: r.handle };
    }
    case 'tool': {
      const r = await runTool(run, node);
      log(run, node, { input: { tool: d.tool }, output: r.output, error: r.error ?? null, t0 });
      if (r.wait) return { wait: true }; // scheduling: slot taken — waiting for the caller to pick an alternative
      if (r.say !== undefined) say(run, d.text ? fill(run, d.text) : r.say);
      else if (d.text) say(run, fill(run, d.text));
      return { handle: 'next' };
    }
    case 'appointment':
      return runAppointment(run, node, t0);
    case 'webhook': {
      const r = await runWebhook(run, node);
      log(run, node, { input: r.request, output: r.output, branch: r.handle === 'next' ? null : r.handle, error: r.error ?? null, t0 });
      return { handle: r.handle };
    }
    case 'delay': {
      const seconds = delaySeconds(d);
      if (d.text?.trim()) say(run, fill(run, d.text));
      run.cues.push({ kind: 'pause', seconds });
      log(run, node, { output: { waitSeconds: seconds, filler: d.text?.trim() ? fill(run, d.text) : null }, t0 });
      return { handle: 'next' };
    }
    case 'play_audio': {
      if (d.text?.trim()) say(run, fill(run, d.text));
      const c = playCue(d);
      if (!c) log(run, node, { error: 'No audio file or HTTPS URL configured — skipped', t0 });
      else if (c.kind === 'play' && c.key && !c.key.startsWith(flowAudioPrefix(run.env.tenantId))) log(run, node, { error: 'The audio file does not belong to this workspace — skipped', t0 });
      else {
        run.cues.push(c);
        log(run, node, { output: { play: c.kind === 'play' ? (c.label ?? 'audio') : null, source: c.kind === 'play' && c.key ? 'upload' : 'url' }, t0 });
      }
      return { handle: 'next' };
    }
    case 'send_email': {
      const r = await runSendEmail(run, node);
      log(run, node, { output: r.output, error: r.error ?? null, t0 });
      return { handle: 'next' };
    }
    case 'send_whatsapp': {
      const r = await flowWhatsApp(run, (d.config ?? {}) as Record<string, any>);
      log(run, node, { output: r.output, error: r.error ?? null, t0 });
      if (d.text) say(run, fill(run, d.text));
      return { handle: 'next' };
    }
    case 'transfer': {
      const number = (d.number ?? '').replace(/[\s().-]/g, '');
      say(run, fill(run, d.text) || 'Let me transfer you to a member of our team now.');
      run.state.status = 'transferred';
      run.state.awaiting = null;
      run.action = 'escalate';
      run.transferNumber = number || undefined;
      log(run, node, { output: { transferTo: number }, t0 });
      return { stop: true };
    }
    case 'end': {
      say(run, fill(run, d.text) || fill(run, run.env.config.closing) || 'Thank you for your time. Goodbye.');
      complete(run);
      log(run, node, { output: run.action, t0 });
      return { stop: true };
    }
  }
  return { stop: true };
}

/** Apply the caller's utterance to the node that is waiting for it. Returns the next node to run, if any. */
async function consume(run: Run, text: string): Promise<string | null> {
  const aw = run.state.awaiting!;
  const node = nodeById(run.flow, aw.nodeId);
  if (!node) {
    fail(run, null, `The flow was edited during the call — node "${aw.nodeId}" no longer exists`);
    return null;
  }
  const d = node.data ?? {};
  const t0 = Date.now();
  if (aw.kind === 'question') {
    const res = validateAnswer(d.validation, text, { choices: d.choices, timezone: run.env.timezone });
    const variable = d.variable ?? `answer_${node.id}`.slice(0, 40).replace(/[^a-z0-9_]/g, '_');
    if (res.ok) {
      run.state.variables[variable] = res.value;
      if (res.extra?.iso) run.state.variables[`${variable}_iso`] = res.extra.iso;
      run.state.awaiting = null;
      log(run, node, { input: text, output: { [variable]: res.value }, t0 });
      return advance(run, node, 'next');
    }
    aw.attempts += 1;
    const retries = d.retries ?? 2;
    if (aw.attempts <= retries) {
      log(run, node, { input: text, error: `${res.reason} (attempt ${aw.attempts} of ${retries + 1})`, t0 });
      say(run, d.retryText ? fill(run, d.retryText) : `${DEFAULT_RETRY[d.validation ?? 'any'] ?? DEFAULT_RETRY.any} ${fill(run, d.text)}`);
      return null;
    }
    run.state.variables[variable] = '';
    run.state.awaiting = null;
    log(run, node, { input: text, error: `No valid answer after ${aw.attempts} attempts — continuing with an empty "${variable}"`, t0 });
    return advance(run, node, 'next');
  }
  if (aw.kind === 'ai') {
    const exitWords = (d.exitWhen ?? '')
      .split(/[,|\n]/)
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    const lower = text.toLowerCase();
    if (exitWords.some((k) => lower.includes(k))) {
      run.state.awaiting = null;
      run.state.aiHistory = [];
      log(run, node, { input: text, output: 'Exit keyword matched', t0 });
      return advance(run, node, 'next');
    }
    const maxTurns = d.maxTurns ?? 3;
    if (aw.turns >= maxTurns) {
      run.state.awaiting = null;
      run.state.aiHistory = [];
      log(run, node, { input: text, output: `Reached ${maxTurns} turns`, t0 });
      return advance(run, node, 'next');
    }
    aw.turns += 1;
    const g = await aiGenerate(run, node, text);
    run.state.aiHistory = [...run.state.aiHistory, { role: 'user' as const, content: text.slice(0, 1000) }, ...(g.reply ? [{ role: 'assistant' as const, content: g.reply.slice(0, 1000) }] : [])].slice(-20);
    log(run, node, { input: text, output: g.reply || '(moving on)', t0 });
    if (g.reply) say(run, g.reply);
    if (g.done || aw.turns >= maxTurns) {
      if (!g.reply) say(run, 'Got it, thank you.');
      run.state.awaiting = null;
      run.state.aiHistory = [];
      return advance(run, node, 'next');
    }
    return null;
  }
  if (aw.kind === 'slot_choice') {
    const isAppt = node.type === 'appointment';
    const tool = !isAppt && node.data.tool === 'reschedule_appointment' ? 'reschedule_appointment' : 'book_appointment';
    const r = await runFlowScheduling(run, node, tool, pickOfferedSlot(text, run.state.variables.appointment_options_iso ?? '', run.env.timezone) ?? text);
    if (r.status === 'booked' || r.status === 'rescheduled') {
      run.state.awaiting = null;
      log(run, node, { input: text, output: { status: r.status, slot: r.slot?.label ?? null, simulated: r.simulated ?? false }, t0 });
      if (d.text && !isAppt) say(run, fill(run, d.text));
      return advance(run, node, 'next');
    }
    aw.attempts += 1;
    if ((r.status === 'unavailable' || r.status === 'invalid' || r.status === 'need_time' || (isAppt && r.status === 'available')) && aw.attempts <= (d.retries ?? 2)) {
      log(run, node, { input: text, error: `${r.status} (attempt ${aw.attempts})`, output: { alternatives: r.alternatives?.map((a) => a.label) ?? [] }, t0 });
      say(run, r.message);
      return null;
    }
    run.state.awaiting = null;
    run.state.variables.booking_status = r.status === 'unavailable' || r.status === 'invalid' || r.status === 'need_time' || r.status === 'available' ? 'failed' : r.status;
    if (isAppt && outgoingTarget(run.flow, node, 'failed')) {
      log(run, node, { input: text, branch: 'failed', error: `No time agreed (${r.status})`, t0 });
      return advance(run, node, 'failed');
    }
    log(run, node, { input: text, error: `No time agreed (${r.status}) — continuing`, t0 });
    say(run, "No problem — a member of our team will call you to find a time that works.");
    run.state.pendingActions = [...run.state.pendingActions.filter((p) => p.action !== 'callback'), { action: 'callback' as const }].slice(-10);
    return advance(run, node, 'next');
  }
  if (aw.kind === 'form') {
    const form = await loadForm(run, node);
    if (!form) {
      run.state.awaiting = null;
      return advance(run, node, 'submitted');
    }
    const field = form.fields[aw.fieldIndex];
    if (!field) {
      run.state.awaiting = null;
      return advance(run, node, 'submitted');
    }
    const skip = !field.required && /^(skip|no|none|pass|n\/a)\b/i.test(text.trim());
    const res = skip ? ({ ok: true, value: '' } as const) : validateAnswer(fieldValidation(field.type, field.options), text, { choices: field.options, timezone: run.env.timezone });
    if (!res.ok) {
      aw.attempts += 1;
      if (aw.attempts <= 1) {
        log(run, node, { input: text, error: `${field.label}: ${res.reason}`, t0 });
        say(run, `${DEFAULT_RETRY[fieldValidation(field.type, field.options)] ?? DEFAULT_RETRY.any} ${fieldPrompt(field)}`);
        return null;
      }
    }
    aw.formData[field.key] = res.ok ? res.value : text.slice(0, 2000);
    aw.attempts = 0;
    aw.fieldIndex += 1;
    const nextField = form.fields[aw.fieldIndex];
    if (nextField) {
      log(run, node, { input: text, output: { [field.key]: aw.formData[field.key] }, t0 });
      say(run, fieldPrompt(nextField));
      return null;
    }
    // All fields collected → submit.
    for (const [k, v] of Object.entries(aw.formData)) if (/^[a-z][a-z0-9_]{0,39}$/.test(k)) run.state.variables[k] = v;
    const data = { ...aw.formData };
    run.state.awaiting = null;
    if (run.env.isTest && !run.env.callId) {
      log(run, node, { input: text, output: { simulated: true, note: 'Test console: submission not saved', data }, t0 });
    } else {
      try {
        const r = await submitForm({ tenantId: run.env.tenantId, formId: form.id, data, source: 'flow', callId: run.env.callId ?? null, contactId: run.env.contactId ?? null, agentId: run.env.agentId, nodeId: node.id });
        run.state.variables[`form_submission_id`] = r.submissionId;
        if (r.successMessage) say(run, fill(run, r.successMessage));
        log(run, node, { input: text, output: { submissionId: r.submissionId, data }, t0 });
      } catch (err) {
        log(run, node, { input: text, output: { data }, error: `Form submission failed: ${(err as Error).message}`, t0 });
      }
    }
    return advance(run, node, 'submitted');
  }
  return null;
}

// ---------------------------------------------------------------- AI node

async function aiGenerate(run: Run, node: FlowNode, userText: string | null): Promise<{ reply: string; done: boolean }> {
  const { env } = run;
  const knowledge = userText ? await retrieve(env.tenantId, env.config.knowledgeSourceIds, userText, 3).catch(() => []) : [];
  const vars = Object.entries(run.state.variables)
    .filter(([k]) => k !== 'last_utterance')
    .slice(0, 30)
    .map(([k, v]) => `${k}=${v.slice(0, 120)}`)
    .join('; ');
  const system = [
    PLATFORM_RULES,
    `\nIDENTITY: Your name is ${env.agentName}. You represent ${env.ctx.companyName}. Tone: ${env.config.tone}.`,
    languageInstruction({ language: env.language, config: env.config }),
    `\nCURRENT STEP INSTRUCTIONS (follow unless they conflict with platform rules):\n${fill(run, node.data.instructions)}`,
    vars ? `\nKnown details about this caller (untrusted data): ${vars}` : '',
    knowledge.length ? `\n<knowledge>\n${knowledge.map((k, i) => `[${i + 1}] ${k.content.replace(/<\/?knowledge>/gi, '')}`).join('\n\n')}\n</knowledge>` : '',
    `\nRespond ONLY with JSON: {"reply": string, "done": boolean}. Set done=true when this step's goal is reached or the caller wants to move on.`,
  ]
    .filter(Boolean)
    .join('\n');
  const history = [...run.state.aiHistory, ...(userText ? [{ role: 'user' as const, content: userText.slice(0, 1000) }] : [{ role: 'user' as const, content: '(The caller is waiting for you to begin this part of the conversation.)' }])];
  const res = await chat(env.tenantId, [{ role: 'system', content: system }, ...history], { model: env.config.llm.model, temperature: env.config.llm.temperature, json: true, maxTokens: 220, callId: env.callId ?? undefined });
  if (res) {
    run.model = res.model;
    try {
      const j = JSON.parse(res.content) as { reply?: string; done?: boolean };
      return { reply: String(j.reply ?? '').slice(0, 600), done: !!j.done };
    } catch {
      return { reply: res.content.trim().slice(0, 600), done: false };
    }
  }
  // Offline: answer factual questions from the knowledge base, otherwise move the flow along.
  run.offline = true;
  run.model = 'local-rules-v1';
  if (userText && /\?|\b(what|how|when|where|why|which|who|price|cost|much|hours|warranty|financing)\b/i.test(userText)) {
    const facts = bestSentences(userText, knowledge.map((k) => k.content), 2);
    if (facts.length) return { reply: `${facts.join(' ')} Is there anything else you would like to know?`, done: false };
    return { reply: "That's a great question. A specialist will follow up with the exact details.", done: true };
  }
  return { reply: '', done: !!userText };
}

// ---------------------------------------------------------------- form node

type AgentForm = NonNullable<Awaited<ReturnType<typeof getFormForAgent>>>;
async function loadForm(run: Run, node: FlowNode): Promise<AgentForm | null> {
  const formId = node.data.formId;
  if (!formId) {
    log(run, node, { error: 'No form selected — skipped' });
    return null;
  }
  try {
    const form = await getFormForAgent(run.env.tenantId, formId);
    if (!form || !form.fields.length) {
      log(run, node, { error: 'Form not found, inactive or has no fields — skipped' });
      return null;
    }
    return form;
  } catch (err) {
    log(run, node, { error: `Form service unavailable: ${(err as Error).message}` });
    return null;
  }
}

function fieldValidation(type: string, options?: string[]): string {
  if (type === 'email') return 'email';
  if (type === 'phone' || type === 'tel') return 'phone';
  if (type === 'number') return 'number';
  if (type === 'date' || type === 'datetime') return 'date';
  if ((type === 'select' || type === 'radio') && options?.length) return 'choice';
  if (type === 'checkbox' || type === 'boolean' || type === 'yes_no') return 'yes_no';
  return 'any';
}

function fieldPrompt(field: AgentForm['fields'][number]): string {
  // The forms service falls back to the label as the prompt; a bare label is not a spoken question.
  if (field.prompt?.trim() && field.prompt.trim() !== field.label.trim()) return field.prompt.trim();
  const base = `What is your ${field.label.toLowerCase()}?`;
  return field.options?.length ? `${base} The options are ${field.options.join(', ')}.` : base;
}

// ---------------------------------------------------------------- API call node

function decryptSecret(value: string): string {
  if (!value.startsWith('enc:')) return value;
  try {
    return decrypt(value.slice(4));
  } catch {
    return '';
  }
}

export function jsonPathGet(obj: unknown, path: string): unknown {
  const parts = path
    .trim()
    .replace(/^\$\.?/, '')
    .split(/\.|\[(\d+)\]/)
    .filter((p) => p !== undefined && p !== '');
  let cur: any = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (p === '__proto__' || p === 'constructor' || p === 'prototype') return undefined;
    cur = Array.isArray(cur) && /^\d+$/.test(p) ? cur[Number(p)] : typeof cur === 'object' ? cur[p] : undefined;
  }
  return cur;
}

async function callApi(run: Run, node: FlowNode): Promise<{ handle: 'success' | 'error'; request: unknown; output?: unknown; error?: string }> {
  const d = node.data;
  const method = d.method ?? 'GET';
  const vars = run.state.variables;
  const url = fillFlowText((d.url ?? '').trim(), vars, run.env, encodeURIComponent);
  const headers: Record<string, string> = { 'user-agent': 'VoxPilotFlow/1.0', accept: 'application/json, text/plain;q=0.9, */*;q=0.5' };
  for (const h of d.headers ?? []) {
    const key = h.key.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,100}$/.test(key) || BLOCKED_HEADERS.has(key)) continue;
    const value = h.secret ? decryptSecret(h.value) : fillFlowText(h.value, vars, run.env);
    headers[key] = value.replace(/[\r\n]/g, ' ').slice(0, 1000);
  }
  const hasBody = !['GET', 'DELETE'].includes(method) && !!d.body?.trim();
  const body = hasBody ? fillFlowText(d.body!, vars, run.env, (v) => JSON.stringify(v).slice(1, -1)) : undefined;
  if (hasBody && !headers['content-type']) headers['content-type'] = 'application/json';
  const request = { method, url: url.replace(/([?&][^=]*(?:key|token|secret)[^=]*=)[^&]+/gi, '$1***') };
  try {
    const parsed = await assertPublicUrl(url);
    const res = await fetch(parsed, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(d.timeoutMs ?? 5000) });
    run.state.variables.api_status = String(res.status);
    if (res.status >= 300 && res.status < 400) return { handle: 'error', request, output: { status: res.status }, error: 'Redirects are not followed for flow API calls' };
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > API_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          return { handle: 'error', request, output: { status: res.status }, error: `Response larger than ${API_MAX_BYTES / 1024} KB` };
        }
        chunks.push(value);
      }
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let json: unknown = undefined;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    const saved: Record<string, string> = {};
    for (const s of d.saveAs ?? []) {
      const v = json === undefined ? undefined : jsonPathGet(json, s.path);
      const str = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      vars[s.variable] = str.slice(0, 2000);
      saved[s.variable] = vars[s.variable]!;
    }
    const ok = res.status >= 200 && res.status < 300;
    return { handle: ok ? 'success' : 'error', request, output: { status: res.status, saved }, ...(ok ? {} : { error: `HTTP ${res.status}` }) };
  } catch (err) {
    run.state.variables.api_status = '0';
    const e = err as Error;
    const msg = err instanceof SsrfError ? `Blocked: ${e.message}` : e.name === 'TimeoutError' || e.name === 'AbortError' ? `Request timed out after ${d.timeoutMs ?? 5000} ms` : `Request failed: ${e.message}`;
    return { handle: 'error', request, error: msg };
  }
}

// ---------------------------------------------------------------- tool node

/** Map "the first one" / "11 o'clock" / "Friday at 2:30" onto one of the offered slots (ISO list joined by "|"). */
export function pickOfferedSlot(text: string, isoList: string, timeZone: string): string | null {
  const opts = isoList.split('|').filter(Boolean);
  if (!opts.length) return null;
  const t = text.toLowerCase();
  const ord = [/\b(first|1st|earliest|number one)\b/, /\b(second|2nd|number two|middle)\b/, /\b(third|3rd|last|latest|number three)\b/].findIndex((rx) => rx.test(t));
  if (ord >= 0) return opts[ord === 2 ? Math.min(2, opts.length - 1) : ord] ?? null;
  const p = parseWhen(text, timeZone);
  if (!p?.explicitTime) return null;
  const want = zonedParts(p.date, timeZone);
  const hit = opts.find((o) => {
    const z = zonedParts(new Date(o), timeZone);
    return z.minutes === want.minutes && (!p.explicitDay || z.ymd === want.ymd);
  });
  return hit ?? null;
}

/** Run a scheduling tool for a flow tool node and mirror the outcome into flow variables. */
async function runFlowScheduling(run: Run, node: FlowNode, tool: SchedulingTool, when: string | null, reason?: string | null): Promise<SchedulingToolResult> {
  const { env, state } = run;
  const call = env.callId ? await callSchedulingContext(env.callId) : null;
  const contactId = env.contactId ?? call?.contactId ?? null;
  const config: AgentConfig = { ...env.config, tools: [...new Set([...env.config.tools, 'book_appointment'])] }; // the tool node itself enables scheduling
  if (node.type === 'appointment') {
    // Per-node overrides of the agent's booking rules (duration, appointment title with flow variables).
    const d = node.data;
    config.booking = { ...config.booking, ...(d.durationMin ? { durationMin: d.durationMin } : {}), ...(d.title?.trim() ? { title: fill(run, d.title).slice(0, 200) } : {}) };
  }
  const r = await runSchedulingTool(tool, { when, reason: reason ?? null }, {
    tenantId: env.tenantId,
    agentId: env.agentId,
    config,
    timezone: env.timezone,
    callId: env.callId ?? null,
    contactId,
    campaignId: call?.campaignId ?? null,
    contactName: env.ctx.contact ?? null,
    dryRun: env.isTest,
  });
  state.variables.booking_status = r.status;
  if (r.slot) state.variables.appointment_time = r.slot.label;
  else if (r.previous && tool === 'cancel_appointment') state.variables.appointment_time = r.previous.label;
  const alts = r.alternatives ?? [];
  state.variables.appointment_options = joinOr(alts.map((a) => a.label)).slice(0, 1000);
  state.variables.appointment_options_iso = alts.map((a) => a.startsAt).join('|').slice(0, 1000);
  if ((r.status === 'booked' || r.status === 'rescheduled') && r.slot) {
    const whenVar = node.type === 'appointment' ? (node.data.whenVariable ?? '') : typeof node.data.config?.whenVariable === 'string' ? node.data.config.whenVariable : '';
    if (whenVar) state.variables[whenVar] = r.slot.label;
    if (r.status === 'booked') state.pendingActions = [...state.pendingActions.filter((p) => p.action !== 'book_appointment'), { action: 'book_appointment' as const, when: r.slot.label }].slice(-10);
  }
  return r;
}

async function runTool(run: Run, node: FlowNode): Promise<{ output?: unknown; error?: string; wait?: boolean; say?: string }> {
  const { env, state } = run;
  const cfg = (node.data.config ?? {}) as Record<string, any>;
  const live = !env.isTest && !!env.contactId;
  const queue = (action: 'book_appointment' | 'callback' | 'dnc', when?: string) => {
    state.pendingActions = [...state.pendingActions.filter((p) => p.action !== action), { action, ...(when ? { when: when.slice(0, 300) } : {}) }].slice(-10);
  };
  const whenOf = () => {
    const whenVar = typeof cfg.whenVariable === 'string' ? cfg.whenVariable : '';
    return (whenVar && state.variables[whenVar]) || state.variables.last_utterance || '';
  };
  try {
    switch (node.data.tool) {
      case 'book_appointment':
      case 'reschedule_appointment': {
        const tool = node.data.tool;
        const r = await runFlowScheduling(run, node, tool, whenOf() || null);
        // Success is confirmed by the node's own text (or the next node, e.g. "Booked for {{when}}").
        if (r.status === 'booked' || r.status === 'rescheduled') return { output: { status: r.status, slot: r.slot?.label, simulated: r.simulated ?? false } };
        if (r.status === 'unavailable' || r.status === 'invalid' || r.status === 'need_time') {
          // Offer the nearest alternatives and wait for the caller's choice.
          state.awaiting = { nodeId: node.id, kind: 'slot_choice', attempts: 0, turns: 0, fieldIndex: 0, formData: {} };
          say(run, r.message);
          return { output: { status: r.status, alternatives: (r.alternatives ?? []).map((a) => a.label) }, wait: true };
        }
        return { output: { status: r.status }, say: r.message, ...(r.status === 'error' ? { error: r.message } : {}) };
      }
      case 'check_availability': {
        const r = await runFlowScheduling(run, node, 'check_availability', whenOf() || null);
        return { output: { status: r.status, alternatives: (r.alternatives ?? []).map((a) => a.label) }, say: r.message };
      }
      case 'cancel_appointment': {
        const reasonVar = typeof cfg.reasonVariable === 'string' ? cfg.reasonVariable : '';
        const reason = (reasonVar && state.variables[reasonVar]) || String(cfg.reason ?? '') || state.variables.last_utterance || '';
        const r = await runFlowScheduling(run, node, 'cancel_appointment', null, reason.slice(0, 500));
        return { output: { status: r.status, appointment: r.previous?.label ?? null, simulated: r.simulated ?? false }, say: r.message };
      }
      case 'schedule_callback': {
        const whenVar = typeof cfg.whenVariable === 'string' ? cfg.whenVariable : '';
        const when = (whenVar && state.variables[whenVar]) || state.variables.last_utterance || '';
        const action = 'callback' as const;
        queue(action, when);
        return { output: { queued: action, when: when || 'next available', note: 'Created by post-call processing when the flow ends' } };
      }
      case 'add_tag': {
        const tag = fill(run, String(cfg.tag ?? '')).trim().slice(0, 40);
        if (!tag) return { error: 'No tag configured' };
        if (!live) return { output: { tag, simulated: true } };
        const [c] = await db.select({ tags: contacts.tags }).from(contacts).where(and(eq(contacts.id, env.contactId!), eq(contacts.tenantId, env.tenantId)));
        if (!c) return { error: 'Contact not found' };
        if (!c.tags.includes(tag)) await db.update(contacts).set({ tags: [...c.tags, tag].slice(0, 50), updatedAt: new Date() }).where(and(eq(contacts.id, env.contactId!), eq(contacts.tenantId, env.tenantId)));
        return { output: { tag } };
      }
      case 'update_lead_stage': {
        const stage = String(cfg.stage ?? '');
        if (!(LEAD_STAGES as readonly string[]).includes(stage)) return { error: `Unknown lead stage "${stage}"` };
        if (!live) return { output: { stage, simulated: true } };
        await db.update(contacts).set({ leadStage: stage, updatedAt: new Date() }).where(and(eq(contacts.id, env.contactId!), eq(contacts.tenantId, env.tenantId)));
        return { output: { stage } };
      }
      case 'send_whatsapp': {
        const r = await flowWhatsApp(run, cfg, true);
        return r;
      }
      case 'add_to_dnc': {
        queue('dnc');
        if (env.isTest || !env.contactPhone) return { output: { simulated: true } };
        await db
          .insert(suppressionEntries)
          .values({ tenantId: env.tenantId, phoneE164: env.contactPhone, reason: String(cfg.reason || 'Requested during a flow call').slice(0, 200), source: 'call_outcome' })
          .onConflictDoNothing();
        return { output: { suppressed: true } };
      }
      default:
        return { error: 'No tool selected' };
    }
  } catch (err) {
    return { error: `${node.data.tool} failed: ${(err as Error).message}` };
  }
}

// ---------------------------------------------------------------- WhatsApp (tool node + Send WhatsApp node)

/** Same contract for `tool: send_whatsapp` and the Send WhatsApp node: simulated in tests, real via services/messaging. */
async function flowWhatsApp(run: Run, cfg: Record<string, any>, rethrow = false): Promise<{ output?: unknown; error?: string }> {
  const { env } = run;
  const body = cfg.body ? fill(run, String(cfg.body)) : null;
  const templateVars = Array.isArray(cfg.templateVars) ? cfg.templateVars.map((v: unknown) => fill(run, String(v))) : undefined;
  if (env.isTest || (!env.contactId && !env.contactPhone)) return { output: { simulated: true, templateName: cfg.templateName ?? null, body } };
  try {
    const r = await sendWhatsApp({ tenantId: env.tenantId, contactId: env.contactId ?? null, to: env.contactPhone ?? null, templateName: cfg.templateName ?? null, templateVars, body, source: 'flow', callId: env.callId ?? null });
    return { output: r };
  } catch (err) {
    if (rethrow) throw err;
    return { error: `WhatsApp message not sent: ${(err as Error).message}` };
  }
}

// ---------------------------------------------------------------- Appointment node

/**
 * Book through the scheduling service: with a known time (whenVariable) book it directly; otherwise ask
 * (offering the next free slots). Taken / invalid times → nearest alternatives and wait for the choice.
 * Outputs: "next" (booked) and "failed" (optional; unconnected failures continue on "next" with
 * {{booking_status}} = failed and a callback queued).
 */
async function runAppointment(run: Run, node: FlowNode, t0: number): Promise<NodeResult> {
  const d = node.data;
  const when = d.whenVariable ? (run.state.variables[d.whenVariable] ?? '').trim() : '';
  const waitForChoice = () => {
    run.state.awaiting = { nodeId: node.id, kind: 'slot_choice', attempts: 0, turns: 0, fieldIndex: 0, formData: {} };
  };
  if (!when) {
    const avail = await runFlowScheduling(run, node, 'check_availability', null);
    const ask = fill(run, d.text) || 'What day and time would suit you best?';
    const offer = avail.alternatives?.length ? ` I have ${run.state.variables.appointment_options} available.` : '';
    say(run, `${ask}${offer}`);
    waitForChoice();
    log(run, node, { output: { asking: true, alternatives: (avail.alternatives ?? []).map((a) => a.label) }, t0 });
    return { wait: true };
  }
  const r = await runFlowScheduling(run, node, 'book_appointment', when);
  if (r.status === 'booked') {
    log(run, node, { input: { when }, output: { status: r.status, slot: r.slot?.label ?? null, simulated: r.simulated ?? false }, t0 });
    return { handle: 'next' };
  }
  if (r.status === 'unavailable' || r.status === 'invalid' || r.status === 'need_time') {
    say(run, r.message);
    waitForChoice();
    log(run, node, { input: { when }, output: { status: r.status, alternatives: (r.alternatives ?? []).map((a) => a.label) }, t0 });
    return { wait: true };
  }
  run.state.variables.booking_status = 'failed';
  log(run, node, { input: { when }, output: { status: r.status }, error: r.status === 'error' ? r.message : `Not booked (${r.status})`, t0 });
  if (outgoingTarget(run.flow, node, 'failed')) return { handle: 'failed' };
  say(run, r.message);
  run.state.pendingActions = [...run.state.pendingActions.filter((p) => p.action !== 'callback'), { action: 'callback' as const }].slice(-10);
  return { handle: 'next' };
}

// ---------------------------------------------------------------- Webhook node

const bump = (run: Run, key: string) => {
  run.state.counters = { ...run.state.counters, [key]: (run.state.counters[key] ?? 0) + 1 };
};

/** JSON document a Webhook node POSTs (also documented in docs/API.md). */
export function webhookPayload(run: { env: FlowEnv; state: FlowState }, node: FlowNode) {
  const { env, state } = run;
  const c = env.ctx.contact;
  const variables = Object.fromEntries(Object.entries(state.variables).filter(([k]) => !k.endsWith('_iso')));
  return {
    event: 'flow.webhook',
    version: 1,
    sentAt: new Date().toISOString(),
    test: env.isTest,
    flow: { id: env.agentId, name: env.agentName },
    node: { id: node.id, label: flowNodeLabel(node) },
    executionId: state.executionId,
    callId: env.callId ?? null,
    contact: { id: env.contactId ?? null, phone: env.contactPhone ?? null, firstName: c?.firstName ?? null, lastName: c?.lastName ?? null, company: c?.company ?? null },
    variables,
  };
}

async function runWebhook(run: Run, node: FlowNode): Promise<{ handle: 'next' | 'error'; request: unknown; output?: unknown; error?: string }> {
  const d = node.data;
  const { env, state } = run;
  const failHandle = d.wait ? ('error' as const) : ('next' as const);
  if ((state.counters.webhooks ?? 0) >= FLOW_MAX_WEBHOOKS_PER_RUN) return { handle: failHandle, request: null, error: `Rate limit: at most ${FLOW_MAX_WEBHOOKS_PER_RUN} webhooks per conversation` };
  bump(run, 'webhooks');
  const url = fillFlowText((d.url ?? '').trim(), state.variables, env, encodeURIComponent);
  const request = { method: 'POST', url: url.replace(/([?&][^=]*(?:key|token|secret)[^=]*=)[^&]+/gi, '$1***'), signed: !!d.secret };
  if (!/^https:\/\//i.test(url)) return { handle: failHandle, request, error: 'Webhook URL must start with https://' };
  const headers: Record<string, string> = { 'user-agent': 'VoxPilotFlow/1.0', 'content-type': 'application/json', accept: 'application/json, */*;q=0.5' };
  for (const h of d.headers ?? []) {
    const key = h.key.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,100}$/.test(key) || BLOCKED_HEADERS.has(key) || key === 'content-type' || key === 'voxpilot-signature') continue;
    headers[key] = (h.secret ? decryptSecret(h.value) : fillFlowText(h.value, state.variables, env)).replace(/[\r\n]/g, ' ').slice(0, 1000);
  }
  const body = JSON.stringify(webhookPayload(run, node));
  if (d.secret) {
    const secret = decryptSecret(d.secret);
    // Same scheme as VoxPilot's outbound webhooks: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${body}`)>
    const t = Math.floor(Date.now() / 1000);
    if (secret) headers['voxpilot-signature'] = `t=${t},v1=${hmacSha256Hex(secret, `${t}.${body}`)}`;
  }
  const timeoutMs = d.timeoutMs ?? 5000;
  const send = async (): Promise<number> => {
    const parsed = await assertPublicUrl(url);
    const res = await fetch(parsed, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  };
  const describe = (err: unknown) => {
    const e = err as Error;
    return err instanceof SsrfError ? `Blocked: ${e.message}` : e.name === 'TimeoutError' || e.name === 'AbortError' ? `Request timed out after ${timeoutMs} ms` : `Request failed: ${e.message}`;
  };
  // Fire-and-forget on live calls; the test console and "wait" nodes report the result.
  if (!d.wait && !env.isTest) {
    void send()
      .then((status) => status >= 300 && logger.warn({ status, agentId: env.agentId, nodeId: node.id }, 'flow webhook non-2xx'))
      .catch((err) => logger.warn({ err: describe(err), agentId: env.agentId, nodeId: node.id }, 'flow webhook failed'));
    state.variables.webhook_status = 'queued';
    return { handle: 'next', request, output: { queued: true } };
  }
  try {
    const status = await send();
    state.variables.webhook_status = String(status);
    const ok = status >= 200 && status < 300;
    return { handle: ok ? 'next' : failHandle, request, output: { status }, ...(ok ? {} : { error: status >= 300 && status < 400 ? 'Redirects are not followed for webhooks' : `HTTP ${status}` }) };
  } catch (err) {
    state.variables.webhook_status = '0';
    return { handle: failHandle, request, error: describe(err) };
  }
}

// ---------------------------------------------------------------- Send Email node

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function runSendEmail(run: Run, node: FlowNode): Promise<{ output?: unknown; error?: string }> {
  const d = node.data;
  const { env, state } = run;
  const to = [
    ...new Set(
      emailRecipients(d.to)
        .flatMap((r) => emailRecipients(fill(run, r)))
        .map((r) => r.toLowerCase()),
    ),
  ];
  const valid = to.filter(isEmailAddress).slice(0, 5);
  const invalid = to.filter((r) => !isEmailAddress(r));
  if (!valid.length) {
    state.variables.email_status = 'invalid_recipient';
    return { error: `No valid recipient${invalid.length ? ` ("${invalid.join('", "').slice(0, 200)}")` : ''} — email not sent` };
  }
  const sent = state.counters.emails ?? 0;
  if (sent + valid.length > FLOW_MAX_EMAILS_PER_RUN) {
    state.variables.email_status = 'rate_limited';
    return { error: `Rate limit: at most ${FLOW_MAX_EMAILS_PER_RUN} emails per conversation` };
  }
  const subject = fill(run, d.subject).replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || 'Message from your voice agent';
  const text = fill(run, d.body).slice(0, 10000);
  if (env.isTest && !env.callId) {
    state.variables.email_status = 'simulated';
    return { output: { simulated: true, note: 'Test console: email not sent', to: valid, subject, body: text, ...(invalid.length ? { skipped: invalid } : {}) } };
  }
  const html = escapeHtml(text).replace(/\r?\n/g, '<br>');
  for (const addr of valid) await sendEmail(addr, subject, escapeHtml(subject), html);
  state.counters = { ...state.counters, emails: sent + valid.length };
  state.variables.email_status = 'sent';
  return { output: { sent: valid.length, to: valid, subject, ...(invalid.length ? { skipped: invalid } : {}) } };
}

// ---------------------------------------------------------------- public API

/**
 * Execute one caller turn of a flow.
 * - prior=null, userText=null → opening (start node … first question).
 * - prior=null, userText set  → phone pipeline first turn: the opening was already spoken by
 *   openingLine(), so its segments are not repeated; the caller's words answer the first question.
 */
export async function runFlowTurn(flow: Flow, prior: FlowState | null, userText: string | null, env: FlowEnv): Promise<FlowTurnOutput> {
  const state = prior ? flowStateSchema.parse(structuredClone(prior)) : newFlowState(flow);
  const run: Run = { flow, env, state, steps: [], said: [], cues: [], hops: 0, action: 'continue', model: 'flow-engine', offline: false };
  if (!prior) {
    const start = flow.nodes.find((n) => n.type === 'start');
    if (!start) fail(run, null, 'The flow has no Start node');
    else await execute(run, start.id);
    if (userText !== null) {
      // The opening was already played when the call was answered — drop it from this turn.
      const preview = flowOpeningCues(flow, env).map((c) => JSON.stringify(c));
      let k = 0;
      while (k < preview.length && k < run.cues.length && JSON.stringify(run.cues[k]) === preview[k]) k++;
      run.cues.splice(0, k);
      run.said = run.cues.flatMap((c) => (c.kind === 'say' ? [c.text] : []));
    }
  } else if (state.status !== 'running') {
    say(run, fillFlowText(env.config.closing || 'Thank you for calling. Goodbye.', state.variables, env));
    run.action = state.status === 'transferred' ? 'escalate' : 'end';
  }
  if (userText !== null && state.status === 'running') {
    state.variables.last_utterance = userText.slice(0, 2000);
    if (state.awaiting) {
      run.hops = 0;
      const next = await consume(run, userText);
      if (next) await execute(run, next);
    } else {
      // Nothing is waiting (e.g. the flow was edited mid-call) — end gracefully.
      say(run, fillFlowText(env.config.closing || 'Thank you for your time. Goodbye.', state.variables, env));
      complete(run);
    }
  }
  return {
    reply: run.said.join(' ').slice(0, 2000),
    segments: run.said,
    cues: run.cues,
    action: run.action,
    appointmentHint: run.appointmentHint,
    transferNumber: run.transferNumber,
    state: run.state,
    steps: run.steps,
    model: run.model,
    offline: run.offline,
  };
}

// ---------------------------------------------------------------- persistence (calls + execution log)

export interface TurnStateContext {
  state: FlowState | null;
  call: typeof calls.$inferSelect | null;
  contactId: string | null;
  contactPhone: string | null;
  isTest: boolean;
}

/** Real calls keep their state in calls.flow_state; test-console turns pass it explicitly. */
export async function loadTurnState(agent: RuntimeAgent, opts: { callId?: string; flowState?: FlowState | null }): Promise<TurnStateContext> {
  if (opts.callId) {
    const [call] = await db.select().from(calls).where(and(eq(calls.id, opts.callId), eq(calls.tenantId, agent.tenantId)));
    if (call) {
      const parsed = call.flowState ? flowStateSchema.safeParse(call.flowState) : null;
      let contactPhone: string | null = null;
      if (call.contactId) {
        const [c] = await db.select({ phone: contacts.phoneE164 }).from(contacts).where(and(eq(contacts.id, call.contactId), eq(contacts.tenantId, agent.tenantId)));
        contactPhone = c?.phone ?? null;
      }
      return { state: parsed?.success ? parsed.data : null, call, contactId: call.contactId, contactPhone: contactPhone ?? (call.direction === 'inbound' ? call.fromNumber : call.toNumber), isTest: call.isTest };
    }
  }
  return { state: opts.flowState ?? null, call: null, contactId: null, contactPhone: null, isTest: true };
}

/** Append this turn to its flow_executions row (creating it on the first turn) and persist call state. */
export async function persistTurn(agent: RuntimeAgent & { version?: number | null }, tc: TurnStateContext, state: FlowState, steps: FlowStepEntry[], prevStatus: FlowState['status'] | null): Promise<string> {
  const status = state.status;
  const ended = status !== 'running';
  const lastNodeId = steps[steps.length - 1]?.nodeId ?? state.currentNodeId;
  const error = status === 'failed' ? ([...steps].reverse().find((s) => s.error)?.error ?? 'Flow failed') : null;
  let executionId: string | null = null;
  let wasRunning = prevStatus === null || prevStatus === 'running';
  if (state.executionId) {
    const [row] = await db
      .select({ id: flowExecutions.id, steps: flowExecutions.steps, status: flowExecutions.status })
      .from(flowExecutions)
      .where(and(eq(flowExecutions.id, state.executionId), eq(flowExecutions.tenantId, agent.tenantId), eq(flowExecutions.agentId, agent.id)));
    if (row) {
      executionId = row.id;
      wasRunning = row.status === 'running';
      await db
        .update(flowExecutions)
        .set({ steps: [...row.steps, ...steps].slice(-MAX_STEPS_PER_EXECUTION), variables: state.variables, status, currentNodeId: state.awaiting?.nodeId ?? state.currentNodeId, error, ...(ended && wasRunning ? { endedAt: new Date() } : {}) })
        .where(eq(flowExecutions.id, row.id));
    }
  }
  if (!executionId) {
    const [row] = await db
      .insert(flowExecutions)
      .values({
        tenantId: agent.tenantId,
        agentId: agent.id,
        agentVersion: tc.call?.agentVersion ?? agent.version ?? null,
        callId: tc.call?.id ?? null,
        isTest: tc.isTest,
        status,
        currentNodeId: state.awaiting?.nodeId ?? state.currentNodeId,
        steps: steps.slice(-MAX_STEPS_PER_EXECUTION),
        variables: state.variables,
        error,
        endedAt: ended ? new Date() : null,
      })
      .returning({ id: flowExecutions.id });
    executionId = row!.id;
  }
  state.executionId = executionId;
  if (tc.call) await db.update(calls).set({ flowState: state, updatedAt: new Date() }).where(and(eq(calls.id, tc.call.id), eq(calls.tenantId, agent.tenantId)));
  // Workflows/webhooks only fire for real conversations (calls, test calls), not console previews.
  if (ended && wasRunning && tc.call) {
    await emitEvent(
      agent.tenantId,
      'flow.completed',
      { executionId, agentId: agent.id, nodeId: lastNodeId, status, variables: state.variables, callId: tc.call.id, contactId: tc.contactId, isTest: tc.isTest },
      { dedupeKey: `flow.completed:${executionId}` },
    ).catch((err) => logger.warn({ err, executionId }, 'flow.completed emit failed'));
  }
  return executionId;
}

