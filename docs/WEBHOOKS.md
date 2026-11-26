# Webhooks

## Outbound webhooks (VoxPilot → your systems)

Configure endpoints in **Integrations → Webhooks**. Each endpoint subscribes to events and has its own signing secret (`whsec_…`, shown once; rotate any time). URLs must be public `http(s)` addresses — private, loopback, link-local and cloud-metadata targets are rejected.

### Events

| Event | When |
|---|---|
| `campaign.created` | A campaign was created |
| `campaign.started` | A campaign started (or resumed) dialing |
| `campaign.paused` | Paused manually or automatically (e.g. credits) |
| `campaign.completed` | Every eligible recipient reached a final state |
| `call.initiated` | Call handed to the telephony provider |
| `call.ringing` | Destination is ringing |
| `call.answered` | Call answered |
| `call.completed` | Call finished; transcript and insights ready |
| `call.failed` | Busy, no answer, failed or canceled |
| `lead.qualified` | Call analysis qualified the lead |
| `appointment.booked` | Agent (or a user) booked an appointment |
| `contact.updated` | Contact changed (fields, stage) |
| `knowledge_source.ready` | Knowledge source finished indexing |
| `usage.threshold_reached` | Credits fell below the low-balance threshold |
| `subscription.updated` | Subscription changed |
| `appointment.updated` | Appointment rescheduled or edited (by an agent during a call, a user, the API or Google Calendar). `data.changes.startsAt = {from,to}`, `data.source` = agent / manual / google_calendar, `data.reason` |
| `appointment.cancelled` | Appointment cancelled (`data.reason`, `data.source`, `data.appointment.cancelledBy`) |
| `form.submitted` | A form was submitted (call, flow, widget, API or manual) |
| `message.received` | Inbound WhatsApp message |
| `message.failed` | Outbound WhatsApp message failed |
| `widget.conversation.completed` | Website widget conversation ended; transcript and summary ready |
| `flow.completed` | A flow agent run ended (completed, transferred, failed, abandoned) |
| `kyc.updated` | Business verification status changed |

**Filters.** An endpoint can be limited to specific `formIds`, `nodeIds` (flow nodes) or `agentIds`; an event is delivered only when its `data` references a listed id (`data.formId` / `data.submission.formId`, `data.nodeId`, `data.agentId` / `data.call.agentId`). Empty lists mean no filtering.

### Envelope

```http
POST /your/endpoint
Content-Type: application/json
User-Agent: VoxPilot-Webhooks/1.0
VoxPilot-Event-Id: 6f1c…
VoxPilot-Event-Type: call.completed
VoxPilot-Delivery-Id: 9b2e…
VoxPilot-Signature: t=1764000000,v1=5d41402abc4b2a76b9719d911017c592…
```

```json
{
  "id": "6f1c…",
  "type": "call.completed",
  "version": "2026-11-01",
  "createdAt": "2026-11-24T10:15:00.000Z",
  "tenantId": "…",
  "data": {
    "call": { "id": "…", "status": "completed", "disposition": "appointment_booked", "durationSec": 92, "direction": "outbound", "creditsCharged": 2 },
    "insights": { "summary": "…", "sentiment": "positive", "leadScore": 86, "leadTemperature": "hot", "qualified": true, "extracted": {}, "nextAction": "…" },
    "contact": { "id": "…", "firstName": "Jordan", "phone": "+14155550123", "tags": [], "leadStage": "qualified" },
    "campaign": { "id": "…" }
  }
}
```

`version` changes only on breaking payload changes. `id` is stable across retries and replays — use it to deduplicate.

### Verifying signatures

`v1 = hex(HMAC_SHA256(secret, t + "." + rawBody))`. Use the raw request body and reject timestamps older than 5 minutes.

```js
// Node.js (Express: use express.raw({ type: 'application/json' }) for this route)
import crypto from 'node:crypto';
export function verifyVoxPilot(rawBody, header, secret, toleranceSec = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (!parts.t || !parts.v1 || Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  return expected.length === parts.v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1));
}
```

```python
# Python
import hmac, hashlib, time
def verify_voxpilot(raw_body: bytes, header: str, secret: str, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    if abs(time.time() - int(parts.get("t", 0))) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{parts['t']}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts.get("v1", ""))
```

### Delivery, retries and replay

- Respond with any `2xx` within 10 seconds. Redirects are not followed.
- Failures are retried with exponential backoff (2, 4, 8, 16, 32 minutes…, capped at 6 hours) for up to **6 attempts**, then marked `failed`.
- Every attempt (status code, truncated response, error) is visible in **Integrations → Webhooks → Deliveries** and, platform-wide, in **Super Admin → Webhook Monitor**.
- **Replay** any delivery from the UI or `POST /api/v1/webhook-deliveries/:deliveryId/replay`. Send an `Idempotency-Key` header: repeating the same key never creates a second replay.
- Events are written through a transactional outbox, so an event is never lost if the database change succeeded.

### Workflows

Workflows subscribe to the same events internally. Each workflow runs at most once per event (idempotent), and chains triggered by workflow actions stop after 3 levels to prevent loops.

## Inbound provider webhooks (providers → VoxPilot)

| Provider | Path | Verification |
|---|---|---|
| Twilio voice / gather / status / recording | `/api/v1/webhooks/twilio/{voice,gather,status,recording}` | `X-Twilio-Signature` (HMAC-SHA1 of the full public URL + sorted params). Set `PUBLIC_WEBHOOK_BASE_URL` to the exact public origin. |
| Plivo answer / input / transfer / status | `/api/v1/webhooks/plivo/{answer,input,transfer,status}` | `X-Plivo-Signature-V3` + nonce |
| OpenAI Realtime SIP | `/api/v1/webhooks/openai/sip` | Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`; `OPENAI_SIP_WEBHOOK_SECRET`), 5-minute tolerance, replay protection |
| WhatsApp Cloud API | `GET|POST /api/v1/webhooks/whatsapp/meta` | `hub.verify_token` challenge; `X-Hub-Signature-256` (HMAC-SHA256 with the Meta app secret) |
| Twilio WhatsApp | `/api/v1/webhooks/whatsapp/twilio` | `X-Twilio-Signature` |
| Google OAuth callback | `/api/v1/oauth/google/callback` | Signed, single-use, 10-minute `state` bound to user + workspace |
| Media streams (realtime engines) | `wss://…/media/{twilio,plivo}/<token>` | HMAC-signed 120-second token bound to the call |
| Stripe | `/api/v1/webhooks/payments/stripe` | `Stripe-Signature` (HMAC-SHA256, 5-minute tolerance) |
| Razorpay | `/api/v1/webhooks/payments/razorpay` | `X-Razorpay-Signature` (HMAC-SHA256) |
| PayPal | `/api/v1/webhooks/payments/paypal` | PayPal verify-webhook-signature API (`PAYPAL_WEBHOOK_ID`) |

Invalid signatures are rejected (`403` telephony, `400` payments). Duplicate deliveries are harmless:

- Call status events are stored once per provider event key; status never regresses and finalization (credits, CRM updates, events) runs once per call.
- Payment events are stored by provider event ID; a repeated event returns `200` with `duplicate: true` and grants nothing. Payment success is established only by these verified webhooks — never by browser redirects.
