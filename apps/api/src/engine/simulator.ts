import { eq } from 'drizzle-orm';
import { complianceSettingsSchema } from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { calls, contacts, tenants } from '../db/schema';
import { enqueue, registerJob } from '../queue/queue';
import { agentTurn, openingLine, type AgentAction } from './agent-runtime';
import { compactScheduling } from './scheduling-tools';
import { loadRuntimeAgent } from './agents';
import { applyCallStatus } from './call-lifecycle';
import { hashSeed, personaFor } from './personas';
import { schedulingEnabled } from './scheduling-tools';
import { upcomingAppointments } from '../services/scheduling';
import type { ConversationEntry } from './insights';
import { loadCallVariables } from './call-variables';

const speed = () => Math.max(0.1, config.SIMULATOR_SPEED);
const later = (ms: number) => Math.round(ms / speed());

type Outcome = 'answered' | 'no_answer' | 'busy' | 'failed' | 'voicemail';

function outcomeFor(seed: number): Outcome {
  const r = seed % 100;
  if (r < 72) return 'answered';
  if (r < 86) return 'no_answer';
  if (r < 93) return 'busy';
  if (r < 97) return 'voicemail';
  return 'failed';
}

/** Build a full simulated conversation using the real agent runtime for agent turns. */
export async function simulateConversation(callId: string): Promise<{ conversation: ConversationEntry[]; durationSec: number }> {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call?.agentId) return { conversation: [], durationSec: 0 };
  const agent = await loadRuntimeAgent(call.agentId, call.isTest ? null : call.agentVersion);
  const [contact] = call.contactId ? await db.select().from(contacts).where(eq(contacts.id, call.contactId)) : [];
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, call.tenantId));
  if (!agent || !tenant) return { conversation: [], durationSec: 0 };
  const compliance = complianceSettingsSchema.parse(tenant.compliance ?? {});
  const ctx = { companyName: tenant.name, contact: contact ?? { firstName: 'there' }, variables: await loadCallVariables(call.id) };
  const hasAppointment = !!contact && schedulingEnabled(agent.config) && (await upcomingAppointments(call.tenantId, contact.id, 1).catch(() => [])).length > 0;
  const persona = personaFor(hashSeed(call.id + (contact?.phoneE164 ?? '')), '', { hasAppointment });
  const conv: ConversationEntry[] = [];
  let t = 0.8;
  const say = (speaker: 'agent' | 'caller', text: string, action?: string, meta?: Record<string, unknown>) => {
    conv.push({ speaker, text, at: Number(t.toFixed(1)), ...(action ? { action } : {}), ...(meta ? { meta } : {}) });
    t += Math.max(1.6, text.split(/\s+/).length / 2.5) + 0.6;
  };
  say(
    'agent',
    openingLine(agent, ctx, {
      ai: compliance.aiDisclosureEnabled ? compliance.aiDisclosureMessage : null,
      recording: call.recordingEnabled ? compliance.recordingDisclosureMessage : null,
    }),
  );
  const history: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'assistant', content: conv[0]!.text }];
  const lines = [...persona.lines];
  const maxTurns = Math.min(lines.length + 2, 10);
  for (let i = 0; i < maxTurns && i < lines.length; i++) {
    const line = lines[i]!;
    say('caller', line);
    history.push({ role: 'user', content: line });
    const turn = await agentTurn(agent, ctx, history, { callId });
    const action: AgentAction = turn.action;
    say('agent', turn.reply, action !== 'continue' ? action : undefined, {
      ...(turn.appointmentHint ? { when: turn.appointmentHint } : {}),
      ...(turn.scheduling ? { scheduling: compactScheduling(turn.scheduling) } : {}),
      ...(turn.sources.length ? { sources: turn.sources.slice(0, 2) } : {}),
      model: turn.model,
    });
    history.push({ role: 'assistant', content: turn.reply });
    // The requested slot was taken: the simulated caller accepts the first alternative the agent offered.
    const alt = turn.scheduling?.status === 'unavailable' ? turn.scheduling.alternatives?.[0] : undefined;
    if (alt) lines.splice(i + 1, 0, `${alt.label} works for me.`);
    if (['end', 'dnc', 'escalate'].includes(action)) break;
    // Flow / incoming agents: stop once the flow has finished (booked, transferred, completed).
    if (turn.flowState && turn.flowState.status !== 'running') break;
    if (t > agent.config.behavior.maxDurationSec) break;
  }
  return { conversation: conv, durationSec: Math.min(Math.round(t + 1), agent.config.behavior.maxDurationSec) };
}

