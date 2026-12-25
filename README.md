<p align="center"><img src="brand/logo-horizontal-light.png" alt="VoxPilot — AI Voice & Lead Intelligence" width="420"></p>

# VoxPilot — AI Voice Calling Agents, Lead Generation & CRM SaaS Platform

Multi-tenant SaaS for building AI voice agents, running compliant inbound/outbound calling campaigns, qualifying leads automatically and managing them in a built-in CRM — with analytics, billing/credits, signed webhooks, a public API and a full Super Admin console.

**Version 1.4.3 · Mobile App 1.0.5** — see the changelog in the documentation for what each release added. v1.4.3 sells plans prepaid through Razorpay (one payment per month or year, renewed by paying again); v1.4.2 adds self-service account deletion on the web and in the app (a workspace whose only member leaves is erased after 30 days); v1.4.1 enforces team seat limits on the server (open invitations hold a seat, re-checked on accept and reactivation, plan changes respect seats). Since v1.1 the platform includes Flow and Incoming agents with a visual flow builder, OpenAI Realtime and ElevenLabs Conversational AI engines, Plivo/SIP/OpenAI SIP telephony, an embeddable website voice widget, forms, Google Calendar & Sheets sync, WhatsApp messaging, business verification (KYC) with Twilio regulatory bundles, a hardened REST API with Swagger playground, Super Admin plugins/branding/SEO/languages/banned words, call keywords and PDF reports.

Full user/operator guide: **[`VoxPilot-documentations/index.html`](VoxPilot-documentations/index.html)** (open it in any browser, no internet needed).

## Quick start (no database or API keys required)

```bash
npm install
npm run setup        # creates .env with strong random secrets
npm run db:migrate   # embedded PostgreSQL (PGlite + pgvector) in ./data
npm run db:seed      # demo workspace, ~400 calls, CRM pipeline, billing history
npm run dev          # API http://localhost:4000 · Web http://localhost:5173
```

| Account | Email | Password |
| --- | --- | --- |
| Workspace owner (Brightline Solar) | `demo@voxpilot.test` | `Demo@1234` |
| Team: admin / campaign manager / analyst | `maya.chen@` / `raj.patel@` / `lena.fischer@voxpilot.test` | `Demo@1234` |
| Super Admin | `superadmin@voxpilot.test` | `SuperAdmin@123` |

Set `DEMO_MODE=true` in `.env` to show one-click demo login buttons on the sign-in page (off by default; the Super Admin button never appears in production). Without Twilio/ElevenLabs/OpenAI keys the platform runs on built-in fallbacks — **call simulator**, **demo voice catalog**, **offline reasoning + local embeddings** and a **sandbox payment gateway** — so every feature is usable end to end. The *Website Leads — Fast Follow-up* campaign dials live (simulated) as soon as the server starts, inside its 07:00–22:00 calling window.

## Stack

| Layer | Technology |
| --- | --- |
| Web | React 19, Vite, TypeScript, Tailwind CSS 4, TanStack Query, Recharts |
| API | Node.js 22 LTS, Express 5, TypeScript, Zod, Pino |
| Data | PostgreSQL 14+ with pgvector via Drizzle ORM (embedded PGlite for local/demo) |
| Jobs | Durable PostgreSQL job queue (`FOR UPDATE SKIP LOCKED`, backoff, dead-letter, dedupe keys) |
| Providers | Twilio (+ optional Plivo), ElevenLabs (+ key pool), OpenAI, Stripe · PayPal · Razorpay — all behind adapters |

```
apps/web          React app: marketing site, tenant app (/app), Super Admin (/admin)
apps/api          Express API + worker entry (src/index.ts, src/worker.ts)
  src/db          Drizzle schema (60 tables), migrations, seeders
  src/engine      dialer, call state machine, post-call AI insights, simulator, RAG, workflows, webhooks
  src/providers   telephony / voice / llm / payments adapters
  src/modules     REST routes (/api/v1)
packages/shared   RBAC matrix, Zod schemas, constants shared by API and web
infrastructure    nginx, docker (compose with pgvector), Ubuntu deploy script
docs              API.md · WEBHOOKS.md · SECURITY.md · RUNBOOK.md
brand             logo set (SVG + PNG), app icon, social card
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | API (watch) + web dev server |
| `npm run build` / `npm start` | Production build; API serves the web app when `SERVE_WEB=true` |
| `npm run start:worker` | Separate worker process (PostgreSQL deployments) |
| `npm run db:migrate` · `db:seed` · `db:reset` | Schema, demo data (`-- --force` rebuilds), wipe (dev only) |
| `npm test` | 307 unit + integration tests (tenant isolation, RBAC, ledger idempotency, webhook forgery/replay, SSRF, campaign E2E…) |
| `npm run typecheck` | Strict TypeScript across all packages |
| `node scripts/e2e-smoke.mjs` | Headless-Chrome smoke test of 74 screens and endpoints (+ screenshots, `--mobile`) |
| `npm run brand` | Re-render logo PNGs / social card from SVG |

## Production

Use managed PostgreSQL with the `vector` extension (`DATABASE_URL`), run the API and worker as separate processes (`ecosystem.config.cjs`), terminate TLS at Nginx (`infrastructure/nginx`), set `PUBLIC_WEBHOOK_BASE_URL` to your HTTPS origin and configure provider credentials in **Super Admin → Providers & Keys** (encrypted at rest) or `.env`. The API refuses to start in production with weak secrets. One-shot options: `infrastructure/deployment/deploy-ubuntu.sh` or `infrastructure/docker/docker-compose.yml`. See `docs/RUNBOOK.md`.

> Compliance controls (consent, DNC, calling hours, AI and recording disclosure, retention) are technical gates, not legal advice. Review TCPA/FCC, TRAI/DLT and local rules before real outbound calling.

> Windows note: the project path may contain characters such as `&`. All npm scripts run tools through `scripts/bin.mjs`, which avoids the broken `.cmd` shims.
