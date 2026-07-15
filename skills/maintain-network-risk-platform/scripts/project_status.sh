#!/usr/bin/env bash
set -euo pipefail

default_project="/Users/dongdong/Documents/New project/network-risk-platform"
project="${1:-$default_project}"

if [[ ! -f "$project/package.json" || ! -f "$project/server.js" ]]; then
  printf 'Project not found or invalid: %s\n' "$project" >&2
  exit 1
fi

project="$(cd "$project" && pwd)"
git_root="$(git -C "$project" rev-parse --show-toplevel 2>/dev/null || true)"

env_value() {
  local key="$1"
  local file="$project/.env"
  [[ -f "$file" ]] || return 0
  awk -v wanted="$key" '
    index($0, "#") == 1 { next }
    {
      pos = index($0, "=")
      if (pos == 0) next
      key = substr($0, 1, pos - 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", key)
      if (key == wanted) {
        value = substr($0, pos + 1)
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
        print value
        exit
      }
    }
  ' "$file"
}

db_setting="$(env_value DATABASE_PATH)"
db_setting="${db_setting:-data/network-risk.db}"
if [[ "$db_setting" = /* ]]; then
  db_path="$db_setting"
else
  db_path="$project/$db_setting"
fi

printf '== Network Risk Platform Status ==\n'
printf 'Project: %s\n' "$project"
printf 'Checked: %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')"
printf 'Node: %s\n' "$(node --version 2>/dev/null || printf 'unavailable')"
printf 'Python: %s\n' "$(python3 --version 2>/dev/null || printf 'unavailable')"

if [[ -n "$git_root" ]]; then
  printf '\n[Git]\n'
  printf 'Root: %s\n' "$git_root"
  printf 'Branch: %s\n' "$(git -C "$git_root" branch --show-current)"
  printf 'HEAD: %s\n' "$(git -C "$git_root" log -1 --format='%h %s')"
  changes="$(git -C "$git_root" status --short -- "$project" || true)"
  if [[ -n "$changes" ]]; then
    printf 'Project changes:\n%s\n' "$changes"
  else
    printf 'Project changes: clean\n'
  fi
fi

printf '\n[Configuration]\n'
if [[ -n "$(env_value DEEPSEEK_API_KEY)" ]]; then
  printf 'DeepSeek key: configured (value hidden)\n'
else
  printf 'DeepSeek key: not configured\n'
fi
printf 'DeepSeek model: %s\n' "$(env_value DEEPSEEK_MODEL || true)"
printf 'Reasoning effort: %s\n' "$(env_value DEEPSEEK_REASONING_EFFORT || true)"
printf 'COOKIE_SECURE: %s\n' "$(env_value COOKIE_SECURE || true)"
printf 'Database: %s\n' "$db_path"

printf '\n[Runtime]\n'
runtime_file="$project/.runtime/server.json"
if [[ -f "$runtime_file" ]]; then
  runtime_pid="$(node -e 'try{const j=require(process.argv[1]);process.stdout.write(String(j.pid||""))}catch{}' "$runtime_file")"
  if [[ -n "$runtime_pid" ]] && kill -0 "$runtime_pid" 2>/dev/null; then
    printf 'Server marker: running pid %s\n' "$runtime_pid"
  else
    printf 'Server marker: stale or stopped\n'
  fi
else
  printf 'Server marker: absent\n'
fi
if command -v curl >/dev/null 2>&1; then
  http_code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:3000/ 2>/dev/null || true)"
  printf 'Homepage HTTP: %s\n' "${http_code:-unreachable}"
fi

printf '\n[Database]\n'
if [[ ! -f "$db_path" ]]; then
  printf 'Database file not found\n'
  exit 0
fi

node --disable-warning=ExperimentalWarning - "$db_path" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const dbPath = process.argv[2];
const db = new DatabaseSync(dbPath, { readOnly: true });

function hasTable(name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function count(name) {
  return hasTable(name) ? db.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get().count : 'missing';
}

console.log(`Integrity: ${db.prepare('PRAGMA integrity_check').get().integrity_check}`);
for (const table of ['risks', 'interruption_events', 'users', 'auth_sessions', 'audit_logs']) {
  console.log(`${table}: ${count(table)}`);
}
if (hasTable('risks')) {
  const stages = db.prepare('SELECT workflow_stage, COUNT(*) AS count FROM risks GROUP BY workflow_stage ORDER BY workflow_stage').all();
  console.log(`Risk stages: ${stages.map(row => `${row.workflow_stage}=${row.count}`).join(', ') || 'none'}`);
}
if (hasTable('interruption_events')) {
  const kinds = db.prepare('SELECT data_kind, COUNT(*) AS count FROM interruption_events GROUP BY data_kind ORDER BY data_kind').all();
  console.log(`History tiers: ${kinds.map(row => `${row.data_kind}=${row.count}`).join(', ') || 'none'}`);
}
db.close();
NODE
