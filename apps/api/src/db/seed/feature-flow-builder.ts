import { FLOW_TEMPLATES, agentConfigSchema, type AgentConfig } from '@voxpilot/shared';
import { db } from '../client';
import * as s from '../schema';
import type { FeatureSeedCtx } from './features';

/**
 * Flow Builder demo: the "Real Estate Site Visit Booking" template as an inactive (never published)
 * flow, like a freshly created flow in the Flow Builder. Nova (feature-flow.ts) stays the live flow.
 */
export async function seedFlowBuilderDemo(ctx: FeatureSeedCtx): Promise<void> {
  const t = FLOW_TEMPLATES.find((x) => x.id === 'flow-real-estate-site-visit');
  if (!t) return;
  const ava = ctx.ava.config as AgentConfig;
  const config = agentConfigSchema.parse({
    flow: structuredClone(t.flow),
    voice: ava.voice,
    closing: 'Thank you for your time. Have a great day!',
    booking: { durationMin: 60, title: 'Site visit' },
  });
  await db.insert(s.agents).values({
    tenantId: ctx.tenantId,
    name: 'DEMO - Real Estate Site Visit Booking',
    description: 'DEMO: Qualifies real-estate enquiries (configuration, budget, timeline) and books a site visit, then notifies the sales team.',
    language: 'en-US',
    timezone: ctx.timezone,
    direction: 'both',
    agentType: 'flow',
    status: 'draft',
    config,
    createdBy: ctx.owner.id,
    createdAt: ctx.ago(1),
    updatedAt: ctx.ago(1),
  });
}
