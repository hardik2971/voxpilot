import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AudioLines,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Building2,
  Check,
  ChevronDown,
  Coins,
  GitBranch,
  CreditCard,
  ClipboardList,
  MessageCircle,
  BadgeCheck,
  MonitorSmartphone,
  Headset,
  Languages,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Phone,
  PhoneCall,
  Plug,
  Settings,
  ShieldCheck,
  Target,
  Users,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { MessageKey, Permission, PluginKey } from '@voxpilot/shared';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { useTenant } from '../../lib/hooks';
import { useBranding } from '../../lib/branding';
import { useI18n, useT } from '../../lib/i18n';
import { cn, fmtRelative, formatNumber } from '../../lib/format';
import { Avatar, Badge, Button, Dropdown, Logo, LogoMark, type MenuItem } from '../ui';
import { toast } from 'sonner';

interface NavItem {
  to: string;
  label: MessageKey;
  icon: LucideIcon;
  perm?: Permission;
  end?: boolean;
  /** Hidden while the Super Admin has this platform plugin switched off. */
  plugin?: PluginKey;
}
const NAV: { group: MessageKey; items: NavItem[] }[] = [
  { group: 'nav.group.overview', items: [{ to: '/app', label: 'nav.dashboard', icon: LayoutDashboard, end: true, perm: 'dashboard.view' }] },
  {
    group: 'nav.group.build',
    items: [
      { to: '/app/agents', label: 'nav.agents', icon: Bot, perm: 'agents.view' },
      { to: '/app/flows', label: 'nav.flows', icon: GitBranch, perm: 'agents.view', plugin: 'flow_builder' },
      { to: '/app/voices', label: 'nav.voices', icon: AudioLines, perm: 'agents.view' },
      { to: '/app/knowledge', label: 'nav.knowledge', icon: BookOpen, perm: 'knowledge.view' },
      { to: '/app/forms', label: 'nav.forms', icon: ClipboardList, perm: 'forms.view', plugin: 'forms' },
      { to: '/app/widgets', label: 'nav.widgets', icon: MonitorSmartphone, perm: 'agents.view', plugin: 'website_widget' },
    ],
  },
  {
    group: 'nav.group.engage',
    items: [
      { to: '/app/campaigns', label: 'nav.campaigns', icon: Megaphone, perm: 'campaigns.view' },
      { to: '/app/contacts', label: 'nav.contacts', icon: Users, perm: 'contacts.view' },
      { to: '/app/leads', label: 'nav.leads', icon: Target, perm: 'leads.view' },
      { to: '/app/calls', label: 'nav.calls', icon: PhoneCall, perm: 'calls.view' },
      { to: '/app/messaging', label: 'nav.messaging', icon: MessageCircle, perm: 'messaging.view', plugin: 'whatsapp' },
    ],
  },
  { group: 'nav.group.insights', items: [{ to: '/app/analytics', label: 'nav.analytics', icon: BarChart3, perm: 'analytics.view' }] },
  {
    group: 'nav.group.configure',
    items: [
      { to: '/app/numbers', label: 'nav.numbers', icon: Phone, perm: 'numbers.view' },
      { to: '/app/verification', label: 'nav.verification', icon: BadgeCheck, perm: 'numbers.view', plugin: 'kyc' },
      { to: '/app/integrations', label: 'nav.integrations', icon: Plug, perm: 'integrations.view' },
      { to: '/app/billing', label: 'nav.billing', icon: CreditCard, perm: 'billing.view' },
      { to: '/app/team', label: 'nav.team', icon: UsersRound, perm: 'members.view' },
      { to: '/app/settings', label: 'nav.settings', icon: Settings },
    ],
  },
];

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { can, isPlatformAdmin } = useAuth();
  const { data: tenant } = useTenant();
  const { pluginEnabled } = useBranding();
  const t = useT();
  const credits = tenant?.credits.available ?? 0;
  const low = tenant ? credits < (tenant.lowCreditThreshold ?? 100) : false;
  return (
    <div className="flex h-full flex-col bg-ink-950 text-ink-300">
      <div className="flex h-16 items-center px-5">
        <Link to="/app" onClick={onNavigate}>
          <Logo theme="dark" size={30} />
        </Link>
      </div>
      <nav className="vp-scroll flex-1 space-y-5 overflow-y-auto px-3 py-3">
        {NAV.map((g) => {
          const items = g.items.filter((i) => (!i.perm || can(i.perm)) && (!i.plugin || pluginEnabled(i.plugin)));
          if (!items.length) return null;
          return (
            <div key={g.group}>
              <div className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-500">{t(g.group)}</div>
              <ul className="space-y-0.5">
                {items.map((i) => (
                  <li key={i.to}>
                    <NavLink
                      to={i.to}
                      end={i.end}
                      onClick={onNavigate}
                      className={({ isActive }) =>
                        cn(
                          'group flex items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] font-medium transition',
                          isActive ? 'bg-gradient-to-r from-brand-600 to-brand-700 text-white shadow-[var(--shadow-glow)]' : 'text-ink-300 hover:bg-white/5 hover:text-white',
                        )
                      }
                    >
                      <i.icon size={17} className="shrink-0" />
                      <span className="truncate">{t(i.label)}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        {isPlatformAdmin && (
          <div>
            <div className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-500">{t('nav.group.platform')}</div>
            <Link to="/admin" onClick={onNavigate} className="flex items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] font-medium text-amber-300 hover:bg-white/5">
              <ShieldCheck size={17} /> {t('nav.superAdmin')}
            </Link>
          </div>
        )}
      </nav>
      {can('billing.view') && tenant && (
        <Link to="/app/billing" onClick={onNavigate} className="mx-3 mb-3 block rounded-2xl border border-white/10 bg-gradient-to-br from-brand-700/40 to-brand-900/40 p-3.5 transition hover:border-brand-400/40">
          <div className="flex items-center justify-between text-xs text-brand-200">
            <span className="flex items-center gap-1.5 font-medium">
              <Coins size={14} /> {t('chrome.credits')}
            </span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">{tenant.plan?.name ?? t('chrome.noPlan')}</span>
          </div>
          <div className={cn('mt-1.5 font-display text-2xl font-bold', low ? 'text-amber-300' : 'text-white')}>{formatNumber(credits)}</div>
          <div className="text-[11px] text-ink-400">{tenant.credits.reserved ? t('chrome.reserved', { count: formatNumber(tenant.credits.reserved) }) : t('chrome.creditHint')}</div>
        </Link>
      )}
    </div>
  );
}

function NotificationsBell() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const t = useT();
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api.get('/notifications'), refetchInterval: 30_000 });
  const markRead = useMutation({ mutationFn: () => api.post('/notifications/read', {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const [open, setOpen] = useState(false);
  const unread = data?.unread ?? 0;
  const tone: Record<string, string> = { success: 'bg-emerald-500', warning: 'bg-amber-500', error: 'bg-red-500', info: 'bg-brand-500' };
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label={t('chrome.notifications')} className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl text-ink-500 hover:bg-ink-100 hover:text-ink-900">
        <Bell size={19} />
        {unread > 0 && <span className="absolute right-1.5 top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-ink-200 bg-white shadow-[var(--shadow-pop)] animate-[var(--animate-fade-in)]">
            <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
              <span className="font-semibold text-ink-900">{t('chrome.notifications')}</span>
              {unread > 0 && (
                <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => markRead.mutate()}>
                  {t('chrome.markAllRead')}
                </button>
              )}
            </div>
            <div className="vp-scroll max-h-[min(420px,calc(100dvh-10rem))] overflow-y-auto overscroll-contain">
              {data?.announcements?.map((a: any) => (
                <div key={a.id} className="border-b border-ink-100 bg-brand-50/60 px-4 py-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-brand-700">
                    <Megaphone size={13} /> {t('chrome.announcement')}
                  </div>
                  <div className="mt-0.5 text-sm font-semibold text-ink-900">{a.title}</div>
                  <div className="text-xs text-ink-600">{a.body}</div>
                </div>
              ))}
              {data?.items?.length ? (
                data.items.map((n: any) => (
                  <button
                    key={n.id}
                    onClick={() => {
                      setOpen(false);
                      if (n.link) nav(n.link);
                    }}
                    className={cn('flex w-full gap-3 border-b border-ink-100 px-4 py-3 text-left hover:bg-ink-50', !n.readAt && 'bg-brand-50/30')}
                  >
                    <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.readAt ? 'bg-ink-200' : (tone[n.level] ?? 'bg-brand-500'))} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-ink-900">{n.title}</span>
                      {n.body && <span className="block truncate text-xs text-ink-500">{n.body}</span>}
                      <span className="mt-0.5 block text-[11px] text-ink-400">{fmtRelative(n.createdAt)}</span>
                    </span>
                  </button>
                ))
              ) : (
                <div className="px-4 py-10 text-center text-sm text-ink-500">{t('chrome.allCaughtUp')}</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Small "Verified" badge shown when the workspace passed business verification (KYC). */
function VerifiedBadge({ compact }: { compact?: boolean }) {
  const { data: tenant } = useTenant();
  const t = useT();
  if ((tenant as { kycStatus?: string } | undefined)?.kycStatus !== 'approved') return null;
  return (
    <span title={t('chrome.verified')} className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-600/20">
      <BadgeCheck size={11} aria-hidden="true" />
      {compact ? <span className="sr-only">{t('chrome.verified')}</span> : t('chrome.verified')}
    </span>
  );
}

function WorkspaceSwitcher() {
  const { session, switchTenant, tenant } = useAuth();
  const nav = useNavigate();
  const t = useT();
  const ms = session?.memberships ?? [];
  return (
    <Dropdown
      align="left"
      width="w-72"
      header={<span className="text-xs font-semibold uppercase tracking-wide text-ink-400">{t('chrome.workspaces')}</span>}
      trigger={
        <button className="flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-ink-100">
          <span className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-ink-800 to-ink-950 text-white">
            <Building2 size={16} />
          </span>
          <span className="hidden min-w-0 sm:block">
            <span className="flex items-center gap-1.5">
              <span className="block max-w-[180px] truncate text-sm font-semibold text-ink-900">{tenant?.name}</span>
              <VerifiedBadge />
            </span>
            <span className="block text-[11px] capitalize text-ink-500">{tenant?.role === 'custom' ? tenant.roleName : tenant?.role?.replace('_', ' ')}</span>
          </span>
          <span className="sm:hidden">
            <VerifiedBadge compact />
          </span>
          <ChevronDown size={15} className="shrink-0 text-ink-400" />
        </button>
      }
      items={[
        ...ms.map((m) => ({
          label: `${m.name}${m.tenantId === tenant?.id ? '  ✓' : ''}`,
          icon: m.tenantId === tenant?.id ? Check : Building2,
          onClick: () =>
            m.tenantId !== tenant?.id &&
            switchTenant(m.tenantId)
              .then(() => {
                toast.success(t('chrome.switchedTo', { name: m.name }));
                nav('/app');
              })
              .catch((e) => toast.error(e.message)),
        })),
        { divider: true, label: '' },
        {
          label: t('chrome.createWorkspace'),
          icon: Building2,
          onClick: () => nav('/app/settings?tab=workspaces'),
        },
      ]}
    />
  );
}

function Banners() {
  const { user, supportGrant, endSupport } = useAuth();
  const { data: tenant } = useTenant();
  const nav = useNavigate();
  const t = useT();
  const out: ReactNode[] = [];
  if (supportGrant)
    out.push(
      <div key="support" className="flex flex-wrap items-center justify-between gap-2 bg-amber-400 px-4 py-2 text-sm font-medium text-amber-950 sm:px-8">
        <span className="flex items-center gap-2">
          <Headset size={16} /> Read-only support session for <b>{supportGrant.tenantName}</b> · expires {fmtRelative(supportGrant.expiresAt)} · all access is audited
        </span>
        <Button size="xs" variant="white" onClick={() => endSupport().then(() => nav('/admin/tenants'))}>
          {t('chrome.endSession')}
        </Button>
      </div>,
    );
  if (tenant && ['suspended', 'past_due'].includes(tenant.status))
    out.push(
      <div key="status" className="bg-red-600 px-4 py-2 text-center text-sm font-medium text-white">
        This workspace is {tenant.status.replace('_', ' ')}. {tenant.status === 'past_due' ? 'Update billing to keep calling.' : 'Contact support to restore access.'}{' '}
        <Link to="/app/billing" className="underline">
          {t('chrome.billingLink')}
        </Link>
      </div>,
    );
  if (user && !user.emailVerified && !supportGrant)
    out.push(
      <div key="verify" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-brand-700 px-4 py-2 text-center text-sm text-white">
        {t('chrome.verifyEmail')}
        <button className="font-semibold underline" onClick={() => api.post('/auth/resend-verification').then(() => toast.success(t('chrome.verificationSent')))}>
          {t('chrome.resendLink')}
        </button>
      </div>,
    );
  return <>{out}</>;
}

export function AppLayout() {
  const { user, logout, isPlatformAdmin, tenant, supportGrant } = useAuth();
  const { locale, languages, setLocale } = useI18n();
  const t = useT();
  const [mobile, setMobile] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setMobile(false), [loc.pathname]);
  const languageItems: MenuItem[] =
    languages.length > 1
      ? [
          { divider: true, label: '' },
          ...languages.map((l) => ({ label: `${l.label}${l.code === locale ? '  ✓' : ''}`, icon: l.code === locale ? Check : Languages, onClick: () => setLocale(l.code) })),
        ]
      : [];
  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[260px] lg:block">
        <Sidebar />
      </aside>
      {mobile && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/60" onClick={() => setMobile(false)} />
          <div className="absolute inset-y-0 left-0 w-[270px] animate-[var(--animate-fade-in)]">
            <Sidebar onNavigate={() => setMobile(false)} />
          </div>
          <button className="absolute left-[282px] top-4 rounded-full bg-white p-2" onClick={() => setMobile(false)} aria-label={t('chrome.closeMenu')}>
            <X size={18} />
          </button>
        </div>
      )}
      <div className="lg:pl-[260px]">
        <Banners />
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-ink-200/70 bg-white/85 px-4 backdrop-blur-md sm:px-8">
          <button className="rounded-lg p-2 text-ink-600 hover:bg-ink-100 lg:hidden" onClick={() => setMobile(true)} aria-label={t('chrome.openMenu')}>
            <Menu size={20} />
          </button>
          <span className="lg:hidden">
            <LogoMark size={28} />
          </span>
          {supportGrant ? <Badge tone="amber">{t('chrome.supportView', { name: supportGrant.tenantName })}</Badge> : tenant && <WorkspaceSwitcher />}
          <div className="ml-auto flex items-center gap-1.5">
            <NotificationsBell />
            <Dropdown
              width="w-60"
              header={
                <div>
                  <div className="truncate text-sm font-semibold text-ink-900">{user?.name}</div>
                  <div className="truncate text-xs text-ink-500">{user?.email}</div>
                </div>
              }
              trigger={
                <button className="flex items-center gap-2 rounded-xl p-1 hover:bg-ink-100" aria-label={t('chrome.accountMenu')}>
                  <Avatar name={user?.name} size={34} />
                  <ChevronDown size={15} className="hidden text-ink-400 sm:block" />
                </button>
              }
              items={[
                { label: t('chrome.profile'), icon: Settings, onClick: () => nav('/app/settings?tab=profile') },
                ...(isPlatformAdmin ? [{ label: t('chrome.adminConsole'), icon: ShieldCheck, onClick: () => nav('/admin') }] : []),
                ...languageItems,
                { divider: true, label: '' },
                { label: t('chrome.signOut'), icon: LogOut, danger: true, onClick: () => logout().then(() => nav('/login')) },
              ]}
            />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-8 sm:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
