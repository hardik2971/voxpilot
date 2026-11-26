import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, Coins, Info, Minus } from 'lucide-react';
import { PublicNav } from '../../components/layout/PublicLayout';
import { Badge, Button, Segmented, Skeleton } from '../../components/ui';
import { cn, formatMoney } from '../../lib/format';
import { limitLabel, usePublicPlans } from './publicData';

const LIMIT_ROWS: [string, string][] = [
  ['agents', 'AI voice agents'],
  ['campaigns', 'Campaigns'],
  ['contacts', 'Contacts'],
  ['concurrentCalls', 'Concurrent calls'],
  ['phoneNumbers', 'Phone numbers'],
  ['teamMembers', 'Team members'],
  ['knowledgeMb', 'Knowledge storage (MB)'],
];

const FAQ = [
  ['What is a credit?', 'Credits are VoxPilot usage units. By default one credit covers one started billable minute of a connected call. Unanswered, busy and failed calls do not consume credits.'],
  ['Are telephony and AI provider costs included?', 'Platform credits are shown separately from provider charges (Twilio, ElevenLabs, OpenAI). If you bring your own provider accounts, those providers bill you directly; estimated provider costs are visible in your billing dashboard.'],
  ['Do unused credits roll over?', 'Plan credits are granted each billing period. Purchased credit packs do not expire; bonus credits included with packs expire after 90 days.'],
  ['Can I change plans anytime?', 'Yes. Upgrades take effect immediately after payment is confirmed. Cancelling keeps your plan until the end of the current period.'],
  ['Which payment methods are supported?', 'Stripe, PayPal and Razorpay are supported through hosted, tokenized checkouts — card data never touches VoxPilot servers. Available gateways depend on your currency and country.'],
];

