import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Loader2, type LucideIcon } from 'lucide-react';
import { cn, initials } from '../../lib/format';

// ------------------------------------------------------------------ Button
type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success' | 'white';
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  block?: boolean;
}
const variants: Record<ButtonVariant, string> = {
  primary: 'bg-gradient-to-b from-brand-600 to-brand-700 text-white shadow-[var(--shadow-glow)] hover:from-brand-500 hover:to-brand-700 border border-brand-700/60',
  secondary: 'bg-brand-50 text-brand-700 hover:bg-brand-100 border border-brand-100',
  outline: 'bg-white text-ink-800 border border-ink-200 hover:bg-ink-50 hover:border-ink-300 shadow-xs',
  ghost: 'text-ink-600 hover:bg-ink-100 hover:text-ink-900',
  danger: 'bg-red-600 text-white hover:bg-red-500 border border-red-700/50',
  success: 'bg-emerald-600 text-white hover:bg-emerald-500 border border-emerald-700/50',
  white: 'bg-white text-brand-800 hover:bg-brand-50 shadow-sm',
};
const sizes: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-xs gap-1 rounded-lg',
  sm: 'h-8 px-3 text-sm gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-xl',
  lg: 'h-12 px-6 text-base gap-2 rounded-xl',
};
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'primary', size = 'md', loading, icon: Icon, iconRight: IconRight, block, className, children, disabled, ...rest }, ref) {
  const iconSize = size === 'lg' ? 18 : size === 'xs' ? 13 : 16;
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center font-medium whitespace-nowrap transition-all duration-150 active:scale-[0.98] disabled:opacity-55 disabled:pointer-events-none select-none',
        variants[variant],
        sizes[size],
        block && 'w-full',
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 size={iconSize} className="animate-spin" /> : Icon ? <Icon size={iconSize} strokeWidth={2.2} /> : null}
      {children}
      {IconRight && !loading && <IconRight size={iconSize} strokeWidth={2.2} />}
    </button>
  );
});

export function IconButton({ icon: Icon, label, className, size = 'md', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: 'sm' | 'md' }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cn('inline-flex items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 hover:text-ink-900 transition-colors disabled:opacity-40', size === 'sm' ? 'h-7 w-7' : 'h-9 w-9', className)}
      {...rest}
    >
      <Icon size={size === 'sm' ? 15 : 18} />
    </button>
  );
}

