# VoxPilot API

Base path: `/api/v1` · JSON in/out · OpenAPI 3.1 document: `GET /api/v1/openapi.json`

## Authentication

| Method | Used by | Header |
|---|---|---|
| Access token (JWT, 15 min) | Web app | `Authorization: Bearer <accessToken>` |
| Workspace API key | Integrations / public API | `Authorization: Bearer vp_live_…` |

- Sessions: `POST /auth/login` returns `{ accessToken, expiresIn, user, tenant, memberships }` and sets an HttpOnly `vp_rt` refresh cookie (path `/api/v1/auth`). `POST /auth/refresh` rotates it; cookie endpoints require the header `X-Requested-With: voxpilot`.
- The tenant context always comes from the token or key — never from request parameters.
- API keys are created in **Integrations → API keys**, shown once, stored as SHA-256 hashes, and can expire, be rotated and revoked.

### API key scopes

| Scope | Grants |
|---|---|
| `contacts:read` | List/read contacts and leads |
| `contacts:write` | Create/update contacts, leads, suppression |
| `campaigns:read` | List/read campaigns, analytics |
| `campaigns:write` | Create/update/launch/pause/cancel campaigns |
| `calls:read` | Calls, transcripts, insights |
| `agents:read` | Agents |
| `analytics:read` | Analytics overview |

A key without the needed scope receives `403 forbidden`.

## Conventions

- **Pagination** — list endpoints accept `page` (1-based) and `pageSize` (max 200) and return `{ items, total, page, pageSize, pageCount }`.
- **Errors** — `{ "error": { "code": "bad_request", "message": "...", "details": [...] } }`. Codes: `bad_request` (400), `unauthorized` (401), `insufficient_credits` (402), `forbidden` / `plan_limit` (403), `not_found` (404), `conflict` (409), `too_large` (413), `rate_limited` (429), `maintenance` (503), `internal` (500, includes `requestId`).
- **Request IDs** — every response has `x-request-id`; send your own (6–64 chars) to correlate.
- **Idempotency** — `POST /calls`, webhook replays and admin credit adjustments accept an `Idempotency-Key` header (`POST /calls` replays return the original call with `Idempotent-Replayed: true`).
- **API keys** reach only the public API routes (contacts, campaigns, calls, agents, analytics, credits, webhooks, forms, messages). Keys may carry an IP allowlist (`403 ip_not_allowed`). The Super Admin can switch the whole REST API off (`403 plugin_disabled`).
- **Interactive playground**: Swagger UI at `/api/docs/`; spec at `/api/v1/openapi.json`.
- **IDs** are UUIDs; phone numbers are E.164 (`+14155550123`); money is integer minor units + ISO currency; credits are integers.

## Rate limits

| Scope | Limit |
|---|---|
| `/auth/*` per IP | 40 / 15 min in production (`/auth/me` and `/auth/refresh` excluded) |
| Authenticated session | 900 requests / min per user |
| API key | 100 requests / min per key by default (10–1000, set per key) |
| `/public/contact` | 10 / hour per IP |

Headers follow the IETF draft-7 `RateLimit` format.

## Endpoint reference

