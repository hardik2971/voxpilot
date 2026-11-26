import { Router } from 'express';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { agents, appointments, callInsights, calls, campaigns, creditLedger, tenants } from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest } from '../lib/errors';
import { requirePermission, requireTenant, tid } from '../middleware/auth';
import { audit } from '../services/audit';

export const analyticsRouter = Router();
analyticsRouter.use(requireTenant);

/** Documented metric definitions (spec §4.11) — returned with every analytics response. */
export const METRIC_DEFINITIONS = {
  attempted: 'Calls handed to the telephony provider (excludes test calls).',
  connected: 'Attempted calls that were answered by a person or machine.',
  completed: 'Connected calls that ended normally (provider status "completed").',
  failed: 'Attempted calls that ended busy, no-answer, failed or canceled.',
  connectionRate: 'connected ÷ attempted. Busy and no-answer outcomes count in the denominator.',
  completionRate: 'completed ÷ connected.',
  qualifiedRate: 'Calls whose AI analysis marked the lead as qualified ÷ connected calls.',
  avgDuration: 'Mean talk time of connected calls, in seconds.',
  creditsConsumed: 'Platform credits consumed in the period (ledger "consume" entries). Separate from provider costs.',
  providerCost: 'Estimated telephony/voice/LLM provider cost for the period. Informational; billed by providers directly.',
  timezone: 'Daily buckets use the workspace timezone.',
};

export function range(q: Record<string, unknown>) {
  const to = q.to ? new Date(String(q.to)) : new Date();
  const days = Math.min(365, Math.max(1, Number(q.days ?? 30) || 30));
  const from = q.from ? new Date(String(q.from)) : new Date(to.getTime() - days * 86_400_000);
  if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) throw badRequest('Invalid date range');
  const span = to.getTime() - from.getTime();
  return { from, to, prevFrom: new Date(from.getTime() - span), prevTo: from };
}

