import { eq } from 'drizzle-orm';
import { agentConfigSchema, type AgentConfig, type Flow, type FlowState, type FlowStepEntry } from '@voxpilot/shared';
import { db } from '../client';
import * as s from '../schema';
import { runFlowTurn, type FlowEnv } from '../../engine/flow-runtime';
import { getFormForAgent } from '../../services/forms';
import type { FeatureSeedCtx } from './features';

const VOICE = { provider: 'simulator' as const, voiceId: 'demo-priya', voiceName: 'Priya', model: 'eleven_turbo_v2_5', stability: 0.5, similarityBoost: 0.75, style: 0.2, speed: 1 };

/** Nova's flow: greeting → homeowner → (human → transfer | renter → exit) → bill → (low → tag + exit | high → [survey form] → time → book → end). */
function novaFlow(solarSurveyFormId: string | null): Flow {
  const n = (id: string, type: Flow['nodes'][number]['type'], x: number, y: number, data: Flow['nodes'][number]['data']) => ({ id, type, position: { x, y }, data });
  const nodes: Flow['nodes'] = [
    n('start', 'start', 0, 0, { label: 'Greeting', text: 'Hi {{first_name}}, this is Nova from {{company}}. You asked about going solar, and I have two quick questions.' }),
    n('owner', 'question', 0, 170, { label: 'Homeowner?', text: 'First, do you own your home?', variable: 'homeowner', validation: 'any', retries: 1 }),
    n(
      'c_owner',
      'condition',
      0,
      340,
      {
        label: 'Owner or wants a person?',
        branches: [
          { id: 'human', label: 'Asked for a person', match: 'any', rules: [{ variable: 'homeowner', op: 'matches_any', value: 'person, human, representative, someone, manager' }] },
          { id: 'owner', label: 'Homeowner', match: 'all', rules: [{ variable: 'homeowner', op: 'is_yes', value: '' }] },
        ],
      },
    ),
    n('transfer', 'transfer', -420, 510, { label: 'Solar advisor desk', text: 'Of course, let me connect you with one of our solar advisors now.', number: '+14155550188' }),
    n('renter', 'end', 420, 510, { label: 'Renter exit', text: 'Thanks for letting me know. Solar needs the property owner, so I will not take more of your time. Have a great day!' }),
    n('bill', 'question', 0, 510, { label: 'Monthly bill', text: 'Great. Roughly how much is your average monthly electric bill?', variable: 'monthly_bill', validation: 'number', retries: 2, retryText: 'Just a rough number is fine, for example 150 dollars.' }),
    n('c_bill', 'condition', 0, 680, { label: 'Bill over $100?', branches: [{ id: 'fit', label: 'Good fit (over $100)', match: 'all', rules: [{ variable: 'monthly_bill', op: 'gt', value: '100' }] }] }),
    n('tag_low', 'tool', 380, 850, { label: 'Tag low bill', tool: 'add_tag', config: { tag: 'solar-low-bill' } }),
    n('end_low', 'end', 380, 1020, { label: 'Low bill exit', text: 'With a bill around {{monthly_bill}} dollars solar may not save you much yet, so I will email you our savings guide instead. Thanks, {{first_name}}!' }),
    n('when', 'question', -200, 1020, { label: 'Consultation time', text: 'Good news, you look like a strong fit. What day and time works for a free 20-minute design consultation?', variable: 'preferred_time', validation: 'date', retries: 2, retryText: 'Which day works best, for example tomorrow at 10am?' }),
    n('book', 'tool', -200, 1190, { label: 'Book consultation', tool: 'book_appointment', config: { whenVariable: 'preferred_time' } }),
    n('end_booked', 'end', -200, 1360, { label: 'Booked', text: "You're booked for {{preferred_time}}. You'll get a text confirmation shortly. Thanks, {{first_name}}!" }),
  ];
  const e = (source: string, target: string, handle?: string) => ({ id: `e_${source}_${handle ?? 'next'}_${target}`, source, target, sourceHandle: handle ?? null });
  const edges: Flow['edges'] = [e('start', 'owner'), e('owner', 'c_owner'), e('c_owner', 'transfer', 'human'), e('c_owner', 'bill', 'owner'), e('c_owner', 'renter', 'else'), e('bill', 'c_bill'), e('c_bill', 'tag_low', 'else'), e('tag_low', 'end_low'), e('when', 'book'), e('book', 'end_booked')];
  if (solarSurveyFormId) {
    nodes.push(n('survey', 'form', -200, 850, { label: 'Solar site survey', formId: solarSurveyFormId }));
    edges.push(e('c_bill', 'survey', 'fit'), e('survey', 'when', 'submitted'));
  } else edges.push(e('c_bill', 'when', 'fit'));
  return { nodes, edges, variables: [] };
}

