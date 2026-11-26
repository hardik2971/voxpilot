/**
 * Simulated caller personas. Used by the call simulator (and the demo seeder) to produce
 * realistic conversations. Agent turns come from the real agent runtime when live.
 */
export type PersonaKind = 'booker' | 'curious' | 'callback' | 'not_interested' | 'dnc' | 'human' | 'qualified' | 'rescheduler' | 'canceller';

export interface Persona {
  kind: PersonaKind;
  lines: string[];
}

const pick = <T,>(arr: T[], seed: number) => arr[Math.abs(seed) % arr.length]!;

/**
 * Pick a persona. Contacts that already have an upcoming appointment (opts.hasAppointment) sometimes call
 * to move or cancel it, so simulated calls exercise rescheduling and cancellation too.
 */
export function personaFor(seed: number, goal: string, opts: { hasAppointment?: boolean } = {}): Persona {
  if (opts.hasAppointment) {
    const k = Math.abs(seed >> 3) % 100;
    if (k < 45) return { kind: 'rescheduler', lines: callerLines('rescheduler', goal, seed) };
    if (k < 65) return { kind: 'canceller', lines: callerLines('canceller', goal, seed) };
  }
  const r = Math.abs(seed) % 100;
  const kind: PersonaKind = r < 28 ? 'booker' : r < 48 ? 'curious' : r < 60 ? 'qualified' : r < 72 ? 'callback' : r < 88 ? 'not_interested' : r < 95 ? 'human' : 'dnc';
  return { kind, lines: callerLines(kind, goal, seed) };
}

function callerLines(kind: PersonaKind, goal: string, seed: number): string[] {
  const hello = pick(['Hi, yes, speaking.', 'Hello? Yes, this is me.', 'Hey, who is this?', 'Yes, hi. What is this about?'], seed);
  const q1 = pick(['How does it actually work?', 'What would something like that cost?', 'Do you offer any financing options?', 'How long does the whole process take?', 'Is there any kind of warranty?'], seed + 3);
  const q2 = pick(['And what are your hours if I want to call in?', 'What areas do you cover?', 'How quickly could you get started?', 'Do I need to be home for the assessment?'], seed + 7);
  const time = pick(['Tomorrow at 2pm works for me.', 'Thursday morning would be good.', 'How about Friday at 11am?', 'Tomorrow afternoon is perfect.', 'Wednesday at 4pm works.'], seed + 11);
  const budget = pick(
    ['We own the home and our electric bill is around $250 a month.', "We've set aside a budget for this quarter, and I'm the one who decides.", 'We are looking to get started in the next month or so.', 'It is just me and my partner deciding, and we want something soon.'],
    seed + 13,
  );
  switch (kind) {
    case 'booker':
      return [hello, `Sure, I've actually been meaning to look into this. ${q1}`, budget, 'Yes, that sounds good. Let us set up a consultation.', time, 'Great, thank you. Bye!'];
    case 'qualified':
      return [hello, 'Yes, I am interested, tell me more.', q1, budget, q2, 'Sounds good, send me the details by email and I will review them this week. Thanks, bye.'];
    case 'curious':
      return [hello, q1, q2, 'Okay, interesting. I need to think about it.', "That's all for now, thanks. Bye."];
    case 'callback':
      return [hello, "I'm actually busy right now, could you call me back later?", time.replace('works for me', 'would be better').replace('is perfect', 'would be better'), 'Thanks, talk then. Bye.'];
    case 'not_interested':
      return [hello, pick(["No thanks, I'm not interested.", "We're good for now, not interested.", "Not right now, it's not for me."], seed), 'No, thank you. Goodbye.'];
    case 'human':
      return [hello, q1, 'Can I speak to a real person, please?', 'Thanks.'];
    case 'dnc':
      return [hello, 'Please stop calling this number. Remove me from your list.', 'Bye.'];
    case 'rescheduler':
      return [hello, pick(["Actually, I'm glad you called — I need to reschedule my appointment.", 'Something came up, could we move my appointment?', 'I need to change my appointment, if that is possible.'], seed + 5), time.replace(/ works for me| is perfect| works| would be good/i, ' instead, if possible'), 'Perfect, thank you. Bye!'];
    case 'canceller':
      return [hello, pick(['I need to cancel my appointment, something came up.', 'I am afraid I have to cancel my appointment.'], seed + 5), "No, that's all for now. Thanks, bye."];
  }
}

export interface ScriptedTurn {
  speaker: 'agent' | 'caller';
  text: string;
  action?: string;
  meta?: Record<string, unknown>;
}

/**
 * Fully scripted conversation (used by the demo seeder for speed). Agent turns align 1:1 with
 * the persona's caller lines; `fact(question)` supplies a knowledge-grounded answer.
 */
