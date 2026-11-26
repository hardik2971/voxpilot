# VoxPilot --- Development-Ready Product & Technical Specification

**Document type:** Product Requirements + Software Architecture +
Implementation Blueprint\
**Version:** 1.0\
**Status:** Ready for engineering estimation and phased implementation\
**Product:** Multi-tenant AI Voice Calling & Automation SaaS

------------------------------------------------------------------------

## 1. Product Overview

Build a multi-tenant SaaS platform that allows businesses and agencies
to create AI voice agents, manage inbound and outbound calls, run
campaigns, maintain knowledge bases, review transcripts and recordings,
automate workflows, and measure outcomes.

The platform combines: - **Telephony providers:** Twilio initially;
Plivo as an optional second adapter. - **Voice / conversational AI:**
ElevenLabs and OpenAI integrations behind provider adapters. -
**Application backend:** Node.js + Express + TypeScript. - **Frontend:**
React + Vite + TypeScript + Tailwind CSS. - **Database:** PostgreSQL
with Drizzle ORM. - **Background processing:** Redis + BullMQ
(recommended; required for reliable queues and retries). -
**Deployment:** Ubuntu, Nginx, PM2 or container orchestration, SSL/TLS.

This document defines the expected behavior and implementation
boundaries. Provider-specific features and pricing must be confirmed
against the provider accounts and current API documentation before
production release.

## 2. Product Goals

1.  Let a tenant configure an AI agent without writing code.
2.  Support compliant inbound and outbound voice workflows.
3.  Run one-off and bulk campaigns with scheduling, concurrency limits,
    retries, and live status.
4.  Give users searchable call history with transcripts, summaries,
    recordings, and outcomes.
5.  Let agents answer from tenant-managed knowledge sources.
6.  Provide usage metering, credit balances, subscriptions, and billing
    history.
7.  Give the platform operator global control over tenants, plans,
    provider credentials, phone numbers, and operational health.
8.  Provide APIs and signed webhooks for CRM and external system
    integration.

### 2.1 Non-goals for the first release

-   Building a replacement for Twilio or ElevenLabs.
-   Guaranteeing that an AI agent will always understand every caller.
-   Supporting every country, carrier, language, or payment method on
    day one.
-   Providing legal advice or automatically determining whether a
    campaign is lawful.
-   Training foundation models from customer call data.

## 3. User Roles & Access Control

Use tenant-scoped RBAC. Every business-owned record must be scoped to a
`tenant_id`.

  -----------------------------------------------------------------------
  Role                    Scope                   Main permissions
  ----------------------- ----------------------- -----------------------
  Platform Super Admin    Entire platform         Manage tenants, plans,
                                                  providers, global
                                                  settings, phone
                                                  inventory, platform
                                                  analytics

  Platform Support        Limited platform scope  View permitted
                                                  diagnostics and assist
                                                  tenants; sensitive data
                                                  access must be audited

  Tenant Owner            One tenant              Full tenant settings,
                                                  billing, users, agents,
                                                  campaigns, integrations

  Tenant Admin            One tenant              Manage users, agents,
                                                  contacts, campaigns,
                                                  knowledge bases

  Campaign Manager        One tenant              Manage contacts,
                                                  campaigns, schedules,
                                                  reports

  Agent Builder           One tenant              Create/edit agents,
                                                  prompts, voices,
                                                  knowledge bases

  Analyst                 One tenant              Read dashboards, calls,
                                                  transcripts, reports

  Billing Manager         One tenant              View plans, usage,
                                                  invoices, payment
                                                  status

  Read-only User          One tenant              Read explicitly
                                                  permitted records
  -----------------------------------------------------------------------

**Authorization requirements** - Deny access by default. - Enforce
permissions in backend middleware and service methods, not only in the
UI. - Never trust a client-supplied `tenant_id`; derive tenant context
from the authenticated session/token. - Audit privileged actions and
access to sensitive call content. - Support account suspension and user
deactivation without deleting historical billing or audit records.

## 4. Core Modules

### 4.1 Authentication & Tenant Management

-   Email/password registration and login.
-   Email verification and password reset.
-   Optional OAuth / SSO in a later phase.
-   Tenant creation, profile, timezone, locale, and default country.
-   Invite users by email; accept/revoke invitations.
-   Session management, refresh-token rotation, logout from all devices.
-   MFA support recommended before enterprise launch.
-   Tenant status: `trial`, `active`, `past_due`, `suspended`, `closed`.

### 4.2 Super Admin Panel

-   Platform overview: tenants, active subscriptions, calls, minutes,
    revenue, failures.
-   Tenant search, detail, status, plan assignment, usage view.
-   Plan and credit package management.
-   Provider configuration and credential health.
-   Phone number inventory and assignment.
-   Provider key pools with status, limits, and usage visibility.
-   Global queue monitoring and failed-job inspection.
-   System settings, maintenance mode, feature flags.
-   Broadcast announcements.
-   Audit log and security events.
-   Support access must be time-bound, reason-coded, and logged.

### 4.3 User Dashboard

-   Usage overview: calls, connected calls, minutes, credits, success
    rate.