### Auth
`POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `POST /auth/logout-all` · `GET /auth/sessions` · `GET /auth/me` · `POST /auth/switch-tenant` · `POST /auth/workspaces` · `POST /auth/forgot-password` · `POST /auth/reset-password` · `POST /auth/verify-email` · `POST /auth/resend-verification` · `POST /auth/change-password` · `PATCH /auth/profile` · `GET /auth/invitations/:token` · `POST /auth/invitations/accept`

### Workspace & team
`GET|PATCH /tenants/current` · `GET /tenants/current/onboarding` · `GET /tenants/current/members` · `POST /tenants/current/invitations` · `DELETE /tenants/current/invitations/:id` · `PATCH|DELETE /tenants/current/members/:memberId` · `GET /notifications` · `POST /notifications/read` · `GET /audit-logs`

### Custom roles & member permission overrides (dashboard sessions only; API keys get 403)
Built-in roles are read-only system roles. Members and invitations take either `{ "role": "<built-in key>" }` or `{ "customRoleId": "<uuid>" }` (`POST /tenants/current/invitations`, `PATCH /tenants/current/members/:memberId`); a custom-role member reports `role: "custom"` plus `customRoleId`/`customRoleName`. Effective permissions = role permissions + grants − revokes, resolved from the database on every request (tokens carry no role claims), so changes apply immediately.
- `GET /tenants/current/roles` (`members.view`) → `{ system[], custom[], catalog[{group, permissions[{key,label,description,delegable}]}], ownerOnly[], canManage }` with active `memberCount` per role.
- `GET /tenants/current/roles/:roleId` · `POST /tenants/current/roles` `{ name, description?, permissions?, basedOn? }` (omit `permissions` to copy the `basedOn` built-in template) · `PATCH /tenants/current/roles/:roleId` · `POST /tenants/current/roles/:roleId/duplicate` `{ name? }` · `DELETE /tenants/current/roles/:roleId?reassignTo=<built-in key | role uuid>` (409 `role_in_use` when members/pending invitations hold the role and no `reassignTo` is given).
- `GET /tenants/current/members/:memberId/permissions` (`members.view`) → `{ role, roleName, inherited, grants, revokes, effective }` · `PUT|PATCH /tenants/current/members/:memberId/permissions` `{ grants: [], revokes: [] }` (full replace).
- `GET /tenants/current/my-permissions` → the caller's `{ role, roleName, customRoleId, permissions }` (the web app polls it so menus update without re-login). `GET /tenants/current/permission-catalog` → grouped catalog.
- Rules: managing roles/overrides requires `roles.manage` (owners; grantable). Any permission newly added to a role, member or invitation must be held by the actor (403 `privilege_escalation`). Owner-only powers (billing ownership, workspace deletion, ownership transfer) can't be put in roles or granted (403 `owner_only`); overrides never apply to owners; only owners assign/remove the owner role and a workspace keeps ≥1 owner. Changes that would remove the actor's own `roles.manage` fail with 400 `self_lockout`. All changes are audit-logged (`roles.created|updated|duplicated|deleted`, `members.permissions_updated`, `members.updated`).

### Agents & voices
`GET|POST /agents` · `GET /agents/templates` · `GET|PATCH|DELETE /agents/:id` · `POST /agents/:id/duplicate` · `POST /agents/:id/publish` · `GET /agents/:id/versions` · `POST /agents/:id/versions/:version/restore` · `POST /agents/:id/test` · `POST /agents/:id/test-call` · `GET /providers/voices` · `POST /providers/voices/preview` (audio, or 204 when no provider audio)

**Voice cloning** (plugin `voice_cloning`; dashboard sessions): `GET /providers/voices/clones` (own clones, limit, mode) · `POST /providers/voices/clones` (multipart: `name`, `description`, `files` ×1–10 — mp3/wav/m4a/ogg/webm/flac, ≤10 MB each, ≤40 MB total — `consentConfirmed=true`, `consentGivenBy`, optional `removeBackgroundNoise`; permission `voices.clone`; 422 `consent_required` without the attestation, 403 `plan_limit` above `plan.limits.voiceClones` (default 10)) · `PATCH /providers/voices/clones/:cloneId` (name/description) · `DELETE /providers/voices/clones/:cloneId` (also deletes at ElevenLabs). Clones are created with ElevenLabs Instant Voice Cloning using the tenant's resolved key; without a key a labelled sandbox clone mapped to a demo voice is created. Cloned voices are private to the creating workspace and appear in `GET /providers/voices` with `cloneId`.

**Agent config additions:** `config.ambience = { sound: off|office|call_center|cafe|soft_static, volume: 0–100 (default 15) }` (background sound; recorded on the call timeline as `audio.ambience`) and `config.realtime.reasoningEffort = minimal|low|medium|high|xhigh` (default `low`; sent as `session.reasoning.effort` only for `gpt-realtime-2`, the default realtime model for new agents).

### Agent types, flows & import/export
`GET /agents?type=prompt|flow|incoming` · `GET /agents/:id/export` (scope `agents:read`) · `POST /agents/import` (scope `agents:write`; options `mode`, `targetAgentId`, `dryRun`, see *Developer API: agent export / import*) · `GET /agents/:id/executions` · `GET /flow-executions/:id` · `POST /agents/:id/test` accepts/returns `flowState` (send `__start__` as the only message to get the opening line)

### Flow Builder (dashboard sessions; permissions `agents.view` / `agents.manage`; plugin `flow_builder`)
A flow **is** a flow agent (`agentType: "flow"`), so versions, publishing, the runtime, the test console (`POST /agents/:id/test`) and execution logs are shared with the agent editor. Flows always run on the turn-based pipeline engine (a realtime engine setting falls back to the pipeline with the timeline reason "Flow agents run node by node on the standard pipeline").
- `GET /flows?q=&status=active|inactive&page=&pageSize=` → flow cards `{ id, name, description, status, active, publishedVersion, hasUnpublishedChanges, nodeCount, connectionCount, errorCount, warningCount, voiceAgent, updatedAt }`
- `POST /flows` `{ name, description?, templateId?, direction?, language?, timezone?, voiceAgentId? }` → draft flow (blank starter or one of `GET /flows/templates`)
- `POST /flows/:id/active` `{ active, notes? }` — **Active** = status `published` (publishes a new version when the flow was never published or has unpublished edits; `400` with `details: string[]` validation problems). **Inactive** = status `paused` (`409 flow_in_use` while an active campaign uses it). Paused agents take no inbound calls, `POST /calls` (`call_blocked`), campaign launches, widget sessions or OpenAI SIP calls.
- `GET /flows/:id/usage` → `{ campaigns (active), phoneNumbers, widgets }` · `DELETE /flows/:id` (archives; `409 flow_in_use` while a campaign or phone number uses it)
- `GET /flows/voice-agents` → prompt / incoming agents a flow can borrow its voice from
- `POST /flows/:id/audio` (multipart `file`; MP3/WAV verified by magic bytes; ≤ 5 MB) → `{ key, name, mimeType, sizeBytes, previewUrl }` · `GET /flows/:id/audio-url?key=` → short-lived signed URL
- `GET /flow-executions?agentId=&status=running|completed|transferred|failed|abandoned&channel=call|test|widget&from=&to=&page=&pageSize=` → tenant-wide execution log rows `{ id, agentId, flowName, status, channel, isTest, callId, agentVersion, lastNodeLabel, error, startedAt, endedAt, durationSec, stepCount }` (detail: `GET /flow-executions/:id`)

**Voice Agent (optional):** `config.voiceAgentId` on a flow agent references one of the tenant's own prompt / incoming agents. At runtime (calls, test calls, widget, test console, simulator) the flow uses that agent's `voice`, language, `autoLanguage`/`additionalLanguages`, `engine`/`realtime`, `ambience`, `knowledgeSourceIds` and `booking` rules (its published version when it has one). The flow graph, prompts and behaviour stay the flow's own. Saves drop references to other tenants' agents or flows; deleted (archived), cross-tenant or missing references fall back to the flow's own settings.

**Flow node types** (in addition to start, message, question, condition, ai, form, api_call — labelled "API request" —, tool, transfer, end; old `tool: book_appointment` / `tool: send_whatsapp` nodes keep working unchanged):
| Node | Data | Outputs | Behaviour |
|---|---|---|---|
| `appointment` | `text` (ask), `whenVariable?`, `durationMin?`, `title?` (variables allowed), `retries?` | `next` (Booked), `failed` (optional) | Uses the scheduling service: without a known time asks and offers the next free slots; a taken / out-of-hours time offers the nearest alternatives and waits for the choice ("the second one", "3 pm"). Sets `booking_status`, `appointment_time`, `appointment_options`. Unconnected `failed` → continues on `next` with `booking_status=failed` and a callback. Test console: availability is real, nothing is booked. |
| `webhook` | `url` (https), `headers[]` (secret values encrypted), `secret?` (signing, encrypted, returned masked), `wait?`, `timeoutMs?` | `next` (+ `error` when `wait`) | POSTs `{ event: "flow.webhook", version, sentAt, test, flow, node, executionId, callId, contact, variables }`. `VoxPilot-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`. SSRF-checked (no private/metadata hosts, no redirects). Fire-and-forget on live calls unless `wait`; the test console always waits. Sets `webhook_status`. Max 10 per conversation. |
| `delay` | `seconds` 1–60, `text?` (filler line) | `next` | Twilio `<Pause length>`, Plivo `<Wait length>` (placed before `<GetInput>`); test console shows "Waits Ns". |
| `play_audio` | `audioKey` (upload) or `audioUrl` (https), `audioName?`, `text?` | `next` | `<Play>` with a 15-minute signed URL (uploads) or the HTTPS URL (re-checked against private hosts); test console returns a playable signed URL. Keys outside the tenant's `flow-audio/` prefix are never played. |
| `send_email` | `to` (≤ 5 addresses / `{{variables}}`), `subject`, `body` | `next` | Via the workspace email service; variables are HTML-escaped, CR/LF stripped from subjects, invalid recipients skipped, max 5 emails per conversation. Test console only previews. Sets `email_status`. |
| `send_whatsapp` | `config.templateName?`, `config.templateVars?`, `config.body?` | `next` | Same contract as `tool: send_whatsapp` (Messaging `sendWhatsApp`); simulated in tests. |

`POST /agents/:id/test` (and flow turns) also return `cues: [{ kind: "say", text } | { kind: "pause", seconds } | { kind: "play", url, mimeType, label }]` in playback order.

### Calls API (scope `calls:write`)
`POST /calls` `{ agentId, phone | contactId, variables?, metadata? }` → places one outbound call through the same compliance gates (consent, DNC, calling hours, countries) and credit checks as campaigns; blocked calls return `422 call_blocked` with the reason · `POST /calls/:id/hangup` (idempotent) · `GET /calls?channel=phone,widget,sip&keyword=&engine=`

### Forms (`forms:read` for keys)
`GET|POST /forms` · `GET|PATCH|DELETE /forms/:id` · `POST /forms/:id/duplicate` · `GET /forms/:id/submissions` · `GET /forms/:id/submissions/export.csv` · `POST /forms/:id/submissions` · `GET|PATCH /form-submissions/:id`

### Website widget
Tenant: `GET|POST /widgets` · `GET|PATCH|DELETE /widgets/:id` · `POST /widgets/:id/regenerate-key` · `GET /widgets/:id/conversations`. Public (origin-allowlisted, session-token auth): `GET /widget.js` · `GET /widget/:publicKey/config` · `POST /widget/:publicKey/sessions` · `POST /widget/sessions/:id/turns` · `POST /widget/sessions/:id/end`

### WhatsApp (`messages:write` for keys)
`GET|PUT|DELETE /whatsapp/connection` · `POST /whatsapp/connection/test` · `GET|POST /whatsapp/templates` · `PATCH|DELETE /whatsapp/templates/:id` · `POST /whatsapp/templates/:id/submit` · `POST /whatsapp/templates/sync` · `GET|POST /messages` · `GET /whatsapp/conversations` · `GET /whatsapp/conversations/:contactId`

### Google Workspace
`GET|DELETE /integrations/google` · `POST /integrations/google/connect` · `POST /integrations/google/sandbox` · `PATCH /integrations/google/config` · `GET /integrations/google/calendars` · `GET /integrations/google/spreadsheets` · `GET /integrations/google/spreadsheets/:id/sheets` · `POST /integrations/google/sync` · `GET /integrations/google/logs` · `GET /oauth/google/callback` (public)

### SIP trunks, verification & reports
`GET|POST /sip-trunks` · `GET|PATCH|DELETE /sip-trunks/:id` · `POST /sip-trunks/:id/test` · `GET /phone-numbers/engines` · `GET|PUT /kyc` · `POST /kyc/documents` · `DELETE /kyc/documents/:id` · `POST /kyc/submit` · `POST /kyc/reopen` · `GET /reports/analytics.pdf` · `GET /reports/calls/:id.pdf` · `GET /reports/campaigns/:id.pdf` · `GET /analytics/keywords`

### Knowledge
`GET|POST /knowledge/sources` (multipart field `file`, or JSON `{type:'url', url, authorized:true}` / `{type:'text', name, content}` / `{type:'website', startUrl, authorized:true, useSitemap?, includeSubdomains?, includePatterns?, excludePatterns?, maxPages? (default 50, max 500 or the platform/plan cap), maxDepth? (default 3), refreshIntervalHours? (0, 24, 168 or 720)}`) · `GET|DELETE /knowledge/sources/:id` · `POST /knowledge/sources/:id/reindex` (website sources re-crawl; unchanged pages keep their embeddings) · `GET /knowledge/sources/:id/pages?status=indexed|unchanged|skipped|failed|removed` (per-page crawl status plus `counts`) · `PATCH /knowledge/sources/:id/crawl-settings` · `POST /knowledge/search`. Website crawling is same-host only (optionally subdomains), always honours robots.txt, and every fetch, including each redirect hop, passes the SSRF guard.

### Contacts & suppression
`GET|POST /contacts` (filters `q, tag, stage, consent, temperature, archived, sort`) · `GET /contacts/tags` · `GET|PATCH /contacts/:id` · `POST /contacts/bulk` · `POST /contacts/imports` (`dryRun` for preview) · `GET /contacts/imports` · `GET /contacts/imports/:importId` · `GET /contacts/export/csv` · `GET|POST /suppression` · `DELETE /suppression/:id` · `POST /contacts/batch` (upsert of up to 1,000 rows, scope `contacts:write`) · `POST /contacts/import-jobs` · `GET /contacts/import-jobs[/:id]` (async CSV/JSON import of up to 50,000 rows; see *Developer API: bulk contact import*)

### Campaigns
`GET|POST /campaigns` · `GET|PATCH|DELETE /campaigns/:id` · `GET|POST /campaigns/:id/contacts` · `POST /campaigns/:id/validate` · `POST /campaigns/:id/start` · `POST /campaigns/:id/pause` · `POST /campaigns/:id/resume` · `POST /campaigns/:id/cancel` · `POST /campaigns/:id/duplicate` · `GET /campaigns/:id/live` · `GET /campaigns/:id/analytics`

### Calls
`GET /calls` (filters `status, disposition, campaignId, agentId, contactId, direction, sentiment, temperature, from, to, hasRecording, hasTranscript, q`) · `GET /calls/active` · `GET /calls/export/csv` · `GET /calls/:id` · `GET /calls/:id/transcript` · `POST /calls/:id/recording-access` (5-minute signed URL) · `POST /calls/:id/legal-hold` · `GET /files/:token` (signed file access)

### CRM & analytics
`GET /leads/pipeline` · `POST /leads/:id/stage` · `GET|POST /appointments` · `GET /appointments/availability` · `GET|PATCH /appointments/:id` · `GET|POST /tasks` · `PATCH /tasks/:id` · `GET /analytics/overview?days=30` · `GET /analytics/export`

#### Appointments & scheduling
- `POST /appointments` and `PATCH /appointments/:id` (new `startsAt` / `durationMin`, or `status: "scheduled"` on a cancelled one) **enforce availability**: overlaps with non-cancelled appointments (capacity 1, or the agent's rules when `agentId` is given / the appointment belongs to an agent) and Google Calendar busy times. A taken slot returns **409** `{error:{code:"conflict", message, details:{reason, alternatives:[{startsAt,label}]}}}` with `reason` one of `taken | google_busy | outside_hours | too_soon | too_far | past`. Pass `"force": true` (requires `leads.manage`) to book anyway; the history entry is marked `forced`.
- `PATCH /appointments/:id` with `status: "cancelled"` accepts `cancelReason`. Appointments carry an audit trail: `agentId, bookedBy, rescheduledFrom, rescheduleCount, cancelledAt, cancelReason, cancelledBy, history[]` (`{at, type: booked|rescheduled|cancelled|updated|restored, by, from, to, reason, callId, forced}`).
- `GET /appointments/availability?agentId=&from=&days=7&limit=20&durationMin=` → `{timezone, durationMin, slots:[{startsAt,label}]}`.
- Agent booking rules live in `agent.config.booking`: `durationMin, bufferMin, slotStepMin, timezone ("" = agent), hours[7] ({enabled,start,end}, index 0 = Sunday), minNoticeMin, maxDaysAhead, capacity, scope (tenant|agent), checkGoogleCalendar, allowReschedule, allowCancel, title`.
- Agent scheduling tools (enabled by the `book_appointment` tool; pipeline JSON actions, realtime functions and flow tool nodes): `check_availability`, `book_appointment`, `find_appointments`, `reschedule_appointment`, `cancel_appointment`. Agents only ever see the caller's own appointments (matched by the call's contact / phone). `POST /agents/:id/test` returns a `scheduling` object (dry run: availability is real, nothing is written).

### Numbers & integrations
`GET|POST /phone-numbers` · `GET /phone-numbers/available` · `PATCH|DELETE /phone-numbers/:id` · `GET /integrations` · `GET|POST /webhook-endpoints` · `PATCH|DELETE /webhook-endpoints/:id` · `POST /webhook-endpoints/:id/rotate-secret` · `POST /webhook-endpoints/:id/test` · `GET /webhook-deliveries` · `POST /webhook-deliveries/:deliveryId/replay` · `GET|POST /api-keys` · `POST /api-keys/:keyId/rotate` · `DELETE /api-keys/:keyId` · `GET|POST /workflows` · `PATCH|DELETE /workflows/:id` · `GET /workflows/:id/runs` · `POST /workflows/:id/test`

### Billing
`GET /billing/summary` · `GET /billing/ledger` · `GET /billing/plans` · `POST /billing/checkout` · `POST /billing/credits/purchase` · `GET /billing/invoices` · `GET /billing/payments/:paymentId` · `POST /billing/subscription/cancel` · `POST /billing/sandbox/:paymentId/complete`

### Public & health
`GET /public/config` · `GET /public/plans` · `POST /public/contact` · `GET /openapi.json` · `GET /health/live` · `GET /health/ready` (outside `/api/v1`)

### Provider webhooks (signature-verified)
`POST /webhooks/twilio/voice|gather|status|recording` · `POST /webhooks/plivo/status` · `POST /webhooks/payments/:provider` (`stripe`, `razorpay`, `paypal`, `sandbox`)

### Super Admin (platform role required)
`/admin/overview` · `/admin/tenants[/:tenantId[/credits]]` · `/admin/users[/:userId]` · `/admin/plans` · `/admin/credit-packages` · `/admin/providers[/:id/health]` · `/admin/key-pool` · `/admin/phone-numbers[/:id/assign]` · `/admin/calls` · `/admin/queue[/:id/retry]` · `/admin/queue/retry-failed` · `/admin/webhook-deliveries` · `/admin/usage` · `/admin/announcements` · `/admin/audit-logs` · `/admin/settings[/:key]` · `/admin/support-sessions` · `/admin/email-outbox` · `GET /admin/storage` (active storage driver, workspace buckets, recordings by location) · `POST /admin/storage/test` · `POST /admin/storage/migrate`

### Workspace storage (dashboard sessions, permission `tenant.manage`)
`GET|PUT|DELETE /tenants/current/storage` (bring your own S3-compatible bucket: `{enabled, provider: s3|r2|b2|minio|spaces|other, endpoint, region, bucket, prefix, forcePathStyle, accessKeyId, secretAccessKey}`; keys are encrypted at rest and never returned; enabling runs a put/get/delete probe first) · `POST /tenants/current/storage/test` · `POST /tenants/current/storage/migrate` (moves this workspace's local files into its bucket)

## Examples

```bash
# List hot leads
curl -H "Authorization: Bearer vp_live_xxx" "https://app.example.com/api/v1/contacts?temperature=hot&pageSize=50"

