const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const { interruptionFields } = require("./interruption-fields");

const DEMO_SOURCE = "系统演示数据";
const TEST_SOURCE = "功能测试数据";
const dataKinds = new Set(["demo", "test", "real"]);
const requiredKeys = ["externalId", "company", "business", "interruptedAt", "source"];

function withTransaction(database, operation) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function normalizeDateTime(value, required = false) {
  const text = String(value || "").trim().replace(/\//g, "-");
  if (!text && !required) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00`;
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (match) return `${match[1]}T${match[2]}:${match[3]}:${match[4] || "00"}`;
  throw new Error(`日期格式不正确：${text || "空值"}，应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss`);
}

function normalizeEvent(raw = {}, rowNumber = 0) {
  const item = Object.fromEntries(interruptionFields.map(([key]) => [key, String(raw[key] || "").trim()]));
  item.source = item.source || "历史数据导入";
  const missing = requiredKeys.filter((key) => !item[key]);
  if (missing.length) {
    const labels = Object.fromEntries(interruptionFields);
    const prefix = rowNumber ? `第 ${rowNumber} 行` : "记录";
    throw new Error(`${prefix}缺少：${missing.map((key) => labels[key]).join("、")}`);
  }
  try {
    item.interruptedAt = normalizeDateTime(item.interruptedAt, true);
    item.restoredAt = normalizeDateTime(item.restoredAt, false);
  } catch (error) {
    const prefix = rowNumber ? `第 ${rowNumber} 行` : "记录";
    throw new Error(`${prefix}${error.message}`);
  }
  if (item.restoredAt && item.restoredAt < item.interruptedAt) {
    const prefix = rowNumber ? `第 ${rowNumber} 行` : "记录";
    throw new Error(`${prefix}恢复时间不能早于中断时间`);
  }
  item.id = String(raw.id || crypto.randomUUID());
  item.dataKind = String(raw.dataKind || (raw.isDemo ? "demo" : "real"));
  if (!dataKinds.has(item.dataKind)) throw new Error(`数据类型不正确：${item.dataKind}`);
  item.isDemo = item.dataKind === "demo" ? 1 : 0;
  return item;
}

class InterruptionRepository {
  constructor({ databasePath }) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    fs.chmodSync(databasePath, 0o600);
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.applyMigration();
    this.prepareStatements();
    this.seedDemoEventsIfEmpty();
  }

  applyMigration() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS interruption_import_batches (
        id TEXT PRIMARY KEY,
        file_name TEXT NOT NULL DEFAULT '',
        total_count INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS interruption_events (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL,
        company TEXT NOT NULL,
        business TEXT NOT NULL,
        interrupted_at TEXT NOT NULL,
        restored_at TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
        data_kind TEXT NOT NULL DEFAULT 'real' CHECK (data_kind IN ('demo', 'test', 'real')),
        import_batch_id TEXT,
        system_created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(import_batch_id) REFERENCES interruption_import_batches(id) ON DELETE SET NULL,
        UNIQUE(source, external_id)
      );

      CREATE INDEX IF NOT EXISTS idx_interruptions_company ON interruption_events(company);
      CREATE INDEX IF NOT EXISTS idx_interruptions_business ON interruption_events(business);
      CREATE INDEX IF NOT EXISTS idx_interruptions_time ON interruption_events(interrupted_at);
      CREATE INDEX IF NOT EXISTS idx_interruptions_demo ON interruption_events(is_demo);
      INSERT OR IGNORE INTO schema_migrations(version) VALUES (2);
    `);
    const columns = this.database.prepare("PRAGMA table_info(interruption_events)").all();
    if (!columns.some((column) => column.name === "data_kind")) {
      this.database.exec("ALTER TABLE interruption_events ADD COLUMN data_kind TEXT NOT NULL DEFAULT 'real'");
    }
    this.database.exec(`
      UPDATE interruption_events
      SET data_kind = CASE WHEN is_demo = 1 THEN 'demo' ELSE data_kind END;
      CREATE INDEX IF NOT EXISTS idx_interruptions_data_kind ON interruption_events(data_kind);
      INSERT OR IGNORE INTO schema_migrations(version) VALUES (3);
    `);
  }

  prepareStatements() {
    this.insertStatement = this.database.prepare(`
      INSERT OR IGNORE INTO interruption_events (
        id, external_id, company, business, interrupted_at, restored_at,
        source, is_demo, data_kind, import_batch_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  seedDemoEventsIfEmpty() {
    const count = Number(this.database.prepare("SELECT COUNT(*) AS count FROM interruption_events").get().count);
    if (count > 0) return;
    const demoEvents = [
      ["demo-jinghai-1", "静海", "重载业务区TOP30", "2025-06-09"],
      ["demo-jinghai-2", "静海", "重载业务区TOP30", "2025-10-09"],
      ["demo-jinghai-3", "静海", "重载业务区TOP30", "2026-01-09"],
      ["demo-jinnan-1", "津南", "一干保护-离开工业园", "2024-09-14"],
      ["demo-jinnan-2", "津南", "一干保护-离开工业园", "2025-01-14"],
      ["demo-beichen-1", "北辰", "重要集客专线", "2026-01-12"]
    ];
    withTransaction(this.database, () => {
      for (const [externalId, company, business, interruptedAt] of demoEvents) {
        const item = normalizeEvent({ externalId, company, business, interruptedAt, source: DEMO_SOURCE, isDemo: true });
        this.insertStatement.run(
          item.id, item.externalId, item.company, item.business, item.interruptedAt,
          item.restoredAt, item.source, item.isDemo, item.dataKind, null
        );
      }
    });
  }

  validateEvents(rawEvents, dataKind = "real") {
    return rawEvents.map((item, index) => normalizeEvent({ ...item, dataKind }, index + 2));
  }

  importEvents(rawEvents, { fileName = "", dryRun = false, dataKind = "real" } = {}) {
    const events = this.validateEvents(rawEvents, dataKind);
    if (dryRun) return { total: events.length, imported: 0, skipped: 0, validated: events.length, dryRun: true };
    const batchId = crypto.randomUUID();
    return withTransaction(this.database, () => {
      this.database.prepare(`
        INSERT INTO interruption_import_batches (id, file_name, total_count)
        VALUES (?, ?, ?)
      `).run(batchId, String(fileName || ""), events.length);
      let imported = 0;
      for (const item of events) {
        const result = this.insertStatement.run(
          item.id, item.externalId, item.company, item.business, item.interruptedAt,
          item.restoredAt, item.source, item.isDemo, item.dataKind, batchId
        );
        imported += Number(result.changes);
      }
      const skipped = events.length - imported;
      this.database.prepare(`
        UPDATE interruption_import_batches
        SET imported_count = ?, skipped_count = ?
        WHERE id = ?
      `).run(imported, skipped, batchId);
      return { batchId, total: events.length, imported, skipped, validated: events.length, dryRun: false };
    });
  }

  summary(filters = {}) {
    const kindCounts = Object.fromEntries(this.database.prepare(`
      SELECT data_kind AS kind, COUNT(*) AS count
      FROM interruption_events
      GROUP BY data_kind
    `).all().map((row) => [row.kind, Number(row.count)]));
    const mode = kindCounts.real > 0 ? "real" : (kindCounts.test > 0 ? "test" : "demo");
    const clauses = ["data_kind = ?"];
    const parameters = [mode];
    const company = String(filters.company || "").trim();
    if (company && company !== "全部") {
      clauses.push("company = ?");
      parameters.push(company);
    }
    const business = String(filters.business || filters.businessLevel || "").trim();
    if (business && business !== "全部") {
      clauses.push("business LIKE ?");
      parameters.push(`%${business}%`);
    }
    const where = clauses.join(" AND ");
    const items = this.database.prepare(`
      SELECT
        company,
        business,
        COUNT(*) AS interrupted,
        SUBSTR(MAX(interrupted_at), 1, 10) AS lastDate,
        GROUP_CONCAT(DISTINCT source) AS source
      FROM interruption_events
      WHERE ${where}
      GROUP BY company, business
      ORDER BY lastDate DESC, company, business
    `).all(...parameters).map((row) => ({ ...row, interrupted: Number(row.interrupted) }));
    const totalEvents = Number(this.database.prepare(
      `SELECT COUNT(*) AS count FROM interruption_events WHERE ${where}`
    ).get(...parameters).count);
    return { mode, items, totalEvents };
  }

  close() {
    this.database.close();
  }
}

module.exports = { InterruptionRepository, DEMO_SOURCE, TEST_SOURCE, normalizeDateTime, normalizeEvent };