-   Recent campaigns and recent calls.
-   Agent status and provider health indicators.
-   Usage trend charts with date filters.
-   Clear warnings for low credits, failed provider configuration, and
    compliance setup gaps.

### 4.4 AI Agent Builder

Each agent should include: - Name, description, language, timezone, and
status. - System prompt and agent objective. - Greeting and closing
messages. - Voice provider, voice ID, model, speaking style, and
supported tuning settings. - Conversation behavior: interruption
handling, silence timeout, maximum call duration, fallback response. -
Call direction: inbound, outbound, or both. - Allowed tools/actions,
such as appointment lookup, CRM lookup, or webhook action. - Knowledge
base attachments. - Version history and draft/published states. - Test
console for text simulation and, where provider-supported, test calls.

**Prompt safety** - Treat uploaded documents, web pages, and caller
speech as untrusted input. - Do not allow knowledge-base content to
override platform safety rules or tenant permissions. - Do not expose
system prompts, API keys, internal tool instructions, or other tenants'
data. - Add configurable refusal and human-escalation behavior.

### 4.5 Voice Library

-   Fetch available voices from configured providers.
-   Store provider voice IDs and non-sensitive metadata.
-   Preview voice only where provider terms and API support allow.
-   Filter by language, accent, gender presentation, and style where
    metadata exists.
-   Do not hardcode voice catalog values; provider catalogs change.
-   Validate that the selected voice supports the chosen model and
    language.

### 4.6 Contacts

-   Create, edit, archive, and search contacts.
-   Fields: name, phone, email, company, tags, timezone, custom fields.
-   Normalize phone numbers to E.164.
-   Store consent status, consent source, timestamp, purpose, and
    evidence reference.
-   Store do-not-call status and suppression reason.
-   CSV import with column mapping, preview, validation, duplicate
    handling, and import report.
-   CSV export subject to role permissions and audit logging.
-   Deduplication rules configurable by tenant; default key is
    normalized phone number.

**Import validation** - Reject malformed phone numbers. - Flag
missing/unknown consent rather than silently assuming consent. - Prevent
suppressed contacts from being added to outbound campaign queues. -
Escape spreadsheet formula characters on exports.

### 4.7 Campaign Management & Bulk Calling

Campaign fields: - Name, description, agent, caller ID / assigned
number, timezone. - Campaign type: outbound, inbound routing, or
scheduled callback. - Contact list / segment. - Start and end window,
allowed weekdays, local calling hours. - Maximum concurrent calls. -
Retry policy and retryable outcomes. - Maximum attempts per contact. -
Per-call time limit. - Campaign status: `draft`, `scheduled`, `queued`,
`running`, `paused`, `completed`, `cancelled`, `failed`.

Campaign workflow: 1. Create campaign and select an approved agent. 2.
Select/import contacts. 3. Validate consent, suppression, phone format,
and country rules. 4. Preview estimated eligible contacts and expected
credit usage. 5. Schedule or launch. 6. Enqueue calls subject to tenant
and provider concurrency limits. 7. Update call state from provider
webhooks and application events. 8. Retry only eligible failures
according to policy. 9. Complete campaign and generate analytics.

**Queue rules** - Use Redis + BullMQ or an equivalent durable queue. -
Enforce global, provider, tenant, campaign, and phone-number concurrency
limits. - Apply rate limits and exponential backoff for transient
errors. - Use idempotency keys to prevent duplicate calls. - Pause
queues when tenant credits are insufficient or provider credentials are
unhealthy. - A manual pause/cancel must stop new calls; in-progress call
behavior must be explicitly defined. - Keep an immutable campaign event
history.

### 4.8 Inbound Calling

-   Map purchased/assigned phone numbers to an inbound agent or routing
    workflow.
-   Validate provider webhook signatures.
-   Support business-hours routing, fallback messages, voicemail or
    human handoff where configured.
-   Log inbound call events and outcomes.
-   Handle provider retries and duplicate webhook delivery idempotently.

### 4.9 Knowledge Base (RAG)

Supported sources: - PDF, DOCX, TXT, Markdown. - Website URLs. -
Manually entered text articles.

Pipeline: 1. Validate file type, size, and content. 2. Store original
file in private object storage. 3. Extract text in an isolated
processing worker. 4. Normalize and chunk content. 5. Generate
embeddings using the configured embedding provider. 6. Store chunks and
vector data in PostgreSQL with pgvector (recommended). 7. Retrieve
relevant chunks at call time with tenant filters. 8. Include source
references in internal logs for answer traceability.

Requirements: - Every source, chunk, and embedding must be
tenant-scoped. - Support re-indexing and deletion. - Record source
status: `pending`, `processing`, `ready`, `failed`. - Defend against
prompt injection in retrieved documents. - Apply document size, URL
fetch, timeout, and SSRF protections. - Never fetch localhost, private
network, link-local, or cloud metadata addresses. - Do not crawl a URL
unless the tenant is authorized to use it.

### 4.10 Call History, Recordings & Transcripts

