import { useQuery } from '@tanstack/react-query';
import { Plus, Route as RouteIcon, Trash2 } from 'lucide-react';
import type { IncomingConfig } from '@voxpilot/shared';
import { api } from '../../../lib/api';
import { Button, Card, CardHeader, Field, Input, Select, Switch, Textarea } from '../../../components/ui';

type Route = IncomingConfig['routes'][number];

const ACTIONS: { value: Route['action']; label: string; hint: string }[] = [
  { value: 'transfer', label: 'Transfer the call', hint: 'Dials the number. If it is unavailable, the agent can take a message.' },
  { value: 'voicemail', label: 'Take a message', hint: 'Records the caller’s message and creates a callback task.' },
  { value: 'form', label: 'Fill a form', hint: 'Asks each field of the form, then submits it.' },
  { value: 'message', label: 'Share information', hint: 'Says the message and keeps helping.' },
];

const DEFAULT_INCOMING: IncomingConfig = { routes: [], menuPrompt: '', businessHoursOnly: false, afterHoursMessage: '', takeMessageWhenUnavailable: true };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'route';

export function IncomingTab({ incoming, onChange, ro }: { incoming: IncomingConfig | null; onChange: (v: IncomingConfig) => void; ro: boolean }) {
  const inc = { ...DEFAULT_INCOMING, ...(incoming ?? {}) };
  const set = (patch: Partial<IncomingConfig>) => onChange({ ...inc, ...patch });
  const setRoute = (i: number, patch: Partial<Route>) => set({ routes: inc.routes.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const formsQ = useQuery({ queryKey: ['forms-for-agents'], queryFn: () => api.get<{ items: { id: string; name: string; isActive?: boolean }[] }>('/forms'), retry: false, staleTime: 60_000 });
  const forms = formsQ.data?.items.filter((f) => f.isActive !== false) ?? [];

  return (
    <>
      <Card>
        <CardHeader icon={RouteIcon} title="Front desk" description="How the agent answers. Callers are routed by what they say; anything else is answered from your knowledge base." />
        <fieldset disabled={ro} className="space-y-4">
          <Field label="Menu prompt" hint="Said right after the greeting, e.g. “Are you calling about sales, support or billing?”">
            <Textarea rows={2} maxLength={1000} value={inc.menuPrompt} onChange={(e) => set({ menuPrompt: e.target.value })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Switch checked={inc.businessHoursOnly} onChange={(v) => set({ businessHoursOnly: v })} label="Transfer only in business hours" description="Mon–Fri 9:00–17:00 in the agent’s timezone." />
            <Switch checked={inc.takeMessageWhenUnavailable} onChange={(v) => set({ takeMessageWhenUnavailable: v })} label="Take a message when unavailable" description="Instead of ending the call when a transfer can’t happen." />
          </div>
          {inc.businessHoursOnly && (
            <Field label="After-hours message">
              <Input maxLength={1000} value={inc.afterHoursMessage} placeholder="Our office is closed right now." onChange={(e) => set({ afterHoursMessage: e.target.value })} />
            </Field>
          )}
        </fieldset>
      </Card>
      <Card>
        <CardHeader title="Routes" description="Keywords are matched against what the caller says. With an OpenAI key the agent also routes by intent." />
        <div className="space-y-3">
          {inc.routes.length === 0 && <p className="rounded-xl border border-dashed border-ink-300 p-4 text-center text-sm text-ink-500">No routes yet — add Sales, Support or Billing to start routing calls.</p>}
          {inc.routes.map((r, i) => (
            <fieldset key={r.id} disabled={ro} className="space-y-3 rounded-xl border border-ink-200 p-3.5">
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
                <Field label="Department">
                  <Input value={r.label} maxLength={80} onChange={(e) => setRoute(i, { label: e.target.value })} />
                </Field>
                <Field label="Action" hint={ACTIONS.find((a) => a.value === r.action)?.hint}>
                  <Select value={r.action} onChange={(e) => setRoute(i, { action: e.target.value as Route['action'] })} options={ACTIONS.map((a) => ({ value: a.value, label: a.label }))} />
                </Field>
                {!ro && (
                  <div className="flex items-start sm:pt-6">
                    <Button variant="ghost" icon={Trash2} aria-label={`Remove ${r.label}`} onClick={() => set({ routes: inc.routes.filter((_, j) => j !== i) })} />
                  </div>
                )}
              </div>
              <Field label="Keywords" hint="Comma-separated words or phrases, e.g. quote, pricing, buy.">
                <Input
                  value={r.keywords.join(', ')}
                  onChange={(e) =>
                    setRoute(i, {
                      keywords: e.target.value
                        .split(',')
                        .map((k) => k.trimStart())
                        .slice(0, 20),
                    })
                  }
                />
              </Field>
              {r.action === 'transfer' && (
                <Field label="Transfer number">
                  <Input value={r.number} maxLength={32} placeholder="+14155550123" onChange={(e) => setRoute(i, { number: e.target.value })} />
                </Field>
              )}
              {r.action === 'form' && (
                <Field label="Form" hint={formsQ.isError ? 'Forms are not available yet in this workspace.' : undefined}>
                  <Select value={r.formId ?? ''} onChange={(e) => setRoute(i, { formId: e.target.value || null })} options={[{ value: '', label: 'Choose a form…' }, ...forms.map((f) => ({ value: f.id, label: f.name }))]} />
                </Field>
              )}
              <Field label={r.action === 'message' ? 'Message' : 'What the agent says (optional)'}>
                <Textarea rows={2} maxLength={1000} value={r.message} onChange={(e) => setRoute(i, { message: e.target.value })} />
              </Field>
            </fieldset>
          ))}
          {!ro && inc.routes.length < 20 && (
            <Button
              size="sm"
              variant="outline"
              icon={Plus}
              onClick={() => {
                const label = ['Sales', 'Support', 'Billing'].find((l) => !inc.routes.some((r) => r.label === l)) ?? `Department ${inc.routes.length + 1}`;
                let id = slug(label);
                while (inc.routes.some((r) => r.id === id)) id = `${id}_${inc.routes.length}`;
                set({ routes: [...inc.routes, { id, label, keywords: [label.toLowerCase()], action: 'transfer', number: '', formId: null, message: '' }] });
              }}
            >
              Add route
            </Button>
          )}
        </div>
      </Card>
    </>
  );
}