# Create a contact with recorded consent
curl -X POST https://app.example.com/api/v1/contacts \
  -H "Authorization: Bearer vp_live_xxx" -H "Content-Type: application/json" \
  -d '{"firstName":"Jordan","phone":"+1 415 555 0123","consentStatus":"granted","consentSource":"Web form","tags":["webinar"]}'

# Add contacts to a campaign, validate and launch
curl -X POST .../api/v1/campaigns/$ID/contacts -d '{"contactIds":["..."]}' -H ...
curl -X POST .../api/v1/campaigns/$ID/validate -H ...
curl -X POST .../api/v1/campaigns/$ID/start -H ...

# Completed calls since yesterday
curl -H "Authorization: Bearer vp_live_xxx" "https://app.example.com/api/v1/calls?status=completed&from=2026-11-23T00:00:00Z"
```

## Developer API: agent export / import

`GET /agents/:id/export` (scope `agents:read`) returns a stable, versioned document (`format: "voxpilot.agent"`, `version: 2`): the agent fields plus its full config (prompt, flow, voice, behaviour, realtime and incoming settings). Workspace ids are stripped; linked knowledge sources, forms (agent-level, flow nodes, incoming routes) and the SIP trunk are listed **by name** under `references`. Secret API-call header values are never exported.

`POST /agents/import` (scope `agents:write`) accepts v1 and v2 documents. Options go in the query string or as top-level body fields:

| Option | Meaning |
|---|---|
| `mode=create` (default) | Create a new draft agent (plan limits and moderation apply). |
| `mode=update&targetAgentId=…` | Overwrite the draft of an existing agent in this workspace (publish separately). Its telephony route, ElevenLabs agent id and stored secret header values are kept when the document leaves them blank. |
| `dryRun=true` | Validate only: returns `valid`, `problems`, field-level `changes` and how references resolve. Nothing is written. |

References are re-linked by case-insensitive name; anything missing is reported in `references.unresolved` (the import still succeeds). Send `Idempotency-Key` to make retries safe: the same key and body replay the first response (`Idempotent-Replayed: true`); the same key with a different body returns `422 idempotency_key_reused`. Keys are kept for 24 hours per workspace.

```bash
# Export (agents:read)
curl -H "Authorization: Bearer vp_live_xxx" https://app.example.com/api/v1/agents/$AGENT_ID/export > agent.json