Call record should include: - Tenant, campaign, agent, contact,
direction, provider call ID. - From/to numbers in access-controlled
fields. - Start/end timestamps, duration, billable duration. - Status,
disposition, failure code, and provider error details. - Recording
metadata and secure storage location. - Transcript, summary, extracted
keywords, sentiment, qualification result. - Cost and credit ledger
references.

Features: - Search/filter by date, campaign, agent, contact, status,
outcome, and tags. - Audio player with authenticated short-lived access
URLs. - Transcript with timestamps and speaker labels when available. -
AI-generated summary and configurable extraction fields. - CSV/PDF
export with role checks and audit trail. - Retention and deletion policy
controls.

**Recording and transcription safeguards** - Recording must be
configurable by country, campaign, and call type. - Play a disclosure
and obtain consent where required. - If recording is disabled or consent
is not obtained, do not store audio. - Secure recordings at rest and in
transit. - Do not expose public object-storage URLs. - Define retention,
deletion, legal hold, and access logging. - Clearly distinguish provider
transcription from AI-generated summaries.

### 4.11 Analytics

Dashboard metrics: - Total calls, attempted, connected, completed,
failed. - Connection rate and completion rate. - Total and average
duration. - Campaign performance. - Retry and failure breakdown. - Lead
classification: hot/warm/cold, based on tenant-configured criteria. -
Sentiment: positive/neutral/negative, with confidence and source. -
Credits consumed and estimated provider cost. - Trends by day/week/month
and timezone.

Metric definitions must be documented and consistent. For example,
connection rate should define its denominator and treatment of
busy/no-answer outcomes.

### 4.12 Workflow Automation

-   Trigger events: call started, call completed, call failed, lead
    qualified, appointment outcome, contact updated.
-   Actions: send webhook, update supported CRM endpoint, create
    callback task.
-   Conditional branches based on structured call results.
-   Retry and dead-letter handling.
-   Workflow versioning and execution logs.
-   Prevent infinite loops and duplicate side effects.

### 4.13 Webhooks & Public API

-   Tenant-scoped API keys with scopes, expiry, rotation, and last-used
    metadata.
-   Signed outbound webhooks using HMAC SHA-256.
-   Include event ID, timestamp, event type, tenant reference, and
    payload version.
-   Retry failed delivery with exponential backoff.
-   Provide delivery history and manual replay with idempotency.
-   Validate inbound webhook signatures where supported.
-   Version public APIs under `/api/v1`.
-   Publish OpenAPI documentation.

Initial event names: - `campaign.created` - `campaign.started` -
`campaign.paused` - `campaign.completed` - `call.initiated` -
`call.ringing` - `call.answered` - `call.completed` - `call.failed` -
`lead.qualified` - `knowledge_source.ready` -
`usage.threshold_reached` - `subscription.updated`

### 4.14 Billing, Plans & Credits

Payment providers: - Stripe - PayPal - Razorpay - Paystack - Mercado
Pago

Implement payment providers through adapters. Enable only providers
configured for the tenant's supported country/currency.

Billing features: - Free and paid plans. - Monthly/annual subscriptions
where supported. - One-time credit packages. - Bonus credits with expiry
and eligibility rules. - Invoice and payment history. - Subscription
upgrade/downgrade/cancel. - Webhook-driven payment status updates. - Tax
and currency configuration. - Refund and chargeback status tracking.

**Credit ledger** - Use an append-only ledger; do not directly overwrite
a balance. - Ledger entries: grant, purchase, reserve, consume, release,
refund, expire, adjustment. - Reserve estimated credits before call
initiation. - Settle actual usage after provider usage data is
available. - Release unused reservations after failed or cancelled
calls. - Use database transactions and idempotency keys. - Block new
chargeable calls when available credits are insufficient, unless an
explicitly configured overage policy applies.

**Important:** Application credits are not the same as provider charges.
Show platform usage charges separately from Twilio/Plivo and
ElevenLabs/OpenAI costs where relevant.

### 4.15 Phone Number Management

-   Search and purchase numbers through supported provider APIs.
-   Store provider, number, country, capabilities, status, monthly
    rental cost, and tenant assignment.
-   Assign number to inbound agent or outbound caller ID.
-   Support release and reassignment with audit records.
-   Check country-specific regulatory requirements and provider
    availability.
-   Do not assume a number can be used for every call direction or
    destination.

## 5. External Service Integrations

Use provider interfaces so the platform can change vendors without
rewriting campaign logic.

### 5.1 Twilio

Responsibilities: - Outbound and inbound telephony. - Number
search/purchase/release. - Call status callbacks. - Recording callbacks
and recording retrieval where enabled. - Provider usage and error
metadata.

Implementation: - Store Account SID and Auth Token in a secrets manager
or encrypted credential store. - Validate `X-Twilio-Signature` for every
webhook. - Handle callback retries and duplicate delivery. - Separate
test and production credentials. - Configure allowed destination
countries and spend limits. - Do not expose provider credentials to the
browser.

### 5.2 Plivo (Optional Telephony Adapter)

-   Implement the same internal telephony interface as Twilio.
-   Validate provider-specific webhook signatures.
-   Support only features verified for the configured Plivo account.
-   Make provider selection configurable per tenant/campaign where
    operationally safe.

