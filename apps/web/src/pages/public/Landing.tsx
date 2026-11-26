import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  AudioLines,
  BarChart3,
  BookOpen,
  Bot,
  CalendarCheck,
  Check,
  ChevronDown,
  FileLock2,
  Fingerprint,
  Gauge,
  Globe2,
  KeyRound,
  Layers,
  Megaphone,
  PhoneCall,
  PhoneIncoming,
  PlayCircle,
  Rocket,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Star,
  Upload,
  Users,
  Webhook,
  Workflow,
} from 'lucide-react';
import { PublicNav } from '../../components/layout/PublicLayout';
import { Badge, Button, LogoMark, Waveform } from '../../components/ui';
import { cn, formatMoney } from '../../lib/format';
import { DashboardMockup } from './DashboardMockup';
import { limitLabel, usePublicPlans } from './publicData';

function SectionHeading({ kicker, title, sub, dark, center = true }: { kicker: string; title: ReactNode; sub?: string; dark?: boolean; center?: boolean }) {
  return (
    <div className={cn('max-w-3xl', center && 'mx-auto text-center')}>
      <div className={cn('mb-3 inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em]', dark ? 'bg-white/10 text-brand-200' : 'bg-brand-50 text-brand-700')}>
        <Sparkles size={12} /> {kicker}
      </div>
      <h2 className={cn('font-display text-3xl font-bold leading-tight sm:text-[42px]', dark ? 'text-white' : 'text-ink-950')}>{title}</h2>
      {sub && <p className={cn('mt-4 text-base leading-relaxed sm:text-lg', dark ? 'text-ink-300' : 'text-ink-500')}>{sub}</p>}
    </div>
  );
}