# Preview what an update would change (agents:write)
curl -X POST "https://app.example.com/api/v1/agents/import?mode=update&targetAgentId=$TARGET&dryRun=true" \
  -H "Authorization: Bearer vp_live_xxx" -H "Content-Type: application/json" --data @agent.json

# Import as a new agent, safely retryable
curl -X POST https://app.example.com/api/v1/agents/import \
  -H "Authorization: Bearer vp_live_xxx" -H "Content-Type: application/json" \
  -H "Idempotency-Key: import-2026-11-25-001" --data @agent.json
```

## Developer API: bulk contact import

**Batch upsert**: `POST /contacts/batch` (scope `contacts:write`) takes up to 1,000 rows and counts as **one** request against the key's rate limit.

```bash
curl -X POST https://app.example.com/api/v1/contacts/batch \
  -H "Authorization: Bearer vp_live_xxx" -H "Content-Type: application/json" -H "Idempotency-Key: sync-0001" \
  -d '{
    "matchBy": ["externalId", "phone", "email"],
    "onExisting": "update",
    "defaultCountry": "US",
    "tags": ["crm-sync"],
    "contacts": [
      {"externalId": "crm-42", "firstName": "Jordan", "phone": "(415) 555-0123", "email": "jordan@example.com",
       "consentStatus": "granted", "consentSource": "Web form", "customFields": {"plan": "pro"}},
      {"phone": "+14155550124", "doNotCall": true}
    ]
  }'