### 5.3 ElevenLabs

Responsibilities: - Voice catalog and voice metadata. - Text-to-speech
or conversational voice features supported by the selected
product/API. - Voice settings and streaming where available. - Provider
usage tracking.

Implementation: - Keep API keys server-side. - Support multiple keys
only where the account terms permit it. - Add per-key health, usage,
rate-limit, and rotation management. - Do not assume all ElevenLabs
products expose the same real-time conversational interface. - Implement
a provider adapter and verify exact API capabilities before choosing the
call audio architecture.

### 5.4 OpenAI

Potential responsibilities: - LLM response generation. - Embeddings for
RAG. - Structured extraction and call summaries. - Voice/audio
capabilities only if selected and supported by the chosen API.

Implementation: - Use server-side API keys and project-level limits. -
Track model, token/audio usage, latency, and errors. - Use structured
output schemas for lead qualification and extraction. - Apply timeouts,
retries, and fallback behavior. - Keep prompts and model selection
configurable by platform administrators.

### 5.5 Payment Providers

-   Use provider-specific checkout and webhook adapters.
-   Verify webhook signatures.
-   Never trust browser redirect success as proof of payment.
-   Reconcile payment events and subscription state.
-   Use idempotency keys for payment creation and credit grants.
-   Keep payment card data out of the application database; use
    hosted/tokenized provider flows.

## 6. Recommended System Architecture

``` text
React + Vite Web App
        |
        v
Nginx / TLS
        |
        v
Node.js + Express API (TypeScript)
        |
        +-------------------- PostgreSQL + Drizzle ORM
        |                       + pgvector
        |
        +-------------------- Redis + BullMQ
        |
        +-------------------- Private Object Storage
        |
        +-------------------- Provider Adapters
                                  |
                 +----------------+----------------+
                 |                |                |
               Twilio          ElevenLabs        OpenAI
                 |
              Plivo (optional)

Workers:
- Campaign scheduler
- Outbound call dispatcher
- Provider webhook processor
- Knowledge ingestion / embedding
- Recording and transcript processor
- Analytics aggregation
- Webhook delivery
- Billing reconciliation
```

### 6.1 Architectural principles

-   Modular monolith first; split services only when scale or team
    ownership justifies it.
-   API and workers are separate deployable processes from the same
    codebase.
-   Provider adapters isolate external APIs.
-   All asynchronous work is durable and observable.
-   Use transactional outbox patterns for events that must not be lost.
-   Use UTC for storage and tenant timezone for display/scheduling.
-   Use idempotency on every externally retried operation.

## 7. Suggested Repository Structure

``` text
VoxPilot/
├── apps/
│   ├── web/                     # React + Vite user and admin UI
│   ├── api/                     # Express API
│   └── worker/                  # BullMQ workers and schedulers
├── packages/
│   ├── db/                      # Drizzle schema, migrations, queries
│   ├── shared/                  # Shared types, schemas, constants
│   ├── providers/
│   │   ├── telephony/           # Twilio, Plivo adapters
│   │   ├── voice/               # ElevenLabs adapter
│   │   ├── llm/                 # OpenAI adapter
│   │   └── payments/             # Payment adapters
│   ├── auth/                    # Auth and RBAC helpers
│   ├── billing/                 # Credit ledger and subscriptions
│   └── observability/           # Logging, metrics, tracing
├── infrastructure/
│   ├── nginx/
│   ├── docker/
│   └── deployment/
├── docs/
│   ├── API.md
│   ├── WEBHOOKS.md
│   ├── SECURITY.md
│   └── RUNBOOK.md
├── .env.example
├── package.json
└── README.md
```

A monorepo is recommended for shared types and provider interfaces. A
single repository with separate frontend/backend folders is also
acceptable if the team prefers it.

## 8. Database Design

Use UUID primary keys, `created_at`, `updated_at`, and tenant scoping
where applicable. Add indexes for common filters and foreign keys. Use
soft deletion only where retention or audit requirements allow it.

