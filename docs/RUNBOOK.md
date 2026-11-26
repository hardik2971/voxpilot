# Operations runbook

## Processes

| Process | Command | Notes |
|---|---|---|
| API (+ web when `SERVE_WEB=true`) | `npm start` / PM2 `voxpilot-api` | Applies migrations automatically only with embedded PGlite |
| Worker | `npm run start:worker` / PM2 `voxpilot-worker` | Queue consumers, campaign scheduler (every 3 s), maintenance (every 10 min). Requires PostgreSQL |

With embedded PGlite (no `DATABASE_URL`) the worker always runs inside the API process and only one process may open the database — use PostgreSQL for production.

## Feature setup checklist (v1.1)

- **Realtime voice** — the reverse proxy must pass WebSocket upgrades on `/media/` with long timeouts (included in `infrastructure/nginx/voxpilot.conf`). `PUBLIC_WEBHOOK_BASE_URL` must be the public HTTPS origin; the `wss://` URL is derived from it.
- **Plivo** — set the Plivo Application's Answer URL to `/api/v1/webhooks/plivo/answer` and Hangup URL to `/api/v1/webhooks/plivo/status`.
- **OpenAI SIP** — set `OPENAI_PROJECT_ID` and `OPENAI_SIP_WEBHOOK_SECRET`, and point the OpenAI project's webhook to `/api/v1/webhooks/openai/sip`.
- **Google** — create an OAuth web client, register `<API_URL>/api/v1/oauth/google/callback` (or `GOOGLE_REDIRECT_URI`), add it in Super Admin → Providers (`google`) or env. Scopes include `drive.metadata.readonly` (sheet picker), which Google treats as restricted for verification of public apps.
- **WhatsApp** — set the Meta webhook to `/api/v1/webhooks/whatsapp/meta` with `WHATSAPP_VERIFY_TOKEN`, and `META_APP_SECRET` for signatures (or per-workspace app secret).
- **Widget** — `APP_URL`/`CORS_ORIGINS` must include the app's real origin for the in-app preview. `apps/api/src/widget/embed.js` is read at runtime; keep it in the deployed tree.
- **Plugins** — Super Admin → Plugins switches features off platform-wide (routes return `403 plugin_disabled`); changes apply within ~15 s.

## Health & monitoring

- `GET /health/live` — process is up.
- `GET /health/ready` — database reachable (`503` otherwise). Used by the Docker healthcheck.
- Logs: structured JSON (Pino) with `x-request-id` correlation; secrets are redacted. `pm2 logs voxpilot-api`, `docker compose logs -f api worker`.
- **Super Admin → Overview**: calls, failures, live calls, queue counts, provider status, failed webhooks.
- Alert on: `/health/ready` failures, failed jobs growing, queue `pending` backlog, failed webhook deliveries, low provider balances, unusual call volume.

## Queue & dead-letter handling

Jobs live in the `jobs` table (`pending → running → completed`; after `maxAttempts` → `failed`). Stale `running` jobs (worker crash) are reset after 5 minutes.

1. Open **Super Admin → Calls & Queue → Jobs**, filter `status = failed`.
2. Read `lastError` and the job data; fix the cause (credentials, endpoint, data).
3. **Retry** individual jobs or **Retry all failed**; **Discard** marks a job `dead`.

Stuck calls: calls that never reached the provider (10 min) or never received a final status (2 h) are failed automatically and their reserved credits released.

## Scaling

- Run more worker processes against the same PostgreSQL — jobs are claimed with `FOR UPDATE SKIP LOCKED`, recipients are claimed atomically, and calls have idempotency keys.
- Several API instances are fine behind a load balancer; move rate limiting to Nginx/shared store and keep `RUN_WORKER_IN_PROCESS=false`.
- Concurrency knobs: plan `concurrentCalls`, campaign `maxConcurrent`, platform settings `globalMaxConcurrentCalls`, `perNumberMaxConcurrentCalls`, `providerMaxCallsPerSecond`, `WORKER_CONCURRENCY`, `DB_POOL_MAX`.

## Backups & restore drill