```

Response: `{ dryRun, totals: {received, created, updated, unchanged, skipped, failed, suppressed, doNotCallAdded}, results: [{ index, status: created|updated|unchanged|skipped|error, id, matchedBy, phone, suppressed, errors: [{field, code, message}] }] }`.

- Each row is validated on its own, so one bad row never fails the batch (error codes `invalid`, `invalid_phone`, `required`, `duplicate_in_batch`, `conflict`, `plan_limit`).
- Phones are normalized to E.164 (row `country`, then `defaultCountry`, then the workspace country), the same as `POST /contacts`.
- Numbers on the do-not-call list are kept but flagged `suppressed` and are never dialled. `doNotCall: true` adds the number to the list, revokes consent and skips pending campaign attempts.
- Consent changes stamp `consentAt`. New contacts count against the plan's contact limit; updates do not.
- `dryRun: true` returns the same results without writing.

**Async import job**: for larger files (up to 50,000 rows, JSON or CSV).

```bash
# CSV headers such as phone, first_name, last_name, email, company, external_id, tags, consent, do_not_call are auto-detected
jq -n --rawfile csv contacts.csv '{format:"csv", fileName:"contacts.csv", csv:$csv, tags:["import"]}' > job.json
curl -X POST https://app.example.com/api/v1/contacts/import-jobs \
  -H "Authorization: Bearer vp_live_xxx" -H "Content-Type: application/json" --data @job.json
# -> 202 {"id":"…","status":"queued","totalRows":12000,"statusUrl":"/api/v1/contacts/import-jobs/…"}

curl -H "Authorization: Bearer vp_live_xxx" https://app.example.com/api/v1/contacts/import-jobs/$JOB_ID
# -> {"status":"processing","processedRows":5000,"progressPercent":41,"totals":{...},"errors":[{"row":17,"reason":"phone: Phone number is not valid for its country"}]}
```

Use `mapping` (for example `{"phone":"Mobile","custom:plan":"Plan"}`) for unusual CSV headers, or `format: "json"` with a `contacts` array of the same row objects as the batch endpoint. Jobs are processed in chunks of 500 and resume where they left off after a restart.