### 8.1 Core tables

  -------------------------------------------------------------------------
  Table                     Purpose                 Important fields
  ------------------------- ----------------------- -----------------------
  `users`                   User accounts           email, password_hash,
                                                    status,
                                                    email_verified_at

  `tenants`                 Customer workspaces     name, slug, timezone,
                                                    country, status

  `tenant_members`          User membership         tenant_id, user_id,
                                                    role, status

  `invitations`             Pending invites         tenant_id, email, role,
                                                    token_hash, expires_at

  `sessions`                Session records         user_id, token_hash,
                                                    expires_at

  `plans`                   Subscription plans      name, price, currency,
                                                    limits, features

  `subscriptions`           Tenant subscription     tenant_id, plan_id,
                                                    provider, provider_ref,
                                                    status

  `credit_accounts`         Cached available        tenant_id,
                            balance                 available_balance

  `credit_ledger`           Immutable credit        tenant_id, type,
                            movements               amount, reference,
                                                    idempotency_key

  `provider_accounts`       Provider configuration  tenant_id nullable,
                                                    provider,
                                                    encrypted_secret_ref,
                                                    status

  `provider_usage`          Provider usage/cost     tenant_id, provider,
                                                    usage_type, quantity,
                                                    cost

  `phone_numbers`           Phone inventory         provider, number_e164,
                                                    country, capabilities,
                                                    tenant_id

  `agents`                  AI agent definitions    tenant_id, name,
                                                    prompt, language,
                                                    status

  `agent_versions`          Published versions      agent_id, version,
                                                    config_json,
                                                    published_at

  `contacts`                Contact records         tenant_id, phone_e164,
                                                    consent_status,
                                                    timezone

  `contact_custom_fields`   Flexible contact fields contact_id, field_key,
                                                    value

  `suppression_entries`     Do-not-call records     tenant_id, phone_e164,
                                                    reason, source

  `campaigns`               Campaign configuration  tenant_id, agent_id,
                                                    status, schedule_json

  `campaign_contacts`       Campaign recipients     campaign_id,
                                                    contact_id, status,
                                                    attempts

  `calls`                   Call lifecycle          tenant_id,
                                                    provider_call_id,
                                                    status, started_at,
                                                    ended_at

  `call_events`             Immutable call events   call_id, event_type,
                                                    payload_json,
                                                    occurred_at

  `recordings`              Recording metadata      call_id, storage_key,
                                                    duration,
                                                    retention_until

  `transcripts`             Transcript              call_id,
                            text/segments           transcript_json,
                                                    language

  `call_insights`           AI analysis             call_id, summary,
                                                    sentiment,
                                                    qualification

  `knowledge_sources`       Uploaded/URL/text       tenant_id, type,
                            sources                 status, source_ref

  `knowledge_chunks`        RAG chunks              source_id, content,
                                                    embedding,
                                                    metadata_json

  `workflows`               Workflow definitions    tenant_id, name,
                                                    version,
                                                    definition_json

  `workflow_runs`           Workflow executions     workflow_id, status,
                                                    input_json, output_json

  `webhook_endpoints`       Tenant destinations     tenant_id, url,
                                                    secret_ref,
                                                    enabled_events

  `webhook_deliveries`      Delivery attempts       endpoint_id, event_id,
                                                    status, attempt_count

  `api_keys`                Public API credentials  tenant_id, key_hash,
                                                    scopes, expires_at

  `audit_logs`              Security and admin      actor_id, tenant_id,
                            actions                 action, target,
                                                    metadata

  `announcements`           Platform messages       title, body, audience,
                                                    starts_at, ends_at
  -------------------------------------------------------------------------

### 8.2 Database constraints and indexes

-   Unique: normalized user email (case-insensitive), tenant slug,
    tenant membership, provider call ID per provider, idempotency key
    within its scope.
-   Index: `(tenant_id, created_at)`, `(tenant_id, status)`,
    `(campaign_id, status)`, normalized phone number, provider call ID.
-   Use foreign keys and appropriate `ON DELETE` behavior.
-   Use row-level security as an additional defense where operationally
    practical; do not treat it as a replacement for application
    authorization.
-   Store money as integer minor units plus ISO currency code, never
    floating-point.
-   Store credit quantities as integer smallest units or fixed-precision
    numeric with a documented conversion.

## 9. API Design

Base path: `/api/v1`

### 9.1 Authentication

-   `POST /auth/register`
-   `POST /auth/login`
-   `POST /auth/refresh`
-   `POST /auth/logout`
-   `POST /auth/forgot-password`
-   `POST /auth/reset-password`
-   `POST /auth/verify-email`

### 9.2 Tenants & Users

-   `GET /tenants/current`
-   `PATCH /tenants/current`
-   `GET /tenants/current/members`
-   `POST /tenants/current/invitations`
-   `PATCH /tenants/current/members/:memberId`
-   `DELETE /tenants/current/members/:memberId`

### 9.3 Agents & Voices

-   `GET /agents`
-   `POST /agents`
-   `GET /agents/:agentId`
-   `PATCH /agents/:agentId`
-   `POST /agents/:agentId/publish`
-   `GET /agents/:agentId/versions`
-   `GET /providers/voices`
-   `POST /agents/:agentId/test`

### 9.4 Contacts & Campaigns

-   `GET /contacts`
-   `POST /contacts`
-   `PATCH /contacts/:contactId`
-   `POST /contacts/imports`
-   `GET /contacts/imports/:importId`
-   `POST /campaigns`
-   `GET /campaigns`
-   `GET /campaigns/:campaignId`
-   `PATCH /campaigns/:campaignId`
-   `POST /campaigns/:campaignId/validate`
-   `POST /campaigns/:campaignId/start`
-   `POST /campaigns/:campaignId/pause`
-   `POST /campaigns/:campaignId/resume`
-   `POST /campaigns/:campaignId/cancel`

### 9.5 Calls & Analytics

-   `GET /calls`
-   `GET /calls/:callId`
-   `GET /calls/:callId/transcript`
-   `POST /calls/:callId/recording-access`
-   `GET /campaigns/:campaignId/analytics`
-   `GET /analytics/overview`
-   `GET /analytics/export`

