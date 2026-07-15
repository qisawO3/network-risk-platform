const path = require("path");
const { loadDotEnvSync, resolveDatabasePath } = require("../lib/database-paths");
const { InterruptionRepository, TEST_SOURCE } = require("../lib/interruption-repository");

const root = path.join(__dirname, "..");
loadDotEnvSync(root);

const events = [
  ["TEST-C1-HOME-001", "城一", "家客", "2026-07-03 08:20:00", "2026-07-03 09:05:00"],
  ["TEST-C1-HOME-002", "城一", "家客", "2026-07-09 14:10:00", "2026-07-09 15:25:00"],
  ["TEST-C1-HOME-003", "城一", "家客", "2026-07-14 10:30:00", "2026-07-14 11:12:00"],
  ["TEST-C1-BACKBONE-001", "城一", "骨干光缆", "2026-07-12 02:15:00", "2026-07-12 03:40:00"],
  ["TEST-C2-ACCESS-001", "城二", "接入层", "2026-07-05 16:00:00", "2026-07-05 17:20:00"],
  ["TEST-C2-ACCESS-002", "城二", "接入层", "2026-07-13 09:45:00", "2026-07-13 10:18:00"],
  ["TEST-C3-HOME-001", "城三", "家客", "2026-07-06 11:30:00", "2026-07-06 12:05:00"],
  ["TEST-C3-HOME-002", "城三", "家客", "2026-07-11 19:20:00", "2026-07-11 20:40:00"],
  ["TEST-JN-CUSTOMER-001", "津南", "重要集客专线", "2026-07-08 07:50:00", "2026-07-08 08:35:00"],
  ["TEST-JN-CUSTOMER-002", "津南", "重要集客专线", "2026-07-15 06:20:00", "2026-07-15 07:00:00"],
  ["TEST-BH-BACKBONE-001", "滨海新区", "骨干光缆", "2026-07-04 13:15:00", "2026-07-04 14:50:00"],
  ["TEST-BH-BACKBONE-002", "滨海新区", "骨干光缆", "2026-07-10 21:05:00", "2026-07-10 22:30:00"]
].map(([externalId, company, business, interruptedAt, restoredAt]) => ({
  externalId,
  company,
  business,
  interruptedAt,
  restoredAt,
  source: TEST_SOURCE
}));

const repository = new InterruptionRepository({ databasePath: resolveDatabasePath(root) });
const result = repository.importEvents(events, {
  fileName: "系统功能测试数据",
  dataKind: "test"
});
const summary = repository.summary();
repository.close();

console.log(`历史中断测试数据准备完成：新增 ${result.imported} 条，重复跳过 ${result.skipped} 条。`);
console.log(`当前展示模式：${summary.mode}；事件 ${summary.totalEvents} 条；汇总 ${summary.items.length} 行。`);

