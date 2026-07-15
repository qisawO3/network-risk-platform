const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const { riskFields } = require("./risk-fields");

const apiKeys = riskFields.map(([key]) => key);
const columns = riskFields.map(([, , column]) => column);
const selectColumns = [
  "id",
  ...riskFields.map(([key, , column]) => `${column} AS ${key}`),
  "source_url AS sourceUrl",
  "workflow_stage AS workflowStage",
  "reviewed_by AS reviewedBy",
  "reviewed_at AS reviewedAt"
].join(", ");

const workflowStages = new Set(["radar_pending", "radar_approved", "detail"]);

function isRadarSource(source) {
  return ["隐患雷达", "天津市公安局交管通知公告"].includes(String(source || "").trim());
}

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

function normalizeRisk(raw = {}) {
  const item = Object.fromEntries(apiKeys.map((key) => [key, String(raw[key] ?? "").trim()]));
  item.id = String(raw.id || crypto.randomUUID());
  item.sourceUrl = raw.sourceUrl ? String(raw.sourceUrl).trim() : null;
  const requestedStage = String(raw.workflowStage || "").trim();
  item.workflowStage = workflowStages.has(requestedStage)
    ? requestedStage
    : (isRadarSource(item.source) ? "radar_pending" : "detail");
  item.reviewedBy = String(raw.reviewedBy || "").trim();
  item.reviewedAt = String(raw.reviewedAt || "").trim();
  return item;
}

