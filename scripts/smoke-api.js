const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { riskFields } = require("../lib/risk-fields");

const root = path.join(__dirname, "..");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "network-risk-api-"));
const databasePath = path.join(directory, "integration.db");
const legacyDataPath = path.join(directory, "risks.json");
const port = 32000 + (process.pid % 1000);
const baseUrl = `http://127.0.0.1:${port}`;
const initialPassword = "Admin@Integration1";
let serverProcess;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function createClient() {
  let cookie = "";
  let csrfToken = "";
  return {
    async request(pathname, options = {}) {
      const method = options.method || "GET";
      const headers = { ...(options.headers || {}) };
      if (cookie) headers.cookie = cookie;
      if (csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        headers["x-csrf-token"] = csrfToken;
      }
      const response = await fetch(`${baseUrl}${pathname}`, { ...options, method, headers });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";", 1)[0];
      const contentType = response.headers.get("content-type") || "";
      const body = contentType.includes("application/json") ? await response.json() : await response.text();
      return { response, body };
    },
    setCsrf(value) {
      csrfToken = value;
    }
  };
}

async function startServer() {
  serverProcess = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server.js"], {
    cwd: root,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      DATABASE_PATH: databasePath,
      LEGACY_DATA_FILE: legacyDataPath,
      INITIAL_ADMIN_PASSWORD: initialPassword,
      COOKIE_SECURE: "0"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let diagnostics = "";
  serverProcess.stderr.on("data", (chunk) => { diagnostics += chunk.toString(); });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`临时服务启动超时：${diagnostics}`)), 10000);
    serverProcess.stdout.on("data", (chunk) => {
      diagnostics += chunk.toString();
      if (diagnostics.includes("running locally")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    serverProcess.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`临时服务提前退出（${code}）：${diagnostics}`));
    });
  });
}

async function loginAndChangePassword(client, username, currentPassword, newPassword) {
  const login = await client.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: currentPassword })
  });
  assert(login.response.ok, `${username} 登录失败`);
  assert(login.body.user.mustChangePassword === true, `${username} 首次登录未要求改密`);
  client.setCsrf(login.body.csrfToken);
  const blocked = await client.request("/api/risks");
  assert(blocked.response.status === 403 && blocked.body.code === "PASSWORD_CHANGE_REQUIRED", "首次改密限制未生效");
  const changed = await client.request("/api/auth/change-password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ currentPassword, newPassword })
  });
  assert(changed.response.ok && changed.body.user.mustChangePassword === false, `${username} 改密失败`);
  client.setCsrf(changed.body.csrfToken);
  return changed.body.user;
}