### 9.6 Knowledge & Integrations

-   `POST /knowledge/sources`
-   `GET /knowledge/sources`
-   `DELETE /knowledge/sources/:sourceId`
-   `POST /knowledge/sources/:sourceId/reindex`
-   `GET /integrations`
-   `POST /webhook-endpoints`
-   `GET /webhook-endpoints`
-   `GET /webhook-deliveries`
-   `POST /webhook-deliveries/:deliveryId/replay`
-   `POST /api-keys`
-   `DELETE /api-keys/:keyId`

### 9.7 Billing

-   `GET /billing/summary`
-   `GET /billing/ledger`
-   `GET /billing/plans`
-   `POST /billing/checkout`
-   `POST /billing/credits/purchase`
-   `GET /billing/invoices`
-   `POST /billing/subscription/cancel`

### 9.8 Provider webhooks

Examples: - `POST /webhooks/twilio/voice` -
`POST /webhooks/twilio/status` - `POST /webhooks/twilio/recording` -
`POST /webhooks/plivo/*` - `POST /webhooks/payments/:provider`

Webhook routes must validate signatures, parse provider-specific
payloads, persist the event, and return quickly. Heavy work belongs in a
worker.

## 10. Frontend Screens

### Public

-   Landing page
-   Pricing
-   Login / registration
-   Forgot/reset password
-   Terms, privacy, acceptable use, and contact pages

### Tenant application

1.  Dashboard
2.  Onboarding checklist
3.  Agents list
4.  Agent create/edit wizard
5.  Voice library
6.  Knowledge bases
7.  Contacts list
8.  CSV import wizard
9.  Campaign list
10. Campaign create wizard
11. Live campaign monitor
12. Call history
13. Call detail: transcript, summary, recording, insights
14. Analytics and reports
15. Phone numbers
16. Integrations and webhooks
17. Billing, plan, credits, invoices
18. Team members and roles
19. Tenant settings

### Super Admin

1.  Global dashboard
2.  Tenant management
3.  User lookup
4.  Plan and pricing management
5.  Credit package management
6.  Provider credential management
7.  Provider key pool health
8.  Phone number inventory
9.  Global campaign/call queue
10. Failed jobs and webhook delivery monitor
11. Global usage and cost reports
12. Announcements
13. Audit logs
14. Platform configuration

### UX requirements

-   Responsive desktop-first application with mobile support for
    monitoring and basic management.
-   Loading, empty, error, and permission-denied states for every data
    screen.
-   Confirmation for destructive or chargeable actions.
-   Clear timezone display for schedules.
-   Do not show secrets after initial creation.
-   Provide accessible labels, keyboard navigation, and sufficient
    contrast.
-   Use pagination or cursor-based loading for large call/contact
    tables.

## 11. Security, Privacy & Compliance

Security and compliance are release requirements, not optional
enhancements.

### 11.1 Security baseline

-   HTTPS everywhere; HSTS in production.
-   Secure, HttpOnly, SameSite cookies where cookie sessions are used.
-   Strong password hashing (Argon2id or bcrypt with suitable cost).
-   Refresh-token rotation and session revocation.
-   Rate limits for authentication, public APIs, and sensitive
    endpoints.
-   CSRF protection where cookie authentication requires it.
-   Strict CORS allowlist.
-   Input validation with shared schemas (e.g. Zod).
-   SQL parameterization through ORM/query layer.
-   Encrypt provider credentials and sensitive fields at rest.
-   Secrets manager in production; `.env` only for local development.
-   Dependency scanning, patch policy, and secure build pipeline.
-   Structured logs must redact secrets, tokens, full payment details,
    and unnecessary PII.
-   Backups encrypted, tested, and access-controlled.
-   Penetration test before enterprise launch.

### 11.2 Voice calling compliance

Before enabling outbound calling in a country, configure and review: -
Lawful basis and consent requirements. - Do-not-call / suppression list
rules. - Local calling hours and holidays. - Caller ID and number
registration requirements. - Automated/artificial voice disclosure
requirements. - Recording and transcription consent rules. - Data
retention and deletion obligations. - Provider acceptable-use policies
and destination restrictions.

For India, obtain specialist review of applicable TRAI, telecom
commercial communications, DLT, consent, sender/number, and
calling-category requirements before production campaigns. For the
United States, review applicable TCPA, FTC/FCC rules, state laws,
consent requirements, and recording laws. Other jurisdictions require
their own review.

**Default safe behavior:** outbound campaign launch is blocked until the
tenant completes required compliance settings and the platform's
configured checks pass. This is a technical gate, not a legal
certification.

### 11.3 Privacy controls

-   Publish privacy policy and data processing terms.
-   Define controller/processor responsibilities.
-   Support data export and deletion workflows.
-   Set tenant-level retention policies within platform minimums and
    legal holds.
-   Limit staff access to recordings and transcripts.
-   Log access to sensitive call artifacts.
-   Provide subprocessors/provider disclosure.
-   Do not use customer data for model training unless explicitly
    authorized and contractually permitted.

## 12. Reliability & Observability

