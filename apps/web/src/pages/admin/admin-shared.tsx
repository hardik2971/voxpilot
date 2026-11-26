import type { ReactNode } from 'react';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/format';

/** True only for full Super Admins; "support" staff get read-only consoles. */
export function useIsSuper() {
  const { user } = useAuth();
  return user?.platformRole === 'super_admin';
}

export function JsonView({ value, className }: { value: unknown; className?: string }) {
  return <pre className={cn('vp-scroll max-h-[420px] overflow-auto rounded-xl bg-ink-950 p-4 font-mono text-[12px] leading-relaxed text-brand-100', className)}>{JSON.stringify(value ?? {}, null, 2)}</pre>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="rounded-md bg-ink-100 px-1.5 py-0.5 font-mono text-[12px] text-ink-800">{children}</code>;
}

export function TableCard({ children, toolbar, footer }: { children: ReactNode; toolbar?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="vp-card overflow-hidden">
      {toolbar && <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">{toolbar}</div>}
      {children}
      {footer}
    </div>
  );
}

export function ReadOnlyNote() {
  return <span className="rounded-lg bg-ink-100 px-2.5 py-1 text-xs font-medium text-ink-600">Read-only (support role)</span>;
}

export const dollarsToMinor = (v: string | number) => Math.round(Number(v || 0) * 100);
export const minorToDollars = (v: number) => (v / 100).toFixed(2);

export function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export const TENANT_STATUS_OPTIONS = ['active', 'trial', 'past_due', 'suspended', 'closed'];

const KYC_LABEL: Record<string, { label: string; cls: string }> = {
  approved: { label: 'Verified', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20' },
  submitted: { label: 'KYC submitted', cls: 'bg-amber-50 text-amber-700 ring-amber-600/20' },
  in_review: { label: 'KYC in review', cls: 'bg-amber-50 text-amber-700 ring-amber-600/20' },
  rejected: { label: 'KYC rejected', cls: 'bg-red-50 text-red-700 ring-red-600/20' },
  none: { label: 'Unverified', cls: 'bg-ink-100 text-ink-600 ring-ink-300/40' },
};

/** Business-verification state from tenants.kyc_status ("approved" = Verified). */
export function KycBadge({ status, showNone, className }: { status: string | null | undefined; showNone?: boolean; className?: string }) {
  const s = status || 'none';
  if (s === 'none' && !showNone) return null;
  const k = KYC_LABEL[s] ?? { label: s, cls: 'bg-ink-100 text-ink-600 ring-ink-300/40' };
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1', k.cls, className)}>
      {s === 'approved' && (
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" fill="currentColor">
          <path d="M8 0.8l1.8 1.3 2.2-.1.7 2.1 1.8 1.3-.7 2.1.7 2.1-1.8 1.3-.7 2.1-2.2-.1L8 15.2l-1.8-1.3-2.2.1-.7-2.1-1.8-1.3.7-2.1-.7-2.1 1.8-1.3.7-2.1 2.2.1L8 .8zm-1 9.6l4.2-4.2-1-1L7 8.4 5.8 7.2l-1 1L7 10.4z" />
        </svg>
      )}
      {k.label}
    </span>
  );
}