export default function PricingPage() {
  const { data, isLoading } = usePublicPlans();
  const [interval, setInterval] = useState<'month' | 'year'>('month');
  const [open, setOpen] = useState<number | null>(0);
  const plans = data?.plans ?? [];
  return (
    <div className="bg-white">
      <PublicNav dark={false} />
      <section className="relative overflow-hidden bg-gradient-to-b from-brand-50 via-white to-white pb-16 pt-36">
        <div className="pointer-events-none absolute left-1/2 top-0 h-72 w-[900px] -translate-x-1/2 rounded-full bg-brand-300/30 blur-3xl" />
        <div className="relative mx-auto max-w-3xl px-4 text-center">
          <Badge tone="brand">Pricing</Badge>
          <h1 className="mt-4 font-display text-4xl font-extrabold tracking-tight text-ink-950 sm:text-6xl">
            Plans that scale with <span className="vp-gradient-text">every call</span>
          </h1>
          <p className="mt-5 text-lg text-ink-500">Start free with trial credits. Upgrade for more agents, contacts and concurrency. Top up credits whenever you need.</p>
          <div className="mt-8 flex items-center justify-center gap-3">
            <Segmented
              options={[
                { value: 'month', label: 'Monthly' },
                { value: 'year', label: 'Annual' },
              ]}
              value={interval}
              onChange={setInterval}
            />
            <Badge tone="green">2 months free annually</Badge>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {isLoading &&
            Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[520px] rounded-3xl" />)}
          {plans.map((p) => {
            const price = interval === 'year' ? Math.round(p.priceYearly / 12) : p.priceMonthly;
            return (
              <div key={p.id} className={cn('relative flex flex-col rounded-3xl border p-7', p.isFeatured ? 'border-transparent bg-ink-950 text-white shadow-[0_30px_80px_-30px_rgba(109,40,217,0.7)] ring-2 ring-brand-500' : 'border-ink-200/80 bg-white shadow-[var(--shadow-card)]')}>
                {p.isFeatured && <span className="absolute -top-3 left-7 rounded-full bg-gradient-to-r from-brand-600 to-accent-500 px-3 py-1 text-xs font-semibold text-white">Most popular</span>}
                <div className={cn('text-lg font-semibold', p.isFeatured ? 'text-white' : 'text-ink-950')}>{p.name}</div>
                <p className={cn('mt-1 text-sm', p.isFeatured ? 'text-ink-300' : 'text-ink-500')}>{p.description}</p>
                <div className="mt-6 flex items-baseline gap-1">
                  <span className="font-display text-5xl font-bold">{price === 0 ? 'Free' : formatMoney(price, p.currency).replace('.00', '')}</span>
                  {price > 0 && <span className={p.isFeatured ? 'text-ink-300' : 'text-ink-500'}>/mo</span>}
                </div>
                <div className={cn('mt-1 h-5 text-xs', p.isFeatured ? 'text-brand-200' : 'text-ink-500')}>
                  {interval === 'year' && p.priceYearly > 0 ? `${formatMoney(p.priceYearly, p.currency)} billed yearly` : p.trialDays ? `${p.trialDays}-day free trial` : ''}
                </div>
                <div className={cn('mt-5 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold', p.isFeatured ? 'bg-white/10 text-white' : 'bg-brand-50 text-brand-800')}>
                  <Coins size={16} /> {p.includedCredits.toLocaleString()} credits / month
                </div>
                <ul className="mt-6 flex-1 space-y-2.5 text-sm">
                  {p.features.map((f) => (
                    <li key={f} className="flex items-start gap-2.5">
                      <Check size={16} className={cn('mt-0.5 shrink-0', p.isFeatured ? 'text-brand-300' : 'text-brand-600')} />
                      <span className={p.isFeatured ? 'text-ink-200' : 'text-ink-700'}>{f}</span>
                    </li>
                  ))}
                </ul>
                <Link to={`/register?plan=${p.slug}`} className="mt-8">
                  <Button block size="lg" variant={p.isFeatured ? 'primary' : 'outline'} iconRight={ArrowRight}>
                    {p.priceMonthly === 0 ? 'Start for free' : `Choose ${p.name}`}
                  </Button>
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6">
        <div className="grid items-start gap-10 lg:grid-cols-[1fr_1.4fr]">
          <div className="rounded-3xl bg-gradient-to-br from-brand-700 to-brand-950 p-8 text-white">
            <Coins size={28} className="text-brand-200" />
            <h2 className="mt-4 font-display text-2xl font-bold">What is a credit?</h2>
            <p className="mt-3 text-sm leading-relaxed text-brand-100">
              One credit covers one started billable minute of a connected call. Credits are reserved before a call starts and settled to actual usage afterwards — unused reservations are released automatically.
            </p>
            <ul className="mt-5 space-y-2 text-sm text-brand-100">
              <li className="flex gap-2"><Check size={16} className="shrink-0 text-brand-300" /> No charge for no-answer, busy or failed calls</li>
              <li className="flex gap-2"><Check size={16} className="shrink-0 text-brand-300" /> Phone numbers: 50 credits / month each</li>
              <li className="flex gap-2"><Info size={16} className="shrink-0 text-brand-300" /> Provider costs (Twilio, ElevenLabs, OpenAI) are shown separately</li>
            </ul>
          </div>
          <div>
            <h2 className="font-display text-2xl font-bold text-ink-950">Credit packs</h2>
            <p className="mt-1 text-sm text-ink-500">Top up anytime. Purchased credits never expire.</p>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {(data?.packages ?? []).map((pk) => (
                <div key={pk.id} className="flex items-center justify-between rounded-2xl border border-ink-200/80 bg-white p-5 shadow-[var(--shadow-card)]">
                  <div>
                    <div className="font-semibold text-ink-900">{pk.name}</div>
                    <div className="mt-1 text-sm text-ink-500">
                      {pk.credits.toLocaleString()} credits{pk.bonusCredits ? <span className="ml-1 font-semibold text-emerald-600">+{pk.bonusCredits.toLocaleString()} bonus</span> : null}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-400">{formatMoney(Math.round((pk.price / pk.credits) * 100) / 100, pk.currency)} per credit</div>
                  </div>
                  <div className="font-display text-2xl font-bold text-ink-950">{formatMoney(pk.price, pk.currency).replace('.00', '')}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {plans.length > 0 && (
        <section className="mx-auto mt-24 max-w-7xl px-4 sm:px-6">
          <h2 className="text-center font-display text-3xl font-bold text-ink-950">Compare plans</h2>
          <div className="vp-scroll mt-8 overflow-x-auto rounded-2xl border border-ink-200/80 shadow-[var(--shadow-card)]">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="bg-ink-50">
                  <th className="px-5 py-4 text-left font-semibold text-ink-500">Limits</th>
                  {plans.map((p) => (
                    <th key={p.id} className={cn('px-5 py-4 text-center font-semibold', p.isFeatured ? 'text-brand-700' : 'text-ink-900')}>
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-ink-100">
                  <td className="px-5 py-3.5 text-ink-600">Monthly credits</td>
                  {plans.map((p) => (
                    <td key={p.id} className="px-5 py-3.5 text-center font-medium text-ink-900">{p.includedCredits.toLocaleString()}</td>
                  ))}
                </tr>
                {LIMIT_ROWS.map(([k, label]) => (
                  <tr key={k} className="border-t border-ink-100">
                    <td className="px-5 py-3.5 text-ink-600">{label}</td>
                    {plans.map((p) => (
                      <td key={p.id} className="px-5 py-3.5 text-center font-medium text-ink-900">
                        {p.limits[k] === undefined ? <Minus size={14} className="mx-auto text-ink-300" /> : limitLabel(p.limits[k])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="mx-auto max-w-3xl px-4 py-24 sm:px-6">
        <h2 className="text-center font-display text-3xl font-bold text-ink-950">Pricing FAQ</h2>
        <div className="mt-8 divide-y divide-ink-100 rounded-2xl border border-ink-200/70 shadow-[var(--shadow-card)]">
          {FAQ.map(([q, a], i) => (
            <div key={q}>
              <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                <span className="font-semibold text-ink-900">{q}</span>
                <ChevronDown size={18} className={cn('shrink-0 text-ink-400 transition', open === i && 'rotate-180 text-brand-600')} />
              </button>
              {open === i && <p className="-mt-1 px-6 pb-5 text-sm leading-relaxed text-ink-600">{a}</p>}
            </div>
          ))}
        </div>
        <div className="mt-10 text-center">
          <Link to="/contact">
            <Button variant="outline" size="lg">
              Talk to sales about Enterprise
            </Button>
          </Link>
        </div>
      </section>
    </div>
  );
}
