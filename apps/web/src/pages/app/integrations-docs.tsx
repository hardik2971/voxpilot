import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, ExternalLink, FileJson, Gauge, Globe2, KeyRound, PhoneCall, PhoneOff, Repeat, ShieldCheck, Webhook } from 'lucide-react';
import { API_KEY_LIMITS, API_SCOPES, API_SCOPE_INFO } from '@voxpilot/shared';
import { API_BASE, api } from '../../lib/api';
import { cn } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, CopyButton, ErrorState, Skeleton } from '../../components/ui';
import { CodeBlock } from './integrations-shared';

const METHOD_TONE: Record<string, string> = {
  get: 'bg-sky-50 text-sky-700 ring-sky-200',
  post: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  put: 'bg-violet-50 text-violet-700 ring-violet-200',
  patch: 'bg-amber-50 text-amber-800 ring-amber-200',
  delete: 'bg-red-50 text-red-700 ring-red-200',
};
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

/** The web app talks to the API through API_BASE (same origin by default). Derive absolute URLs from it. */
function apiOrigin() {
  try {
    return new URL(API_BASE, window.location.origin).origin;
  } catch {
    return window.location.origin;
  }
}

function Ic({ children }: { children: ReactNode }) {
  return <code className="break-all rounded bg-ink-100 px-1 py-0.5 font-mono text-[12px] text-ink-800">{children}</code>;
}

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-sm font-medium text-ink-800">{title}</p>
      {children}
    </div>
  );
}

