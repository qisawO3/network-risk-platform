---
name: maintain-network-risk-platform
description: Maintain, extend, deploy, troubleshoot, audit, and hand off the network-risk-platform transmission pipeline hidden-risk system. Use when working on its radar crawler and review workflow, risk details, interruption history, users and permissions, SQLite data, DeepSeek classification, LAN deployment, security, tests, or project status recovery.
---

# Maintain Network Risk Platform

Use this workflow to resume the project without relying on prior conversation context.

## Locate And Inspect

1. Prefer `/Users/dongdong/Documents/New project/network-risk-platform` when it exists.
2. Otherwise locate a directory containing `server.js`, `package.json`, `lib/risk-repository.js`, and `scripts/crawl_radar.py`.
3. Read these files before changing code:
   - `docs/项目交接手册.md`
   - `docs/开发接续清单.md`
   - `docs/分阶段交付记录.md`
   - The files directly involved in the requested behavior
4. Run `scripts/project_status.sh <project-directory>` for a read-only current-state report.
5. Treat dated counts in documentation or `references/current-state.md` as a baseline only. Trust the status script and current database.

## Protect Secrets And Data

- Never print or commit `.env`, API keys, passwords, cookies, CSRF tokens, session tokens, or password hashes.
- Check whether `DEEPSEEK_API_KEY` is configured without displaying its value.
- Do not modify `data/network-risk.db` with ad hoc SQL. Use repositories, migrations, and transactions.
- Back up the production database with `npm run db:backup` before schema changes, destructive operations, deployment, or restore work.
- Use an isolated temporary database for automated API tests.
- Do not delete SQLite `-wal` or `-shm` files while the server is running.
- Ignore unrelated changes in the parent Git repository. Stage only project files changed for the task.

## Classify The Task

Read `references/safety-and-workflows.md`, then follow the matching path:

- Radar collection or DeepSeek: inspect `scripts/crawl_radar.py`, source config, `/api/radar/crawl`, radar repository operations, and the loading overlay.
- Radar review or risk detail: inspect risk fields, workflow stages, approval transaction, API validation, and both front-end tables.
- Authentication or users: inspect `lib/auth-repository.js`, auth routes, server-side role checks, CSRF handling, and audit logging.
- Historical interruptions: inspect event-level storage, import validation, deduplication, data-tier selection, and aggregate queries.
- Database or deployment: inspect all repositories, migration versions, backup/restore scripts, runtime marker, host binding, and HTTP/HTTPS cookie settings.
- Frontend: preserve the compact operations UI, validate desktop and mobile layouts, and test real interactions in a browser.

## Preserve Business Invariants

- `radar_pending` appears only in radar and never in risk details.
- Approving a radar record changes the same row to `radar_approved`; it then appears in both radar and details.
- Later crawls never overwrite approved records or human-reviewed fields.
- The reviewer comes from the authenticated server session. Ignore or overwrite reviewer values sent by the browser.
- An incomplete or cancelled manual-risk form never persists a partial record.
- Impact fields accept only `是`, `否`, or `待确认`.
- Historical data selection remains `real > test > demo`; duplicate source/external IDs are skipped and invalid batches roll back atomically.
- Passwords use salted scrypt hashes, session tokens are stored only as digests, protected writes require CSRF, and authorization is enforced by the backend.
- A user cannot delete the current account or the last active Admin.
- Network or model failures must be visible and must not turn stale cache or fabricated data into new radar records.

## Implement In Small Stages

1. Inspect current behavior, tests, Git status, and database status.
2. State the intended files and behavior before editing.
3. Make the smallest coherent change that fits existing patterns.
4. Add or update tests proportional to the affected behavior.
5. Run the relevant validation matrix below.
6. Review the diff for secrets, unrelated changes, unsafe SQL, and undocumented migrations.
7. Create a focused Git commit when the user requested implementation, and update `docs/分阶段交付记录.md` for substantial stages.
8. Keep the service running at the end when the user expects to try the website, and report the current LAN address from startup output instead of hard-coding it.

## Validate

For every code change:

```bash
node --check server.js
node --check public/app.js
npm test
npm run test:api
```

Add these checks when relevant:

- Database: run `PRAGMA integrity_check`, verify migrations on a copy or temporary database, and test backup/restore behavior.
- Radar: verify the five-day date window, detail-page parsing, rule fallback, model timeout behavior, deduplication, and protection of approved rows.
- Auth: test Admin and maintenance roles, first-login password change, CSRF, unauthorized responses, self-delete protection, and final-Admin protection.
- Frontend: use browser screenshots and interactions at desktop and approximately 390 px width; check overlays, dialogs, table overflow, and console errors.
- Deployment: verify homepage `200`, unauthenticated business API `401`, `0.0.0.0` binding, actual LAN URL, file modes, and database integrity.

Do not run live crawling or model calls merely to validate unrelated work. They use external services and can write production radar data.

## Report The Result

State:

- What changed and which workflow it affects
- Tests and browser/database checks that passed
- Whether production data was touched and the backup filename, if any
- Current local/LAN access URL when the service was restarted
- Remaining risks or intentionally deferred work
- Focused Git commit hashes for completed stages

Use `references/current-state.md` for the handoff baseline and `references/safety-and-workflows.md` for architecture, ownership, and verification details.