class RiskRepository {
  constructor({ databasePath, legacyJsonPath }) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.databasePath = databasePath;
    this.database = new DatabaseSync(databasePath);
    fs.chmodSync(databasePath, 0o600);
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.applyMigrations();
    this.prepareStatements();
    this.migrationResult = this.importLegacyJsonIfEmpty(legacyJsonPath);
  }

  applyMigrations() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS risks (
        id TEXT PRIMARY KEY,
        company TEXT NOT NULL DEFAULT '',
        start_date TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        construction_info TEXT NOT NULL DEFAULT '',
        route TEXT NOT NULL DEFAULT '',
        construction_type TEXT NOT NULL DEFAULT '',
        business_level TEXT NOT NULL DEFAULT '',
        customer_impact TEXT NOT NULL DEFAULT '',
        access_impact TEXT NOT NULL DEFAULT '',
        backbone_impact TEXT NOT NULL DEFAULT '',
        contact TEXT NOT NULL DEFAULT '',
        risk_level TEXT NOT NULL DEFAULT '',
        measure TEXT NOT NULL DEFAULT '',
        resolved TEXT NOT NULL DEFAULT '',
        resolved_at TEXT NOT NULL DEFAULT '',
        pipe_task TEXT NOT NULL DEFAULT '',
        pipe_result TEXT NOT NULL DEFAULT '',
        owner TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '',
        detail_business TEXT NOT NULL DEFAULT '',
        mobile_pipe_impact TEXT NOT NULL DEFAULT '',
        source_url TEXT,
        workflow_stage TEXT NOT NULL DEFAULT 'detail',
        reviewed_by TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT NOT NULL DEFAULT '',
        system_created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        system_modified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_risks_source_url
        ON risks(source_url) WHERE source_url IS NOT NULL AND source_url <> '';
      CREATE INDEX IF NOT EXISTS idx_risks_company ON risks(company);
      CREATE INDEX IF NOT EXISTS idx_risks_source ON risks(source);
      CREATE INDEX IF NOT EXISTS idx_risks_resolved ON risks(resolved);
      CREATE INDEX IF NOT EXISTS idx_risks_start_date ON risks(start_date);
      CREATE INDEX IF NOT EXISTS idx_risks_updated_at ON risks(updated_at);

      INSERT OR IGNORE INTO schema_migrations(version) VALUES (1);
    `);

    const existingColumns = new Set(this.database.prepare("PRAGMA table_info(risks)").all().map((row) => row.name));
    if (!existingColumns.has("workflow_stage")) {
      this.database.exec("ALTER TABLE risks ADD COLUMN workflow_stage TEXT NOT NULL DEFAULT 'detail'");
      this.database.exec(`
        UPDATE risks
        SET workflow_stage = 'radar_pending'
        WHERE source IN ('隐患雷达', '天津市公安局交管通知公告')
      `);
    }
    if (!existingColumns.has("reviewed_by")) {
      this.database.exec("ALTER TABLE risks ADD COLUMN reviewed_by TEXT NOT NULL DEFAULT ''");
    }
    if (!existingColumns.has("reviewed_at")) {
      this.database.exec("ALTER TABLE risks ADD COLUMN reviewed_at TEXT NOT NULL DEFAULT ''");
    }
    this.database.exec(`
      CREATE INDEX IF NOT EXISTS idx_risks_workflow_stage ON risks(workflow_stage);
      INSERT OR IGNORE INTO schema_migrations(version) VALUES (5);
    `);
  }

  prepareStatements() {
    const placeholders = ["?", ...columns.map(() => "?"), "?", "?", "?", "?"].join(", ");
    this.insertStatement = this.database.prepare(`
      INSERT INTO risks (id, ${columns.join(", ")}, source_url, workflow_stage, reviewed_by, reviewed_at)
      VALUES (${placeholders})
    `);
    this.countStatement = this.database.prepare("SELECT COUNT(*) AS count FROM risks");
  }

  insertPrepared(raw) {
    const item = normalizeRisk(raw);
    this.insertStatement.run(
      item.id,
      ...apiKeys.map((key) => item[key]),
      item.sourceUrl,
      item.workflowStage,
      item.reviewedBy,
      item.reviewedAt
    );
    return item;
  }

  importLegacyJsonIfEmpty(legacyJsonPath) {
    const existing = Number(this.countStatement.get().count);
    if (existing > 0 || !legacyJsonPath || !fs.existsSync(legacyJsonPath)) {
      return { imported: 0, skipped: true };
    }
    const items = JSON.parse(fs.readFileSync(legacyJsonPath, "utf8"));
    withTransaction(this.database, () => {
      for (const item of items) this.insertPrepared(item);
    });
    return { imported: items.length, skipped: false };
  }

  list(filters = {}) {
    const clauses = [];
    const parameters = [];
    const exactFilters = {
      company: "company",
      source: "source",
      resolved: "resolved",
      mobilePipeImpact: "mobile_pipe_impact"
    };
    for (const [key, column] of Object.entries(exactFilters)) {
      const value = String(filters[key] || "").trim();
      if (value && value !== "全部") {
        clauses.push(`${column} = ?`);
        parameters.push(value);
      }
    }
    const businessLevel = String(filters.businessLevel || "").trim();
    if (businessLevel && businessLevel !== "全部") {
      clauses.push("business_level LIKE ?");
      parameters.push(`%${businessLevel}%`);
    }
    const pipeTask = String(filters.pipeTask || "").trim();
    if (pipeTask) {
      clauses.push("pipe_task LIKE ?");
      parameters.push(`%${pipeTask}%`);
    }
    const view = String(filters.view || "").trim();
    if (view === "radar") {
      clauses.push("workflow_stage IN ('radar_pending', 'radar_approved')");
    } else if (view === "detail") {
      clauses.push("workflow_stage IN ('detail', 'radar_approved')");
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const statement = this.database.prepare(`
      SELECT ${selectColumns}
      FROM risks${where}
      ORDER BY updated_at DESC, system_created_at DESC, rowid DESC
    `);
    return statement.all(...parameters).map((row) => ({ ...row }));
  }

  create(raw) {
    return this.insertPrepared(raw);
  }

  createMany(items) {
    return withTransaction(this.database, () => items.map((item) => this.insertPrepared(item)));
  }

  getById(id) {
    const row = this.database.prepare(`SELECT ${selectColumns} FROM risks WHERE id = ?`).get(String(id));
    return row ? { ...row } : null;
  }

  approveRadar(id, raw, reviewer) {
    const current = this.getById(id);
    if (!current) throw new Error("雷达记录不存在。");
    if (current.workflowStage !== "radar_pending") throw new Error("该雷达记录已经审核，不能重复确认。");
    const item = normalizeRisk({ ...current, ...raw, id: current.id, sourceUrl: current.sourceUrl, workflowStage: "radar_approved" });
    item.reviewedBy = String(reviewer || "").trim();
    item.reviewedAt = new Date().toISOString();
    return withTransaction(this.database, () => {
      const assignments = columns.map((column) => `${column} = ?`).join(", ");
      this.database.prepare(`
        UPDATE risks
        SET ${assignments}, workflow_stage = 'radar_approved', reviewed_by = ?, reviewed_at = ?,
            system_modified_at = CURRENT_TIMESTAMP
        WHERE id = ? AND workflow_stage = 'radar_pending'
      `).run(...apiKeys.map((key) => item[key]), item.reviewedBy, item.reviewedAt, item.id);
      return this.getById(item.id);
    });
  }

  deleteByIds(ids) {
    const cleanIds = [...new Set(ids.map(String).filter(Boolean))];
    if (!cleanIds.length) return 0;
    const placeholders = cleanIds.map(() => "?").join(", ");
    return Number(this.database.prepare(`DELETE FROM risks WHERE id IN (${placeholders})`).run(...cleanIds).changes);
  }

  replaceRadarSources(sources, items) {
    const cleanSources = [...new Set(sources.map(String).filter(Boolean))];
    return withTransaction(this.database, () => {
      if (cleanSources.length) {
        const placeholders = cleanSources.map(() => "?").join(", ");
        this.database.prepare(`
          DELETE FROM risks
          WHERE workflow_stage = 'radar_pending' AND source IN (${placeholders})
        `).run(...cleanSources);
      }
      const inserted = [];
      for (const raw of items) {
        const item = normalizeRisk({ ...raw, workflowStage: "radar_pending" });
        const duplicate = item.sourceUrl
          ? this.database.prepare("SELECT id FROM risks WHERE source_url = ?").get(item.sourceUrl)
          : this.database.prepare(`
              SELECT id FROM risks
              WHERE workflow_stage = 'radar_approved' AND source = ? AND start_date = ?
                AND route = ? AND construction_info = ?
            `).get(item.source, item.startDate, item.route, item.constructionInfo);
        if (!duplicate) inserted.push(this.insertPrepared(item));
      }
      return inserted;
    });
  }

  count() {
    return Number(this.countStatement.get().count);
  }

  close() {
    this.database.close();
  }
}

module.exports = { RiskRepository, normalizeRisk };
