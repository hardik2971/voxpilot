import type { ReactNode } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CHART, cn, formatNumber } from '../../lib/format';

const axis = { stroke: '#9aa1b9', fontSize: 11, tickLine: false, axisLine: false } as const;

function ChartTooltip({ active, payload, label, formatter }: { active?: boolean; payload?: any[]; label?: string; formatter?: (v: number, name: string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-ink-200 bg-white/95 px-3 py-2 text-xs shadow-[var(--shadow-pop)] backdrop-blur">
      {label && <div className="mb-1 font-semibold text-ink-900">{label}</div>}
      {payload.map((p) => (
        <div key={p.dataKey ?? p.name} className="flex items-center gap-2 text-ink-600">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color ?? p.payload?.fill }} />
          <span>{p.name}</span>
          <span className="ml-auto pl-3 font-semibold text-ink-900">{formatter ? formatter(p.value, p.name) : formatNumber(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export interface SeriesDef {
  key: string;
  name: string;
  color?: string;
}

/** Gradient area chart for time series. */
export function TrendChart({ data, xKey, series, height = 260, xFormatter, valueFormatter }: { data: any[]; xKey: string; series: SeriesDef[]; height?: number; xFormatter?: (v: string) => string; valueFormatter?: (v: number, name: string) => string }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color ?? CHART.series[i]} stopOpacity={0.32} />
              <stop offset="100%" stopColor={s.color ?? CHART.series[i]} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} stroke="#eef0f6" />
        <XAxis dataKey={xKey} {...axis} tickFormatter={xFormatter} minTickGap={24} />
        <YAxis {...axis} allowDecimals={false} width={44} />
        <Tooltip content={<ChartTooltip formatter={valueFormatter} />} cursor={{ stroke: '#c4b5fd', strokeDasharray: '4 4' }} />
        {series.map((s, i) => (
          <Area key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color ?? CHART.series[i]} strokeWidth={2.4} fill={`url(#grad-${s.key})`} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff' }} />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function BarsChart({ data, xKey, series, height = 260, stacked, horizontal, valueFormatter }: { data: any[]; xKey: string; series: SeriesDef[]; height?: number; stacked?: boolean; horizontal?: boolean; valueFormatter?: (v: number, name: string) => string }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout={horizontal ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 8, left: horizontal ? 8 : -12, bottom: 0 }} barCategoryGap="28%">
        <CartesianGrid vertical={horizontal} horizontal={!horizontal} stroke="#eef0f6" />
        {horizontal ? (
          <>
            <XAxis type="number" {...axis} allowDecimals={false} />
            <YAxis type="category" dataKey={xKey} {...axis} width={120} />
          </>
        ) : (
          <>
            <XAxis dataKey={xKey} {...axis} minTickGap={8} />
            <YAxis {...axis} allowDecimals={false} width={44} />
          </>
        )}
        <Tooltip content={<ChartTooltip formatter={valueFormatter} />} cursor={{ fill: '#f6f3ff' }} />
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color ?? CHART.series[i]} stackId={stacked ? 'a' : undefined} radius={stacked ? 0 : horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]} maxBarSize={36} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Donut with a centered total and legend. */
export function DonutChart({ data, height = 220, centerLabel, centerValue, colors = CHART.series }: { data: { name: string; value: number; color?: string }[]; height?: number; centerLabel?: string; centerValue?: ReactNode; colors?: string[] }) {
  const total = data.reduce((a, d) => a + d.value, 0);
  return (
    <div className="@container w-full">
    <div className="flex flex-col items-center gap-4 @[22rem]:flex-row">
      <div className="relative shrink-0" style={{ width: height, height }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data.length ? data : [{ name: 'None', value: 1 }]} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="100%" paddingAngle={data.length > 1 ? 2 : 0} stroke="none">
              {(data.length ? data : [{ name: 'None', value: 1 }]).map((d, i) => (
                <Cell key={i} fill={data.length ? ((d as any).color ?? colors[i % colors.length]) : '#eef0f6'} />
              ))}
            </Pie>
            {data.length > 0 && <Tooltip content={<ChartTooltip />} />}
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-display text-2xl font-bold text-ink-950">{centerValue ?? formatNumber(total)}</span>
          {centerLabel && <span className="text-xs text-ink-500">{centerLabel}</span>}
        </div>
      </div>
      <ul className="w-full min-w-0 space-y-2">
        {data.map((d, i) => (
          <li key={d.name} className="flex items-center gap-2 text-sm">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: d.color ?? colors[i % colors.length] }} />
            <span className="truncate text-ink-600">{d.name}</span>
            <span className="ml-auto font-semibold text-ink-900">{total ? Math.round((d.value / total) * 100) : 0}%</span>
          </li>
        ))}
        {!data.length && <li className="text-sm text-ink-400">No data yet</li>}
      </ul>
    </div>
    </div>
  );
}

/** Horizontal labelled bars (good for rankings / breakdowns). */
export function BarList({ items, valueFormatter = formatNumber, className }: { items: { label: ReactNode; value: number; sub?: ReactNode; color?: string }[]; valueFormatter?: (n: number) => string; className?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className={cn('space-y-2.5', className)}>
      {items.map((it, i) => (
        <li key={i}>
          <div className="mb-1 flex items-center justify-between gap-3 text-sm">
            <span className="truncate text-ink-700">{it.label}</span>
            <span className="shrink-0 font-semibold text-ink-900">
              {valueFormatter(it.value)}
              {it.sub && <span className="ml-1.5 text-xs font-normal text-ink-400">{it.sub}</span>}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-ink-100">
            <div className="h-full rounded-full" style={{ width: `${(it.value / max) * 100}%`, background: it.color ?? `linear-gradient(90deg, ${CHART.primary}, ${CHART.secondary})` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