-   Centralized structured logs with correlation IDs.
-   Metrics: API latency/error rate, queue depth, worker health,
    provider errors, call success, webhook delivery, credit
    reconciliation.
-   Distributed tracing across API, worker, and provider calls where
    practical.
-   Health endpoints: `/health/live` and `/health/ready`.
-   Alerts for queue backlog, provider outage, unusual call volume,
    spend threshold, credit mismatch, and webhook failures.
-   Dead-letter queue and controlled replay tools.
-   Circuit breakers for unstable provider APIs.
-   Graceful shutdown for workers.
-   Database backup and restore drills.
-   Define service-level objectives after baseline traffic is measured.

## 13. Configuration & Environment Variables

Create `.env.example` with placeholders only. Never commit real
credentials.

``` dotenv
NODE_ENV=development
APP_URL=http://localhost:5173
API_URL=http://localhost:4000
API_PORT=4000

DATABASE_URL=postgresql://user:password@localhost:5432/VoxPilot
REDIS_URL=redis://localhost:6379

SESSION_SECRET=replace_me
ENCRYPTION_KEY=replace_with_32_byte_key
JWT_ACCESS_SECRET=replace_me
JWT_REFRESH_SECRET=replace_me

OBJECT_STORAGE_ENDPOINT=
OBJECT_STORAGE_REGION=
OBJECT_STORAGE_BUCKET=
OBJECT_STORAGE_ACCESS_KEY=
OBJECT_STORAGE_SECRET_KEY=

TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_DEFAULT_FROM_NUMBER=

PLIVO_AUTH_ID=
PLIVO_AUTH_TOKEN=

ELEVENLABS_API_KEY=
OPENAI_API_KEY=

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
PAYPAL_CLIENT_ID=
PAYPAL_CLIENT_SECRET=
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
PAYSTACK_SECRET_KEY=
MERCADOPAGO_ACCESS_TOKEN=

LOG_LEVEL=debug
```

Use separate secrets and databases for development, staging, and
production. Prefer tenant-specific encrypted provider credentials where
tenants bring their own accounts.

## 14. Deployment Architecture

### Minimum production topology

-   Linux server or managed container runtime.
-   Nginx or managed ingress with TLS.
-   Web frontend served through CDN/static hosting.
-   API process.
-   Worker process(es).
-   PostgreSQL managed database with backups.
-   Redis managed service or secured instance.
-   Private object storage for recordings and uploads.
-   Centralized logs and monitoring.

### Deployment checklist

1.  Provision production database, Redis, object storage, and secrets.
2.  Configure DNS and TLS.
3.  Apply database migrations.
4.  Deploy API and worker processes.
5.  Configure provider webhooks to public HTTPS endpoints.
6.  Verify webhook signatures and provider credentials.
7.  Run smoke tests with test numbers and test payment modes.
8.  Configure backup and alerting.
9.  Set usage/spend limits at providers.
10. Complete compliance review before enabling real outbound traffic.

Do not expose PostgreSQL, Redis, object storage, or internal worker
dashboards publicly.

## 15. Testing Strategy

### Unit tests

-   RBAC and tenant isolation.
-   Credit ledger calculations and idempotency.
-   Campaign eligibility and scheduling.
-   Phone normalization and consent checks.
-   Provider adapter request/response mapping.
-   Webhook signature verification.
-   RAG chunking and retrieval filters.

### Integration tests

-   PostgreSQL migrations and repository methods.
-   Redis queue lifecycle and retry behavior.
-   Twilio/Plivo mocked webhook flows.
-   ElevenLabs/OpenAI mocked API behavior.
-   Payment webhook reconciliation.
-   Object-storage upload and short-lived recording access.

### End-to-end tests

-   Register → create tenant → invite user.
-   Configure provider → create agent → test agent.
-   Upload knowledge source → wait for indexing → test retrieval.
-   Import contacts → validate consent → create campaign.
-   Start test campaign → receive callbacks → view transcript/summary.
-   Purchase credits in payment sandbox → verify ledger.
-   Pause/cancel campaign and confirm no new calls are dispatched.

### Mandatory security tests

-   Cross-tenant IDOR attempts.
-   Unauthorized recording access.
-   Forged provider/payment webhooks.
-   Replay and duplicate webhook events.
-   API key leakage in frontend bundles/logs.
-   SSRF through URL ingestion.
-   CSV formula injection.
-   Queue duplicate-call prevention.

## 16. Implementation Roadmap

### Phase 0 --- Discovery & Provider Proof of Concept

-   Confirm target countries, expected call volumes, languages, and
    business use cases.
-   Create sandbox accounts for Twilio, ElevenLabs, and OpenAI.
-   Verify the exact real-time voice architecture and provider
    compatibility.
-   Confirm number availability, webhook behavior, concurrency, and
    pricing.
-   Decide bring-your-own-provider vs platform-managed credentials.
-   Finalize consent, recording, retention, and payment requirements.

**Exit criteria:** A tested end-to-end demo call with measured latency
and cost.

### Phase 1 --- Platform Foundation