- Database: managed PostgreSQL automated backups + PITR, or nightly `pg_dump -Fc voxpilot > voxpilot-$(date +%F).dump` (encrypt and store off-site).
- Storage: back up `STORAGE_DIR` (recordings, uploads) with the same retention as the database.
- Keep `.env` (especially `ENCRYPTION_KEY`) in your secrets manager — without it, stored provider credentials cannot be decrypted.

Quarterly restore drill:

```bash
createdb voxpilot_restore
pg_restore -d voxpilot_restore voxpilot-YYYY-MM-DD.dump
DATABASE_URL=postgresql://…/voxpilot_restore npm run db:migrate   # should report no pending migrations
# point a staging API at it and run: curl /health/ready ; log in ; open a recording
```

## Rotating secrets & provider keys

- **Provider keys**: Super Admin → Providers & Keys → rotate secret (encrypted at rest), then run **Health check**. For ElevenLabs, add the new key to the pool before disabling the old one.
- **JWT / session secrets**: change `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` / `SESSION_SECRET` and restart — all users must sign in again and outstanding signed file URLs expire.
- **ENCRYPTION_KEY**: only rotate with a migration plan; after rotation re-enter every provider credential and rotate webhook signing secrets.
- **Tenant webhook secrets / API keys**: rotated by tenants in Integrations.

## Retention

Maintenance (every 10 minutes) deletes recordings past `retentionUntil` (not on legal hold) and transcripts older than each workspace's `transcriptRetentionDays`, expires bonus credits, charges monthly phone-number rentals and renews sandbox subscriptions. Tenants configure retention in **Settings → Recording & retention**; platform bounds live in **Platform Settings → retention**.

## Incident checklist

1. Check `/health/ready`, API/worker logs (grep the `requestId`), Super Admin Overview.
2. Provider outage? Pause affected campaigns (they also auto-pause on credit shortage); check Providers health.
3. Runaway calling? Pause campaigns, suspend the tenant (Super Admin → Tenant → status), or enable **maintenance mode**.
4. Payment issues? Inspect `payment_events` and the gateway dashboard; webhooks can be resent from the gateway safely (idempotent).
5. Data exposure suspicion? Review **Audit Logs** (recording access, exports, support sessions), revoke API keys/sessions, rotate secrets.
6. Post-incident: document timeline, add tests/alerts.

## Object storage (S3-compatible)

`apps/api/src/services/storage.ts` stores private files (call recordings, knowledge uploads, KYC documents, branding, TTS cache, import payloads) behind one interface with two drivers:

- **local** (default, no configuration): a private directory (`STORAGE_DIR`) that is never served statically.
- **s3**: any S3-compatible bucket, signed with AWS Signature V4 implemented on `node:crypto` (`apps/api/src/lib/s3.ts`, no SDK dependency).

**Platform bucket.** Set `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY` and `OBJECT_STORAGE_SECRET_KEY` (all three are required), plus:

| Provider | `OBJECT_STORAGE_ENDPOINT` | `OBJECT_STORAGE_REGION` | `OBJECT_STORAGE_FORCE_PATH_STYLE` |
|---|---|---|---|
| AWS S3 | *(empty)* | bucket region, e.g. `eu-west-1` | `false` |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` | `auto` | `true` |
| Backblaze B2 | `https://s3.<region>.backblazeb2.com` | e.g. `us-west-004` | `false` |
| MinIO | `https://minio.example.com` | `us-east-1` | `true` |
| DigitalOcean Spaces | `https://<region>.digitaloceanspaces.com` | e.g. `nyc3` | `false` |

Keep the bucket **private** (no public ACLs or website hosting); the key needs `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:ListBucket` (for HEAD on missing keys). Restart the API and worker, then open **Platform Settings → Storage**: it shows the active driver, runs a put/get/delete connection test and counts recordings by location. Partially configured variables are flagged and local disk stays in use.

**Downloads.** Recordings are only reachable through short-lived signed API links (`/api/v1/files/<token>`, 5–10 minutes) issued after a permission check and audit log. `OBJECT_STORAGE_DOWNLOAD_MODE=proxy` (default) streams the object through the API; `redirect` answers with a 302 to a presigned bucket URL that expires no later than the API link (less API bandwidth; the bucket host becomes visible to the browser).

