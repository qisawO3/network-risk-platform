const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { RiskRepository } = require("../lib/risk-repository");
const { InterruptionRepository } = require("../lib/interruption-repository");

function createRepository() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "interruption-db-test-"));
  const databasePath = path.join(directory, "risk.db");
  const riskRepository = new RiskRepository({ databasePath });
  riskRepository.close();
  return new InterruptionRepository({ databasePath });
}

function realEvent(overrides = {}) {
  return {
    externalId: "TJ-2026-001",
    company: "城一",
    business: "家客",
    interruptedAt: "2026-07-15 08:30:00",
    restoredAt: "2026-07-15 09:10:00",
    source: "综合网管",
    ...overrides
  };
}

test("首次创建演示事件并按事件汇总", () => {
  const repository = createRepository();
  const result = repository.summary();
  assert.equal(result.mode, "demo");
  assert.equal(result.totalEvents, 6);
  assert.equal(result.items.length, 3);
  assert.deepEqual(
    result.items.find((item) => item.company === "静海"),
    {
      company: "静海",
      business: "重载业务区TOP30",
      interrupted: 3,
      lastDate: "2026-01-09",
      source: "系统演示数据"
    }
  );
  repository.close();
});

test("真实数据导入后隐藏演示数据，并按来源事件编号去重", () => {
  const repository = createRepository();
  const imported = repository.importEvents([
    realEvent(),
    realEvent(),
    realEvent({ externalId: "TJ-2026-002", interruptedAt: "2026-07-16", restoredAt: "" })
  ], { fileName: "history.csv" });
  assert.equal(imported.total, 3);
  assert.equal(imported.imported, 2);
  assert.equal(imported.skipped, 1);

  const result = repository.summary({ company: "城一", business: "家客" });
  assert.equal(result.mode, "real");
  assert.equal(result.totalEvents, 2);
  assert.equal(result.items[0].interrupted, 2);
  assert.equal(result.items[0].lastDate, "2026-07-16");
  repository.close();
});

test("测试数据优先于演示数据，真实数据优先于测试数据", () => {
  const repository = createRepository();
  repository.importEvents([realEvent({ source: "功能测试数据" })], { dataKind: "test" });
  assert.equal(repository.summary().mode, "test");
  assert.equal(repository.summary().totalEvents, 1);

  repository.importEvents([realEvent({ externalId: "REAL-001", source: "综合网管" })]);
  assert.equal(repository.summary().mode, "real");
  assert.equal(repository.summary().totalEvents, 1);
  repository.close();
});

test("无效日期或恢复时间早于中断时间时整批拒绝", () => {
  const repository = createRepository();
  assert.throws(
    () => repository.importEvents([realEvent(), realEvent({ externalId: "bad", interruptedAt: "明天" })]),
    /第 3 行日期格式不正确/
  );
  assert.throws(
    () => repository.importEvents([realEvent({ restoredAt: "2026-07-14" })]),
    /恢复时间不能早于中断时间/
  );
  assert.equal(repository.summary().mode, "demo");
  repository.close();
});