/** Plausible spoken answers for whatever fields the survey form defines. */
function surveyAnswer(field: { type: string; options?: string[]; label: string }, i: number): string {
  if (field.options?.length) return field.options[i % field.options.length]!;
  switch (field.type) {
    case 'number':
      return String([12, 8, 15, 5][i % 4]);
    case 'email':
      return 'homeowner@example.com';
    case 'phone':
    case 'tel':
      return '415 555 0147';
    case 'date':
    case 'datetime':
      return 'next Tuesday';
    case 'checkbox':
    case 'boolean':
    case 'yes_no':
      return i % 2 ? 'no' : 'yes';
    default:
      return ['South-facing asphalt shingle roof', 'Tile roof, about ten years old', 'Mostly shade-free'][i % 3]!;
  }
}

/**
 * Scripted bookings must land inside the demo agent's Mon–Fri booking hours whatever day the seed runs:
 * say "tomorrow" only when tomorrow is a weekday, otherwise "Monday".
 */
function bookableDay(time: string) {
  const dow = new Date(Date.now() + 86_400_000).getDay();
  return dow === 0 || dow === 6 ? `Monday at ${time}` : `tomorrow at ${time}`;
}

export async function seedFlowDemo(ctx: FeatureSeedCtx, forms: { formIds: Record<string, string> }): Promise<void> {
  const [tenant] = await db.select({ name: s.tenants.name }).from(s.tenants).where(eq(s.tenants.id, ctx.tenantId));
  const companyName = tenant?.name ?? 'Brightline Solar';
  const surveyId = forms.formIds.solar_survey ?? null;
  const callbackFormId = forms.formIds.callback_request ?? null;
  const kbIds = ((ctx.leo.config as AgentConfig).knowledgeSourceIds ?? []).slice(0, 5);

  // ---------------------------------------------------------------- Nova (flow agent)
  const novaCfg = agentConfigSchema.parse({
    objective: 'Qualify solar leads with a fixed script and book design consultations.',
    closing: 'Thanks for your time. Have a great day!',
    tone: 'friendly',
    voice: VOICE,
    knowledgeSourceIds: kbIds,
    behavior: { turnTimeoutSec: 1.4, escalationEnabled: true, escalationNumber: '+14155550188' },
    flow: novaFlow(surveyId),
    formIds: surveyId ? [surveyId] : [],
  });
  const [nova] = await db
    .insert(s.agents)
    .values({ tenantId: ctx.tenantId, name: 'Nova — Solar Booking Flow', description: 'Scripted flow: confirms homeownership and bill size, runs the site survey and books design consultations.', language: 'en-US', timezone: ctx.timezone, direction: 'outbound', agentType: 'flow', config: novaCfg, createdBy: ctx.owner.id, createdAt: ctx.ago(21) })
    .returning();
  await publish(nova!, ctx.owner.id, [
    { at: ctx.ago(20), notes: 'First flow version', config: { ...novaCfg, behavior: { ...novaCfg.behavior, turnTimeoutSec: 1.2 } } },
    { at: ctx.ago(6), notes: 'Added low-bill exit and tagging', config: novaCfg },
  ]);

  // ---------------------------------------------------------------- Iris (incoming agent)
  const irisCfg = agentConfigSchema.parse({
    objective: 'Answer the main line, route callers to the right team and take messages.',
    greeting: 'Thanks for calling {{company}}, this is Iris.',
    closing: 'Thanks for calling {{company}}. Have a wonderful day!',
    systemPrompt: 'You are the front desk for a residential solar installer.\n- Find out why the caller is calling.\n- Answer simple questions from the knowledge base.\n- Route to Sales, Support or Billing when they need a person.',
    tone: 'calm',
    voice: { ...VOICE, voiceId: 'demo-sofia', voiceName: 'Sofia' },
    knowledgeSourceIds: kbIds,
    autoLanguage: true,
    additionalLanguages: ['es-MX'],
    tools: ['transfer_to_human', 'schedule_callback'],
    incoming: {
      menuPrompt: 'Are you calling about a new solar quote, support for an existing system, or billing?',
      businessHoursOnly: false,
      afterHoursMessage: 'Our office is closed right now.',
      takeMessageWhenUnavailable: true,
      routes: [
        { id: 'sales', label: 'Sales', keywords: ['quote', 'sales', 'buy', 'price', 'pricing', 'new system', 'panels'], action: 'transfer', number: '+14155550161', formId: null, message: 'Great, let me connect you with a solar consultant now.' },
        { id: 'support', label: 'Support', keywords: ['support', 'inverter', 'broken', 'not working', 'repair', 'app', 'monitoring'], action: 'transfer', number: '+14155550162', formId: null, message: '' },
        { id: 'billing', label: 'Billing', keywords: ['billing', 'bill', 'invoice', 'payment', 'loan', 'refund'], action: 'voicemail', number: '', formId: null, message: 'Our billing team handles these by callback. Please tell me your name, number and what the question is about.' },
        ...(callbackFormId ? [{ id: 'callback', label: 'Callback request', keywords: ['call me back', 'callback', 'call back'], action: 'form' as const, number: '', formId: callbackFormId, message: 'Sure, I can set up a callback.' }] : []),
      ],
    },
    formIds: callbackFormId ? [callbackFormId] : [],
  });
  const [iris] = await db
    .insert(s.agents)
    .values({ tenantId: ctx.tenantId, name: 'Iris — Front Desk', description: 'Incoming receptionist: routes callers to Sales, Support or Billing and takes messages.', language: 'en-US', timezone: ctx.timezone, direction: 'inbound', agentType: 'incoming', config: irisCfg, createdBy: ctx.team[0]?.id ?? ctx.owner.id, createdAt: ctx.ago(14) })
    .returning();
  await publish(iris!, ctx.owner.id, [{ at: ctx.ago(13), notes: 'Front desk routing v1', config: irisCfg }]);

  // ---------------------------------------------------------------- Nova executions (run through the real engine)
  const survey = surveyId ? await getFormForAgent(ctx.tenantId, surveyId).catch(() => null) : null;
  const surveyAnswers = (i: number) => (survey?.fields ?? []).map((f, j) => surveyAnswer(f, i + j));
  const scenarios: { answers: (i: number) => string[]; abandon?: boolean; days: number; hour: number }[] = [
    { answers: (i) => ['Yes, we own it', '240', ...surveyAnswers(i), bookableDay('10am')], days: 18, hour: 10 },
    { answers: () => ['No, we rent'], days: 17, hour: 11 },
    { answers: () => ['yes', 'about ninety dollars'], days: 15, hour: 14 },
    { answers: () => ['Can I talk to a real person please?'], days: 13, hour: 9 },
    { answers: (i) => ['yeah I own it', 'three hundred fifty', ...surveyAnswers(i), 'Thursday afternoon'], days: 11, hour: 15 },
    { answers: (i) => ['yes', 'not sure, it varies', '210', ...surveyAnswers(i), 'Friday at 2pm'], days: 9, hour: 13 },
    { answers: () => ['yes', '400'], abandon: true, days: 8, hour: 16 },
    { answers: () => ['nope'], days: 7, hour: 10 },
    { answers: (i) => ['yes', '180', ...surveyAnswers(i), 'next week'], days: 5, hour: 11 },
    { answers: (i) => ['Yes I do', '150', ...surveyAnswers(i), 'hmm, not sure', 'Monday morning'], days: 4, hour: 12 },
    { answers: () => ['I want to speak to a human'], days: 2, hour: 17 },
    { answers: (i) => ['yes', 'two hundred', ...surveyAnswers(i), bookableDay('3pm')], days: 1, hour: 9 },
  ];
  const novaFlowCfg = novaCfg.flow!;
  for (const [i, sc] of scenarios.entries()) {
    const contact = ctx.contacts[20 + i * 7] ?? ctx.contacts[i]!;
    const env: FlowEnv = {
      tenantId: ctx.tenantId,
      agentId: nova!.id,
      agentName: 'Nova',
      language: 'en-US',
      timezone: ctx.timezone,
      config: novaCfg,
      ctx: { companyName, contact: { firstName: contact.firstName, lastName: contact.lastName } },
      isTest: true, // seed runs never write CRM side effects; outputs are cleaned below
    };
    let out = await runFlowTurn(novaFlowCfg, null, null, env);
    let steps: FlowStepEntry[] = [...out.steps];
    let state: FlowState = out.state;
    const answers = sc.answers(i);
    for (const answer of answers) {
      if (state.status !== 'running') break;
      out = await runFlowTurn(novaFlowCfg, state, answer, env);
      steps = steps.concat(out.steps);
      state = out.state;
    }
    const startedAt = ctx.ago(sc.days, sc.hour, (i * 7) % 60);
    const cleaned = steps.map((st, k) => ({ ...st, at: new Date(startedAt.getTime() + k * 4500).toISOString(), output: cleanOutput(st.output) }));
    const status = sc.abandon && state.status === 'running' ? 'abandoned' : state.status;
    await db.insert(s.flowExecutions).values({
      tenantId: ctx.tenantId,
      agentId: nova!.id,
      agentVersion: sc.days > 6 ? 1 : 2,
      isTest: false,
      status,
      currentNodeId: state.awaiting?.nodeId ?? state.currentNodeId,
      steps: cleaned,
      variables: state.variables,
      error: status === 'abandoned' ? 'Caller hung up before the flow finished' : null,
      startedAt,
      endedAt: new Date(startedAt.getTime() + cleaned.length * 4500 + 3000),
    });
  }

  // ---------------------------------------------------------------- Iris routing log
  const irisRuns: { route: string; label: string; input: string; output: unknown; status: string; days: number }[] = [
    { route: 'sales', label: 'Sales', input: 'Hi, I would like a quote for solar panels', output: { transferTo: '+14155550161' }, status: 'transferred', days: 12 },
    { route: 'support', label: 'Support', input: 'My inverter app says the system is not working', output: { transferTo: '+14155550162' }, status: 'transferred', days: 6 },
    { route: 'billing', label: 'Billing', input: 'I have a question about my loan payment', output: 'Taking a message', status: 'completed', days: 3 },
  ];
  for (const [i, r] of irisRuns.entries()) {
    const startedAt = ctx.ago(r.days, 10 + i, 12);
    const steps: FlowStepEntry[] = [{ nodeId: `route:${r.route}`, type: 'route', label: r.label, at: startedAt.toISOString(), input: r.input, output: r.output }];
    if (r.route === 'billing') steps.push({ nodeId: 'route:billing', type: 'route', label: 'Billing', at: new Date(startedAt.getTime() + 20_000).toISOString(), input: 'This is Dana, please call me back on 415 555 0173 about my October statement.', output: 'Message recorded — callback task created after the call' });
    await db.insert(s.flowExecutions).values({
      tenantId: ctx.tenantId,
      agentId: iris!.id,
      agentVersion: 1,
      isTest: false,
      status: r.status,
      currentNodeId: null,
      steps,
      variables: { department: r.label, last_utterance: r.input, ...(r.route === 'billing' ? { message: 'This is Dana, please call me back on 415 555 0173 about my October statement.' } : {}) },
      startedAt,
      endedAt: new Date(startedAt.getTime() + 45_000),
    });
  }
}

function cleanOutput(output: unknown): unknown {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return output;
  const { simulated: _s, note: _n, ...rest } = output as Record<string, unknown>;
  return rest;
}

/** Minimal copy of the main seeder's publishVersions (not exported there). */
async function publish(agent: typeof s.agents.$inferSelect, userId: string, versions: { at: Date; notes: string; config: AgentConfig }[]) {
  for (const [i, v] of versions.entries()) {
    await db.insert(s.agentVersions).values({ agentId: agent.id, tenantId: agent.tenantId, version: i + 1, snapshot: { name: agent.name, language: agent.language, timezone: agent.timezone, direction: agent.direction, agentType: agent.agentType, config: v.config }, notes: v.notes, publishedBy: userId, publishedAt: v.at });
  }
  await db.update(s.agents).set({ status: 'published', publishedVersion: versions.length, hasUnpublishedChanges: false }).where(eq(s.agents.id, agent.id));
}
