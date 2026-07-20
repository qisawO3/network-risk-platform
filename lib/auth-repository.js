const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const ROLES = new Set(["admin", "maintainer"]);
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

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

function hashPassword(password, salt = crypto.randomBytes(16).toString("base64")) {
  const hash = crypto.scryptSync(String(password), salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  }).toString("base64");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const actual = Buffer.from(hashPassword(password, salt).hash, "base64");
  const expected = Buffer.from(expectedHash, "base64");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function validatePassword(password) {
  const value = String(password || "");
  const categories = [/[a-z]/.test(value), /[A-Z]/.test(value), /\d/.test(value), /[^A-Za-z0-9]/.test(value)]
    .filter(Boolean).length;
  if (value.length < 10 || categories < 3) {
    throw new Error("密码至少 10 位，并包含大写字母、小写字母、数字、特殊字符中的至少三类。");
  }
  return value;
}

function validateUsername(username) {
  const value = String(username || "").trim();
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(value)) {
    throw new Error("账号需为 3 至 32 位，只能包含字母、数字、点、下划线或短横线。");
  }
  return value;
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    phone: row.phone || "",
    workUnit: row.work_unit || "",
    role: row.role,
    isActive: Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

class AuthRepository {
  constructor({ databasePath, initialAdminPassword, seedInitialAdmin = true }) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    fs.chmodSync(databasePath, 0o600);
    this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec("PRAGMA synchronous = NORMAL");
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    this.applyMigration();
    if (seedInitialAdmin) this.seedInitialAdmin(initialAdminPassword);
    this.cleanupExpiredSessions();
  }

  applyMigration() {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        display_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        work_unit TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL CHECK (role IN ('admin', 'maintainer')),
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        password_changed_at TEXT,
        FOREIGN KEY(created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        ip_address TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TEXT NOT NULL,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        username TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL DEFAULT '',
        entity_id TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '{}',
        ip_address TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON auth_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON auth_sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);
      INSERT OR IGNORE INTO schema_migrations(version) VALUES (4);
    `);

    const userColumns = new Set(this.database.prepare("PRAGMA table_info(users)").all().map((row) => row.name));
    if (!userColumns.has("phone")) {
      this.database.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
    }
    if (!userColumns.has("work_unit")) {
      this.database.exec("ALTER TABLE users ADD COLUMN work_unit TEXT NOT NULL DEFAULT ''");
    }
    this.database.exec("INSERT OR IGNORE INTO schema_migrations(version) VALUES (6)");
  }

  seedInitialAdmin(initialAdminPassword) {
    const count = Number(this.database.prepare("SELECT COUNT(*) AS count FROM users").get().count);
    if (count > 0) return;
    const password = validatePassword(initialAdminPassword || "Admin@2026!");
    const credentials = hashPassword(password);
    this.database.prepare(`
      INSERT INTO users (
        id, username, display_name, role, password_hash, password_salt,
        must_change_password, is_active
      ) VALUES (?, 'Admin', '系统管理员', 'admin', ?, ?, 1, 1)
    `).run(crypto.randomUUID(), credentials.hash, credentials.salt);
  }

  audit({ userId = null, username = "", action, entityType = "", entityId = "", details = {}, ip = "" }) {
    this.database.prepare(`
      INSERT INTO audit_logs (
        id, user_id, username, action, entity_type, entity_id, details_json, ip_address
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(), userId, String(username || ""), String(action), String(entityType),
      String(entityId || ""), JSON.stringify(details || {}), String(ip || "")
    );
  }

  listUsers() {
    return this.database.prepare(`
      SELECT id, username, display_name, phone, work_unit, role, is_active, must_change_password, created_at, updated_at
      FROM users
      ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, username COLLATE NOCASE
    `).all().map(publicUser);
  }

  createUser(raw, actor = {}) {
    const username = validateUsername(raw.username);
    const displayName = String(raw.displayName || "").trim();
    if (!displayName) throw new Error("姓名不能为空。");
    const phone = String(raw.phone || "").trim();
    const workUnit = String(raw.workUnit || "").trim();
    if (phone.length > 50) throw new Error("电话号码不能超过 50 个字符。");
    if (workUnit.length > 100) throw new Error("工作单位不能超过 100 个字符。");
    const role = String(raw.role || "maintainer");
    if (!ROLES.has(role)) throw new Error("用户角色不正确。");
    const credentials = hashPassword(validatePassword(raw.password));
    const id = crypto.randomUUID();
    try {
      withTransaction(this.database, () => {
        this.database.prepare(`
          INSERT INTO users (
            id, username, display_name, phone, work_unit, role, password_hash, password_salt,
            must_change_password, is_active, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)
        `).run(id, username, displayName, phone, workUnit, role, credentials.hash, credentials.salt, actor.userId || null);
        this.audit({
          userId: actor.userId,
          username: actor.username,
          action: "user.create",
          entityType: "user",
          entityId: id,
          details: { createdUsername: username, role },
          ip: actor.ip
        });
      });
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new Error("该账号已经存在。");
      throw error;
    }
    return this.listUsers().find((user) => user.id === id);
  }

  deleteUser(userId, actor = {}) {
    const user = this.database.prepare("SELECT * FROM users WHERE id = ?").get(String(userId));
    if (!user) throw new Error("用户不存在。");
    if (user.id === actor.userId) throw new Error("不能删除当前登录用户。");
    if (user.role === "admin") {
      const adminCount = Number(this.database.prepare(
        "SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1"
      ).get().count);
      if (adminCount <= 1) throw new Error("系统必须至少保留一个管理员。");
    }
    withTransaction(this.database, () => {
      this.database.prepare("DELETE FROM users WHERE id = ?").run(user.id);
      this.audit({
        userId: actor.userId,
        username: actor.username,
        action: "user.delete",
        entityType: "user",
        entityId: user.id,
        details: { deletedUsername: user.username, role: user.role },
        ip: actor.ip
      });
    });
    return publicUser(user);
  }

  verifyCredentials(username, password) {
    const row = this.database.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(String(username || "").trim());
    if (!row || !row.is_active || !verifyPassword(password, row.password_salt, row.password_hash)) return null;
    return publicUser(row);
  }

  createSession(userId, { ip = "", userAgent = "" } = {}) {
    const token = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    this.database.prepare(`
      INSERT INTO auth_sessions (
        token_hash, user_id, csrf_token, ip_address, user_agent, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(tokenHash(token), userId, csrfToken, String(ip), String(userAgent).slice(0, 500), expiresAt);
    return { token, csrfToken, expiresAt };
  }

  getSession(token) {
    if (!token) return null;
    const row = this.database.prepare(`
      SELECT
        s.token_hash, s.csrf_token, s.expires_at,
        u.id, u.username, u.display_name, u.phone, u.work_unit, u.role, u.is_active,
        u.must_change_password, u.created_at, u.updated_at
      FROM auth_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
    `).get(tokenHash(token), new Date().toISOString());
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      user: publicUser(row)
    };
  }

  revokeSession(token) {
    if (!token) return 0;
    return Number(this.database.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(tokenHash(token)).changes);
  }

  cleanupExpiredSessions() {
    return Number(this.database.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(new Date().toISOString()).changes);
  }

  changePassword(userId, currentPassword, newPassword) {
    const row = this.database.prepare("SELECT * FROM users WHERE id = ?").get(String(userId));
    if (!row || !verifyPassword(currentPassword, row.password_salt, row.password_hash)) {
      throw new Error("当前密码不正确。");
    }
    if (verifyPassword(newPassword, row.password_salt, row.password_hash)) {
      throw new Error("新密码不能与当前密码相同。");
    }
    const credentials = hashPassword(validatePassword(newPassword));
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare(`
        UPDATE users
        SET password_hash = ?, password_salt = ?, must_change_password = 0,
            password_changed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(credentials.hash, credentials.salt, row.id);
      this.database.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(row.id);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    this.audit({
      userId: row.id,
      username: row.username,
      action: "password.change",
      entityType: "user",
      entityId: row.id
    });
    return this.verifyCredentials(row.username, newPassword);
  }

  resetPassword(username, temporaryPassword, actor = {}) {
    const row = this.database.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
      .get(String(username || "").trim());
    if (!row || !row.is_active) throw new Error("用户不存在或已停用。");
    const credentials = hashPassword(validatePassword(temporaryPassword));
    withTransaction(this.database, () => {
      this.database.prepare(`
        UPDATE users
        SET password_hash = ?, password_salt = ?, must_change_password = 1,
            password_changed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(credentials.hash, credentials.salt, row.id);
      this.database.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(row.id);
      this.audit({
        userId: row.id,
        username: actor.username || "local-recovery",
        action: "password.reset",
        entityType: "user",
        entityId: row.id,
        details: { resetUsername: row.username, requiresPasswordChange: true }
      });
    });
    return this.listUsers().find((user) => user.id === row.id);
  }

  close() {
    this.database.close();
  }
}

module.exports = {
  AuthRepository,
  ROLES,
  hashPassword,
  verifyPassword,
  validatePassword,
  validateUsername,
  tokenHash
};
