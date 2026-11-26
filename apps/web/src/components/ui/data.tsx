import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Check, ChevronLeft, ChevronRight, Copy, Inbox, Lock, RefreshCw, Search, TrendingDown, TrendingUp, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/format';
import { errorMessage } from '../../lib/api';
import { Button, Skeleton } from './primitives';

// ------------------------------------------------------------------ Page header
export function PageHeader({ title, description, actions, breadcrumbs, badge }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; breadcrumbs?: { label: string; to?: string }[]; badge?: ReactNode }) {
  return (
    <div className="mb-6">
      {breadcrumbs && (
        <nav className="mb-2 flex items-center gap-1.5 text-xs font-medium text-ink-500">
          {breadcrumbs.map((b, i) => (
            <span key={i} className="flex items-center gap-1.5">
              {i > 0 && <ChevronRight size={12} className="text-ink-300" />}
              {b.to ? (
                <Link to={b.to} className="hover:text-brand-700">
                  {b.label}
                </Link>
              ) : (
                <span className="text-ink-700">{b.label}</span>
              )}
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold text-ink-950 sm:text-[28px]">{title}</h1>
            {badge}
          </div>
          {description && <p className="mt-1 max-w-3xl text-sm text-ink-500">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ KPI tile
export function KpiCard({ label, value, icon: Icon, delta, hint, tone = 'brand', loading, invertDelta }: { label: string; value: ReactNode; icon?: LucideIcon; delta?: number | null; hint?: ReactNode; tone?: 'brand' | 'green' | 'amber' | 'cyan' | 'pink' | 'blue'; loading?: boolean; invertDelta?: boolean }) {
  const toneCls = { brand: 'from-brand-500 to-accent-500 text-white', green: 'from-emerald-400 to-emerald-600 text-white', amber: 'from-amber-400 to-orange-500 text-white', cyan: 'from-cyan-400 to-sky-600 text-white', pink: 'from-pink-400 to-fuchsia-600 text-white', blue: 'from-sky-400 to-indigo-600 text-white' }[tone];
  const up = (delta ?? 0) >= 0;
  const good = invertDelta ? !up : up;
  return (
    <div className="vp-card relative overflow-hidden p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-ink-500">{label}</p>
          {loading ? <Skeleton className="mt-2 h-8 w-24" /> : <p className="mt-1.5 font-display text-[28px] font-bold leading-none tracking-tight text-ink-950">{value}</p>}
        </div>
        {Icon && (
          <span className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br shadow-sm', toneCls)}>
            <Icon size={19} />
          </span>
        )}
      </div>
      {(delta !== undefined && delta !== null) || hint ? (
        <div className="mt-3 flex items-center gap-2 text-xs">
          {delta !== undefined && delta !== null && Number.isFinite(delta) && (
            <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold', good ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700')}>
              {up ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
              {Math.abs(delta * 100).toFixed(1)}%
            </span>
          )}
          {hint && <span className="text-ink-500">{hint}</span>}
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ Tabs
export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  count?: number;
}
export function Tabs({ tabs, value, onChange, className, variant = 'underline' }: { tabs: TabItem[]; value: string; onChange: (id: string) => void; className?: string; variant?: 'underline' | 'pills' }) {
  if (variant === 'pills')
    return (
      <div className={cn('inline-flex flex-wrap gap-1 rounded-xl bg-ink-100/80 p-1', className)} role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)} className={cn('inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition', value === t.id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800')}>
            {t.icon && <t.icon size={15} />}
            {t.label}
            {t.count !== undefined && <span className="rounded-full bg-ink-200/70 px-1.5 text-[11px] text-ink-600">{t.count}</span>}
          </button>
        ))}
      </div>
    );
  return (
    <div className={cn('vp-scroll flex gap-1 overflow-x-auto border-b border-ink-200', className)} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn('-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', value === t.id ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-500 hover:text-ink-800')}
        >
          {t.icon && <t.icon size={16} />}
          {t.label}
          {t.count !== undefined && <span className={cn('rounded-full px-1.5 text-[11px] font-semibold', value === t.id ? 'bg-brand-100 text-brand-700' : 'bg-ink-100 text-ink-500')}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Data table
export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  headerClassName?: string;
  align?: 'left' | 'right' | 'center';
}

export function DataTable<T>({ columns, rows, loading, empty, onRowClick, rowKey, className, dense }: { columns: Column<T>[]; rows: T[] | undefined; loading?: boolean; empty?: ReactNode; onRowClick?: (row: T) => void; rowKey: (row: T) => string; className?: string; dense?: boolean }) {
  return (
    <div className={cn('vp-scroll overflow-x-auto', className)}>
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cn('sticky top-0 z-10 border-b border-ink-200 bg-ink-50/90 px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wider text-ink-500 backdrop-blur first:rounded-tl-xl last:rounded-tr-xl', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.headerClassName)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading &&
            Array.from({ length: 6 }).map((_, i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c.key} className="border-b border-ink-100 px-4 py-3.5">
                    <Skeleton className="h-4 w-full max-w-[160px]" />
                  </td>
                ))}
              </tr>
            ))}
          {!loading &&
            rows?.map((r) => (
              <tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cn('group transition-colors', onRowClick && 'cursor-pointer hover:bg-brand-50/40')}>
                {columns.map((c) => (
                  <td key={c.key} className={cn('border-b border-ink-100 px-4 text-ink-700', dense ? 'py-2' : 'py-3', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
      {!loading && rows && rows.length === 0 && <div className="py-4">{empty ?? <EmptyState title="Nothing here yet" />}</div>}
    </div>
  );
}

export function Pagination({ page, pageCount, total, onPage, pageSize }: { page: number; pageCount: number; total: number; onPage: (p: number) => void; pageSize?: number }) {
  if (total === 0) return null;
  const from = pageSize ? (page - 1) * pageSize + 1 : null;
  const to = pageSize ? Math.min(total, page * pageSize) : null;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-ink-100 px-4 py-3 text-sm text-ink-500">
      <span>{from ? `${from.toLocaleString()}–${to!.toLocaleString()} of ${total.toLocaleString()}` : `${total.toLocaleString()} total`}</span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="outline" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page" />
        <span className="px-2 font-medium text-ink-700">
          {page} / {pageCount}
        </span>
        <Button size="sm" variant="outline" icon={ChevronRight} disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Next page" />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ States
export function EmptyState({ icon: Icon = Inbox, title, description, action, className }: { icon?: LucideIcon; title: ReactNode; description?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <span className="relative mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-50 to-brand-100 text-brand-600 ring-1 ring-brand-200/70">
        <Icon size={24} />
      </span>
      <h3 className="text-base font-semibold text-ink-900">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-500">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const msg = errorMessage(error);
  const forbidden = (error as { status?: number })?.status === 403;
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-12 text-center', className)}>
      <span className={cn('mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl', forbidden ? 'bg-amber-50 text-amber-600' : 'bg-red-50 text-red-600')}>{forbidden ? <Lock size={24} /> : <AlertCircle size={24} />}</span>
      <h3 className="text-base font-semibold text-ink-900">{forbidden ? 'You don’t have access to this' : 'Couldn’t load this page'}</h3>
      <p className="mt-1 max-w-md text-sm text-ink-500">{msg}</p>
      {onRetry && !forbidden && (
        <Button className="mt-5" variant="outline" icon={RefreshCw} onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function PermissionDenied({ what = 'this area' }: { what?: string }) {
  return <EmptyState icon={Lock} title="Permission required" description={`Your role doesn’t include access to ${what}. Ask a workspace owner or admin to update your role.`} />;
}

// ------------------------------------------------------------------ Inputs
export function SearchInput({ value, onChange, placeholder = 'Search…', className, debounce = 300 }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; debounce?: number }) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  useEffect(() => {
    if (local === value) return;
    const t = setTimeout(() => onChange(local), debounce);
    return () => clearTimeout(t);
  }, [local, value, onChange, debounce]);
  return (
    <div className={cn('relative', className)}>
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
      <input
        value={local}
        onChange={(e) => setLocal(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-10 w-full rounded-xl border border-ink-200 bg-white pl-9 pr-3 text-sm shadow-xs placeholder:text-ink-400 focus:border-brand-500 focus:outline-none focus:ring-4 focus:ring-brand-500/15"
      />
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange, size = 'md' }: { options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className="inline-flex rounded-xl border border-ink-200 bg-white p-0.5 shadow-xs">
      {options.map((o) => (
        <button key={o.value} onClick={() => onChange(o.value)} className={cn('rounded-[10px] font-medium transition', size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm', value === o.value ? 'bg-brand-600 text-white shadow-sm' : 'text-ink-600 hover:text-ink-900')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', className, size = 'sm' }: { text: string; label?: string; className?: string; size?: 'xs' | 'sm' }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size={size}
      variant="outline"
      className={className}
      icon={done ? Check : Copy}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          toast.success('Copied to clipboard');
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error('Copy failed');
        }
      }}
    >
      {label}
    </Button>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex w-full items-center gap-2">
      {steps.map((s, i) => (
        <li key={s} className="flex flex-1 items-center gap-2">
          <span className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold transition', i < current ? 'bg-brand-600 text-white' : i === current ? 'bg-brand-100 text-brand-700 ring-2 ring-brand-500' : 'bg-ink-100 text-ink-400')}>
            {i < current ? <Check size={14} /> : i + 1}
          </span>
          <span className={cn('hidden text-sm font-medium sm:block', i <= current ? 'text-ink-900' : 'text-ink-400')}>{s}</span>
          {i < steps.length - 1 && <span className={cn('h-px flex-1', i < current ? 'bg-brand-400' : 'bg-ink-200')} />}
        </li>
      ))}
    </ol>
  );
}

export function StatRow({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-4 py-2 text-sm', className)}>
      <span className="text-ink-500">{label}</span>
      <span className="text-right font-medium text-ink-900">{value}</span>
    </div>
  );
}
