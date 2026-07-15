const path = require("path");
const { RiskRepository } = require("../lib/risk-repository");

const root = path.join(__dirname, "..");
const repository = new RiskRepository({
  databasePath: process.env.DATABASE_PATH || path.join(root, "data", "network-risk.db"),
  legacyJsonPath: path.join(root, "data", "risks.json")
});

console.log(`数据库准备完成，现有隐患 ${repository.count()} 条，本次从 JSON 迁移 ${repository.migrationResult.imported} 条。`);
repository.close();