**Workspace buckets ("bring your own bucket").** Owners/admins can connect their own bucket in **Settings → Storage** (permission `tenant.manage`). Credentials are encrypted with `encryptJson` (AES-256-GCM, `ENCRYPTION_KEY`) and never returned. Endpoints must be public addresses: every request to a workspace endpoint passes the SSRF guard (private, loopback, link-local and metadata IPs are refused). Enabling always runs a connection test first. While enabled, new objects under `tenants/<id>/…` go to that bucket; reads and deletes fall back across workspace bucket → platform bucket → local disk, so files written before a switch stay reachable. Removing the settings sends new files back to platform storage; files already in the workspace bucket stay there.

**Migrating existing files.** *Platform Settings → Storage → Migrate local files* (or `POST /api/v1/admin/storage/migrate`) queues `storage.migrate_local`, which walks `STORAGE_DIR`, uploads every file whose key now maps to a bucket, verifies it with HEAD, deletes the local copy and tags recording rows with `storage_backend`. Workspaces can run the same job for their own files from Settings → Storage. The job is idempotent (moved files are no longer local); progress and the last errors appear in both panels. Objects already in the platform bucket are **not** copied into a workspace bucket.

**Retention.** Maintenance deletes expired recordings (never those on legal hold) from whichever backend holds them. If the bucket is unreachable the row is kept and the delete is retried on the next run.

## Website crawl limits

Website knowledge sources (`type: "website"`) crawl one site into the knowledge base (`apps/api/src/engine/crawler.ts`, job `knowledge.crawl`):

- **Caps:** `maxPages` defaults to 50; the effective cap is the lowest of the request, `KNOWLEDGE_CRAWL_MAX_PAGES` (env, default 500), the hard limit of 500 and an optional plan limit `limits.knowledgeCrawlPages`. `maxDepth` defaults to 3 (max 10). Knowledge storage (`limits.knowledgeMb`) still applies; pages over the quota are skipped.
- **Scope:** same host only (`www.` is ignored), subdomains only when enabled, include/exclude path globs, robots.txt always honoured (longest-match Allow/Disallow, `Crawl-delay` up to 10 s), optional `sitemap.xml` discovery (robots `Sitemap:` lines plus `/sitemap.xml`, up to 10 sitemap files).
- **Politeness:** 2 parallel fetchers with at least 500 ms between requests per fetcher; user agent `VoxPilotKnowledgeBot/1.0`.
- **Safety:** every request and redirect hop goes through `safeFetch` (SSRF guard: private, loopback, link-local, CGNAT and metadata addresses blocked; ports 80/443/8080/8443 only); 2 MB per page, 15 s timeout, HTML/plain text only; robots.txt server errors stop the crawl.
- **Extraction and dedupe:** main content only (nav, header, footer, aside, scripts and forms stripped), `noindex` pages skipped, `rel=canonical` aliases redirected to the canonical URL, tracking parameters removed, identical content (SHA-256) indexed once.
- **Re-crawl:** *Re-crawl* or a scheduled refresh (daily/weekly/monthly; checked every 10 minutes) only re-embeds pages whose content hash changed. Pages that now return 404/410 or are no longer linked (on a crawl that did not hit the page cap) are marked `removed` and their chunks deleted. A change of embedding model forces a full re-embed.
- **Monitoring:** progress is stored on the source (`progress`) and shown live in the Knowledge Base; per-page status, HTTP code and errors come from `GET /knowledge/sources/:id/pages`. URL ingestion and website crawling share the platform feature flag `knowledgeUrlIngestion`.

## Upgrades & migrations

```bash
git pull           # or extract the new release
npm ci
npm run build
npm run db:migrate # apply new SQL migrations (always back up first)
pm2 reload ecosystem.config.cjs
```

Schema changes: edit `apps/api/src/db/schema.ts`, run `npm run db:generate`, review the SQL in `apps/api/drizzle/`, commit it, and run `npm test`.
