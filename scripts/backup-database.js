const fs = require("fs");
const path = require("path");
const { DatabaseSync, backup } = require("node:sqlite");
const { loadDotEnvSync, resolveDatabasePath, resolveBackupDirectory } = require("../lib/database-paths");

const root = path.join(__dirname, "..");
loadDotEnvSync(root);

function countTable(database, tableName) {
  const exists = database.prepare(
    "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(tableName).count;
  return Number(exists) ? Number(database.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get().count) : 0;
}

function timestamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

async function main() {
  const databasePath = resolveDatabasePath(root);
  if (!fs.existsSync(databasePath)) throw new Error(`数据库不存在：${databasePath}`);
  const requestedPath = process.argv[2];
  const destination = requestedPath
    ? path.resolve(requestedPath)
    : path.join(resolveBackupDirectory(root), `network-risk-${timestamp()}.db`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });

  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    await backup(database, destination);
    fs.chmodSync(destination, 0o600);
  } finally {
    database.close();
  }

  const snapshot = new DatabaseSync(destination, { readOnly: true });
  const integrity = snapshot.prepare("PRAGMA integrity_check").get().integrity_check;
  const riskCount = countTable(snapshot, "risks");
  const interruptionEventCount = countTable(snapshot, "interruption_events");
  const userCount = countTable(snapshot, "users");
  const auditCount = countTable(snapshot, "audit_logs");
  snapshot.close();
  if (integrity !== "ok") throw new Error(`备份完整性检查失败：${integrity}`);
  console.log(`数据库备份完成：${destination}`);
  console.log(`完整性检查：通过；隐患记录：${riskCount} 条；历史中断事件：${interruptionEventCount} 条；用户：${userCount} 个；审计日志：${auditCount} 条。`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
