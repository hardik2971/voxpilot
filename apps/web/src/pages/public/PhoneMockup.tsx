import { BatteryFull, CalendarCheck, Flame, House, Megaphone, MoreHorizontal, PhoneCall, Signal, Smartphone, Target, Users, Wifi, Zap } from 'lucide-react';

/**
 * VoxPilot mobile app (Flutter) dashboard, rebuilt in HTML/CSS so the site and app look the same.
 * Designed at a fixed 210px width; callers scale it with a transform for smaller breakpoints.
 */
export function PhoneMockup() {
  const kpis = [
    { label: 'Total calls', value: '4,892', icon: PhoneCall, c: 'bg-brand-100 text-brand-700' },
    { label: 'Qualified', value: '1,326', icon: Users, c: 'bg-emerald-100 text-emerald-600' },
    { label: 'Conversion', value: '27.1%', icon: Target, c: 'bg-pink-100 text-pink-600' },
    { label: 'Booked', value: '286', icon: CalendarCheck, c: 'bg-blue-100 text-blue-600' },
  ];
  const nav = [
    { icon: House, label: 'Home', active: true },
    { icon: PhoneCall, label: 'Calls' },
    { icon: Users, label: 'Leads' },
    { icon: Megaphone, label: 'Campaigns' },
    { icon: MoreHorizontal, label: 'More' },
  ];
  const bars = [35, 70, 50, 95, 60, 80, 40, 90, 55, 75, 45, 65, 85, 50];
  return (
    <div className="relative w-[210px] select-none text-left" aria-hidden="true">
      {/* side buttons */}
      <span className="absolute -left-[2px] top-[92px] h-7 w-[3px] rounded-l bg-[#1E1B2E]" />
      <span className="absolute -left-[2px] top-[128px] h-10 w-[3px] rounded-l bg-[#1E1B2E]" />
      <span className="absolute -right-[2px] top-[110px] h-14 w-[3px] rounded-r bg-[#1E1B2E]" />
      {/* frame */}
      <div className="relative h-[432px] rounded-[34px] bg-[#0B0A14] p-[7px] shadow-[0_40px_90px_-24px_rgba(124,58,237,0.75),0_18px_40px_-18px_rgba(11,10,20,0.9),inset_0_0_0_1px_rgba(255,255,255,0.14),inset_0_1px_0_1px_rgba(255,255,255,0.08)]">
        <div className="relative flex h-full flex-col overflow-hidden rounded-[27px] bg-[#F6F5FB]">
          {/* dynamic island */}
          <span className="absolute left-1/2 top-[7px] z-20 h-[17px] w-[60px] -translate-x-1/2 rounded-full bg-black" />

          {/* header */}
          <div className="rounded-b-[22px] bg-[linear-gradient(155deg,#4C1D95_0%,#6D28D9_55%,#7C3AED_100%)] px-3.5 pb-3.5 pt-[9px] text-white">
            <div className="flex h-[16px] items-center justify-between px-1 text-[8.5px] font-semibold">
              <span>9:41</span>
              <span className="flex items-center gap-[3px]">
                <Signal size={9} strokeWidth={2.6} />
                <Wifi size={9} strokeWidth={2.6} />
                <BatteryFull size={11} strokeWidth={2.2} />
              </span>
            </div>
            <div className="mt-3 flex items-center justify-between">
              <div>
                <div className="text-[9px] text-white/70">Good morning,</div>
                <div className="font-display text-[14px] font-bold leading-tight">DI Solutions</div>
              </div>
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20 text-[9px] font-bold ring-1 ring-white/35">HS</span>
            </div>
            <span className="mt-2.5 inline-flex items-center gap-1 rounded-full border border-white/25 bg-white/15 px-2 py-[3px] text-[8.5px] font-semibold backdrop-blur">
              <Zap size={9} className="fill-amber-300 text-amber-300" /> 1,240 credits
            </span>
          </div>

          {/* KPIs */}
          <div className="mt-3 grid grid-cols-2 gap-2 px-3">
            {kpis.map((k) => (
              <div key={k.label} className="rounded-[14px] bg-white p-2 shadow-[0_1px_2px_rgba(16,24,64,0.05),0_4px_12px_-4px_rgba(16,24,64,0.1)]">
                <span className={`flex h-[22px] w-[22px] items-center justify-center rounded-[7px] ${k.c}`}>
                  <k.icon size={11} strokeWidth={2.4} />
                </span>
                <div className="mt-1.5 text-[7.5px] text-ink-500">{k.label}</div>
                <div className="font-display text-[13px] font-bold leading-tight text-ink-950">{k.value}</div>
              </div>
            ))}
          </div>

          {/* live call */}
          <div className="mx-3 mt-2.5 rounded-[14px] bg-white p-2.5 shadow-[0_1px_2px_rgba(16,24,64,0.05),0_4px_12px_-4px_rgba(16,24,64,0.1)]">
            <div className="flex items-center gap-1.5">
              <span className="relative flex h-[7px] w-[7px]">
                <span className="absolute inset-0 rounded-full bg-emerald-400 motion-safe:animate-ping" />
                <span className="relative h-[7px] w-[7px] rounded-full bg-emerald-500" />
              </span>
              <span className="text-[7.5px] font-semibold uppercase tracking-wider text-emerald-600">Live call</span>
              <span className="ml-auto text-[7.5px] tabular-nums text-ink-400">01:42</span>
            </div>
            <div className="mt-1 text-[10.5px] font-semibold text-ink-900">Ava · Olivia M.</div>
            <div className="mt-1.5 flex items-center gap-2">
              <span className="flex h-4 flex-1 items-center gap-[2px]">
                {bars.map((h, i) => (
                  <span
                    key={i}
                    className="w-[2.5px] origin-center rounded-full bg-gradient-to-t from-brand-600 to-accent-400 motion-safe:animate-[var(--animate-wave)]"
                    style={{ height: `${h}%`, animationDelay: `${(i * 0.08).toFixed(2)}s` }}
                  />
                ))}
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-orange-50 px-1.5 py-[2px] text-[7.5px] font-semibold text-orange-600 ring-1 ring-orange-100">
                <Flame size={8} /> Hot lead · 86
              </span>
            </div>
          </div>

          {/* bottom nav */}
          <div className="mt-auto border-t border-ink-100 bg-white px-2 pb-1.5 pt-1.5">
            <div className="flex items-center justify-between">
              {nav.map((n) => (
                <span key={n.label} className={`flex w-[34px] flex-col items-center gap-[2px] text-[6.5px] font-medium ${n.active ? 'text-brand-700' : 'text-ink-400'}`}>
                  <span className={`flex h-[18px] w-[26px] items-center justify-center rounded-full ${n.active ? 'bg-brand-100' : ''}`}>
                    <n.icon size={11} strokeWidth={n.active ? 2.6 : 2} />
                  </span>
                  {n.label}
                </span>
              ))}
            </div>
            <span className="mx-auto mt-1.5 block h-[3px] w-14 rounded-full bg-ink-900/80" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Phone positioned over the laptop's lower-right corner, with entrance + float motion. */
export function HeroPhone() {
  return (
    <div className="vp-reduce-motion pointer-events-none absolute -bottom-14 right-0 z-10 sm:-bottom-20 sm:right-1 lg:-bottom-36 lg:-right-3 xl:-right-12">
      <div className="motion-safe:animate-[var(--animate-rise-in)] [animation-delay:0.35s]">
        <div className="origin-bottom-right scale-[0.56] sm:scale-[0.72] lg:scale-[0.8] xl:scale-[0.95]">
          <div className="relative motion-safe:animate-[var(--animate-float)]">
            <PhoneMockup />
            <div className="absolute -left-[184px] bottom-9 hidden items-center gap-1.5 whitespace-nowrap rounded-full border border-white/20 bg-ink-950/70 px-3 py-1.5 text-[11px] font-medium text-white shadow-[var(--shadow-glow)] backdrop-blur lg:flex">
              <Smartphone size={12} className="text-brand-300" /> Now on iOS &amp; Android
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
