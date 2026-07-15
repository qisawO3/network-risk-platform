const { riskFields } = require("../lib/risk-fields");

const baseUrl = process.env.BASE_URL || "http://127.0.0.1:3000";
const marker = `数据库接口测试-${Date.now()}`;
const createdIds = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : await response.text();
  return { response, body };
}

async function deleteCreated() {
  if (!createdIds.length) return;
  await request("/api/risks", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids: createdIds })
  });
}

async function main() {
  const statusBefore = await request("/api/config/status");
  assert(statusBefore.response.ok, "状态接口不可用");
  assert(statusBefore.body.database === "sqlite", "服务尚未切换到 SQLite");
  const countBefore = statusBefore.body.riskCount;
  const interruptionCountBefore = statusBefore.body.interruptionEventCount;

  const history = await request("/api/history");
  assert(history.response.ok && Array.isArray(history.body.items), "历史中断查询接口失败");
  assert(["demo", "real"].includes(history.body.mode), "历史中断数据状态无效");
  const historyTemplate = await request("/api/history/template");
  assert(historyTemplate.response.ok && historyTemplate.body.includes("事件编号"), "历史中断模板下载失败");
  const historyCsv = [
    "事件编号,分公司,影响业务,中断时间,恢复时间,数据来源",
    `SMOKE-${Date.now()},城一,家客,2026-07-15 08:00:00,2026-07-15 09:00:00,接口测试`
  ].join("\n");
  const historyValidation = await request("/api/history/import?dryRun=1", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8", "x-file-name": "smoke.csv" },
    body: historyCsv
  });
  assert(historyValidation.response.ok && historyValidation.body.validated === 1, "历史中断导入校验失败");

  const invalid = await request("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}"
  });
  assert(invalid.response.status === 400, "不完整数据未被后端拦截");

  const payload = {
    company: "城一",
    startDate: "2026-07-15",
    source: "分公司上报",
    constructionInfo: marker,
    route: "接口测试路",
    constructionType: "市政施工",
    businessLevel: "家客",
    customerImpact: "待确认",
    accessImpact: "否",
    backboneImpact: "否",
    riskLevel: "中",
    resolved: "未消除",
    owner: "Admin"
  };
  const created = await request("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  assert(created.response.status === 201, "新增接口失败");
  createdIds.push(created.body.item.id);

  const exportResult = await request("/api/export?company=城一");
  assert(exportResult.response.ok && exportResult.body.includes(marker), "导出结果未包含新增记录");

  const labels = riskFields.map(([, label]) => label);
  const importedMarker = `${marker}-CSV`;
  const values = riskFields.map(([key]) => ({
    company: "城二",
    startDate: "2026-07-15",
    source: "分公司上报",
    constructionInfo: importedMarker,
    route: "CSV测试路",
    constructionType: "市政施工",
    businessLevel: "接入层",
    customerImpact: "否",
    accessImpact: "待确认",
    backboneImpact: "否",
    riskLevel: "低",
    resolved: "未消除",
    owner: "Admin"
  }[key] || ""));
  const imported = await request("/api/import", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body: `${labels.join(",")}\n${values.join(",")}`
  });
  assert(imported.response.ok && imported.body.imported === 1, "CSV 导入失败");

  const listAfterImport = await request("/api/risks");
  const importedItem = listAfterImport.body.items.find((item) => item.constructionInfo === importedMarker);
  assert(importedItem, "CSV 导入记录未写入数据库");
  createdIds.push(importedItem.id);

  await deleteCreated();
  createdIds.length = 0;
  const statusAfter = await request("/api/config/status");
  assert(statusAfter.body.riskCount === countBefore, "测试数据清理后记录数未恢复");
  assert(statusAfter.body.interruptionEventCount === interruptionCountBefore, "历史中断校验不应写入数据库");
  console.log(`接口冒烟测试通过，数据库记录数保持 ${countBefore} 条。`);
}

main().catch(async (error) => {
  await deleteCreated();
  console.error(error.message);
  process.exitCode = 1;
});
