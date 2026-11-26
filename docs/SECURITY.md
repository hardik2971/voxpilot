# Security

This document describes the controls implemented in VoxPilot 1.0 and the known limitations. Compliance features are technical safeguards, **not legal advice**.

## Authentication & sessions

- Passwords: bcrypt (cost 12); policy requires 8+ characters with upper, lower and digit. Unknown emails are compared against a dummy hash so timing does not reveal accounts; login errors are identical for unknown users and wrong passwords.
- Lockout: 8 consecutive failed logins lock the account for 15 minutes.
- Access tokens: JWT (HS256, issuer/audience checked), 15-minute lifetime, held in memory by the web app (never in localStorage).
- Refresh tokens: random 48-byte tokens, stored as SHA-256 hashes, sent as an `HttpOnly`, `SameSite=Strict`, `Secure` (production) cookie scoped to `/api/v1/auth`.
  - **Rotation** on every refresh, grouped in a session family.
  - **Reuse detection**: presenting an already-rotated token revokes the whole family and is audited.
  - **30-second grace window** for tokens rotated moments ago (parallel tabs / concurrent requests) so legitimate users are not logged out.
  - Cookie endpoints require `X-Requested-With: voxpilot` (CSRF defence, not sendable cross-site without CORS).
- Password reset tokens expire in 1 hour, are single use and revoke all sessions. Email verification tokens expire in 3 days. Users can sign out of all devices.

## Authorization & tenant isolation

- Deny-by-default RBAC with seven tenant roles (`packages/shared/src/rbac.ts`), enforced in API middleware on every route; the web UI only mirrors it.
- Tenant context is derived from the token / API key, never from client input; every business query filters by `tenant_id`. Cross-tenant IDs return `404`. Covered by integration tests (IDOR, campaign recipient injection, foreign agent use, knowledge retrieval).
- Route parameters must be UUIDs; malformed IDs never reach the database.
- Suspended/closed workspaces can only reach billing and workspace status.
- Platform roles (`super_admin`, `support`) are separate from tenant roles. Platform staff see call metadata with masked numbers; content access requires a **support session**: time-bound (5–120 min), reason-coded, read-only, cannot open recordings, tenant is notified, all actions audited.
- API keys: SHA-256 hashed, scoped, optional expiry, rotation/revocation, per-key rate limit.

## Data protection

- Provider credentials and webhook signing secrets: AES-256-GCM (key derived from `ENCRYPTION_KEY`), shown once, only a 4-character hint is displayed.
- Recordings and uploads live in private storage outside the web root and are served only via HMAC-signed URLs valid for 5 minutes, after a permission check; every recording access is audited. Recording occurs only when enabled and after the disclosure plays; retention jobs delete expired recordings/transcripts unless on legal hold.
- Logs (Pino) redact authorization headers, cookies, provider signatures, passwords, tokens, secrets and card fields.
- Money as integer minor units; card data never touches VoxPilot (hosted checkouts only).

## Input & request hardening

- Zod validation on all inputs; SQL via Drizzle parameterized queries.
- **SSRF guard** for knowledge URLs and webhook endpoints: http(s) only, no credentials in URLs, limited ports, DNS resolution checked against loopback/private/CGNAT/link-local/multicast/metadata ranges (IPv4 and IPv6), each redirect re-validated, 10–15 s timeouts and size limits.
- File uploads: extension allowlist, magic-byte check, 10 MB limit, per-plan storage quota.
- **CSV injection**: exported cells beginning with `= + - @`, tab or CR are prefixed with `'`.
- Prompt-injection: platform rules precede tenant prompts; knowledge and caller speech are wrapped as untrusted data.
- Helmet headers (CSP when serving the web app, HSTS in production), strict CORS allowlist, request body limits, rate limits (see `docs/API.md`), Nginx auth rate limiting.

## Webhooks & payments

- All provider and payment webhooks are signature-verified; events are stored once (idempotent).
- Payments are confirmed only by verified webhooks; refunds/chargebacks reverse credits.
- Outbound webhooks are signed (HMAC-SHA256 with timestamp).

## Compliance gates

- Outbound campaigns cannot launch until the workspace acknowledges calling terms, confirms DNC review, enables the AI disclosure and selects destination countries.
- Per-contact checks before every dial: suppression list, consent (required by default; unknown consent is never assumed), destination country, local calling hours.
- Do-not-call requests during a call add the number to the suppression list automatically.

Have counsel review TCPA/FCC/FTC/state rules (US), TRAI/DLT (India) and other jurisdictions before production calling.

## Secrets

`npm run setup` generates strong secrets. In production the API refuses to start with default/short JWT/session secrets or a missing `ENCRYPTION_KEY`. Keep `ENCRYPTION_KEY` stable (rotating it makes stored provider secrets unreadable — re-enter them). Use a secrets manager; never commit `.env`.

## Known limitations (v1.0)

- MFA / SSO are not implemented yet.
- The object storage adapter is local filesystem only (S3-compatible adapter is a planned drop-in, see `docs/RUNBOOK.md`).
- Rate limits are in-memory per process (use Nginx limits or a shared store when running several API instances).
- PostgreSQL row-level security is not enabled; isolation is enforced in the application layer.
- Webhook signing secrets are recoverable by the server (needed to sign) and therefore protected only by `ENCRYPTION_KEY`.
- No automated malware scanning of uploaded documents.

## Reporting

Report vulnerabilities privately to your platform's support address configured in **Super Admin → Platform Settings → Branding**.
