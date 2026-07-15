const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { RiskRepository } = require("../lib/risk-repository");

function sampleRisk(overrides = {}) {
  return {
    id: overrides.id,
    company: "城一",
    startDate: "2026-07-15",
    source: "分公司上报",
    constructionInfo: "道路施工",
    route: "测试路",
    constructionType: "市政施工",
    businessLevel: "家客",
    customerImpact: "待确认",
    accessImpact: "否",
    backboneImpact: "否",
    contact: "",
    riskLevel: "中",
    measure: "现场盯防",
    resolved: "未消除",
    resolvedAt: "",
    pipeTask: "",
    pipeResult: "",
    owner: "Admin",
    updatedAt: "2026-07-15",
    detailBusiness: "",
    mobilePipeImpact: "是",
    ...overrides
  };
}

test("首次启动迁移 JSON，并支持查询、新增和删除", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "risk-db-test-"));
  const databasePath = path.join(directory, "risk.db");
  const legacyJsonPath = path.join(directory, "risks.json");
  fs.writeFileSync(legacyJsonPath, JSON.stringify([
    sampleRisk({ id: "legacy-1" }),
    sampleRisk({ id: "legacy-2", company: "城二", businessLevel: "接入层" })
  ]));

  const repository = new RiskRepository({ databasePath, legacyJsonPath });
  assert.deepEqual(repository.migrationResult, { imported: 2, skipped: false });
  assert.equal(repository.count(), 2);
  assert.equal(repository.list({ view: "detail" }).length, 2);
  assert.equal(repository.list({ view: "radar" }).length, 0);
  assert.equal(repository.list({ company: "城二" }).length, 1);
  assert.equal(repository.list({ businessLevel: "接入层" })[0].id, "legacy-2");

  const created = repository.create(sampleRisk({ company: "城三", route: "新建路" }));
  assert.ok(created.id);
  assert.equal(repository.count(), 3);
  assert.equal(repository.deleteByIds([created.id]), 1);
  assert.equal(repository.count(), 2);
  repository.close();

  const reopened = new RiskRepository({ databasePath, legacyJsonPath });
  assert.deepEqual(reopened.migrationResult, { imported: 0, skipped: true });
  assert.equal(reopened.count(), 2);
  reopened.close();
});

test("雷达待确认与详情隔离，审核后联动且再次采集不会覆盖", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "risk-db-radar-test-"));
  const repository = new RiskRepository({
    databasePath: path.join(directory, "risk.db"),
    legacyJsonPath: path.join(directory, "missing.json")
  });
  repository.create(sampleRisk({ id: "manual", source: "分公司上报" }));
  repository.create(sampleRisk({ id: "old-radar", source: "隐患雷达" }));

  repository.replaceRadarSources(
    ["隐患雷达", "天津市公安局交管通知公告"],
    [sampleRisk({ id: "new-radar", source: "天津市公安局交管通知公告", sourceUrl: "https://example.test/1" })]
  );

  assert.equal(repository.count(), 2);
  assert.equal(repository.list({ source: "分公司上报" })[0].id, "manual");
  assert.equal(repository.list({ view: "radar" })[0].id, "new-radar");
  assert.equal(repository.list({ view: "detail" }).length, 1);

  const approved = repository.approveRadar("new-radar", sampleRisk({
    id: "new-radar",
    source: "天津市公安局交管通知公告",
    sourceUrl: "https://example.test/1",
    owner: "审核员"
  }), "Admin");
  assert.equal(approved.workflowStage, "radar_approved");
  assert.equal(approved.reviewedBy, "Admin");
  assert.equal(repository.list({ view: "detail" }).length, 2);

  const inserted = repository.replaceRadarSources(
    ["隐患雷达", "天津市公安局交管通知公告"],
    [
      sampleRisk({ id: "duplicate", source: "天津市公安局交管通知公告", sourceUrl: "https://example.test/1" }),
      sampleRisk({ id: "new-pending", source: "天津市公安局交管通知公告", sourceUrl: "https://example.test/2" })
    ]
  );
  assert.equal(inserted.length, 1);
  assert.equal(repository.getById("new-radar").owner, "审核员");
  assert.equal(repository.list({ view: "radar" }).length, 2);
  assert.equal(repository.list({ view: "detail" }).length, 2);
  repository.close();
});
