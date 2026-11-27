import { useEffect, useRef, useState, type RefObject } from 'react';
import { Bot } from 'lucide-react';
import { Waveform } from '../../components/ui';
import { cn } from '../../lib/format';

type Turn = { who: 'agent' | 'caller'; text: string };

const TURNS: Turn[] = [
  { who: 'agent', text: 'Hi Olivia, this is Ava from Brightline Solar. You asked about lowering your energy bill — do you have two minutes?' },
  { who: 'caller', text: 'Sure. Do you offer financing?' },
  { who: 'agent', text: 'Yes — $0-down loans with 10 to 20 year terms. Would you like a free 30-minute consultation?' },
  { who: 'caller', text: 'Tomorrow at 2pm works for me.' },
];

// ---- Timeline (ms). Everything on screen is derived from the elapsed time `t`. ----
const START_DELAY = 500;
const TYPING = { agent: 900, caller: 550 };
const READ = { agent: 1300, caller: 800 };
const SCHEDULE = (() => {
  let cursor = START_DELAY;
  return TURNS.map((turn) => {
    const typingAt = cursor;
    const bubbleAt = typingAt + TYPING[turn.who];
    cursor = bubbleAt + READ[turn.who];
    return { typingAt, bubbleAt };
  });
})();
const CONVO_END = SCHEDULE[SCHEDULE.length - 1]!.bubbleAt + 500; // footer starts revealing
const FOOTER_STAGGER = 260;
const SCORE_COUNT = 900;
const HOLD = 4000;
const FADE_AT = CONVO_END + FOOTER_STAGGER * 2 + SCORE_COUNT + HOLD;
const FADE = 450;
const LOOP = FADE_AT + FADE;
const FINAL_SECONDS = 102; // 01:42 — timer lands here as the call wraps up
const FINAL_SCORE = 86;

type Snapshot = { shown: number; typing: number | null; footer: number; score: number; seconds: number; talking: boolean; fading: boolean };

function snapshotAt(t: number): Snapshot {
  let shown = 0;
  let typing: number | null = null;
  SCHEDULE.forEach((s, i) => {
    if (t >= s.bubbleAt) shown = i + 1;
    else if (t >= s.typingAt) typing = i;
  });
  const sinceEnd = t - CONVO_END;
  const footer = sinceEnd < 0 ? 0 : Math.min(3, 1 + Math.floor(sinceEnd / FOOTER_STAGGER));
  const scoreStart = CONVO_END + FOOTER_STAGGER;
  const p = Math.max(0, Math.min(1, (t - scoreStart) / SCORE_COUNT));
  const score = Math.round(FINAL_SCORE * (1 - Math.pow(1 - p, 3)));
  const seconds = FINAL_SECONDS - Math.ceil(Math.max(0, CONVO_END - t) / 1000);
  return { shown, typing, footer, score, seconds, talking: t < CONVO_END, fading: t >= FADE_AT };
}

const FINAL: Snapshot = { shown: TURNS.length, typing: null, footer: 3, score: FINAL_SCORE, seconds: FINAL_SECONDS, talking: false, fading: false };
const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

function usePrefersReducedMotion() {
  const [reduce, setReduce] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const on = () => setReduce(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduce;
}

/** Drives the looping timeline; runs only while the card is in view. */
function useLiveCallTimeline(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  const [snap, setSnap] = useState<Snapshot>(() => (enabled ? snapshotAt(0) : FINAL));
  useEffect(() => {
    if (!enabled) {
      setSnap(FINAL);
      return;
    }
    const el = ref.current;
    if (!el) return;
    let t = 0;
    let last = 0;
    let raf = 0;
    let key = '';
    const frame = (now: number) => {
      if (last) t = (t + Math.min(now - last, 100)) % LOOP; // clamp so tab switches don't skip ahead
      last = now;
      const next = snapshotAt(t);
      const k = JSON.stringify(next);
      if (k !== key) {
        key = k;
        setSnap(next);
      }
      raf = requestAnimationFrame(frame);
    };
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          if (!raf) {
            last = 0;
            raf = requestAnimationFrame(frame);
          }
        } else if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [enabled, ref]);
  return snap;
}

function TypingDots({ who }: { who: Turn['who'] }) {
  return (
    <div className={cn('absolute top-0 flex items-center gap-1 rounded-2xl px-4 py-3.5 motion-safe:animate-[var(--animate-bubble-in)]', who === 'agent' ? 'left-0 rounded-tl-md bg-brand-50' : 'right-0 rounded-tr-md bg-ink-900')} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span key={i} className={cn('h-1.5 w-1.5 rounded-full motion-safe:animate-[var(--animate-typing-dot)]', who === 'agent' ? 'bg-brand-500' : 'bg-white')} style={{ animationDelay: `${i * 0.15}s` }} />
      ))}
    </div>
  );
}

export function LiveCallCard() {
  const reduce = usePrefersReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const s = useLiveCallTimeline(ref, !reduce);
  const footer = [
    { label: 'Sentiment', value: 'Positive', cls: 'text-emerald-600' },
    { label: 'Lead score', value: `${s.score} · Hot`, cls: 'text-ink-900 tabular-nums' },
    { label: 'Outcome', value: 'Booked', cls: 'text-brand-700' },
  ];
  return (
    <div ref={ref} className="vp-reduce-motion relative rounded-[28px] border border-ink-200 bg-white p-6 shadow-[var(--shadow-pop)]">
      <div className="flex items-center gap-3">
        <span className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-800 text-white">
          <Bot size={22} />
          <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-500" />
        </span>
        <div>
          <div className="font-semibold text-ink-900">Ava — Solar Lead Qualifier</div>
          <div className="text-xs text-ink-500">
            Live call · <span className="tabular-nums">{fmt(s.seconds)}</span> · English (US)
          </div>
        </div>
        <div className="ml-auto rounded-xl bg-gradient-to-br from-brand-600 to-brand-800 px-3 py-2">
          <Waveform bars={9} active={s.talking} />
        </div>
      </div>
      <div className={cn('transition-opacity duration-[450ms]', s.fading && 'opacity-0')}>
        {/* Every bubble slot is always laid out (just invisible) so the card height never changes. */}
        <div className="mt-5 space-y-3" aria-live="off">
          {TURNS.map((t, i) => {
            const visible = i < s.shown;
            return (
              <div key={i} className={cn('relative flex', t.who === 'caller' && 'justify-end')}>
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed',
                    t.who === 'agent' ? 'origin-top-left rounded-tl-md bg-brand-50 text-ink-800' : 'origin-top-right rounded-tr-md bg-ink-900 text-white',
                    visible ? 'motion-safe:animate-[var(--animate-bubble-in)]' : 'opacity-0',
                  )}
                >
                  {t.text}
                </div>
                {s.typing === i && <TypingDots who={t.who} />}
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-2 border-t border-ink-100 pt-4 text-center">
        {footer.map((f, i) => (
          <div key={f.label}>
            <div className="text-xs text-ink-500">{f.label}</div>
            <div className={cn('text-sm font-semibold transition-opacity duration-[450ms]', f.cls, i < s.footer ? 'motion-safe:animate-[var(--animate-fade-in)]' : 'opacity-0', s.fading && 'opacity-0')}>{f.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
