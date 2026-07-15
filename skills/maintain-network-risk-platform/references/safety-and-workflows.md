# Safety And Workflows

## Architecture

```text
LAN browser
  -> server.js (HTTP, auth, permissions, APIs, static files)
     -> lib/risk-repository.js -> SQLite risks
     -> lib/interruption-repository.js -> SQLite interruption events/batches
     -> lib/auth-repository.js -> SQLite users/sessions/audit
     -> scripts/crawl_radar.py -> official notices + optional DeepSeek
```

The three repositories share one SQLite file and one global `schema_migrations` table. Allocate migration versions globally, not per repository.

## Radar Workflow

1. Admin starts collection through `/api/radar/crawl`.
2. Node runs Python without a shell and passes source, cache, and five-day parameters.
3. Python fetches list and detail pages, filters by notice publication date, parses fields, and optionally calls DeepSeek.
4. The backend validates and writes only pending candidates.
5. Existing approved rows and human-reviewed values survive later collection.
6. Admin or maintenance users review one pending row.
7. The server derives the reviewer from the authenticated user and approves the same database row transactionally.

Administrative district mapping:

- 城一: 和平区, 河西区
- 城二: 南开区, 红桥区
- 城三: 河北区, 河东区
- Use the relevant district branch for other districts; use `需研判` when uncertain.

When a start date cannot be extracted reliably, use the official notice publication date. Never accept impossible future dates created only by parsing ambiguity.

## Risk Details

- `detail`: manually created or imported records.
- `radar_pending`: collected candidates requiring human review.
- `radar_approved`: reviewed radar records visible in both radar and detail queries.
- Required fields are validated by both frontend and backend.
- `影响家客`, `影响接入层`, and `影响骨干光缆` accept only `是`, `否`, `待确认`.
- Manual creation uses a manually entered handler; radar review uses the locked authenticated reviewer.

## Historical Interruptions

- Store one row per interruption event; calculate counts and latest dates at query time.
- Require source and external event ID, and enforce their unique pair.
- Validate an entire import before writing any row.
- Use a transaction so a failing row rolls back the batch.
- Prefer `real`, otherwise `test`, otherwise `demo`; never blend hidden lower-tier records into displayed counts.

## Authentication And Authorization

- Initial Admin is created only when the user table is empty.
- Existing users are never reset from `.env` startup values.
- Temporary passwords require a first-login change.
- Password storage uses scrypt with random salt; sessions store only token hashes.
- Session cookies are HttpOnly and SameSite; set `COOKIE_SECURE=1` only after HTTPS is active.
- Protected writes require the CSRF token.
- Backend routes are the authority for Admin-only operations.
- Audit login, user management, risk mutations, approvals, collections, and imports.

## Ownership Map

| Concern | Primary files |
| --- | --- |
| HTTP, auth middleware, API authorization | `server.js` |
| Risk fields and normalization | `lib/risk-fields.js` |
| Radar/detail persistence | `lib/risk-repository.js` |
| Users, passwords, sessions, audit | `lib/auth-repository.js` |
| Interruption imports and aggregation | `lib/interruption-repository.js` |
| Crawler and model classification | `scripts/crawl_radar.py` |
| Frontend behavior | `public/app.js` |
| Dialogs and page structure | `public/index.html` |
| Responsive presentation | `public/styles.css` |
| Isolated full API regression | `scripts/smoke-api.js` |

## Safe Operational Sequence

For a production-affecting change:

1. Inspect Git status and current runtime/database state.
2. Run current tests before editing.
3. Create an online database backup.
4. Implement and test using an isolated database where possible.
5. Review migration behavior against an old-schema copy.
6. Stop the old service when restore or exclusive access is required.
7. Start one service instance, verify HTTP behavior and database integrity, then perform browser checks.
8. Record the backup, validation, and commit in the delivery log.

Never promise absolute security. The current application controls are meaningful, but production safety also depends on HTTPS, network filtering, host hardening, encrypted backups, patching, and operational discipline.