function Hero() {
  const chips = [
    { icon: PhoneCall, label: 'AI Voice Agents' },
    { icon: Users, label: 'Lead Intelligence' },
    { icon: Layers, label: 'CRM & Automation' },
    { icon: BarChart3, label: 'Analytics & Reports' },
  ];
  return (
    <section className="vp-hero-bg relative overflow-hidden pb-24 pt-32 sm:pt-36">
      <div className="vp-grid-bg pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_top,black,transparent_70%)]" />
      <div className="pointer-events-none absolute -bottom-40 left-1/2 h-80 w-[140%] -translate-x-1/2 rounded-[100%] bg-brand-600/25 blur-3xl" />
      <div className="relative mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-[1.02fr_1fr]">
        <div>
          <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 py-1.5 pl-1.5 pr-4 text-xs font-semibold tracking-[0.2em] text-brand-200 backdrop-blur">
            <span className="rounded-full bg-brand-600 p-1 text-white">
              <LogoMark size={14} mono />
            </span>
            AI VOICE &amp; LEAD INTELLIGENCE
          </div>
          <h1 className="font-display text-[40px] font-extrabold leading-[1.05] tracking-tight text-white sm:text-6xl lg:text-[64px]">
            AI Voice Calling Agents, Lead Generation &amp; <span className="vp-gradient-text">CRM SaaS Platform</span>
          </h1>
          <p className="mt-6 text-lg font-medium text-ink-200 sm:text-xl">Automate Calls. Qualify Leads. Close More Deals.</p>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-ink-400">
            Launch human-like AI agents that call your leads, answer from your knowledge base, book appointments and sync every outcome to your pipeline — with consent, DNC and recording controls built in.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/register">
              <Button size="lg" iconRight={ArrowRight}>
                Start free trial
              </Button>
            </Link>
            <Link to="/contact">
              <Button size="lg" variant="white" icon={PlayCircle}>
                Book a demo
              </Button>
            </Link>
          </div>
          <Link to="/login" className="mt-5 inline-flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-ink-300 backdrop-blur transition hover:border-brand-400/50 hover:text-white">
            <Sparkles size={15} className="text-amber-300" />
            <span className="font-semibold text-white">Try the live demo</span>
            <span className="font-mono text-xs text-brand-200">demo@voxpilot.test / Demo@1234</span>
            <ArrowRight size={14} />
          </Link>
          <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {chips.map((c) => (
              <div key={c.label} className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-3 backdrop-blur">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500/40 to-accent-500/30 text-brand-100">
                  <c.icon size={17} />
                </span>
                <span className="text-[13px] font-semibold leading-tight text-white">{c.label}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="mx-auto w-full max-w-[640px] lg:max-w-none">
          <DashboardMockup />
        </div>
      </div>
    </section>
  );
}

function TrustStrip() {
  const items = [
    { icon: PhoneIncoming, label: 'Inbound & outbound', sub: 'One agent, both directions' },
    { icon: Globe2, label: 'Multi-language voices', sub: '14 languages & accents' },
    { icon: Webhook, label: 'Signed webhooks', sub: 'HMAC-SHA256 + replay' },
    { icon: Fingerprint, label: 'Role-based access', sub: '7 workspace roles' },
    { icon: ShieldCheck, label: 'Consent & DNC gates', sub: 'Checked before every dial' },
  ];
  return (
    <section className="border-b border-ink-100 bg-white">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-6 px-4 py-10 sm:px-6 md:grid-cols-5">
        {items.map((i) => (
          <div key={i.label} className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
              <i.icon size={20} />
            </span>
            <div>
              <div className="text-sm font-semibold text-ink-900">{i.label}</div>
              <div className="text-xs text-ink-500">{i.sub}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function AgentSection() {
  const turns = [
    { who: 'agent', text: 'Hi Olivia, this is Ava from Brightline Solar. You asked about lowering your energy bill — do you have two minutes?' },
    { who: 'caller', text: 'Sure. Do you offer financing?' },
    { who: 'agent', text: 'Yes — $0-down loans with 10 to 20 year terms. Would you like a free 30-minute consultation?' },
    { who: 'caller', text: 'Tomorrow at 2pm works for me.' },
  ];
  return (
    <section className="bg-white py-24">
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2">
        <div>
          <SectionHeading center={false} kicker="AI voice agents" title={<>Human-like AI Voice Agents</>} sub="Make natural, intelligent conversations at scale. Agents follow your script, answer from your own documents, handle interruptions and know when to hand off to a person." />
          <ul className="mt-8 space-y-3">
            {['Natural voices from ElevenLabs with tunable stability and style', 'Grounded answers from your knowledge base (PDF, DOCX, URLs, text)', 'Books appointments and schedules callbacks during the call', 'Versioned prompts — campaigns pin to a published agent version'].map((t) => (
              <li key={t} className="flex items-start gap-3 text-[15px] text-ink-700">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                  <Check size={13} strokeWidth={3} />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative">
          <div className="absolute inset-0 -rotate-3 rounded-[32px] bg-gradient-to-br from-brand-200 to-accent-400/40" />
          <div className="relative rounded-[28px] border border-ink-200 bg-white p-6 shadow-[var(--shadow-pop)]">
            <div className="flex items-center gap-3">
              <span className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-800 text-white">
                <Bot size={22} />
                <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-500" />
              </span>
              <div>
                <div className="font-semibold text-ink-900">Ava — Solar Lead Qualifier</div>
                <div className="text-xs text-ink-500">Live call · 01:42 · English (US)</div>
              </div>
              <div className="ml-auto rounded-xl bg-gradient-to-br from-brand-600 to-brand-800 px-3 py-2">
                <Waveform bars={9} />
              </div>
            </div>
            <div className="mt-5 space-y-3">
              {turns.map((t, i) => (
                <div key={i} className={cn('flex', t.who === 'caller' && 'justify-end')}>
                  <div className={cn('max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed', t.who === 'agent' ? 'rounded-tl-md bg-brand-50 text-ink-800' : 'rounded-tr-md bg-ink-900 text-white')}>{t.text}</div>
                </div>
              ))}
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2 border-t border-ink-100 pt-4 text-center">
              <div>
                <div className="text-xs text-ink-500">Sentiment</div>
                <div className="text-sm font-semibold text-emerald-600">Positive</div>
              </div>
              <div>
                <div className="text-xs text-ink-500">Lead score</div>
                <div className="text-sm font-semibold text-ink-900">86 · Hot</div>
              </div>
              <div>
                <div className="text-xs text-ink-500">Outcome</div>
                <div className="text-sm font-semibold text-brand-700">Booked</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Funnel() {
  const steps = [
    { icon: PhoneCall, label: 'Call', desc: 'Dial thousands of consented contacts with concurrency and calling-hour limits.', w: '100%' },
    { icon: Users, label: 'Qualify', desc: 'Score every conversation hot / warm / cold against your own criteria.', w: '86%' },
    { icon: CalendarCheck, label: 'Schedule', desc: 'Book consultations and callbacks straight into your pipeline.', w: '72%' },
    { icon: Check, label: 'Convert', desc: 'Hand warm, context-rich leads to your team at the right moment.', w: '58%' },
  ];
  return (
    <section className="relative overflow-hidden bg-gradient-to-b from-brand-50/70 to-white py-24">
      <div className="mx-auto grid max-w-7xl items-center gap-14 px-4 sm:px-6 lg:grid-cols-2">
        <SectionHeading center={false} kicker="Lead generation" title="From Calls to Conversions" sub="Capture, qualify and nurture leads effortlessly with AI. Every call becomes structured data — summary, sentiment, score and next action." />
        <div className="space-y-3">
          {steps.map((s, i) => (
            <div key={s.label} className="mx-auto" style={{ width: s.w }}>
              <div
                className="flex items-center gap-4 rounded-2xl px-5 py-4 text-white shadow-[var(--shadow-glow)]"
                style={{ background: `linear-gradient(100deg, ${['#C4B5FD', '#A78BFA', '#8B5CF6', '#6D28D9'][i]} 0%, ${['#A78BFA', '#8B5CF6', '#7C3AED', '#4C1D95'][i]} 100%)` }}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/20">
                  <s.icon size={19} />
                </span>
                <div className="min-w-0">
                  <div className="font-display text-lg font-bold">{s.label}</div>
                  <div className="hidden text-xs text-white/85 sm:block">{s.desc}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Features() {
  const f = [
    { icon: PhoneIncoming, t: 'Inbound & Outbound Calls', d: 'Route assigned numbers to inbound agents with business hours, or run outbound campaigns with retries.' },
    { icon: AudioLines, t: 'Multi AI Voices', d: 'Browse and preview the provider voice catalog; validate voice, model and language before publishing.' },
    { icon: Star, t: 'Lead Scoring', d: 'Tenant-defined qualification criteria produce scores, temperatures and extracted fields per call.' },
    { icon: CalendarCheck, t: 'Appointment Booking', d: 'Agents confirm times on the call; appointments and callback tasks appear in your CRM.' },
    { icon: Layers, t: 'CRM Integration', d: 'Kanban pipeline, contacts, tasks and a public REST API with scoped keys and OpenAPI docs.' },
    { icon: BarChart3, t: 'Detailed Analytics', d: 'Connection, completion and qualification rates with documented metric definitions and exports.' },
    { icon: BookOpen, t: 'Knowledge Base (RAG)', d: 'Upload PDFs, DOCX, Markdown or URLs. Answers are retrieved per tenant with source traceability.' },
    { icon: Workflow, t: 'Workflow Automation', d: 'Trigger webhooks, tasks, tags and stage changes from call events with loop protection.' },
    { icon: ShieldCheck, t: 'Compliance Controls', d: 'Consent, DNC, calling hours, AI and recording disclosures gate every campaign launch.' },
  ];
  return (
    <section id="features" className="scroll-mt-20 bg-white py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeading kicker="Platform" title="A Complete AI Calling Solution" sub="Everything you need to run AI calling programs end-to-end — from the first dial to the closed deal." />
        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {f.map((x) => (
            <div key={x.t} className="group rounded-2xl border border-ink-200/70 bg-white p-6 shadow-[var(--shadow-card)] transition hover:-translate-y-1 hover:border-brand-200 hover:shadow-[var(--shadow-pop)]">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-50 to-brand-100 text-brand-700 ring-1 ring-brand-200/60 transition group-hover:from-brand-600 group-hover:to-accent-500 group-hover:text-white">
                <x.icon size={22} />
              </span>
              <h3 className="mt-5 text-lg font-semibold text-ink-950">{x.t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-500">{x.d}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  const s = [
    { icon: Upload, t: 'Upload contacts', d: 'Import CSVs with column mapping, E.164 normalisation, duplicate handling and consent flags.' },
    { icon: Bot, t: 'Configure AI agent', d: 'Set goals, voice, prompt, knowledge and tools — then test it in the console before publishing.' },
    { icon: Rocket, t: 'Launch campaign', d: 'Pre-launch validation checks compliance, eligibility and credits. Then schedule or start.' },
    { icon: Gauge, t: 'Track results', d: 'Watch live calls, review transcripts and summaries, and push qualified leads to your team.' },
  ];
  return (
    <section id="how-it-works" className="vp-hero-bg relative scroll-mt-20 overflow-hidden py-24">
      <div className="vp-grid-bg pointer-events-none absolute inset-0 opacity-60" />
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeading dark kicker="How it works" title="Live in an afternoon, not a quarter" sub="Four steps from spreadsheet to scheduled appointments." />
        <div className="mt-14 grid gap-5 md:grid-cols-4">
          {s.map((x, i) => (
            <div key={x.t} className="relative rounded-2xl border border-white/10 bg-white/[0.04] p-6 backdrop-blur">
              <div className="flex items-center justify-between">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)]">
                  <x.icon size={20} />
                </span>
                <span className="font-display text-4xl font-extrabold text-white/10">0{i + 1}</span>
              </div>
              <h3 className="mt-5 text-lg font-semibold text-white">{x.t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-400">{x.d}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Security() {
  const items = [
    { icon: ShieldCheck, t: 'Consent & DNC gates', d: 'Contacts without granted consent or on your suppression list are never queued for outbound calls.' },
    { icon: Megaphone, t: 'Disclosures', d: 'Configurable AI and recording disclosures are spoken before the conversation begins.' },
    { icon: KeyRound, t: 'Encrypted credentials', d: 'Provider keys are encrypted at rest with AES-256-GCM and never sent to the browser.' },
    { icon: ScrollText, t: 'Audit logs', d: 'Privileged actions and access to recordings and transcripts are recorded immutably.' },
    { icon: FileLock2, t: 'Tenant isolation', d: 'Every record is tenant-scoped and checked server-side; recordings use short-lived signed URLs.' },
    { icon: Webhook, t: 'Signed webhooks', d: 'Outbound events carry an HMAC-SHA256 signature, retries with backoff and manual replay.' },
  ];
  return (
    <section id="security" className="scroll-mt-20 bg-ink-50 py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeading kicker="Security & compliance" title="Built for responsible calling" sub="Technical controls that help you run compliant programs. They are safeguards, not legal advice — review your obligations (TCPA, TRAI/DLT, GDPR and local rules) with counsel." />
        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((x) => (
            <div key={x.t} className="flex gap-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-[var(--shadow-card)]">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100">
                <x.icon size={20} />
              </span>
              <div>
                <h3 className="font-semibold text-ink-900">{x.t}</h3>
                <p className="mt-1 text-sm leading-relaxed text-ink-500">{x.d}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const USE_CASES = [
  { id: 'sales', label: 'Sales', title: 'Speed-to-lead for inbound sales', points: ['Call new web leads within minutes', 'Qualify budget, authority, need and timeline', 'Book a demo with the right rep'], quote: 'Agent: “Based on what you shared, it sounds like a great fit. Would Thursday at 11am work for a quick demo?”' },
  { id: 'realestate', label: 'Real estate', title: 'Buyer & seller lead qualification', points: ['Ask about price range, area and timeline', 'Answer listing FAQs from your documents', 'Schedule viewings and valuations'], quote: 'Agent: “The property has three bedrooms and a renovated kitchen. Would you like to see it this weekend?”' },
  { id: 'health', label: 'Healthcare reminders', title: 'Appointment confirmations & reschedules', points: ['Confirm tomorrow’s appointments', 'Offer alternative slots on the spot', 'Never discuss diagnoses — escalate to staff'], quote: 'Agent: “Just confirming your cleaning tomorrow at 9:30am. Does that still work for you?”' },
  { id: 'insurance', label: 'Insurance renewals', title: 'Courtesy renewal outreach', points: ['Remind customers of upcoming renewals', 'Explain plan options from your knowledge base', 'Send secure payment links — never take card details by phone'], quote: 'Agent: “Your policy renews on the 14th. I can email a secure link to review your options.”' },
  { id: 'support', label: 'Support receptionist', title: '24/7 AI receptionist', points: ['Answer your main line around the clock', 'Resolve FAQs and capture callback requests', 'Respect business hours and transfer to humans'], quote: 'Agent: “Thanks for calling. I can help with hours, pricing or booking — what can I do for you?”' },
];

function UseCases() {
  const [tab, setTab] = useState(USE_CASES[0]!.id);
  const uc = USE_CASES.find((u) => u.id === tab)!;
  return (
    <section className="bg-white py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeading kicker="Use cases" title="One platform, every calling motion" />
        <div className="mt-10 flex flex-wrap justify-center gap-2" role="tablist">
          {USE_CASES.map((u) => (
            <button key={u.id} role="tab" aria-selected={tab === u.id} onClick={() => setTab(u.id)} className={cn('rounded-full px-4 py-2 text-sm font-semibold transition', tab === u.id ? 'bg-brand-600 text-white shadow-[var(--shadow-glow)]' : 'bg-ink-100 text-ink-600 hover:bg-ink-200')}>
              {u.label}
            </button>
          ))}
        </div>
        <div className="mt-10 grid items-center gap-8 rounded-3xl border border-ink-200/70 bg-gradient-to-br from-white to-brand-50/60 p-8 shadow-[var(--shadow-card)] md:grid-cols-2 md:p-12">
          <div>
            <h3 className="font-display text-2xl font-bold text-ink-950">{uc.title}</h3>
            <ul className="mt-6 space-y-3">
              {uc.points.map((p) => (
                <li key={p} className="flex items-start gap-3 text-ink-700">
                  <Check size={18} className="mt-0.5 shrink-0 text-brand-600" />
                  {p}
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-2xl bg-ink-950 p-6 text-sm leading-relaxed text-ink-200">
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand-300">
              <Waveform bars={5} color="bg-brand-300" /> Example script
            </div>
            {uc.quote}
          </div>
        </div>
      </div>
    </section>
  );
}

function PricingTeaser() {
  const { data } = usePublicPlans();
  const plans = data?.plans.slice(0, 3) ?? [];
  return (
    <section className="bg-ink-50 py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <SectionHeading kicker="Pricing" title="Simple plans, usage-based credits" sub="Start free, upgrade when you scale. 1 credit ≈ 1 billable call minute." />
        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {(plans.length ? plans : [null, null, null]).map((p, i) =>
            p ? (
              <div key={p.id} className={cn('relative rounded-3xl border bg-white p-7 shadow-[var(--shadow-card)]', p.isFeatured ? 'border-brand-400 ring-4 ring-brand-500/10' : 'border-ink-200/70')}>
                {p.isFeatured && <Badge tone="brand" className="absolute right-6 top-6">Most popular</Badge>}
                <div className="text-sm font-semibold text-ink-500">{p.name}</div>
                <div className="mt-2 flex items-baseline gap-1">
                  <span className="font-display text-4xl font-bold text-ink-950">{p.priceMonthly === 0 ? 'Free' : formatMoney(p.priceMonthly, p.currency).replace('.00', '')}</span>
                  {p.priceMonthly > 0 && <span className="text-sm text-ink-500">/month</span>}
                </div>
                <p className="mt-2 text-sm text-ink-500">{p.description}</p>
                <div className="mt-5 space-y-2 text-sm text-ink-700">
                  <div className="flex items-center gap-2"><Check size={15} className="text-brand-600" /> {p.includedCredits.toLocaleString()} credits / month</div>
                  <div className="flex items-center gap-2"><Check size={15} className="text-brand-600" /> {limitLabel(p.limits.agents)} AI agents</div>
                  <div className="flex items-center gap-2"><Check size={15} className="text-brand-600" /> {limitLabel(p.limits.concurrentCalls)} concurrent calls</div>
                </div>
              </div>
            ) : (
              <div key={i} className="h-64 animate-pulse rounded-3xl bg-white" />
            ),
          )}
        </div>
        <div className="mt-10 text-center">
          <Link to="/pricing">
            <Button variant="outline" size="lg" iconRight={ArrowRight}>
              Compare all plans
            </Button>
          </Link>
        </div>
      </div>
    </section>
  );
}

const FAQS = [
  ['Do I need my own Twilio, ElevenLabs or OpenAI account?', 'No. The platform operator can provide shared credentials, or you can bring your own. Until telephony is configured, a built-in call simulator lets you explore the full workflow without placing real calls.'],
  ['Can the agent answer questions about my business?', 'Yes. Upload PDFs, DOCX, Markdown, text or approved URLs to the knowledge base. The agent retrieves relevant passages for each question and logs which sources it used.'],
  ['How do you prevent calling people who did not consent?', 'Outbound launches are blocked until your compliance settings are complete, and every contact is re-checked for consent, do-not-call status and local calling hours immediately before dialing.'],
  ['Are calls recorded?', 'Only when recording is enabled for the campaign and a disclosure is played. Recordings are stored privately and accessed through short-lived, audited links. Retention is configurable.'],
  ['What happens when I run out of credits?', 'Credits are reserved before each call and settled afterwards. When the balance is too low, campaigns pause automatically and you are notified — no surprise overages.'],
  ['Can I connect my CRM?', 'Use signed webhooks, the workflow builder, or the scoped REST API (with OpenAPI docs) to sync calls, leads and appointments into any system.'],
];

function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section className="bg-white py-24">
      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <SectionHeading kicker="FAQ" title="Questions, answered" />
        <div className="mt-10 divide-y divide-ink-100 rounded-2xl border border-ink-200/70 bg-white shadow-[var(--shadow-card)]">
          {FAQS.map(([q, a], i) => (
            <div key={q}>
              <button className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                <span className="font-semibold text-ink-900">{q}</span>
                <ChevronDown size={18} className={cn('shrink-0 text-ink-400 transition', open === i && 'rotate-180 text-brand-600')} />
              </button>
              {open === i && <p className="-mt-1 px-6 pb-5 text-sm leading-relaxed text-ink-600">{a}</p>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section className="bg-white px-4 pb-24 sm:px-6">
      <div className="vp-hero-bg relative mx-auto max-w-7xl overflow-hidden rounded-[32px] px-6 py-16 text-center sm:px-12">
        <div className="vp-grid-bg pointer-events-none absolute inset-0 opacity-70" />
        <div className="relative">
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-800 shadow-[var(--shadow-glow)]">
            <Waveform bars={7} />
          </div>
          <h2 className="font-display text-3xl font-bold text-white sm:text-5xl">Put your first AI agent on the phone today</h2>
          <p className="mx-auto mt-4 max-w-xl text-ink-300">Free trial credits, no card required. Explore the full demo workspace in seconds.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link to="/register">
              <Button size="lg" iconRight={ArrowRight}>
                Start free trial
              </Button>
            </Link>
            <Link to="/login">
              <Button size="lg" variant="white">
                Open live demo
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function LandingPage() {
  return (
    <div className="bg-white">
      <PublicNav />
      <Hero />
      <TrustStrip />
      <AgentSection />
      <Funnel />
      <Features />
      <HowItWorks />
      <Security />
      <UseCases />
      <PricingTeaser />
      <Faq />
      <FinalCta />
    </div>
  );
}