/**
 * Drives a simulated call through provider-like callbacks:
 * initiated → ringing → (answered → completed) | no_answer | busy | failed.
 */
export async function runSimulatorStep(callId: string, step: string) {
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call) return;
  const outcome = call.isTest ? 'answered' : outcomeFor(hashSeed(call.id));
  switch (step) {
    case 'start':
      await applyCallStatus(callId, 'ringing', { dedupeKey: `sim:${callId}:ringing` });
      await enqueue('simulator.step', { callId, step: 'pickup' }, { delayMs: later(2500 + (hashSeed(callId) % 3000)), dedupeKey: `simstep:${callId}:pickup` });
      return;
    case 'pickup': {
      if (outcome === 'no_answer') return void (await applyCallStatus(callId, 'no_answer', { dedupeKey: `sim:${callId}:no_answer`, failureCode: 'no-answer', failureReason: 'No answer after 30 seconds' }));
      if (outcome === 'busy') return void (await applyCallStatus(callId, 'busy', { dedupeKey: `sim:${callId}:busy`, failureCode: 'busy', failureReason: 'Line busy' }));
      if (outcome === 'failed') return void (await applyCallStatus(callId, 'failed', { dedupeKey: `sim:${callId}:failed`, failureCode: '32005', failureReason: 'Carrier rejected the call (simulated)' }));
      await applyCallStatus(callId, 'in_progress', { dedupeKey: `sim:${callId}:answered`, answeredBy: outcome === 'voicemail' ? 'machine_end_beep' : 'human' });
      if (outcome === 'voicemail') {
        await db.update(calls).set({ disposition: 'voicemail', conversation: [{ speaker: 'agent', text: 'Voicemail detected — left a short message asking the contact to call back.', at: 0 }] as any }).where(eq(calls.id, callId));
        await enqueue('simulator.step', { callId, step: 'hangup', durationSec: 18 }, { delayMs: later(4000), dedupeKey: `simstep:${callId}:hangup` });
        return;
      }
      const { conversation, durationSec } = await simulateConversation(callId);
      await db.update(calls).set({ conversation: conversation as any, recordingConsent: call.recordingEnabled, updatedAt: new Date() }).where(eq(calls.id, callId));
      // Compress real-time so the live monitor shows calls in progress without waiting minutes.
      await enqueue('simulator.step', { callId, step: 'hangup', durationSec }, { delayMs: later(Math.min(20_000, durationSec * 120)), dedupeKey: `simstep:${callId}:hangup` });
      return;
    }
    case 'hangup':
      return;
  }
}

registerJob('simulator.run', 'calls', async (d: { callId: string }) => runSimulatorStep(d.callId, 'start'));
registerJob('simulator.step', 'calls', async (d: { callId: string; step: string; durationSec?: number }) => {
  if (d.step === 'hangup') {
    const [call] = await db.select().from(calls).where(eq(calls.id, d.callId));
    if (!call) return;
    const answeredAt = call.answeredAt ?? new Date();
    await applyCallStatus(d.callId, 'completed', { dedupeKey: `sim:${d.callId}:completed`, durationSec: d.durationSec, at: new Date(answeredAt.getTime() + (d.durationSec ?? 30) * 1000) });
    return;
  }
  return runSimulatorStep(d.callId, d.step);
});