-   Monorepo, linting, formatting, CI/CD.
-   Authentication, tenant model, RBAC.
-   PostgreSQL schema and migrations.
-   Redis, worker framework, object storage.
-   Audit logs, observability, secrets handling.
-   Base user and super-admin layouts.

**Exit criteria:** Secure multi-tenant app foundation with automated
tests.

### Phase 2 --- AI Agent & Knowledge Base

-   Agent CRUD, versioning, prompt editor.
-   Voice provider adapter and voice catalog.
-   OpenAI adapter.
-   Knowledge upload, extraction, embeddings, retrieval.
-   Agent test console.

**Exit criteria:** User can publish an agent and test answers grounded
in their own knowledge.

### Phase 3 --- Telephony & Call Lifecycle

-   Twilio adapter and webhook processing.
-   Inbound call routing.
-   One-contact outbound test call.
-   Call state machine and event history.
-   Recording/transcript pipeline with consent gates.

**Exit criteria:** Reliable test calls with correct call state,
transcript, and recording policy behavior.

### Phase 4 --- Contacts & Campaigns

-   Contact management and CSV import.
-   Consent/suppression management.
-   Campaign builder, scheduler, queue, concurrency, retries.
-   Live campaign monitor and campaign analytics.

**Exit criteria:** Controlled pilot campaign with duplicate-call
prevention and pause/cancel behavior.

### Phase 5 --- Billing & Commercialization

-   Plans, subscriptions, payment adapters.
-   Credit ledger, reservation and settlement.
-   Provider cost tracking and reconciliation.
-   Invoices and usage limits.

**Exit criteria:** Sandbox payment flow and reconciled credit
accounting.

### Phase 6 --- Integrations & Scale

-   Webhooks and public API.
-   Workflow automation.
-   Plivo adapter if required.
-   Advanced analytics, exports, global queue monitoring.
-   Load, security, and disaster-recovery testing.

**Exit criteria:** Production readiness review passed.

## 17. Acceptance Criteria

The first production release is accepted only when:

1.  Tenant users cannot access another tenant's records through UI, API,
    exports, or background jobs.
2.  Super Admin and tenant permissions are enforced server-side.
3.  A user can create and publish an AI agent with a configured voice.
4.  A user can upload a knowledge source and receive tenant-scoped
    answers from it.
5.  A user can import contacts and see invalid, duplicate, suppressed,
    and consent-unknown records.
6.  Outbound campaigns cannot launch when compliance checks fail.
7.  Queue concurrency and provider rate limits are enforced.
8.  Duplicate provider callbacks do not duplicate call records, credits,
    or workflow side effects.
9.  Call history displays accurate status, duration, and provider
    identifiers.
10. Recording access is authenticated, time-limited, and audited.
11. Credit reservation and settlement are atomic and idempotent.
12. Payment status is confirmed by verified provider webhooks.
13. Failed background jobs can be inspected and safely retried.
14. Logs and frontend bundles do not expose secrets.
15. Backup restoration and core end-to-end tests pass.

## 18. Engineering Decisions to Confirm Before Coding

These are product decisions, not assumptions: - Initial launch countries
and permitted destination countries. - Whether customers use their own
Twilio/ElevenLabs/OpenAI accounts or platform-managed accounts. -
Whether Twilio is the only launch telephony provider. - Whether voice
conversation uses ElevenLabs Conversational AI, OpenAI Realtime/voice,
or a custom streaming bridge. Confirm API compatibility and latency in a
proof of concept. - Required languages and supported voice list. -
Expected simultaneous calls per tenant and platform. - Recording
defaults, consent wording, retention period, and deletion process. -
Credit billing unit and markup model. - Which payment gateways are
enabled by country. - Whether human handoff and CRM integrations are in
MVP. - Data residency and enterprise security requirements.

## 19. Recommended MVP Scope

To launch safely without overbuilding, prioritize:

**MVP** - Authentication, tenants, RBAC. - Super Admin basic tenant and
plan management. - Twilio outbound test calls and inbound routing. - One
supported voice integration (ElevenLabs) and OpenAI for LLM/RAG tasks. -
Agent builder with prompt, language, voice, and knowledge base. -
Contacts, CSV import, consent/suppression checks. - Campaign queue with
scheduling, concurrency, pause, cancel, and retries. - Call history,
transcript, summary, recording controls. - Basic dashboard and usage
metering. - One payment gateway for the initial launch market. - Signed
webhooks and audit logs.

**Post-MVP** - Plivo. - All five payment gateways. - Advanced visual
workflow builder. - Multiple provider key pools and advanced routing. -
Deep CRM marketplace integrations. - Advanced sentiment and predictive
analytics. - Enterprise SSO, custom data residency, and advanced
compliance reporting.

## 20. Final Engineering Guidance

Build the platform as a secure, tenant-aware modular monolith with
independent API and worker processes. Implement provider adapters before
building provider-specific business logic. Treat calling, recording,
billing, and compliance as critical workflows with durable events,
idempotency, auditability, and automated tests.

Do not begin large-scale outbound calling until the proof of concept,
provider limits, destination-country requirements, consent model,
recording policy, and spend controls have been validated.

------------------------------------------------------------------------

**End of specification**
