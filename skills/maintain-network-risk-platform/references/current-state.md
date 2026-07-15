# Current State Baseline

Baseline date: 2026-07-15. Refresh this snapshot with `scripts/project_status.sh`; never assume these counts remain current.

## Delivered

- Native HTML/CSS/JavaScript frontend and Node.js native HTTP backend.
- SQLite persistence, migrations, transactions, indexes, online backup, guarded restore, and integrity checks.
- Five-day Tianjin traffic notice crawler with rule parsing and DeepSeek-compatible classification.
- Radar pending/reviewed workflow linked to risk details without duplicating records.
- Manual risk creation, CSV import/export, and strict tri-state impact fields.
- Event-level historical interruption imports, atomic validation, deduplication, live aggregation, and `real > test > demo` selection.
- Admin and maintenance authentication, forced first password change, user management, roles, CSRF, rate limiting, secure cookie flags, and audit logs.
- LAN binding at `0.0.0.0:3000`, automated unit tests, isolated API regression tests, and browser checks.

## Baseline Snapshot

```text
Git HEAD: 97a3642 workflow: lock reviewer to current user
Risks: 25
  radar_pending: 22
  radar_approved: 0
  detail: 3
Interruption events: 18
  test: 12
  demo: 6
Users: 2
Active sessions: 1
Audit logs: 5
SQLite integrity_check: ok
DeepSeek configured: yes
DeepSeek model: deepseek-v4-pro
HTTP host/port configuration: 0.0.0.0:3000
Runtime at baseline check: stopped; runtime marker stale
COOKIE_SECURE: 0 while local deployment uses HTTP
```

The LAN IP changes when the computer changes network. Read the startup output instead of reusing an old address.

## Known Gaps

- Production HTTPS, reverse proxy, process supervision, firewall allowlist, log rotation, and off-host encrypted backups.
- Additional official municipal sources and source-specific monitoring/retries.
- User edit, disable, audited password reset, and a read-only role.
- Risk-detail editing, pagination, sorting, bulk updates, and full field history.
- Replacement of test interruption data with real production events.
- PostgreSQL migration if concurrent use grows beyond a small LAN deployment.

## Source Of Truth

Read the repository documents for details:

- `docs/项目交接手册.md`
- `docs/运维与故障排查.md`
- `docs/开发接续清单.md`
- `docs/技术方案.md`
- `docs/分阶段交付记录.md`
