import { useState, type FormEvent } from 'react';
import { CheckCircle2, Headset, Mail, MessageSquare, Rocket } from 'lucide-react';
import { toast } from 'sonner';
import { PublicNav } from '../../components/layout/PublicLayout';
import { Button, Field, Input, Textarea } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { usePublicConfig } from '../../lib/hooks';

export default function ContactPage() {
  const { data: cfg } = usePublicConfig();
  const [form, setForm] = useState({ name: '', email: '', company: '', message: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (form.name.trim().length < 2) errs.name = 'Enter your name';
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) errs.email = 'Enter a valid email address';
    if (form.message.trim().length < 10) errs.message = 'Tell us a little more (10+ characters)';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await api.post('/public/contact', { ...form, company: form.company || undefined });
      setSent(true);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const support = cfg?.supportEmail ?? 'support@voxpilot.local';
  return (
    <div className="bg-white">
      <PublicNav dark={false} />
      <section className="bg-gradient-to-b from-brand-50 to-white pb-24 pt-32">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_1.2fr]">
          <div>
            <h1 className="font-display text-4xl font-bold text-ink-950 sm:text-5xl">Let’s talk</h1>
            <p className="mt-4 text-lg text-ink-500">Book a demo, ask about Enterprise pricing, or get help with your workspace. We usually reply within one business day.</p>
            <div className="mt-8 space-y-4">
              {[
                { icon: Rocket, t: 'Sales & demos', d: 'See VoxPilot on your own use case and get a tailored rollout plan.' },
                { icon: Headset, t: 'Customer support', d: `Existing customers can email ${support}.` },
                { icon: MessageSquare, t: 'Partnerships', d: 'Agencies and resellers: ask about multi-workspace management.' },
              ].map((x) => (
                <div key={x.t} className="flex gap-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-[var(--shadow-card)]">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                    <x.icon size={20} />
                  </span>
                  <div>
                    <div className="font-semibold text-ink-900">{x.t}</div>
                    <div className="text-sm text-ink-500">{x.d}</div>
                  </div>
                </div>
              ))}
              <a href={`mailto:${support}`} className="inline-flex items-center gap-2 text-sm font-semibold text-brand-700 hover:underline">
                <Mail size={16} /> {support}
              </a>
            </div>
          </div>
          <div className="vp-card p-6 sm:p-8">
            {sent ? (
              <div className="flex flex-col items-center py-16 text-center">
                <CheckCircle2 size={48} className="text-emerald-500" />
                <h2 className="mt-4 text-2xl font-bold text-ink-950">Message sent</h2>
                <p className="mt-2 max-w-sm text-ink-500">Thanks, {form.name.split(' ')[0]}. Our team will get back to you at {form.email}.</p>
                <Button className="mt-6" variant="outline" onClick={() => { setSent(false); setForm({ name: '', email: '', company: '', message: '' }); }}>
                  Send another message
                </Button>
              </div>
            ) : (
              <form onSubmit={submit} noValidate className="space-y-5">
                <h2 className="text-xl font-bold text-ink-950">Send us a message</h2>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field label="Full name" required error={errors.name} htmlFor="c-name">
                    <Input id="c-name" value={form.name} onChange={set('name')} invalid={!!errors.name} autoComplete="name" />
                  </Field>
                  <Field label="Work email" required error={errors.email} htmlFor="c-email">
                    <Input id="c-email" type="email" value={form.email} onChange={set('email')} invalid={!!errors.email} autoComplete="email" />
                  </Field>
                </div>
                <Field label="Company" htmlFor="c-company">
                  <Input id="c-company" value={form.company} onChange={set('company')} autoComplete="organization" />
                </Field>
                <Field label="How can we help?" required error={errors.message} htmlFor="c-msg">
                  <Textarea id="c-msg" rows={6} value={form.message} onChange={set('message')} invalid={!!errors.message} placeholder="Tell us about your call volume, countries and use case…" />
                </Field>
                <Button type="submit" size="lg" block loading={busy}>
                  Send message
                </Button>
                <p className="text-center text-xs text-ink-400">By submitting you agree to our Privacy Policy. We never share your details.</p>
              </form>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
