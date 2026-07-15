const fs = require("fs");
const path = require("path");
const { DatabaseSync, backup } = require("node:sqlite");
const { loadDotEnvSync, resolveDatabasePath, resolveBackupDirectory } = require("../lib/database-paths");

const root = path.join(__dirname, "..");
const runtimeFile = path.join(root, ".runtime", "server.json");
loadDotEnvSync(root);

function countTable(database, tableName) {
  const exists = database.prepare(
    "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(tableName).count;
  return Number(exists) ? Number(database.prepare(`SELECT COUNT(*) AS count FROM ${tableName}`).get().count) : 0;
}

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function assertValidDatabase(databasePath) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const integrity = database.prepare("PRAGMA integrity_check").get().integrity_check;
    if (integrity !== "ok") throw new Error(`数据库完整性检查失败：${integrity}`);
    return {
      riskCount: countTable(database, "risks"),
      interruptionEventCount: countTable(database, "interruption_events"),
      userCount: countTable(database, "users"),
      auditCount: countTable(database, "audit_logs")
    };
  } finally {
    database.close();
  }
}

function assertTargetIsStopped(targetPath) {
  if (!fs.existsSync(runtimeFile)) return;
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
  } catch {
    fs.rmSync(runtimeFile, { force: true });
    return;
  }
  if (path.resolve(marker.databasePath || "") !== path.resolve(targetPath)) return;
  try {
    process.kill(Number(marker.pid), 0);
  } catch (error) {
    if (error.code === "ESRCH") {
      fs.rmSync(runtimeFile, { force: true });
      return;
    }
    if (error.code !== "EPERM") throw error;
  }
  throw new Error("网站服务仍在使用目标数据库。请先停止 npm start，再执行恢复。");
}

async function main() {
  const source = process.argv[2] ? path.resolve(process.argv[2]) : "";
  if (!source || !fs.existsSync(source)) {
    throw new Error("请指定有效备份文件，例如：npm run db:restore -- backups/network-risk-时间.db");
  }
  const target = resolveDatabasePath(root);
  if (source === target) throw new Error("备份文件不能与当前数据库是同一个文件。");
  assertTargetIsStopped(target);
  const restoredCounts = assertValidDatabase(source);
  fs.mkdirSync(path.dirname(target), { recursive: true });

  let safetyBackup = "";
  if (fs.existsSync(target)) {
    const backupDirectory = resolveBackupDirectory(root);
    fs.mkdirSync(backupDirectory, { recursive: true });
    safetyBackup = path.join(backupDirectory, `pre-restore-${timestamp()}.db`);
    const current = new DatabaseSync(target, { readOnly: true });
    try {
      await backup(current, safetyBackup);
      fs.chmodSync(safetyBackup, 0o600);
    } finally {
      current.close();
    }
  }

  const temporary = `${target}.restore-${process.pid}`;
  fs.copyFileSync(source, temporary);
  assertValidDatabase(temporary);
  fs.rmSync(`${target}-wal`, { force: true });
  fs.rmSync(`${target}-shm`, { force: true });
  fs.renameSync(temporary, target);
  fs.chmodSync(target, 0o600);

  console.log(`数据库恢复完成：${target}`);
  console.log(`恢复后隐患记录：${restoredCounts.riskCount} 条；历史中断事件：${restoredCounts.interruptionEventCount} 条；用户：${restoredCounts.userCount} 个；审计日志：${restoredCounts.auditCount} 条。`);
  if (safetyBackup) console.log(`恢复前安全备份：${safetyBackup}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