export function ApiDocsTab() {
  const origin = apiOrigin();
  const base = `${origin}/api/v1`;
  const playgroundUrl = `${origin}/api/docs`;
  const specUrl = `${origin}/api/v1/openapi.json`;
  const spec = useQuery({ queryKey: ['openapi'], queryFn: () => api.get<{ paths: Record<string, Record<string, { summary?: string; description?: string; tags?: string[] }>> }>('/openapi.json'), staleTime: 300_000 });

  const curlAuth = `curl ${base}/agents \\
  -H "Authorization: Bearer vp_live_YOUR_KEY"`;
  const curlList = `curl "${base}/contacts?pageSize=25" \\
  -H "Authorization: Bearer vp_live_YOUR_KEY"`;
  const curlCreate = `curl -X POST ${base}/contacts \\
  -H "Authorization: Bearer vp_live_YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "firstName": "Jordan",
    "lastName": "Rivera",
    "phone": "+14155550123",
    "email": "jordan@example.com",
    "tags": ["website-lead"],
    "consentStatus": "granted",
    "consentSource": "Website form opt-in"
  }'`;
  const curlCall = `curl -X POST ${base}/calls \\
  -H "Authorization: Bearer vp_live_YOUR_KEY" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -H "Content-Type: application/json" \\
  -d '{
    "agentId": "AGENT_ID",
    "phone": "+14155550123",
    "variables": { "first_name": "Ada" },
    "metadata": { "crmId": "123" }
  }'

# 201 Created
# { "id": "…", "status": "queued", "simulated": false, … }`;
  const curlCallContact = `curl -X POST ${base}/calls \\
  -H "Authorization: Bearer vp_live_YOUR_KEY" \\
  -H "Idempotency-Key: 4f0c2d0e-7b5a-4c4e-9a52-3f1d6c2b9e11" \\
  -H "Content-Type: application/json" \\
  -d '{ "agentId": "AGENT_ID", "contactId": "CONTACT_ID" }'`;
  const blocked = `HTTP/1.1 422 Unprocessable Entity
{ "error": { "code": "call_blocked", "message": "Contact is on the do-not-call list" } }`;
  const curlHangup = `curl -X POST ${base}/calls/CALL_ID/hangup \\
  -H "Authorization: Bearer vp_live_YOUR_KEY"`;
  const curlCalls = `curl "${base}/calls?channel=phone&keyword=refund&status=completed&page=1&pageSize=25" \\
  -H "Authorization: Bearer vp_live_YOUR_KEY"`;
  const rateHeaders = `HTTP/1.1 200 OK
RateLimit-Policy: ${API_KEY_LIMITS.rateLimitDefault};w=60
RateLimit: limit=${API_KEY_LIMITS.rateLimitDefault}, remaining=87, reset=34

HTTP/1.1 429 Too Many Requests
Retry-After: 34
{ "error": { "code": "rate_limited", "message": "Too many requests. Please slow down." } }`;
  const node = `import crypto from 'node:crypto';
import express from 'express';

const app = express();
const SECRET = process.env.VOXPILOT_WEBHOOK_SECRET; // whsec_...

// Use the RAW body — re-serialized JSON will not match the signature.
app.post('/hooks/voxpilot', express.raw({ type: 'application/json' }), (req, res) => {
  const header = req.get('VoxPilot-Signature') ?? '';
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return res.status(400).send('stale');

  const expected = crypto.createHmac('sha256', SECRET).update(\`\${t}.\${req.body}\`).digest('hex');
  const given = Buffer.from(parts.v1 ?? '', 'utf8');
  const ok = given.length === expected.length && crypto.timingSafeEqual(Buffer.from(expected), given);
  if (!ok) return res.status(401).send('bad signature');

  const event = JSON.parse(req.body.toString('utf8'));
  // Deduplicate on event.id (also sent as the VoxPilot-Event-Id header) — deliveries may be retried or replayed.
  console.log(event.type, event.data);
  res.sendStatus(200);
});`;
  const python = `import hmac, hashlib, time, os
from flask import Flask, request, abort

app = Flask(__name__)
SECRET = os.environ["VOXPILOT_WEBHOOK_SECRET"].encode()

@app.post("/hooks/voxpilot")
def voxpilot_webhook():
    header = request.headers.get("VoxPilot-Signature", "")
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t = int(parts.get("t", 0))
    if abs(time.time() - t) > 300:
        abort(400)  # stale or replayed
    raw = request.get_data()  # raw bytes, not re-serialized JSON
    expected = hmac.new(SECRET, f"{t}.".encode() + raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, parts.get("v1", "")):
        abort(401)
    event = request.get_json()
    # Deduplicate on event["id"]
    return "", 200`;

  const paths = Object.entries(spec.data?.paths ?? {}).flatMap(([path, ops]) =>
    Object.entries(ops)
      .filter(([method]) => HTTP_METHODS.has(method))
      .map(([method, op]) => ({ path, method, ...op })),
  );

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-6">
        <Card>
          <CardHeader
            icon={BookOpen}
            title="Public REST API"
            description="Versioned JSON API for contacts, agents, campaigns, calls, analytics and webhooks."
            actions={
              <>
                <a href={playgroundUrl} target="_blank" rel="noreferrer">
                  <Button size="sm" iconRight={ExternalLink}>
                    Open API playground
                  </Button>
                </a>
                <a href={specUrl} target="_blank" rel="noreferrer">
                  <Button variant="outline" size="sm" icon={FileJson}>
                    OpenAPI spec
                  </Button>
                </a>
              </>
            }
          />
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 px-3 py-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">Base URL</span>
              <code className="min-w-0 flex-1 break-all font-mono text-sm text-ink-900">{base}</code>
              <CopyButton text={base} size="xs" />
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 px-3 py-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">Auth</span>
              <code className="min-w-0 flex-1 break-all font-mono text-sm text-ink-900">Authorization: Bearer vp_live_…</code>
            </div>
            <p className="text-sm text-ink-500">
              The playground (Swagger UI) lets you authorize with an API key and try every endpoint against this workspace. Errors return <Ic>{'{ "error": { "code", "message" } }'}</Ic> with a standard HTTP status.
            </p>
          </div>
        </Card>

        <Card>
          <CardHeader icon={KeyRound} title="Authenticate" description="Create a key under API keys, then send it as a bearer token on every request." />
          <div className="space-y-4">
            <Section title="Verify your key (lists agents; needs agents:read)">
              <CodeBlock language="bash" code={curlAuth} />
            </Section>
            <p className="text-sm text-ink-500">
              A missing, revoked or expired key returns <Ic>401</Ic>. A key without the required scope returns <Ic>403</Ic>. Keys only ever act on the workspace that created them.
            </p>
          </div>
        </Card>

        <Card>
          <CardHeader icon={PhoneCall} title="Trigger an outbound call" description="Place a single AI call with an agent. Requires the calls:write scope." />
          <div className="space-y-4">
            <Section title="Call a phone number (E.164)">
              <CodeBlock language="bash" code={curlCall} />
            </Section>
            <Section title="…or call an existing contact by ID">
              <CodeBlock language="bash" code={curlCallContact} />
            </Section>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-600">
              <li>
                <Ic>variables</Ic> are injected into the agent prompt (e.g. <Ic>{'{{first_name}}'}</Ic>); <Ic>metadata</Ic> is stored on the call and echoed back in webhooks.
              </li>
              <li>
                The same compliance gates as the dashboard apply: consent, do-not-call list, calling hours, allowed countries and the AI disclosure. A blocked call returns <Ic>422</Ic> with code <Ic>call_blocked</Ic>.
              </li>
              <li>
                Insufficient credits return <Ic>402</Ic>. In sandbox workspaces the response includes <Ic>"simulated": true</Ic> and no real call is placed.
              </li>
            </ul>
            <CodeBlock language="http" code={blocked} />
          </div>
        </Card>

        <Card>
          <CardHeader icon={PhoneOff} title="Hang up and list calls" />
          <div className="space-y-4">
            <Section title="Hang up a live call (idempotent — repeating it on an ended call is safe)">
              <CodeBlock language="bash" code={curlHangup} />
            </Section>
            <Section title="List calls — filter by channel, keyword in transcript, status; paginated">
              <CodeBlock language="bash" code={curlCalls} />
            </Section>
            <Section title="List contacts">
              <CodeBlock language="bash" code={curlList} />
            </Section>
            <Section title="Create a contact (normalized to E.164; consent stored with evidence)">
              <CodeBlock language="bash" code={curlCreate} />
            </Section>
          </div>
        </Card>

        <Card>
          <CardHeader icon={Gauge} title="Rate limits & idempotency" />
          <div className="space-y-4 text-sm text-ink-600">
            <p>
              Each key is limited to <strong className="text-ink-900">{API_KEY_LIMITS.rateLimitDefault} requests per minute</strong> by default, configurable per key from {API_KEY_LIMITS.rateLimitMin} to {API_KEY_LIMITS.rateLimitMax}. Every response carries <Ic>RateLimit</Ic> and <Ic>RateLimit-Policy</Ic> headers (IETF draft-7). When you exceed the limit you get <Ic>429</Ic> with code <Ic>rate_limited</Ic> and a <Ic>Retry-After</Ic> header (seconds) — back off until then.
            </p>
            <CodeBlock language="http" code={rateHeaders} />
            <div className="flex items-start gap-2.5 rounded-xl border border-ink-200 p-3">
              <Repeat size={16} className="mt-0.5 shrink-0 text-brand-600" aria-hidden />
              <p>
                Send an <Ic>Idempotency-Key</Ic> header (a UUID) with <Ic>POST /calls</Ic>. Retrying with the same key returns the original call instead of dialing twice, so network timeouts can be retried safely. Use a new key for each intended call.
              </p>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader icon={ShieldCheck} title="Scopes" description="Grant each key only what it needs. Write scopes do not imply read scopes." />
          <div className="vp-scroll overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-b border-ink-200 text-left text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                  <th className="py-2 pr-3">Scope</th>
                  <th className="py-2 pr-3">Access</th>
                  <th className="py-2">Allows</th>
                </tr>
              </thead>
              <tbody>
                {API_SCOPES.map((s) => (
                  <tr key={s} className="border-b border-ink-100 align-top">
                    <td className="py-2 pr-3 font-mono text-xs font-semibold text-ink-900">{s}</td>
                    <td className="py-2 pr-3">
                      <Badge tone={API_SCOPE_INFO[s].access === 'write' ? 'amber' : 'blue'}>{API_SCOPE_INFO[s].access}</Badge>
                    </td>
                    <td className="py-2 text-ink-600">{API_SCOPE_INFO[s].description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardHeader icon={Globe2} title="IP allowlist" />
          <p className="text-sm text-ink-600">
            Optionally restrict a key to up to {API_KEY_LIMITS.maxIpRules} IPv4/IPv6 addresses or CIDR ranges (for example <Ic>203.0.113.0/24</Ic>). Requests from any other address are rejected with <Ic>403</Ic> and code <Ic>ip_not_allowed</Ic>. An empty allowlist accepts requests from any IP.
          </p>
        </Card>

        <Card>
          <CardHeader
            icon={Webhook}
            title="Verify webhook signatures"
            description={
              <>
                Header <Ic>VoxPilot-Signature: t=&lt;unix&gt;,v1=&lt;hex&gt;</Ic> where v1 = HMAC-SHA256(endpoint secret, <Ic>{'`${t}.${rawBody}`'}</Ic>). Reject requests older than 5 minutes.
              </>
            }
          />
          <div className="space-y-4">
            <Callout tone="blue">
              Each delivery also carries <Ic>VoxPilot-Event-Id</Ic>, <Ic>VoxPilot-Event-Type</Ic> and <Ic>VoxPilot-Delivery-Id</Ic>. Respond with any 2xx within 10 seconds; failures are retried with exponential backoff.
            </Callout>
            <CodeBlock language="node.js" code={node} />
            <CodeBlock language="python" code={python} />
          </div>
        </Card>
      </div>

      <Card padded={false} className="h-fit min-w-0 xl:sticky xl:top-24">
        <div className="border-b border-ink-100 px-5 py-4">
          <h3 className="text-[15px] font-semibold text-ink-900">Endpoints</h3>
          <p className="text-xs text-ink-500">Generated from the live OpenAPI document</p>
        </div>
        {spec.isLoading ? (
          <div className="space-y-2 p-5">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-6" />
            ))}
          </div>
        ) : spec.error ? (
          <ErrorState error={spec.error} onRetry={() => spec.refetch()} />
        ) : (
          <ul className="vp-scroll max-h-[70vh] divide-y divide-ink-100 overflow-y-auto">
            {paths.map((p) => (
              <li key={p.method + p.path} className="px-5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={cn('w-14 shrink-0 rounded-md py-0.5 text-center font-mono text-[10px] font-bold uppercase ring-1 ring-inset', METHOD_TONE[p.method] ?? 'bg-ink-100 text-ink-600 ring-ink-200')}>{p.method}</span>
                  <code className="min-w-0 break-all font-mono text-xs text-ink-900">{p.path}</code>
                </div>
                {p.summary && <p className="mt-0.5 pl-16 text-xs text-ink-500">{p.summary}</p>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