// ------------------------------------------------------------------ Form controls
const field = 'w-full rounded-xl border border-ink-200 bg-white px-3.5 text-sm text-ink-900 placeholder:text-ink-400 shadow-xs transition focus:border-brand-500 focus:ring-4 focus:ring-brand-500/15 focus:outline-none disabled:bg-ink-50 disabled:text-ink-500';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; icon?: LucideIcon }>(function Input({ className, invalid, icon: Icon, ...rest }, ref) {
  if (Icon)
    return (
      <div className="relative">
        <Icon size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" />
        <input ref={ref} className={cn(field, 'h-10 pl-9', invalid && 'border-red-400 focus:border-red-500 focus:ring-red-500/15', className)} {...rest} />
      </div>
    );
  return <input ref={ref} className={cn(field, 'h-10', invalid && 'border-red-400 focus:border-red-500 focus:ring-red-500/15', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(function Textarea({ className, invalid, rows = 4, ...rest }, ref) {
  return <textarea ref={ref} rows={rows} className={cn(field, 'py-2.5 leading-relaxed', invalid && 'border-red-400', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean; options?: { value: string; label: string }[] }>(function Select({ className, invalid, options, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cn(field, 'h-10 pr-8 appearance-none bg-[url("data:image/svg+xml,%3csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 20 20%27%3e%3cpath stroke=%27%236b7290%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27 stroke-width=%271.6%27 d=%27M6 8l4 4 4-4%27/%3e%3c/svg%3e")] bg-[length:18px] bg-[right_10px_center] bg-no-repeat', invalid && 'border-red-400', className)} {...rest}>
      {options ? options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>) : children}
    </select>
  );
});

export function Label({ children, htmlFor, required, className }: { children: ReactNode; htmlFor?: string; required?: boolean; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={cn('mb-1.5 block text-[13px] font-medium text-ink-700', className)}>
      {children}
      {required && <span className="ml-0.5 text-red-500">*</span>}
    </label>
  );
}

export function Field({ label, hint, error, required, children, className, htmlFor }: { label?: ReactNode; hint?: ReactNode; error?: string | null; required?: boolean; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={className}>
      {label && (
        <Label htmlFor={htmlFor} required={required}>
          {label}
        </Label>
      )}
      {children}
      {error ? <p className="mt-1.5 text-xs font-medium text-red-600">{error}</p> : hint ? <p className="mt-1.5 text-xs text-ink-500">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onChange, label, description, disabled, size = 'md' }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; description?: ReactNode; disabled?: boolean; size?: 'sm' | 'md' }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('relative shrink-0 rounded-full transition-colors disabled:opacity-50', size === 'sm' ? 'h-5 w-9' : 'h-6 w-11', checked ? 'bg-brand-600' : 'bg-ink-300')}
      >
        <span className={cn('absolute top-0.5 left-0.5 rounded-full bg-white shadow transition-transform', size === 'sm' ? 'h-4 w-4' : 'h-5 w-5', checked && (size === 'sm' ? 'translate-x-4' : 'translate-x-5'))} />
      </button>
      {(label || description) && (
        <label htmlFor={id} className="cursor-pointer select-none">
          {label && <div className="text-sm font-medium text-ink-800">{label}</div>}
          {description && <div className="text-xs text-ink-500">{description}</div>}
        </label>
      )}
    </div>
  );
}

export function Checkbox({ checked, onChange, label, disabled, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean; indeterminate?: boolean }) {
  return (
    <label className={cn('inline-flex items-center gap-2 text-sm text-ink-700', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        ref={(el) => {
          if (el) el.indeterminate = !!indeterminate;
        }}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-ink-300 text-brand-600 accent-brand-600 focus:ring-brand-500"
      />
      {label}
    </label>
  );
}

// ------------------------------------------------------------------ Display
export type Tone = 'gray' | 'brand' | 'green' | 'amber' | 'red' | 'blue' | 'cyan' | 'pink';
const tones: Record<Tone, string> = {
  gray: 'bg-ink-100 text-ink-700 ring-ink-200',
  brand: 'bg-brand-50 text-brand-700 ring-brand-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-red-50 text-red-700 ring-red-200',
  blue: 'bg-sky-50 text-sky-700 ring-sky-200',
  cyan: 'bg-cyan-50 text-cyan-700 ring-cyan-200',
  pink: 'bg-pink-50 text-pink-700 ring-pink-200',
};
const dots: Record<Tone, string> = { gray: 'bg-ink-400', brand: 'bg-brand-500', green: 'bg-emerald-500', amber: 'bg-amber-500', red: 'bg-red-500', blue: 'bg-sky-500', cyan: 'bg-cyan-500', pink: 'bg-pink-500' };

export function Badge({ tone = 'gray', children, dot, pulse, className, icon: Icon }: { tone?: Tone; children: ReactNode; dot?: boolean; pulse?: boolean; className?: string; icon?: LucideIcon }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', tones[tone], className)}>
      {dot && <span className={cn('h-1.5 w-1.5 rounded-full', dots[tone], pulse && 'animate-[var(--animate-pulse-ring)]')} />}
      {Icon && <Icon size={12} />}
      {children}
    </span>
  );
}

const STATUS: Record<string, { tone: Tone; label?: string; pulse?: boolean }> = {
  // generic
  active: { tone: 'green' },
  inactive: { tone: 'gray' },
  disabled: { tone: 'gray' },
  draft: { tone: 'gray' },
  published: { tone: 'green' },
  archived: { tone: 'gray' },
  // campaigns
  scheduled: { tone: 'blue' },
  queued: { tone: 'blue' },
  running: { tone: 'green', pulse: true },
  paused: { tone: 'amber' },
  completed: { tone: 'brand' },
  cancelled: { tone: 'gray' },
  canceled: { tone: 'gray' },
  failed: { tone: 'red' },
  // calls
  initiated: { tone: 'blue' },
  ringing: { tone: 'cyan', pulse: true },
  in_progress: { tone: 'green', label: 'In progress', pulse: true },
  busy: { tone: 'amber' },
  no_answer: { tone: 'amber', label: 'No answer' },
  // recipients
  pending: { tone: 'gray' },
  retry_scheduled: { tone: 'amber', label: 'Retry scheduled' },
  skipped: { tone: 'gray' },
  // knowledge
  processing: { tone: 'blue', pulse: true },
  ready: { tone: 'green' },
  // tenants & billing
  trial: { tone: 'blue' },
  trialing: { tone: 'blue' },
  past_due: { tone: 'amber', label: 'Past due' },
  suspended: { tone: 'red' },
  closed: { tone: 'gray' },
  paid: { tone: 'green' },
  refunded: { tone: 'gray' },
  chargeback: { tone: 'red' },
  // jobs/webhooks
  succeeded: { tone: 'green' },
  retrying: { tone: 'amber' },
  dead: { tone: 'gray' },
  healthy: { tone: 'green' },
  unhealthy: { tone: 'red' },
  open: { tone: 'blue' },
  done: { tone: 'green' },
  no_show: { tone: 'red', label: 'No-show' },
  // consent
  granted: { tone: 'green' },
  unknown: { tone: 'amber' },
  denied: { tone: 'red' },
  revoked: { tone: 'red' },
  // temperature / sentiment
  hot: { tone: 'red' },
  warm: { tone: 'amber' },
  cold: { tone: 'blue' },
  positive: { tone: 'green' },
  neutral: { tone: 'gray' },
  negative: { tone: 'red' },
};

export function StatusBadge({ status, label, className }: { status: string | null | undefined; label?: string; className?: string }) {
  if (!status) return <span className="text-ink-400">—</span>;
  const s = STATUS[status] ?? { tone: 'gray' as Tone };
  const text = label ?? s.label ?? status.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  return (
    <Badge tone={s.tone} dot pulse={s.pulse} className={className}>
      {text}
    </Badge>
  );
}

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={cn('animate-spin text-brand-600', className)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-ink-100', className)} />;
}

export function Avatar({ name, size = 32, className, tone = 'brand' }: { name: string | null | undefined; size?: number; className?: string; tone?: 'brand' | 'ink' }) {
  const palette = ['from-brand-500 to-accent-500', 'from-cyan-500 to-brand-500', 'from-pink-500 to-brand-600', 'from-amber-500 to-pink-500', 'from-emerald-500 to-cyan-500'];
  const idx = (name ?? '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length;
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white bg-gradient-to-br', tone === 'ink' ? 'from-ink-700 to-ink-900' : palette[idx], className)}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
    >
      {initials(name)}
    </span>
  );
}

export function Progress({ value, tone = 'brand', className, size = 'md' }: { value: number; tone?: 'brand' | 'green' | 'amber' | 'red'; className?: string; size?: 'sm' | 'md' }) {
  const bg = { brand: 'bg-gradient-to-r from-brand-600 to-accent-500', green: 'bg-emerald-500', amber: 'bg-amber-500', red: 'bg-red-500' }[tone];
  return (
    <div className={cn('w-full overflow-hidden rounded-full bg-ink-100', size === 'sm' ? 'h-1.5' : 'h-2', className)}>
      <div className={cn('h-full rounded-full transition-all duration-500', bg)} style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </div>
  );
}

// ------------------------------------------------------------------ Card
export function Card({ children, className, padded = true }: { children: ReactNode; className?: string; padded?: boolean }) {
  return <div className={cn('vp-card', padded && 'p-5', className)}>{children}</div>;
}

export function CardHeader({ title, description, actions, icon: Icon, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; icon?: LucideIcon; className?: string }) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <Icon size={18} />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-ink-900">{title}</h3>
          {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-ink-100', className)} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 font-mono text-[11px] text-ink-600">{children}</kbd>;
}

export function Callout({ tone = 'brand', title, children, icon: Icon, action }: { tone?: 'brand' | 'amber' | 'red' | 'green' | 'blue'; title?: ReactNode; children?: ReactNode; icon?: LucideIcon; action?: ReactNode }) {
  const t = { brand: 'border-brand-200 bg-brand-50/70 text-brand-900', amber: 'border-amber-200 bg-amber-50 text-amber-900', red: 'border-red-200 bg-red-50 text-red-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-900', blue: 'border-sky-200 bg-sky-50 text-sky-900' }[tone];
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border px-4 py-3 text-sm', t)}>
      {Icon && <Icon size={18} className="mt-0.5 shrink-0" />}
      <div className="min-w-0 flex-1">
        {title && <div className="font-semibold">{title}</div>}
        {children && <div className={cn(title && 'mt-0.5', 'opacity-90')}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
