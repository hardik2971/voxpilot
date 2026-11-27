import { BarChart3, Bell, Bot, CalendarCheck, Gauge, Megaphone, PhoneCall, Settings, Target, Users, Zap } from 'lucide-react';
import { LogoMark, Waveform } from '../../components/ui';
import { HeroPhone } from './PhoneMockup';

/** High-fidelity product preview built in HTML/CSS/SVG (no images). */
export function DashboardMockup() {
  const nav = [
    { icon: Gauge, label: 'Dashboard', active: true },
    { icon: Megaphone, label: 'Campaigns' },
    { icon: Bot, label: 'AI Agents' },
    { icon: Target, label: 'Leads' },
    { icon: PhoneCall, label: 'Calls' },
    { icon: Users, label: 'CRM' },
    { icon: BarChart3, label: 'Analytics' },
    { icon: Settings, label: 'Settings' },
  ];
  const kpis = [
    { label: 'Total Calls', value: '4,892', icon: PhoneCall, c: 'from-brand-500 to-accent-500' },
    { label: 'Qualified Leads', value: '1,326', icon: Users, c: 'from-emerald-400 to-emerald-600' },
    { label: 'Conversion', value: '27.1%', icon: Target, c: 'from-pink-400 to-fuchsia-600' },
    { label: 'Appointments', value: '286', icon: CalendarCheck, c: 'from-sky-400 to-indigo-600' },
  ];
  // Donut segments (circumference 2πr with r=15.9 ≈ 100)
  const donut = [
    { pct: 42, color: '#7C3AED', label: 'Qualified' },
    { pct: 28, color: '#A78BFA', label: 'In Progress' },
    { pct: 18, color: '#C4B5FD', label: 'Follow Up' },
    { pct: 12, color: '#CBD5E1', label: 'Not Interested' },
  ];
  let offset = 25;
  return (
    <div className="relative">
      {/* glow */}
      <div className="absolute -inset-8 rounded-[40px] bg-brand-600/30 blur-3xl" aria-hidden />
      {/* laptop screen */}
      <div className="relative rounded-[22px] border border-white/15 bg-ink-900 p-2.5 shadow-[0_40px_120px_-30px_rgba(109,40,217,0.8)]">
        <div className="absolute left-1/2 top-1 h-1 w-1 -translate-x-1/2 rounded-full bg-ink-600" />
        <div className="flex overflow-hidden rounded-[14px] bg-ink-50 text-left" style={{ aspectRatio: '16 / 9.4' }}>
          {/* sidebar */}
          <div className="hidden w-[22%] shrink-0 flex-col bg-ink-950 px-2.5 py-3 sm:flex">
            <div className="mb-4 flex items-center gap-1.5 px-1">
              <LogoMark size={16} />
              <span className="font-display text-[11px] font-bold text-white">VoxPilot</span>
            </div>
            {nav.map((n) => (
              <div key={n.label} className={`mb-0.5 flex items-center gap-1.5 rounded-md px-1.5 py-1.5 text-[8.5px] font-medium ${n.active ? 'bg-gradient-to-r from-brand-600 to-brand-700 text-white' : 'text-ink-400'}`}>
                <n.icon size={10} />
                {n.label}
              </div>
            ))}
          </div>
          {/* main */}
          <div className="min-w-0 flex-1 p-3 sm:p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <div className="font-display text-[13px] font-bold text-ink-950">Dashboard</div>
                <div className="text-[8px] text-ink-500">Your AI calling operations at a glance.</div>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="rounded-md border border-ink-200 bg-white px-1.5 py-0.5 text-[7.5px] text-ink-600">Last 7 Days ▾</span>
                <Bell size={10} className="text-ink-500" />
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-brand-600 text-[6.5px] font-bold text-white">HS</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {kpis.map((k) => (
                <div key={k.label} className="flex items-center gap-1.5 rounded-lg border border-ink-200/70 bg-white p-1.5 shadow-sm">
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-gradient-to-br text-white ${k.c}`}>
                    <k.icon size={10} />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[6.5px] text-ink-500">{k.label}</div>
                    <div className="font-display text-[11px] font-bold leading-tight text-ink-950">{k.value}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-5 gap-1.5">
              <div className="col-span-5 rounded-lg border border-ink-200/70 bg-white p-2 shadow-sm sm:col-span-3">
                <div className="text-[8.5px] font-semibold text-ink-900">Call Performance</div>
                <svg viewBox="0 0 200 86" className="mt-1 w-full">
                  <defs>
                    <linearGradient id="mk-area" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="#8B5CF6" stopOpacity="0.45" />
                      <stop offset="1" stopColor="#8B5CF6" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  {[14, 32, 50, 68].map((y) => (
                    <line key={y} x1="16" x2="200" y1={y} y2={y} stroke="#EEF0F6" strokeWidth="0.6" />
                  ))}
                  {['2K', '1.5K', '1K', '500'].map((t, i) => (
                    <text key={t} x="0" y={16 + i * 18} fontSize="5" fill="#9AA1B9">
                      {t}
                    </text>
                  ))}
                  <path d="M16 66 C30 62 38 54 50 56 S72 50 84 44 S104 46 116 40 S140 22 152 24 S176 36 200 30 L200 74 L16 74 Z" fill="url(#mk-area)" />
                  <path d="M16 66 C30 62 38 54 50 56 S72 50 84 44 S104 46 116 40 S140 22 152 24 S176 36 200 30" fill="none" stroke="#7C3AED" strokeWidth="1.6" />
                  <circle cx="152" cy="24" r="2.6" fill="#fff" stroke="#7C3AED" strokeWidth="1.4" />
                  <rect x="132" y="6" width="40" height="11" rx="5.5" fill="#6D28D9" />
                  <text x="152" y="13.5" fontSize="5.5" fill="#fff" textAnchor="middle" fontWeight="600">
                    1,642 Calls
                  </text>
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => (
                    <text key={d} x={20 + i * 29} y="84" fontSize="5" fill="#9AA1B9">
                      {d}
                    </text>
                  ))}
                </svg>
              </div>
              <div className="col-span-2 hidden rounded-lg border border-ink-200/70 bg-white p-2 shadow-sm sm:block">
                <div className="text-[8.5px] font-semibold text-ink-900">Lead Status</div>
                <div className="mt-1 flex items-center gap-1.5">
                  <svg viewBox="0 0 42 42" className="h-14 w-14 shrink-0 -rotate-0">
                    <circle cx="21" cy="21" r="15.9" fill="none" stroke="#EEF0F6" strokeWidth="5" />
                    {donut.map((s) => {
                      const el = <circle key={s.label} cx="21" cy="21" r="15.9" fill="none" stroke={s.color} strokeWidth="5" strokeDasharray={`${s.pct} ${100 - s.pct}`} strokeDashoffset={offset} />;
                      offset -= s.pct;
                      return el;
                    })}
                    <text x="21" y="21" fontSize="6.5" textAnchor="middle" fontWeight="700" fill="#0B1020">
                      1,326
                    </text>
                    <text x="21" y="27" fontSize="3.6" textAnchor="middle" fill="#6B7290">
                      Leads
                    </text>
                  </svg>
                  <ul className="min-w-0 space-y-0.5">
                    {donut.map((s) => (
                      <li key={s.label} className="flex items-center gap-1 text-[6.5px] text-ink-600">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: s.color }} />
                        <span className="truncate">{s.label}</span>
                        <span className="ml-auto font-semibold text-ink-900">{s.pct}%</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
            <div className="mt-1.5 hidden rounded-lg border border-ink-200/70 bg-white p-2 shadow-sm sm:block">
              <div className="flex items-center gap-2 text-[7.5px]">
                <span className="flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span className="font-semibold text-ink-900">Live</span>
                <span className="text-ink-500">Ava is talking to Olivia M. — “Tomorrow at 2pm works for me.”</span>
                <span className="ml-auto rounded-full bg-brand-50 px-1.5 py-0.5 font-semibold text-brand-700">Hot lead · 86</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* laptop base */}
      <div className="relative mx-auto h-3 w-[108%] -translate-x-[3.7%] rounded-b-[18px] bg-gradient-to-b from-ink-300 to-ink-500 shadow-xl" />
      {/* floating waveform tile */}
      <div className="absolute -left-8 -bottom-6 hidden h-20 w-20 items-center justify-center rounded-2xl border border-white/30 bg-gradient-to-br from-brand-500/80 to-brand-800/80 shadow-[var(--shadow-glow)] backdrop-blur-md md:flex">
        <Waveform bars={7} />
      </div>
      <div className="absolute -right-3 -top-4 hidden items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-[11px] font-medium text-white backdrop-blur md:flex">
        <Zap size={12} className="text-amber-300" /> Product preview
      </div>
      {/* mobile app phone, overlapping the laptop's lower-right corner */}
      <HeroPhone />
    </div>
  );
}
