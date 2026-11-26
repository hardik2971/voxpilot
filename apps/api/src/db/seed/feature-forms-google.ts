import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../client';
import * as s from '../schema';
import type { FeatureSeedCtx } from './features';

/** Deterministic PRNG so the demo looks the same on every seed. */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 10_000) / 10_000;
  };
}

const DEMO_SHEETS = {
  calls: { spreadsheetId: '1BrightlineDemoCallLog_SandboxOnly_0001', spreadsheetName: 'Brightline — Call log (demo)', sheetName: 'Calls' },
  appointments: { spreadsheetId: '1BrightlineDemoAppointments_Sandbox_0002', spreadsheetName: 'Brightline — Appointments (demo)', sheetName: 'Appointments' },
  forms: { spreadsheetId: '1BrightlineDemoSurveys_SandboxOnly_00003', spreadsheetName: 'Brightline — Site surveys (demo)', sheetName: 'Surveys' },
};

export async function seedFormsGoogleDemo(ctx: FeatureSeedCtx): Promise<{ formIds: Record<string, string> }> {
  const r = rng(20261124);
  const pick = <T>(arr: readonly T[]) => arr[Math.floor(r() * arr.length)]!;

  const definitions = {
    solar_survey: {
      name: 'Solar site survey',
      description: 'Qualifies the roof and household before a surveyor visit.',
      fields: [
        { key: 'roof_type', label: 'Roof type', type: 'select', required: true, options: ['Asphalt shingle', 'Metal', 'Tile', 'Flat'], prompt: 'What kind of roof does the house have — shingle, metal, tile or flat?' },
        { key: 'roof_age', label: 'Roof age (years)', type: 'number', required: true, prompt: 'Roughly how old is the roof?' },
        { key: 'monthly_bill', label: 'Average monthly electricity bill', type: 'number', required: false, prompt: 'What is your average monthly electricity bill?' },
        { key: 'shading', label: 'Shading on the roof', type: 'select', required: false, options: ['None', 'Partial', 'Heavy'], prompt: 'Is the roof shaded by trees or buildings?' },
        { key: 'homeowner', label: 'Homeowner', type: 'boolean', required: true, prompt: 'Are you the homeowner?' },
        { key: 'best_time', label: 'Best time for the survey', type: 'text', required: false, prompt: 'When is the best time for a surveyor to visit?' },
      ],
      settings: { successMessage: 'Perfect — a surveyor will confirm your visit shortly.', addTags: ['site-survey'], leadStage: 'qualified', transferNumber: '', notifyEmails: [], createTask: true },
      googleSheet: DEMO_SHEETS.forms,
    },
    callback_request: {
      name: 'Callback request',
      description: 'Captures a callback number and topic when the caller wants a human.',
      fields: [
        { key: 'callback_number', label: 'Callback number', type: 'phone', required: true, prompt: 'What is the best number to call you back on?' },
        { key: 'topic', label: 'Topic', type: 'select', required: true, options: ['Pricing', 'Installation', 'Financing', 'Existing system'], prompt: 'What would you like to talk about?' },
        { key: 'preferred_time', label: 'Preferred time', type: 'text', required: false, prompt: 'When should we call?' },
      ],
      settings: { successMessage: 'Thanks! A specialist will call you back.', addTags: ['callback'], leadStage: null, transferNumber: '', notifyEmails: [], createTask: true },
      googleSheet: null,
    },
    feedback: {
      name: 'Customer feedback',
      description: 'Post-installation satisfaction survey.',
      fields: [
        { key: 'rating', label: 'Rating (1–5)', type: 'number', required: true, prompt: 'On a scale of one to five, how was your experience?' },
        { key: 'would_recommend', label: 'Would recommend', type: 'boolean', required: false, prompt: 'Would you recommend us to a friend?' },
        { key: 'comments', label: 'Comments', type: 'textarea', required: false, prompt: 'Anything else you would like to share?' },
      ],
      settings: { successMessage: 'Thank you for the feedback!', addTags: ['feedback'], leadStage: null, transferNumber: '', notifyEmails: [], createTask: false },
      googleSheet: null,
    },
  } as const;

  const formIds: Record<string, string> = {};
  const formRows: Record<string, typeof s.forms.$inferSelect> = {};
  for (const [key, d] of Object.entries(definitions)) {
    const [f] = await db
      .insert(s.forms)
      .values({ tenantId: ctx.tenantId, name: d.name, description: d.description, fields: d.fields.map((x) => ({ ...x, options: 'options' in x ? [...x.options] : undefined })), settings: { ...d.settings, addTags: [...d.settings.addTags] }, googleSheet: d.googleSheet, isActive: true, createdBy: ctx.owner.id, createdAt: ctx.ago(40), updatedAt: ctx.ago(3) })
      .returning();
    formIds[key] = f!.id;
    formRows[key] = f!;
  }

  // Calls with contacts to link "call" submissions to.
  const pastCalls = await db
    .select({ id: s.calls.id, contactId: s.calls.contactId, agentId: s.calls.agentId, endedAt: s.calls.endedAt })
    .from(s.calls)
    .where(and(eq(s.calls.tenantId, ctx.tenantId), eq(s.calls.status, 'completed'), isNotNull(s.calls.contactId)))
    .limit(60);

  const sources = ['call', 'call', 'call', 'widget', 'manual', 'api', 'flow'] as const;
  const plan: [keyof typeof definitions, number][] = [
    ['solar_survey', 22],
    ['callback_request', 10],
    ['feedback', 9],
  ];
  const counts: Record<string, number> = {};
  const comments = ['Installers were on time and tidy.', 'Great communication from the team.', 'Took a little longer than expected, but the result is great.', 'App monitoring is very handy.', 'Would love a battery add-on quote.', ''];
  for (const [key, n] of plan) {
    for (let i = 0; i < n; i++) {
      const source = pick(sources);
      const linkedCall = source === 'call' && pastCalls.length ? pastCalls[Math.floor(r() * pastCalls.length)]! : null;
      const contact = linkedCall ? ctx.contacts.find((c) => c.id === linkedCall.contactId) ?? pick(ctx.contacts) : pick(ctx.contacts);
      const days = Math.floor(r() * 30);
      const createdAt = ctx.ago(days, 9 + Math.floor(r() * 8), Math.floor(r() * 60));
      let data: Record<string, string | number | boolean | null>;
      if (key === 'solar_survey') {
        data = { roof_type: pick(['Asphalt shingle', 'Asphalt shingle', 'Metal', 'Tile', 'Flat']), roof_age: 2 + Math.floor(r() * 22), monthly_bill: 90 + Math.floor(r() * 320), shading: pick(['None', 'None', 'Partial', 'Heavy']), homeowner: r() > 0.12, best_time: pick(['Weekday mornings', 'After 5pm', 'Saturday', 'Any time', null]) };
      } else if (key === 'callback_request') {
        data = { callback_number: contact.phoneE164, topic: pick(['Pricing', 'Installation', 'Financing', 'Existing system']), preferred_time: pick(['Tomorrow morning', 'This afternoon', 'Friday after 3pm', null]) };
      } else {
        const rating = r() > 0.2 ? 4 + Math.round(r()) : 2 + Math.floor(r() * 2);
        data = { rating, would_recommend: rating >= 4, comments: pick(comments) || null };
      }
      const status = days > 10 ? pick(['reviewed', 'reviewed', 'archived', 'new']) : pick(['new', 'new', 'reviewed']);
      await db.insert(s.formSubmissions).values({
        tenantId: ctx.tenantId,
        formId: formIds[key]!,
        callId: linkedCall?.id ?? null,
        contactId: contact.id,
        agentId: linkedCall?.agentId ?? (source === 'flow' ? ctx.leo.id : null),
        nodeId: source === 'flow' ? 'collect_details' : null,
        source,
        data,
        status,
        routedTo: null,
        createdAt,
      });
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  for (const [key, n] of Object.entries(counts)) await db.update(s.forms).set({ submissionCount: n }).where(eq(s.forms.id, formIds[key]!));

  // ---- Google Workspace in sandbox mode (no real Google account is involved).
  await db
    .insert(s.integrationConnections)
    .values({
      tenantId: ctx.tenantId,
      provider: 'google',
      status: 'connected',
      mode: 'sandbox',
      accountLabel: 'Sandbox (no Google account)',
      scopes: [],
      config: {
        calendar: { enabled: true, calendarId: 'primary', calendarName: 'Primary calendar (sandbox)', twoWay: true },
        sheets: { calls: DEMO_SHEETS.calls, appointments: DEMO_SHEETS.appointments },
        calendarSync: {},
      },
      lastSyncAt: ctx.ago(0, 9, 15),
      createdBy: ctx.owner.id,
      createdAt: ctx.ago(21),
      updatedAt: ctx.ago(0, 9, 15),
    })
    .onConflictDoNothing();

  const appts = await db.select().from(s.appointments).where(eq(s.appointments.tenantId, ctx.tenantId)).limit(12);
  const logs: (typeof s.integrationSyncLogs.$inferInsert)[] = [
    { tenantId: ctx.tenantId, provider: 'google', operation: 'connection.sandbox', status: 'success', message: 'Sandbox connection created. Syncs are recorded here but nothing is sent to Google.', payload: { mode: 'sandbox' }, createdAt: ctx.ago(21) },
  ];
  for (let i = 0; i < 29; i++) {
    const days = Math.floor((i / 29) * 20);
    const createdAt = ctx.ago(days, 9 + (i % 8), (i * 7) % 60);
    const kind = i % 5;
    const appt = appts.length ? appts[i % appts.length]! : null;
    if (kind === 0 && appt) {
      logs.push({ tenantId: ctx.tenantId, provider: 'google', operation: 'calendar.create', status: 'success', targetRef: appt.id, message: `Sandbox: would create Google Calendar event "${appt.title}" (${appt.startsAt.toISOString()}). Nothing was sent to Google.`, payload: { mode: 'sandbox', appointmentId: appt.id, calendarId: 'primary' }, createdAt });
    } else if (kind === 1 && appt) {
      logs.push({ tenantId: ctx.tenantId, provider: 'google', operation: 'sheets.append.appointment', status: 'success', targetRef: `${DEMO_SHEETS.appointments.spreadsheetId}#Appointments`, message: 'Sandbox: would append 1 row to "Appointments". Nothing was sent to Google.', payload: { mode: 'sandbox', spreadsheetId: DEMO_SHEETS.appointments.spreadsheetId, sheetName: 'Appointments', ref: appt.id }, createdAt });
    } else if (kind === 2 || kind === 3) {
      logs.push({ tenantId: ctx.tenantId, provider: 'google', operation: 'sheets.append.call', status: 'success', targetRef: `${DEMO_SHEETS.calls.spreadsheetId}#Calls`, message: 'Sandbox: would append 1 row to "Calls". Nothing was sent to Google.', payload: { mode: 'sandbox', spreadsheetId: DEMO_SHEETS.calls.spreadsheetId, sheetName: 'Calls' }, createdAt });
    } else if (i % 10 === 9) {
      logs.push({ tenantId: ctx.tenantId, provider: 'google', operation: 'calendar.pull', status: 'skipped', message: 'Sandbox: calendar pull simulated. No request was sent to Google and no appointments changed.', payload: { mode: 'sandbox' }, createdAt });
    } else {
      logs.push({ tenantId: ctx.tenantId, provider: 'google', operation: 'sheets.append.form', status: 'success', targetRef: `${DEMO_SHEETS.forms.spreadsheetId}#Surveys`, message: 'Sandbox: would append 1 row to "Surveys". Nothing was sent to Google.', payload: { mode: 'sandbox', spreadsheetId: DEMO_SHEETS.forms.spreadsheetId, sheetName: 'Surveys' }, createdAt });
    }
  }
  await db.insert(s.integrationSyncLogs).values(logs);

  return { formIds };
}
