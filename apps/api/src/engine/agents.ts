import { and, eq, ne } from 'drizzle-orm';
import type { AgentConfig, AgentType } from '@voxpilot/shared';
import { db } from '../db/client';
import { agents, agentVersions, tenants } from '../db/schema';
import { logger } from '../lib/logger';
import { resolveAgentConfig, type RuntimeAgent } from './agent-runtime';

/** Settings a flow borrows from its "Voice Agent" (the flow graph, prompts and behaviour stay its own). */
export const VOICE_PROFILE_KEYS = ['voice', 'engine', 'realtime', 'ambience', 'autoLanguage', 'additionalLanguages', 'knowledgeSourceIds', 'booking'] as const satisfies readonly (keyof AgentConfig)[];

export interface VoiceProfileSource {
  id: string;
  name: string;
  language: string;
  version: number | null;
  config: AgentConfig;
}

/**
 * Load the voice agent a flow points to — tenant-scoped, never archived, never another flow, never
 * itself. Uses its published version when it has one, else its draft. Null = fall back to the
 * flow's own settings (deleted, other-tenant or invalid references are ignored safely).
 */
export async function loadVoiceProfile(tenantId: string, voiceAgentId: string | null | undefined, selfId?: string): Promise<VoiceProfileSource | null> {
  if (!voiceAgentId || voiceAgentId === selfId) return null;
  const [a] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, voiceAgentId), eq(agents.tenantId, tenantId), ne(agents.status, 'archived'), ne(agents.agentType, 'flow')));
  if (!a) return null;
  if (a.publishedVersion) {
    const [v] = await db.select().from(agentVersions).where(and(eq(agentVersions.agentId, a.id), eq(agentVersions.version, a.publishedVersion)));
    const snap = v?.snapshot as { config?: unknown; language?: string } | undefined;
    if (snap) return { id: a.id, name: a.name, language: snap.language ?? a.language, version: v!.version, config: resolveAgentConfig(snap.config) };
  }
  return { id: a.id, name: a.name, language: a.language, version: null, config: resolveAgentConfig(a.config) };
}

/** Apply a flow agent's Voice Agent reference (no-op for other agent types or without a reference). */
export async function applyVoiceAgent(agent: RuntimeAgent): Promise<RuntimeAgent> {
  if (agent.agentType !== 'flow' || !agent.config.voiceAgentId) return agent;
  try {
    const src = await loadVoiceProfile(agent.tenantId, agent.config.voiceAgentId, agent.id);
    if (!src) return agent;
    const config: AgentConfig = { ...agent.config };
    for (const k of VOICE_PROFILE_KEYS) (config as Record<string, unknown>)[k] = structuredClone(src.config[k]);
    return { ...agent, language: src.language, config };
  } catch (err) {
    logger.warn({ err: (err as Error).message, agentId: agent.id }, 'voice agent resolution failed — using the flow’s own settings');
    return agent;
  }
}

/** Load the runtime agent for a call: a pinned published version when given, else the current draft. */
export async function loadRuntimeAgent(agentId: string, version?: number | null): Promise<RuntimeAgent | null> {
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
  if (!agent) return null;
  if (version) {
    const [v] = await db.select().from(agentVersions).where(and(eq(agentVersions.agentId, agentId), eq(agentVersions.version, version)));
    if (v) {
      const snap = v.snapshot as any;
      // Snapshots older than agent types were all prompt agents.
      return applyVoiceAgent({ id: agent.id, tenantId: agent.tenantId, name: snap.name ?? agent.name, language: snap.language ?? agent.language, timezone: snap.timezone ?? agent.timezone, agentType: (snap.agentType as AgentType | undefined) ?? 'prompt', version: v.version, config: resolveAgentConfig(snap.config) });
    }
  }
  return applyVoiceAgent({ id: agent.id, tenantId: agent.tenantId, name: agent.name, language: agent.language, timezone: agent.timezone, agentType: agent.agentType as AgentType, version: null, config: resolveAgentConfig(agent.config) });
}

export async function tenantName(tenantId: string): Promise<string> {
  const [t] = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.name ?? 'our company';
}