export async function totals(tenantId: string, from: Date, to: Date) {
  const where = and(eq(calls.tenantId, tenantId), eq(calls.isTest, false), gte(calls.createdAt, from), lt(calls.createdAt, to));
  const [r] = await db
    .select({
      attempted: sql<number>`count(*) filter (where ${calls.status} <> 'queued')::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      completed: sql<number>`count(*) filter (where ${calls.answeredAt} is not null and ${calls.status} = 'completed')::int`,
      failed: sql<number>`count(*) filter (where ${calls.status} in ('busy','no_answer','failed','canceled'))::int`,
      totalDuration: sql<number>`coalesce(sum(${calls.durationSec}) filter (where ${calls.answeredAt} is not null), 0)::int`,
      avgDuration: sql<number>`coalesce(avg(${calls.durationSec}) filter (where ${calls.answeredAt} is not null), 0)::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      appointments: sql<number>`count(*) filter (where ${calls.disposition} = 'appointment_booked')::int`,
      providerCost: sql<number>`coalesce(sum(${calls.providerCostMinor}), 0)::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(where);
  const [credits] = await db
    .select({ n: sql<number>`coalesce(-sum(${creditLedger.amount}), 0)::int` })
    .from(creditLedger)
    .where(and(eq(creditLedger.tenantId, tenantId), eq(creditLedger.type, 'consume'), gte(creditLedger.createdAt, from), lt(creditLedger.createdAt, to)));
  const t = { ...r!, creditsConsumed: credits?.n ?? 0 };
  return {
    ...t,
    connectionRate: t.attempted ? t.connected / t.attempted : 0,
    completionRate: t.connected ? t.completed / t.connected : 0,
    qualifiedRate: t.connected ? t.qualified / t.connected : 0,
  };
}

/** Full analytics overview for a tenant (also used by the PDF report). */
export async function analyticsOverview(tenantId: string, query: Record<string, unknown>) {
  const { from, to, prevFrom, prevTo } = range(query);
  const [tenant] = await db.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
  const tz = tenant?.tz ?? 'UTC';
  const base = and(eq(calls.tenantId, tenantId), eq(calls.isTest, false), gte(calls.createdAt, from), lt(calls.createdAt, to));
  const [current, previous] = await Promise.all([totals(tenantId, from, to), totals(tenantId, prevFrom, prevTo)]);
  const day = sql`to_char(date_trunc('day', ${calls.createdAt} AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;
  const trend = await db
    .select({
      date: sql<string>`${day}`,
      attempted: sql<number>`count(*)::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(base)
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  // Fill missing days so charts render continuous series.
  const filled: typeof trend = [];
  const byDate = new Map(trend.map((t) => [t.date, t]));
  // Include the (partial) current day so today's calls appear in the chart.
  const dayPoints: Date[] = [];
  for (let d = new Date(from); d < to; d = new Date(d.getTime() + 86_400_000)) dayPoints.push(d);
  dayPoints.push(new Date(to.getTime() - 1));
  for (const d of dayPoints) {
    const key = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    if (!filled.some((f) => f.date === key)) filled.push(byDate.get(key) ?? { date: key, attempted: 0, connected: 0, qualified: 0, minutes: 0 });
  }
  const group = async (col: any) => db.select({ key: col, n: sql<number>`count(*)::int` }).from(calls).leftJoin(callInsights, eq(callInsights.callId, calls.id)).where(base).groupBy(col);
  const [dispositions, sentiment, temperatures, channels] = await Promise.all([group(calls.disposition), group(callInsights.sentiment), group(callInsights.leadTemperature), group(calls.channel)]);
  const campaignPerf = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      status: campaigns.status,
      attempted: sql<number>`count(${calls.id})::int`,
      connected: sql<number>`count(${calls.id}) filter (where ${calls.answeredAt} is not null)::int`,
      qualified: sql<number>`count(${calls.id}) filter (where ${callInsights.qualified})::int`,
      appointments: sql<number>`count(${calls.id}) filter (where ${calls.disposition} = 'appointment_booked')::int`,
    })
    .from(campaigns)
    .leftJoin(calls, and(eq(calls.campaignId, campaigns.id), gte(calls.createdAt, from), lt(calls.createdAt, to)))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(eq(campaigns.tenantId, tenantId))
    .groupBy(campaigns.id)
    .orderBy(desc(sql`count(${calls.id})`))
    .limit(10);
  const agentPerf = await db
    .select({
      id: agents.id,
      name: agents.name,
      calls: sql<number>`count(${calls.id})::int`,
      connected: sql<number>`count(${calls.id}) filter (where ${calls.answeredAt} is not null)::int`,
      avgScore: sql<number>`coalesce(avg(${callInsights.leadScore}), 0)::int`,
      avgDuration: sql<number>`coalesce(avg(${calls.durationSec}) filter (where ${calls.answeredAt} is not null), 0)::int`,
    })
    .from(agents)
    .leftJoin(calls, and(eq(calls.agentId, agents.id), gte(calls.createdAt, from), lt(calls.createdAt, to)))
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(eq(agents.tenantId, tenantId))
    .groupBy(agents.id)
    .orderBy(desc(sql`count(${calls.id})`))
    .limit(10);
  const heat = await db
    .select({
      dow: sql<number>`extract(dow from ${calls.createdAt} AT TIME ZONE ${tz})::int`,
      hour: sql<number>`extract(hour from ${calls.createdAt} AT TIME ZONE ${tz})::int`,
      attempted: sql<number>`count(*)::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
    })
    .from(calls)
    .where(base)
    .groupBy(sql`1`, sql`2`);
  const [upcoming] = await db.select({ n: sql<number>`count(*)::int` }).from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.status, 'scheduled'), gte(appointments.startsAt, new Date())));
  return { range: { from, to, timezone: tz }, current, previous, trend: filled, dispositions, sentiment, temperatures, channels, campaigns: campaignPerf, agents: agentPerf, heatmap: heat, upcomingAppointments: upcoming?.n ?? 0, definitions: METRIC_DEFINITIONS };
}

analyticsRouter.get('/analytics/overview', requirePermission('analytics.view'), async (req, res) => {
  res.json(await analyticsOverview(tid(req), req.query));
});

analyticsRouter.get('/analytics/export', requirePermission('analytics.view'), async (req, res) => {
  const { from, to } = range(req.query);
  const [tenant] = await db.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tid(req)));
  const tz = tenant?.tz ?? 'UTC';
  const day = sql`to_char(date_trunc('day', ${calls.createdAt} AT TIME ZONE ${tz}), 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      date: sql<string>`${day}`,
      attempted: sql<number>`count(*)::int`,
      connected: sql<number>`count(*) filter (where ${calls.answeredAt} is not null)::int`,
      completed: sql<number>`count(*) filter (where ${calls.answeredAt} is not null and ${calls.status} = 'completed')::int`,
      qualified: sql<number>`count(*) filter (where ${callInsights.qualified})::int`,
      appointments: sql<number>`count(*) filter (where ${calls.disposition} = 'appointment_booked')::int`,
      minutes: sql<number>`coalesce(sum(ceil(${calls.billableSec}::numeric / 60)), 0)::int`,
      credits: sql<number>`coalesce(sum(${calls.creditsCharged}), 0)::int`,
    })
    .from(calls)
    .leftJoin(callInsights, eq(callInsights.callId, calls.id))
    .where(and(eq(calls.tenantId, tid(req)), eq(calls.isTest, false), gte(calls.createdAt, from), lt(calls.createdAt, to)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  await audit(req, 'analytics.exported', { type: 'analytics', id: null }, { from, to });
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="analytics-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}.csv"`);
  res.send(toCsv(['Date', 'Attempted', 'Connected', 'Completed', 'Qualified', 'Appointments', 'Billable minutes', 'Credits', 'Connection rate'], rows.map((r) => [r.date, r.attempted, r.connected, r.completed, r.qualified, r.appointments, r.minutes, r.credits, r.attempted ? (r.connected / r.attempted).toFixed(3) : '0'])));
});

