import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Activity, ArrowLeftRight, Building2, Coins, Gauge, KeyRound, ListChecks, LogOut, Megaphone, Menu, Package, Phone, ScrollText, Server, Settings2, ShieldCheck, Users, Webhook, X, BadgeCheck, Puzzle, Languages, Network, type LucideIcon } from 'lucide-react';
import type { MessageKey } from '@voxpilot/shared';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/format';
import { LanguageSelect, useT } from '../../lib/i18n';
import { Avatar, Badge, Logo } from '../ui';

const NAV: { group: MessageKey; items: { to: string; label: MessageKey; icon: LucideIcon; end?: boolean }[] }[] = [
  { group: 'admin.group.platform', items: [{ to: '/admin', label: 'admin.nav.overview', icon: Gauge, end: true }] },
  {
    group: 'admin.group.customers',
    items: [
      { to: '/admin/tenants', label: 'admin.nav.tenants', icon: Building2 },
      { to: '/admin/users', label: 'admin.nav.users', icon: Users },
      { to: '/admin/kyc', label: 'admin.nav.kyc', icon: BadgeCheck },
    ],
  },
  {
    group: 'admin.group.commerce',
    items: [
      { to: '/admin/plans', label: 'admin.nav.plans', icon: Package },
      { to: '/admin/packages', label: 'admin.nav.packages', icon: Coins },
      { to: '/admin/usage', label: 'admin.nav.usage', icon: Activity },
    ],
  },
  {
    group: 'admin.group.operations',
    items: [
      { to: '/admin/providers', label: 'admin.nav.providers', icon: KeyRound },
      { to: '/admin/numbers', label: 'admin.nav.numbers', icon: Phone },
      { to: '/admin/sip-trunks', label: 'admin.nav.sipTrunks', icon: Network },
      { to: '/admin/queue', label: 'admin.nav.queue', icon: ListChecks },
      { to: '/admin/webhooks', label: 'admin.nav.webhooks', icon: Webhook },
    ],
  },
  {
    group: 'admin.group.governance',
    items: [
      { to: '/admin/announcements', label: 'admin.nav.announcements', icon: Megaphone },
      { to: '/admin/audit', label: 'admin.nav.audit', icon: ScrollText },
      { to: '/admin/plugins', label: 'admin.nav.plugins', icon: Puzzle },
      { to: '/admin/translations', label: 'admin.nav.languages', icon: Languages },
      { to: '/admin/settings', label: 'admin.nav.settings', icon: Settings2 },
    ],
  },
];

function Side({ onNavigate }: { onNavigate?: () => void }) {
  const { user, logout, tenant } = useAuth();
  const nav = useNavigate();
  const t = useT();
  return (
    <div className="flex h-full flex-col bg-ink-950 text-ink-300">
      <div className="flex h-16 items-center gap-2 px-5">
        <Logo theme="dark" size={28} />
        <Badge tone="amber" className="ml-1 !bg-amber-400/15 !text-amber-300 !ring-amber-400/30">
          {t('admin.badge')}
        </Badge>
      </div>
      <nav className="vp-scroll flex-1 space-y-5 overflow-y-auto px-3 py-3">
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-ink-500">{t(g.group)}</div>
            <ul className="space-y-0.5">
              {g.items.map((i) => (
                <li key={i.to}>
                  <NavLink
                    to={i.to}
                    end={i.end}
                    onClick={onNavigate}
                    className={({ isActive }) => cn('flex items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] font-medium transition', isActive ? 'bg-white/10 text-white ring-1 ring-white/10' : 'hover:bg-white/5 hover:text-white')}
                  >
                    <i.icon size={17} className="shrink-0" />
                    <span className="truncate">{t(i.label)}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="space-y-1 border-t border-white/5 p-3">
        <LanguageSelect tone="dark" className="mb-1 w-full px-1 [&>select]:w-full [&>select]:max-w-none" />
        {tenant && (
          <Link to="/app" onClick={onNavigate} className="flex items-center gap-3 rounded-xl px-3 py-2 text-[13px] font-medium hover:bg-white/5 hover:text-white">
            <ArrowLeftRight size={16} /> {t('admin.backToWorkspace')}
          </Link>
        )}
        <div className="flex items-center gap-3 rounded-xl px-3 py-2">
          <Avatar name={user?.name} size={30} tone="ink" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-white">{user?.name}</div>
            <div className="flex items-center gap-1 text-[11px] text-ink-400">
              <ShieldCheck size={11} /> {user?.platformRole === 'super_admin' ? t('admin.role.superAdmin') : t('admin.role.support')}
            </div>
          </div>
          <button aria-label={t('chrome.signOut')} title={t('chrome.signOut')} className="rounded-lg p-1.5 hover:bg-white/10" onClick={() => logout().then(() => nav('/login'))}>
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminLayout() {
  const [mobile, setMobile] = useState(false);
  const loc = useLocation();
  const t = useT();
  useEffect(() => setMobile(false), [loc.pathname]);
  return (
    <div className="min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[260px] lg:block">
        <Side />
      </aside>
      {mobile && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/60" onClick={() => setMobile(false)} />
          <div className="absolute inset-y-0 left-0 w-[270px]">
            <Side onNavigate={() => setMobile(false)} />
          </div>
          <button className="absolute left-[282px] top-4 rounded-full bg-white p-2" onClick={() => setMobile(false)} aria-label={t('chrome.closeMenu')}>
            <X size={18} />
          </button>
        </div>
      )}
      <div className="lg:pl-[260px]">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-ink-200/70 bg-white/85 px-4 backdrop-blur-md lg:hidden">
          <button className="rounded-lg p-2 text-ink-600 hover:bg-ink-100" onClick={() => setMobile(true)} aria-label={t('chrome.openMenu')}>
            <Menu size={20} />
          </button>
          <span className="flex items-center gap-2 font-semibold">
            <Server size={16} /> {t('admin.title')}
          </span>
          <LanguageSelect compact className="ml-auto" />
        </header>
        <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-8 sm:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
