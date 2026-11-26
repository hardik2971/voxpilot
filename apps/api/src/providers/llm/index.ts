import { config } from '../../config';
import { db } from '../../db/client';
import { providerUsage } from '../../db/schema';
import { logger } from '../../lib/logger';
import { resolveCredential } from '../credentials';
import { localEmbed } from './local';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  content: string;
  model: string;
  usage?: { prompt: number; completion: number };
  offline: boolean;
}

async function openAiKey(tenantId?: string | null) {
  const cred = await resolveCredential('openai', tenantId);
  return cred?.secrets.apiKey ?? null;
}

export async function llmAvailable(tenantId?: string | null) {
  return !!(await openAiKey(tenantId));
}

async function postOpenAi(apiKey: string, path: string, body: unknown, timeoutMs = 25_000, retries = 2): Promise<any> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${config.OPENAI_BASE_URL}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`OpenAI ${res.status}`);
      const json = (await res.json()) as any;
      if (!res.ok) throw Object.assign(new Error(`OpenAI ${res.status}: ${json?.error?.message ?? 'error'}`), { fatal: true });
      return json;
    } catch (err) {
      lastErr = err as Error;
      if ((err as any).fatal) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr ?? new Error('OpenAI request failed');
}

/** Chat completion. Returns null when no key is configured (callers use offline logic). */
export async function chat(
  tenantId: string | null,
  messages: ChatMessage[],
  opts: { model?: string; temperature?: number; json?: boolean; maxTokens?: number; callId?: string } = {},
): Promise<ChatResult | null> {
  const apiKey = await openAiKey(tenantId);
  if (!apiKey) return null;
  const model = opts.model ?? 'gpt-4o-mini';
  const started = Date.now();
  try {
    const json = await postOpenAi(apiKey, '/chat/completions', {
      model,
      messages,
      temperature: opts.temperature ?? 0.4,
      max_tokens: opts.maxTokens ?? 300,
      ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
    });
    const usage = { prompt: json.usage?.prompt_tokens ?? 0, completion: json.usage?.completion_tokens ?? 0 };
    await db
      .insert(providerUsage)
      .values({ tenantId, provider: 'openai', usageType: 'llm_tokens', quantity: usage.prompt + usage.completion, unit: 'tokens', costMinor: 0, callId: opts.callId ?? null })
      .catch(() => undefined);
    logger.debug({ model, ms: Date.now() - started, usage }, 'llm chat');
    return { content: json.choices?.[0]?.message?.content ?? '', model, usage, offline: false };
  } catch (err) {
    logger.warn({ err: (err as Error).message, model }, 'llm chat failed');
    return null;
  }
}

export async function embed(tenantId: string | null, texts: string[]): Promise<{ vectors: number[][]; model: string }> {
  const apiKey = await openAiKey(tenantId);
  if (apiKey) {
    try {
      const json = await postOpenAi(apiKey, '/embeddings', { model: config.OPENAI_EMBEDDING_MODEL, input: texts }, 60_000);
      return { vectors: json.data.map((d: any) => d.embedding as number[]), model: config.OPENAI_EMBEDDING_MODEL };
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'embedding failed, falling back to local embedder');
    }
  }
  return { vectors: texts.map(localEmbed), model: 'local-hash-1536' };
}

export async function openAiHealth(apiKey: string) {
  try {
    const res = await fetch(`${config.OPENAI_BASE_URL}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
    return { ok: res.ok, message: res.ok ? 'API key valid' : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}