// ------------------------------------------------------------------ Keywords

export interface KeywordStat {
  keyword: string;
  count: number;
  previous: number;
  /** Relative change vs the previous period of equal length; null when the keyword is new. */
  change: number | null;
  /** Share of analyzed calls in the period that mention the keyword. */
  share: number;
}

const rowsOf = <T,>(r: unknown): T[] => (((r as any)?.rows ?? r) as T[]) ?? [];

async function keywordCounts(tenantId: string, from: Date, to: Date, channel: string | null, limit: number) {
  const channelSql = channel ? sql` and c.channel = ${channel}` : sql``;
  const window = sql`c.tenant_id = ${tenantId} and c.is_test = false and c.created_at >= ${from.toISOString()} and c.created_at < ${to.toISOString()}${channelSql}`;
  const rows = rowsOf<{ keyword: string; n: number }>(
    await db.execute(sql`
      select k.kw as keyword, count(*)::int as n
      from call_insights ci
      join calls c on c.id = ci.call_id
      cross join lateral jsonb_array_elements_text(ci.keywords) as k(kw)
      where ${window}
      group by k.kw
      order by n desc, k.kw asc
      limit ${limit}`),
  );
  const analyzed =
    rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from call_insights ci join calls c on c.id = ci.call_id where ${window} and jsonb_array_length(ci.keywords) > 0`))[0]?.n ?? 0;
  return { rows: rows.map((r) => ({ keyword: String(r.keyword), n: Number(r.n) })), analyzed: Number(analyzed) };
}

/** Top keywords across analyzed calls with change vs the previous period. */
export async function keywordStats(tenantId: string, query: Record<string, unknown>, limit = 20) {
  const { from, to, prevFrom, prevTo } = range(query);
  const channel = ['phone', 'widget', 'sip'].includes(String(query.channel ?? '')) ? String(query.channel) : null;
  const cur = await keywordCounts(tenantId, from, to, channel, limit);
  const prev = await keywordCounts(tenantId, prevFrom, prevTo, channel, 500);
  const prevMap = new Map(prev.rows.map((r) => [r.keyword, r.n]));
  const items: KeywordStat[] = cur.rows.map((r) => {
    const p = prevMap.get(r.keyword) ?? 0;
    return { keyword: r.keyword, count: r.n, previous: p, change: p ? (r.n - p) / p : null, share: cur.analyzed ? r.n / cur.analyzed : 0 };
  });
  return { range: { from, to }, channel, analyzedCalls: cur.analyzed, previousAnalyzedCalls: prev.analyzed, items };
}

analyticsRouter.get('/analytics/keywords', requirePermission('analytics.view'), async (req, res) => {
  const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
  res.json(await keywordStats(tid(req), req.query, limit));
});