export function scriptedConversation(persona: Persona, ctx: { opening: string; firstName: string; company: string; inbound?: boolean }, fact: (q: string) => string): ScriptedTurn[] {
  const L = persona.lines;
  const first = ctx.inbound ? `Of course! I'd be happy to help with that.` : `Great, thanks ${ctx.firstName}! I'll keep it brief — you recently asked about ${ctx.company}. Are you still exploring options?`;
  type Reply = { text: string; action?: string; meta?: Record<string, unknown> };
  const L_ = (i: number) => L[i] ?? '';
  const replies: Record<PersonaKind, () => Reply[]> = {
    booker: () => [
      { text: first },
      { text: `Good question. ${fact(L_(1))} Could you tell me a bit about your home and your monthly energy bill?` },
      { text: 'That sounds like a great fit. Would you like a free 30-minute consultation with one of our specialists?' },
      { text: 'Perfect. What day and time works best for you?' },
      { text: `You're all set — ${L_(4).replace(/\.$/, '').replace(/ works for me| works| is perfect| would be good/gi, '')}. You'll receive a confirmation shortly.`, action: 'book_appointment', meta: { when: L_(4) } },
      { text: `Thanks so much, ${ctx.firstName}. Have a wonderful day!`, action: 'end' },
    ],
    qualified: () => [
      { text: first },
      { text: `Wonderful. ${fact('how does it work process')}` },
      { text: `Good question. ${fact(L_(2))}` },
      { text: "Thanks, that's really helpful — it sounds like you'd qualify for our premium package." },
      { text: `${fact(L_(4))} Is there anything else I can answer?` },
      { text: `Absolutely, I'll email the details today. Thanks, ${ctx.firstName}!`, action: 'end' },
    ],
    curious: () => [
      { text: first },
      { text: `Good question. ${fact(L_(1))}` },
      { text: `${fact(L_(2))} Anything else I can help with?` },
      { text: 'Of course, take your time. I can send a short summary by email so everything is in one place.' },
      { text: 'Thanks for your time today. Have a great day!', action: 'end' },
    ],
    callback: () => [
      { text: first },
      { text: 'No problem at all. When would be a better time for us to call you back?' },
      { text: `Perfect, I've noted a callback for ${L_(2).replace(/ would be better\.?/i, '').replace(/\.$/, '')}. Talk soon!`, action: 'callback', meta: { when: L_(2) } },
      { text: 'Bye for now!', action: 'end' },
    ],
    not_interested: () => [
      { text: first },
      { text: "I completely understand. Thanks for your time, and if anything changes we're here to help." },
      { text: 'Have a great day!', action: 'end' },
    ],
    human: () => [
      { text: first },
      { text: `Good question. ${fact(L_(1))}` },
      { text: 'Of course — let me connect you with a member of our team right now.', action: 'escalate' },
      { text: 'Transferring you now.', action: 'end' },
    ],
    rescheduler: () => [
      { text: first },
      { text: 'Of course. I can see your appointment — what day and time would suit you better?' },
      { text: `Done — I've moved your appointment to ${L_(2).replace(/ instead, if possible.?/i, '').replace(/^how about /i, '').replace(/[.?]$/, '')}. You'll receive an updated confirmation.`, action: 'reschedule_appointment', meta: { when: L_(2) } },
      { text: `Thanks, ${ctx.firstName}. Have a great day!`, action: 'end' },
    ],
    canceller: () => [
      { text: first },
      { text: "I've cancelled your appointment. Would you like to book a new time instead?", action: 'cancel_appointment' },
      { text: 'No problem at all. Have a great day!', action: 'end' },
    ],
    dnc: () => [
      { text: first },
      { text: "I'm sorry for the interruption. I'll make sure you aren't contacted again. Have a good day.", action: 'dnc' },
      { text: 'Goodbye.', action: 'end' },
    ],
  };
  const out: ScriptedTurn[] = [{ speaker: 'agent', text: ctx.opening }];
  const agentTurns = replies[persona.kind]();
  for (let i = 0; i < L.length; i++) {
    out.push({ speaker: 'caller', text: L[i]! });
    const r = agentTurns[Math.min(i, agentTurns.length - 1)]!;
    out.push({ speaker: 'agent', ...r });
    if (r.action === 'end' || r.action === 'dnc' || r.action === 'escalate') {
      if (r.action !== 'end' && i + 1 < L.length) {
        out.push({ speaker: 'caller', text: L[i + 1]! });
        out.push({ speaker: 'agent', ...agentTurns[agentTurns.length - 1]! });
      }
      break;
    }
  }
  return out;
}

export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}