async function main() {
  fs.writeFileSync(legacyDataPath, JSON.stringify([{
    id: "smoke-radar-pending",
    company: "城一",
    startDate: "2026-07-15",
    source: "天津市公安局交管通知公告",
    constructionInfo: "接口测试雷达待审核记录",
    route: "南京路测试路段",
    constructionType: "市政施工",
    owner: "待确认",
    updatedAt: "2026-07-15",
    workflowStage: "radar_pending"
  }]));
  await startServer();
  const anonymous = createClient();
  const anonymousRisks = await anonymous.request("/api/risks");
  assert(anonymousRisks.response.status === 401, "未登录请求未被拦截");

  const adminClient = createClient();
  const badLogin = await adminClient.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "Admin", password: "wrong" })
  });
  assert(badLogin.response.status === 401, "错误密码未被拒绝");
  const admin = await loginAndChangePassword(adminClient, "Admin", initialPassword, "Admin@Changed2");
  assert(admin.role === "admin", "初始管理员角色不正确");

  const statusBefore = await adminClient.request("/api/config/status");
  assert(statusBefore.response.ok && statusBefore.body.database === "sqlite", "状态接口不可用");
  const countBefore = statusBefore.body.riskCount;
  const interruptionCountBefore = statusBefore.body.interruptionEventCount;

  const createdUser = await adminClient.request("/api/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "worker01",
      displayName: "测试维护人员",
      phone: "13800138000",
      workUnit: "接口测试单位",
      role: "maintainer",
      password: "Worker@Test1"
    })
  });
  assert(createdUser.response.status === 201, "管理员创建维护人员失败");
  const users = await adminClient.request("/api/users");
  assert(users.body.items.length === 2, "用户列表数量不正确");
  const worker = users.body.items.find((item) => item.username === "worker01");
  assert(worker.phone === "13800138000" && worker.workUnit === "接口测试单位", "用户联系方式未正确保存");

  const maintainerClient = createClient();
  await loginAndChangePassword(maintainerClient, "worker01", "Worker@Test1", "Worker@Changed2");
  const maintainerRisks = await maintainerClient.request("/api/risks");
  assert(maintainerRisks.response.ok, "维护人员查询权限异常");
  const forbiddenDelete = await maintainerClient.request("/api/risks", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids: [] })
  });
  assert(forbiddenDelete.response.status === 403 && forbiddenDelete.body.code === "ADMIN_REQUIRED", "维护人员越权未被拦截");

  const radarBefore = await maintainerClient.request("/api/risks?view=radar");
  const detailBefore = await maintainerClient.request("/api/risks?view=detail");
  const pendingRadar = radarBefore.body.items.find((item) => item.workflowStage === "radar_pending");
  assert(pendingRadar, "未找到待审核雷达测试记录");
  assert(!detailBefore.body.items.some((item) => item.id === pendingRadar.id), "待审核雷达不应进入隐患详情");
  const approvedRadar = await maintainerClient.request(`/api/risks/${pendingRadar.id}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...pendingRadar,
      businessLevel: "接入层",
      customerImpact: "待确认",
      accessImpact: "是",
      backboneImpact: "否",
      riskLevel: "中",
      resolved: "未消除",
      owner: "伪造审核人"
    })
  });
  assert(approvedRadar.response.ok && approvedRadar.body.item.workflowStage === "radar_approved", "维护人员审核雷达失败");
  assert(approvedRadar.body.item.owner === "测试维护人员", "审核人未锁定为当前登录用户");
  const detailAfterApproval = await maintainerClient.request("/api/risks?view=detail");
  assert(detailAfterApproval.body.items.some((item) => item.id === pendingRadar.id), "审核记录未联动到隐患详情");
  const duplicateApproval = await maintainerClient.request(`/api/risks/${pendingRadar.id}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(approvedRadar.body.item)
  });
  assert(duplicateApproval.response.status === 400, "重复审核未被拦截");

  const invalid = await adminClient.request("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}"
  });
  assert(invalid.response.status === 400, "不完整隐患未被拦截");

  const marker = `数据库接口测试-${Date.now()}`;
  const payload = {
    company: "城一", startDate: "2026-07-15", source: "分公司上报",
    constructionInfo: marker, route: "接口测试路", constructionType: "市政施工",
    businessLevel: "家客", customerImpact: "待确认", accessImpact: "否",
    backboneImpact: "否", riskLevel: "中", resolved: "未消除", owner: "Admin"
  };
  const createdRisk = await adminClient.request("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  assert(createdRisk.response.status === 201, "新增隐患失败");

  const exportResult = await adminClient.request("/api/export?company=城一");
  assert(exportResult.response.ok && exportResult.body.includes(marker), "导出未包含新增隐患");

  const labels = riskFields.map(([, label]) => label);
  const importedMarker = `${marker}-CSV`;
  const values = riskFields.map(([key]) => ({
    company: "城二", startDate: "2026-07-15", source: "分公司上报",
    constructionInfo: importedMarker, route: "CSV测试路", constructionType: "市政施工",
    businessLevel: "接入层", customerImpact: "否", accessImpact: "待确认",
    backboneImpact: "否", riskLevel: "低", resolved: "未消除", owner: "Admin"
  }[key] || ""));
  const imported = await adminClient.request("/api/import", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body: `${labels.join(",")}\n${values.join(",")}`
  });
  assert(imported.response.ok && imported.body.imported === 1, "CSV 导入失败");

  const listAfterImport = await adminClient.request("/api/risks");
  const importedItem = listAfterImport.body.items.find((item) => item.constructionInfo === importedMarker);
  assert(importedItem, "CSV 导入记录未写入数据库");
  const deletedRisks = await adminClient.request("/api/risks", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids: [createdRisk.body.item.id, importedItem.id] })
  });
  assert(deletedRisks.body.deleted === 2, "测试隐患清理失败");

  const historyTemplate = await adminClient.request("/api/history/template");
  assert(historyTemplate.response.ok && historyTemplate.body.includes("事件编号"), "历史中断模板失败");
  const historyCsv = [
    "事件编号,分公司,影响业务,中断时间,恢复时间,数据来源",
    `SMOKE-${Date.now()},城一,家客,2026-07-15 08:00:00,2026-07-15 09:00:00,接口测试`
  ].join("\n");
  const historyValidation = await adminClient.request("/api/history/import?dryRun=1", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8", "x-file-name": "smoke.csv" },
    body: historyCsv
  });
  assert(historyValidation.response.ok && historyValidation.body.validated === 1, "历史中断预校验失败");

  const deletedUser = await adminClient.request(`/api/users/${createdUser.body.item.id}`, { method: "DELETE" });
  assert(deletedUser.response.ok, "管理员删除维护人员失败");
  const deleteSelf = await adminClient.request(`/api/users/${admin.id}`, { method: "DELETE" });
  assert(deleteSelf.response.status === 400, "删除当前管理员未被阻止");

  const statusAfter = await adminClient.request("/api/config/status");
  assert(statusAfter.body.riskCount === countBefore, "测试后隐患记录数未恢复");
  assert(statusAfter.body.interruptionEventCount === interruptionCountBefore, "预校验不应写入中断数据");
  console.log("安全接口测试通过：认证、角色权限、用户管理、雷达审核联动和业务回归均正常。");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => {
  if (serverProcess && !serverProcess.killed) serverProcess.kill("SIGTERM");
});
