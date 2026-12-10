# Security notes (Phase 8)

## Implemented and tested (`server/tests/phase8.test.ts`)
- **AuthN/Z:** 15-min access JWT (memory only), httpOnly SameSite refresh cookie with rotation; roles are read from the database, not trusted from the token (a token claiming `super_admin` for a viewer is rejected 403); forged/unsigned/garbage tokens 401; RBAC matrix checked for write/admin routes.
- **Injection:** JSON bodies are stripped of `$`/dotted keys before reaching handlers; zod validates every body; query strings are parsed flat (no nested operator objects).
- **Headers:** helmet with `default-src 'none'` CSP on the API (relaxed only for the Swagger page), no `X-Powered-By`, `nosniff`, `no-referrer`; nginx adds SPA CSP, frame-deny and Permissions-Policy.
- **Abuse limits:** global per-IP limiter, stricter auth limiter, and per-*user* limits on expensive operations (agent runs 20/h, detections 60/h, training 10/h, forecasts 30/h, PDF export 60/h). Body size capped (413), malformed JSON 400. Errors never include stack traces.
- **Data handling:** password hashes never returned; uploads type-checked; external credentials never logged or stored in evidence provenance; reports and agent approvals are audit-logged.
- **Agents:** cannot take consequential actions. Proposals need `agents:approve`; maintenance proposals still need normal maintenance approval; external fetching only on explicit per-run opt-in.
- `npm audit --omit=dev` is clean for server and client at the time of packaging (CI re-checks; ai-service uses `pip-audit` in CI).

## Not done / your responsibility
- No third-party penetration test; no formal threat model review; no SAST/DAST tooling beyond tests and audits.
- TLS termination, WAF, secret management and network policy are deployment concerns (see DEPLOYMENT.md). Set strong secrets; never commit `.env`.
- Rate limiting is in-process unless Redis is configured; behind a reverse proxy set `TRUST_PROXY` correctly or all users share one IP bucket.
- No MFA, no account lockout beyond the auth limiter, no email verification flow.
- Uploaded media are not virus-scanned. Knowledge documents are plain text only (no PDF parsing surface).
- Audit logs are in the application database and are not tamper-evident.
