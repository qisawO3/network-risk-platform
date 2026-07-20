const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { RiskRepository } = require("../lib/risk-repository");
const { AuthRepository, tokenHash } = require("../lib/auth-repository");

function createRepository() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "auth-db-test-"));
  const databasePath = path.join(directory, "risk.db");
  const riskRepository = new RiskRepository({ databasePath });
  riskRepository.close();
  return new AuthRepository({ databasePath, initialAdminPassword: "Admin@Test2026" });
}

test("初始管理员使用哈希密码并要求首次改密", () => {
  const repository = createRepository();
  const admin = repository.verifyCredentials("admin", "Admin@Test2026");
  assert.equal(admin.username, "Admin");
  assert.equal(admin.role, "admin");
  assert.equal(admin.mustChangePassword, true);
  const stored = repository.database.prepare("SELECT password_hash FROM users WHERE id = ?").get(admin.id);
  assert.notEqual(stored.password_hash, "Admin@Test2026");
  assert.equal(repository.verifyCredentials("Admin", "wrong"), null);
  repository.close();
});

test("管理员可创建用户，重复账号和弱密码会被拒绝", () => {
  const repository = createRepository();
  const admin = repository.verifyCredentials("Admin", "Admin@Test2026");
  const maintainer = repository.createUser({
    username: "maintainer01",
    displayName: "维护人员一",
    phone: "022-12345678-801",
    workUnit: "天津网络维护中心",
    role: "maintainer",
    password: "Maintain@Test1"
  }, { userId: admin.id, username: admin.username });
  assert.equal(maintainer.role, "maintainer");
  assert.equal(maintainer.phone, "022-12345678-801");
  assert.equal(maintainer.workUnit, "天津网络维护中心");
  assert.equal(repository.verifyCredentials("MAINTAINER01", "Maintain@Test1").id, maintainer.id);
  assert.throws(() => repository.createUser({
    username: "maintainer01",
    displayName: "重复用户",
    role: "maintainer",
    password: "Maintain@Test2"
  }, { userId: admin.id }), /已经存在/);
  assert.throws(() => repository.createUser({
    username: "weak-user",
    displayName: "弱密码",
    role: "maintainer",
    password: "123456"
  }, { userId: admin.id }), /密码至少 10 位/);
  repository.close();
});

test("会话仅保存令牌摘要，改密后旧会话和旧密码失效", () => {
  const repository = createRepository();
  const admin = repository.verifyCredentials("Admin", "Admin@Test2026");
  const session = repository.createSession(admin.id, { ip: "127.0.0.1", userAgent: "test" });
  const stored = repository.database.prepare("SELECT token_hash FROM auth_sessions").get();
  assert.equal(stored.token_hash, tokenHash(session.token));
  assert.notEqual(stored.token_hash, session.token);
  assert.equal(repository.getSession(session.token).csrfToken, session.csrfToken);

  const changed = repository.changePassword(admin.id, "Admin@Test2026", "Changed@Test2026");
  assert.equal(changed.mustChangePassword, false);
  assert.equal(repository.getSession(session.token), null);
  assert.equal(repository.verifyCredentials("Admin", "Admin@Test2026"), null);
  assert.ok(repository.verifyCredentials("Admin", "Changed@Test2026"));
  repository.close();
});

test("本机恢复可重置密码、撤销会话并要求再次改密", () => {
  const repository = createRepository();
  const admin = repository.verifyCredentials("Admin", "Admin@Test2026");
  const session = repository.createSession(admin.id);

  assert.throws(() => repository.resetPassword("missing", "Recovery@Test2026"), /不存在或已停用/);
  assert.throws(() => repository.resetPassword("Admin", "weak"), /密码至少 10 位/);
  assert.equal(repository.getSession(session.token).user.username, "Admin");

  const reset = repository.resetPassword("Admin", "Recovery@Test2026");
  assert.equal(reset.mustChangePassword, true);
  assert.equal(repository.verifyCredentials("Admin", "Admin@Test2026"), null);
  assert.equal(repository.verifyCredentials("Admin", "Recovery@Test2026").username, "Admin");
  assert.equal(repository.getSession(session.token), null);
  const audit = repository.database.prepare("SELECT action, username FROM audit_logs WHERE action = 'password.reset'").get();
  assert.equal(audit.action, "password.reset");
  assert.equal(audit.username, "local-recovery");
  repository.close();
});

test("本机恢复不会在空数据库中自动创建管理员", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "network-risk-auth-recovery-"));
  const databasePath = path.join(directory, "recovery.db");
  const riskRepository = new RiskRepository({ databasePath });
  riskRepository.close();
  const repository = new AuthRepository({
    databasePath,
    seedInitialAdmin: false
  });
  assert.equal(repository.listUsers().length, 0);
  assert.throws(() => repository.resetPassword("Admin", "Recovery@Test2026"), /不存在或已停用/);
  assert.equal(repository.listUsers().length, 0);
  repository.close();
});

test("不能删除自己或最后一个管理员，用户操作写入审计日志", () => {
  const repository = createRepository();
  const admin = repository.verifyCredentials("Admin", "Admin@Test2026");
  assert.throws(() => repository.deleteUser(admin.id, { userId: admin.id }), /不能删除当前登录用户/);

  const secondAdmin = repository.createUser({
    username: "admin02",
    displayName: "第二管理员",
    role: "admin",
    password: "Second@Admin2"
  }, { userId: admin.id, username: admin.username });
  const maintainer = repository.createUser({
    username: "worker01",
    displayName: "维护人员",
    role: "maintainer",
    password: "Worker@Test1"
  }, { userId: admin.id, username: admin.username });
  repository.deleteUser(maintainer.id, { userId: admin.id, username: admin.username });
  repository.deleteUser(admin.id, { userId: secondAdmin.id, username: secondAdmin.username });
  assert.throws(() => repository.deleteUser(secondAdmin.id, { userId: "nobody" }), /至少保留一个管理员/);
  const audits = Number(repository.database.prepare("SELECT COUNT(*) AS count FROM audit_logs").get().count);
  assert.equal(audits, 4);
  repository.close();
});
