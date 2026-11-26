/**
 * Fills forms from completed calls for prompt / incoming agents that list `config.formIds`.
 * Flow agents submit forms from their form nodes instead.
 *
 * Extraction: LLM JSON extraction when a model is configured; otherwise an offline pass that
 * uses call_insights.extracted values with matching keys, question→answer pairing on the
 * transcript and regex extraction (email, phone, number, yes/no, date) from the caller's turns.
 * A form is submitted only when every required field was captured.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { agents, callInsights, calls, formSubmissions, tenants } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { parseNaturalTime } from '../lib/natural-time';
import { chat } from '../providers/llm';
import { getFormForAgent, submitForm, validateFormData, type FormFieldDef } from '../services/forms';
import { isPluginEnabled } from '../services/plugins';
import { loadRuntimeAgent } from './agents';
import { onDomainEvent } from './hooks';

type Turn = { speaker: string; text: string };

const STOP = new Set(['the', 'a', 'an', 'your', 'you', 'is', 'are', 'do', 'what', 'of', 'to', 'and', 'or', 'for', 'in', 'on', 'how', 'any', 'have', 'there', 'can', 'please', 'tell', 'me', 'my', 'is', 'it', 'would', 'like', 'best']);
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/i;
const PHONE = /(\+?\d[\d\s().-]{6,18}\d)/;
const NUMBER = /-?\$?\d[\d,]*(?:\.\d+)?/;
const YES = /\b(yes|yeah|yep|yup|sure|correct|absolutely|definitely|i do|i am|we do|we are|of course)\b/i;
const NO = /\b(no|nope|nah|not really|i don't|i do not|we don't|we do not|i'm not|we're not|never)\b/i;
const DATEISH = /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|morning|afternoon|evening|\d{1,2}(:\d{2})?\s?(am|pm)|\d{4}-\d{2}-\d{2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

function extractTyped(field: FormFieldDef, text: string, tz: string, now: Date): unknown {
  switch (field.type) {
    case 'email':
      return text.match(EMAIL)?.[0] ?? null;
    case 'phone':
      return text.match(PHONE)?.[1] ?? null;
    case 'number': {
      const m = text.match(NUMBER)?.[0];
      return m ? m.replace(/[$,]/g, '') : null;
    }
    case 'boolean':
      if (NO.test(text)) return false;
      if (YES.test(text)) return true;
      return null;
    case 'date':
      return DATEISH.test(text) ? parseNaturalTime(text, tz, now).toISOString() : null;
    case 'select': {
      const lower = text.toLowerCase();
      return (field.options ?? []).find((o) => o && lower.includes(o.toLowerCase())) ?? null;
    }
    default: {
      const t = text.trim().replace(/\s+/g, ' ');
      return t.length >= 2 ? t.slice(0, 500) : null;
    }
  }
}

/** Offline extraction (no LLM). Exported for tests. */
export function extractOffline(fields: FormFieldDef[], turns: Turn[], insightsExtracted: Record<string, unknown>, tz = 'UTC', now = new Date()): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const callerText = turns.filter((t) => t.speaker !== 'agent').map((t) => t.text);
  for (const f of fields) {
    const fromInsights = insightsExtracted?.[f.key];
    if (fromInsights !== undefined && fromInsights !== null && fromInsights !== '') {
      out[f.key] = fromInsights;
      continue;
    }
    // Question → answer: the caller turn right after the agent turn that best matches the field.
    const needles = new Set([...words(f.label), ...words(f.prompt ?? ''), ...f.key.split('_').filter((w) => w.length > 2)]);
    let best = -1;
    let bestScore = 0;
    turns.forEach((t, i) => {
      if (t.speaker !== 'agent') return;
      const score = words(t.text).filter((w) => needles.has(w)).length;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    let value: unknown = null;
    if (best >= 0) {
      const answer = turns.slice(best + 1).find((t) => t.speaker !== 'agent');
      if (answer) value = extractTyped(f, answer.text, tz, now);
    }
    // Pattern types can be found anywhere the caller spoke.
    if ((value === null || value === undefined) && (f.type === 'email' || f.type === 'phone')) {
      for (const t of callerText) {
        value = extractTyped(f, t, tz, now);
        if (value) break;
      }
    }
    if (value !== null && value !== undefined) out[f.key] = value;
  }
  return out;
}

async function extractWithLlm(tenantId: string, callId: string, fields: FormFieldDef[], turns: Turn[]): Promise<Record<string, unknown> | null> {
  const transcript = turns
    .map((t) => `${t.speaker === 'agent' ? 'Agent' : 'Caller'}: ${t.text}`)
    .join('\n')
    .slice(-12_000);
  const spec = fields.map((f) => `- ${f.key} (${f.type}${f.options?.length ? `: one of ${f.options.join(' | ')}` : ''}${f.required ? ', required' : ''}): ${f.label}${f.prompt ? ` — asked as "${f.prompt}"` : ''}`).join('\n');
  const r = await chat(
    tenantId,
    [
      { role: 'system', content: 'You extract form answers from phone call transcripts. Only use what the caller actually said. Respond with a JSON object whose keys are exactly the field keys; use null when the caller did not provide a value. Booleans as true/false, numbers as numbers, dates as ISO 8601.' },
      { role: 'user', content: `Fields:\n${spec}\n\nTranscript:\n${transcript}` },
    ],
    { json: true, temperature: 0, maxTokens: 600, callId },
  );
  if (!r?.content) return null;
  try {
    const j = JSON.parse(r.content);
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Fills and submits every form configured on the call's agent. Returns submitted form ids. */
export async function fillFormsFromCall(tenantId: string, callId: string): Promise<string[]> {
  const [call] = await db.select().from(calls).where(and(eq(calls.id, callId), eq(calls.tenantId, tenantId)));
  if (!call?.agentId) return [];
  const [agent] = await db.select({ agentType: agents.agentType, config: agents.config }).from(agents).where(and(eq(agents.id, call.agentId), eq(agents.tenantId, tenantId)));
  if (!agent || !['prompt', 'incoming'].includes(agent.agentType)) return [];
  // Use the agent version the call actually ran with (draft config for test calls).
  const runtime = await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion);
  const cfg = (runtime?.config ?? agent.config) as { formIds?: unknown };
  const formIds = Array.isArray(cfg.formIds) ? (cfg.formIds as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 10) : [];
  if (!formIds.length) return [];
  const turns = ((call.conversation ?? []) as Turn[]).filter((t) => t && typeof t.text === 'string');
  if (!turns.some((t) => t.speaker !== 'agent')) return [];
  const [ins] = await db.select({ extracted: callInsights.extracted }).from(callInsights).where(eq(callInsights.callId, call.id));
  const [tenant] = await db.select({ timezone: tenants.timezone, country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
  const submitted: string[] = [];

  for (const formId of formIds) {
    const form = await getFormForAgent(tenantId, formId);
    if (!form) continue;
    const [already] = await db.select({ id: formSubmissions.id }).from(formSubmissions).where(and(eq(formSubmissions.tenantId, tenantId), eq(formSubmissions.formId, form.id), eq(formSubmissions.callId, call.id)));
    if (already) continue; // idempotent across job retries
    const fromLlm = await extractWithLlm(tenantId, call.id, form.fields, turns).catch(() => null);
    const offline = extractOffline(form.fields, turns, (ins?.extracted ?? {}) as Record<string, unknown>, tenant?.timezone ?? 'UTC', call.endedAt ?? new Date());
    const raw: Record<string, unknown> = { ...offline };
    if (fromLlm) for (const [k, v] of Object.entries(fromLlm)) if (v !== null && v !== undefined && v !== '') raw[k] = v;
    // Drop values that fail type coercion so a single bad optional answer does not block the form.
    const check = validateFormData(form.fields, raw, tenant?.country ?? 'US');
    const clean: Record<string, unknown> = {};
    for (const f of form.fields) if (!check.errors.some((e) => e.field === f.key)) clean[f.key] = check.data[f.key];
    const missingRequired = form.fields.filter((f) => f.required && (clean[f.key] === null || clean[f.key] === undefined));
    if (missingRequired.length) {
      logger.debug({ callId, formId, missing: missingRequired.map((f) => f.key) }, 'form not submitted: required fields missing');
      continue;
    }
    try {
      await submitForm({ tenantId, formId: form.id, data: clean, source: 'call', callId: call.id, contactId: call.contactId, agentId: call.agentId });
      submitted.push(form.id);
    } catch (err) {
      if (err instanceof AppError && err.status < 500) logger.debug({ callId, formId, err: err.message }, 'form from call rejected');
      else throw err;
    }
  }
  return submitted;
}

onDomainEvent('forms.fill-from-call', ['call.completed'], async (ev) => {
  if (!(await isPluginEnabled('forms').catch(() => true))) return;
  const callId = ev.data?.call?.id;
  if (!callId) return;
  await fillFormsFromCall(ev.tenantId, String(callId));
});
