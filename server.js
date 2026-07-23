const http = require("http");
const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { promisify } = require("util");
const os = require("os");
const { riskFields: fields } = require("./lib/risk-fields");
const { RiskRepository } = require("./lib/risk-repository");
const { resolveDatabasePath } = require("./lib/database-paths");
const { interruptionFields } = require("./lib/interruption-fields");
const { InterruptionRepository } = require("./lib/interruption-repository");
const { AuthRepository } = require("./lib/auth-repository");
const { resolvePythonRuntime } = require("./lib/python-runtime");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const LEGACY_DATA_FILE = process.env.LEGACY_DATA_FILE || path.join(ROOT, "data", "risks.json");
const RADAR_SOURCES_FILE = path.join(ROOT, "data", "radar-sources.json");
const RADAR_CACHE_FILE = path.join(ROOT, "data", "radar-cache.json");
const RADAR_CRAWLER_SCRIPT = path.join(ROOT, "scripts", "crawl_radar.py");
const execFileAsync = promisify(execFile);
const RUNTIME_DIR = path.join(ROOT, ".runtime");
const RUNTIME_FILE = path.join(RUNTIME_DIR, PORT === 3000 ? "server.json" : `server-${PORT}.json`);
let riskRepository;
let interruptionRepository;
let authRepository;
let pythonRuntimePromise;
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function writeRuntimeMarker(databasePath) {
  fsSync.mkdirSync(RUNTIME_DIR, { recursive: true });
  fsSync.writeFileSync(RUNTIME_FILE, JSON.stringify({ pid: process.pid, databasePath }));
}

function removeRuntimeMarker() {
  try {
    const marker = JSON.parse(fsSync.readFileSync(RUNTIME_FILE, "utf8"));
    if (Number(marker.pid) === process.pid) fsSync.rmSync(RUNTIME_FILE, { force: true });
  } catch {
    // The marker may not exist if startup failed before the server opened.
  }
}

function getLanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

async function loadDotEnv() {
  const envPath = path.join(ROOT, ".env");
  try {
    await fs.chmod(envPath, 0o600);
    const text = await fs.readFile(envPath, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const [key, ...parts] = line.split("=");
      const name = key.trim();
      const value = parts.join("=").trim().replace(/^["']|["']$/g, "");
      if (name && !process.env[name]) process.env[name] = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const radarFields = new Set([
  "company",
  "startDate",
  "source",
  "constructionInfo",
  "route",
  "constructionType",
  "owner",
  "updatedAt"
]);

const requiredRiskFields = [
  "company",
  "startDate",
  "source",
  "constructionInfo",
  "route",
  "constructionType",
  "businessLevel",
  "customerImpact",
  "accessImpact",
  "backboneImpact",
  "riskLevel",
  "resolved",
  "owner"
];

const impactFields = ["customerImpact", "accessImpact", "backboneImpact"];
const impactOptions = new Set(["是", "否", "待确认"]);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type });
  res.end(body);
}

function applySecurityHeaders(req, res) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "content-security-policy",
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  );
  if (req.url.startsWith("/api/")) res.setHeader("cache-control", "no-store");
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function setSessionCookie(res, token, maxAge = 8 * 60 * 60) {
  const secure = process.env.COOKIE_SECURE === "1" ? "; Secure" : "";
  res.setHeader(
    "set-cookie",
    `nrp_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`
  );
}

function clientIp(req) {
  return String(req.socket.remoteAddress || "");
}

function actor(req) {
  return {
    userId: req.auth.user.id,
    username: req.auth.user.username,
    ip: clientIp(req)
  };
}

function loginAttemptKey(req, username) {
  return `${clientIp(req)}|${String(username || "").trim().toLowerCase()}`;
}

function checkLoginRateLimit(req, username) {
  const key = loginAttemptKey(req, username);
  const now = Date.now();
  const attempts = (loginAttempts.get(key) || []).filter((time) => now - time < LOGIN_WINDOW_MS);
  if (attempts.length >= LOGIN_MAX_FAILURES) {
    const retrySeconds = Math.ceil((LOGIN_WINDOW_MS - (now - attempts[0])) / 1000);
    throw new HttpError(429, `登录失败次数过多，请在 ${retrySeconds} 秒后重试。`);
  }
  loginAttempts.set(key, attempts);
}

function recordLoginFailure(req, username) {
  const key = loginAttemptKey(req, username);
  const attempts = loginAttempts.get(key) || [];
  attempts.push(Date.now());
  loginAttempts.set(key, attempts);
}

function clearLoginFailures(req, username) {
  loginAttempts.delete(loginAttemptKey(req, username));
}

function isAdminOnly(req, url) {
  if (url.pathname === "/api/users" || url.pathname.startsWith("/api/users/")) return true;
  if (req.method === "DELETE" && url.pathname === "/api/risks") return true;
  if (req.method === "POST" && ["/api/import", "/api/radar/crawl", "/api/history/import"].includes(url.pathname)) return true;
  return false;
}

function authenticateApiRequest(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/auth/login") return true;
  const token = parseCookies(req).nrp_session;
  const session = authRepository.getSession(token);
  if (!session) {
    json(res, 401, { error: "登录已失效，请重新登录。", code: "AUTH_REQUIRED" });
    return false;
  }
  req.auth = { ...session, token };
  const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
  if (isMutation && req.headers["x-csrf-token"] !== session.csrfToken) {
    json(res, 403, { error: "安全校验失败，请刷新页面后重试。", code: "CSRF_INVALID" });
    return false;
  }
  const passwordRoutes = new Set(["/api/auth/me", "/api/auth/logout", "/api/auth/change-password"]);
  if (session.user.mustChangePassword && !passwordRoutes.has(url.pathname)) {
    json(res, 403, { error: "首次登录必须修改密码。", code: "PASSWORD_CHANGE_REQUIRED" });
    return false;
  }
  if (isAdminOnly(req, url) && session.user.role !== "admin") {
    json(res, 403, { error: "当前账号没有管理员权限。", code: "ADMIN_REQUIRED" });
    return false;
  }
  return true;
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data), "application/json; charset=utf-8");
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsvWithFields(items, fieldDefinitions) {
  const header = fieldDefinitions.map(([, label]) => label);
  const rows = items.map((item) => fieldDefinitions.map(([key]) => csvEscape(item[key])).join(","));
  return `\uFEFF${header.join(",")}\n${rows.join("\n")}`;
}

function toCsv(items) {
  return toCsvWithFields(items, fields);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    const next = input[i + 1];
    if (quoted && char === '"' && next === '"') {
      cell += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === ",") {
      row.push(cell);
      cell = "";
    } else if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  return rows;
}

function normalizeRadarItem(raw) {
  const item = Object.fromEntries(fields.map(([key]) => [key, radarFields.has(key) ? "" : "未涉及"]));
  item.id = raw.id || crypto.randomUUID();
  item.company = raw.company || "需研判";
  item.startDate = raw.startDate || "";
  item.source = raw.source || "天津市公安局交管通知公告";
  item.constructionInfo = raw.constructionInfo || "";
  item.route = raw.route || "需研判";
  item.constructionType = raw.constructionType || "市政施工";
  item.owner = raw.owner || "Admin";
  item.updatedAt = raw.updatedAt || new Date().toISOString().slice(0, 10);
  if (raw.sourceUrl) item.sourceUrl = raw.sourceUrl;
  return item;
}

async function runRadarCrawler() {
  try {
    if (!pythonRuntimePromise) {
      pythonRuntimePromise = resolvePythonRuntime().catch((error) => {
        pythonRuntimePromise = null;
        throw error;
      });
    }
    const pythonRuntime = await pythonRuntimePromise;
    const { stdout, stderr } = await execFileAsync(pythonRuntime.executable, [
      ...pythonRuntime.prefixArgs,
      RADAR_CRAWLER_SCRIPT,
      "--sources",
      RADAR_SOURCES_FILE,
      "--cache",
      RADAR_CACHE_FILE,
      "--recent-days",
      "5"
    ], {
      cwd: ROOT,
      maxBuffer: 1024 * 1024 * 5,
      timeout: 240000,
      windowsHide: true
    });
    if (stderr.trim()) {
      console.warn(stderr.trim());
    }
    return JSON.parse(stdout);
  } catch (error) {
    const detail = (error.stderr || error.stdout || error.message || "").trim();
    const timeoutText = error.killed || error.signal ? `智能采集服务响应超时：${error.signal || "timeout"}` : "";
    throw new Error(timeoutText || detail || "智能采集服务暂时不可用，请检查 DeepSeek 配置和目标网站网络。");
  }
}

function dedupeRisks(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.sourceUrl || [item.company, item.startDate, item.source, item.route, item.constructionInfo].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) throw new HttpError(413, "请求内容超过 5MB 限制。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function filtersFromSearchParams(params) {
  return Object.fromEntries(params.entries());
}

async function handleApi(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const payload = JSON.parse(await readBody(req) || "{}");
    const username = String(payload.username || "").trim();
    checkLoginRateLimit(req, username);
    const user = authRepository.verifyCredentials(username, payload.password);
    if (!user) {
      recordLoginFailure(req, username);
      authRepository.audit({
        username,
        action: "login.failure",
        entityType: "session",
        details: { reason: "invalid_credentials" },
        ip: clientIp(req)
      });
      json(res, 401, { error: "账号或密码不正确。" });
      return;
    }
    clearLoginFailures(req, username);
    const session = authRepository.createSession(user.id, {
      ip: clientIp(req),
      userAgent: req.headers["user-agent"] || ""
    });
    authRepository.audit({
      userId: user.id,
      username: user.username,
      action: "login.success",
      entityType: "session",
      ip: clientIp(req)
    });
    setSessionCookie(res, session.token);
    json(res, 200, { user, csrfToken: session.csrfToken, expiresAt: session.expiresAt });
    return;
  }

  if (!authenticateApiRequest(req, res, url)) return;

  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    json(res, 200, {
      user: req.auth.user,
      csrfToken: req.auth.csrfToken,
      expiresAt: req.auth.expiresAt
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    authRepository.revokeSession(req.auth.token);
    authRepository.audit({ ...actor(req), action: "logout", entityType: "session" });
    setSessionCookie(res, "", 0);
    json(res, 200, { loggedOut: true });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/change-password") {
    const payload = JSON.parse(await readBody(req) || "{}");
    try {
      const user = authRepository.changePassword(req.auth.user.id, payload.currentPassword, payload.newPassword);
      const session = authRepository.createSession(user.id, {
        ip: clientIp(req),
        userAgent: req.headers["user-agent"] || ""
      });
      setSessionCookie(res, session.token);
      json(res, 200, { user, csrfToken: session.csrfToken, expiresAt: session.expiresAt });
    } catch (error) {
      json(res, 400, { error: error.message });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/users") {
    json(res, 200, { items: authRepository.listUsers() });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/users") {
    const payload = JSON.parse(await readBody(req) || "{}");
    try {
      json(res, 201, { item: authRepository.createUser(payload, actor(req)) });
    } catch (error) {
      json(res, 400, { error: error.message });
    }
    return;
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/users/")) {
    const userId = decodeURIComponent(url.pathname.slice("/api/users/".length));
    try {
      json(res, 200, { item: authRepository.deleteUser(userId, actor(req)) });
    } catch (error) {
      json(res, 400, { error: error.message });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/config/status") {
    const interruptionStatus = interruptionRepository.summary();
    json(res, 200, {
      deepseekConfigured: Boolean(process.env.DEEPSEEK_API_KEY),
      deepseekModel: process.env.DEEPSEEK_MODEL || "deepseek-chat",
      database: "sqlite",
      riskCount: riskRepository.count(),
      interruptionMode: interruptionStatus.mode,
      interruptionEventCount: interruptionStatus.totalEvents
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/risks") {
    json(res, 200, { items: riskRepository.list(filtersFromSearchParams(url.searchParams)) });
    return;
  }

  const radarApprovalMatch = url.pathname.match(/^\/api\/risks\/([^/]+)\/approve$/);
  if (req.method === "POST" && radarApprovalMatch) {
    const payload = JSON.parse(await readBody(req) || "{}");
    const missing = requiredRiskFields.filter((key) => !String(payload[key] || "").trim());
    if (missing.length) {
      const labelByKey = Object.fromEntries(fields);
      json(res, 400, {
        error: `审核信息未填写完整，未导入隐患详情。缺少：${missing.map((key) => labelByKey[key]).join("、")}`,
        missingFields: missing
      });
      return;
    }
    const invalidImpact = impactFields.find((key) => !impactOptions.has(String(payload[key]).trim()));
    if (invalidImpact) {
      json(res, 400, { error: "影响家客、影响接入层和影响骨干光缆只能选择是、否或待确认。" });
      return;
    }
    const item = Object.fromEntries(fields.map(([key]) => [key, String(payload[key] || "").trim()]));
    item.owner = req.auth.user.displayName || req.auth.user.username;
    item.updatedAt = new Date().toISOString().slice(0, 10);
    try {
      const approved = riskRepository.approveRadar(
        decodeURIComponent(radarApprovalMatch[1]),
        item,
        req.auth.user.username
      );
      authRepository.audit({
        ...actor(req),
        action: "risk.radar.approve",
        entityType: "risk",
        entityId: approved.id,
        details: { route: approved.route, company: approved.company }
      });
      json(res, 200, { item: approved });
    } catch (error) {
      json(res, 400, { error: error.message });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/risks") {
    const payload = JSON.parse(await readBody(req) || "{}");
    const missing = requiredRiskFields.filter((key) => !String(payload[key] || "").trim());
    if (missing.length) {
      const labelByKey = Object.fromEntries(fields);
      json(res, 400, {
        error: `信息未填写完整，未保存。缺少：${missing.map((key) => labelByKey[key]).join("、")}`,
        missingFields: missing
      });
      return;
    }
    const invalidImpact = impactFields.find((key) => !impactOptions.has(String(payload[key]).trim()));
    if (invalidImpact) {
      json(res, 400, { error: "影响家客、影响接入层和影响骨干光缆只能选择是、否或待确认。" });
      return;
    }
    const item = Object.fromEntries(fields.map(([key]) => [key, String(payload[key] || "").trim()]));
    item.id = crypto.randomUUID();
    item.workflowStage = "detail";
    item.updatedAt = item.updatedAt || new Date().toISOString().slice(0, 10);
    const created = riskRepository.create(item);
    authRepository.audit({ ...actor(req), action: "risk.create", entityType: "risk", entityId: created.id });
    json(res, 201, { item: created });
    return;
  }

  if (req.method === "DELETE" && url.pathname === "/api/risks") {
    const payload = JSON.parse(await readBody(req) || "{}");
    const deleted = riskRepository.deleteByIds(payload.ids || []);
    authRepository.audit({ ...actor(req), action: "risk.delete", entityType: "risk", details: { deleted } });
    json(res, 200, { deleted });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/import") {
    const text = await readBody(req);
    const rows = parseCsv(text);
    const header = rows.shift() || [];
    const labelToKey = new Map(fields.map(([key, label]) => [label, key]));
    const imported = rows.map((row) => {
      const item = { id: crypto.randomUUID(), updatedAt: new Date().toISOString().slice(0, 10), workflowStage: "detail" };
      header.forEach((label, index) => {
        const key = labelToKey.get(label.trim());
        if (key) item[key] = row[index] || "";
      });
      fields.forEach(([key]) => {
        if (!(key in item)) item[key] = "";
      });
      return item;
    });
    riskRepository.createMany(imported);
    authRepository.audit({ ...actor(req), action: "risk.import", entityType: "risk", details: { imported: imported.length } });
    json(res, 200, { imported: imported.length });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/radar/crawl") {
    const crawlerResult = await runRadarCrawler();
    const fetched = (crawlerResult.items || []).map(normalizeRadarItem);
    const isOnline = crawlerResult.mode === "online";
    let imported = 0;
    if (isOnline) {
      const currentSource = crawlerResult.source || "天津市公安局交管通知公告";
      const activeSources = Array.isArray(crawlerResult.activeSources)
        ? crawlerResult.activeSources.map(String).filter(Boolean)
        : [];
      const replaceSources = Array.isArray(crawlerResult.replaceSources)
        ? crawlerResult.replaceSources.map(String).filter(Boolean)
        : [];
      const uniqueFetched = dedupeRisks(fetched);
      const inserted = riskRepository.replaceRadarSources(
        [...new Set([currentSource, "隐患雷达", ...activeSources, ...replaceSources])],
        uniqueFetched
      );
      imported = inserted.length;
    }
    authRepository.audit({
      ...actor(req),
      action: "radar.collect",
      entityType: "risk",
      details: { mode: crawlerResult.mode, scanned: isOnline ? (crawlerResult.scanned || fetched.length) : 0, imported }
    });
    json(res, 200, {
      imported,
      scanned: isOnline ? (crawlerResult.scanned || fetched.length) : 0,
      cachedCount: 0,
      mode: crawlerResult.mode || "online",
      source: crawlerResult.source || "天津市公安局交管通知公告",
      recentDays: crawlerResult.recentDays || 5,
      window: crawlerResult.window || "",
      deduplicated: Number(crawlerResult.deduplicated || 0),
      llmMode: crawlerResult.llmMode || "disabled",
      llmMessage: crawlerResult.llmMessage || "",
      message: isOnline ? (crawlerResult.message || "采集整理完成，已导入隐患雷达。") : "实时采集失败，未导入任何数据；请稍后重试或检查本机到目标站的网络。",
      errors: crawlerResult.errors || []
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/export") {
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=risks.csv"
    });
    res.end(toCsv(riskRepository.list(filtersFromSearchParams(url.searchParams))));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/template") {
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=risk-template.csv"
    });
    res.end(toCsv([]));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/history") {
    json(res, 200, interruptionRepository.summary(filtersFromSearchParams(url.searchParams)));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/history/template") {
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=interruption-history-template.csv"
    });
    res.end(toCsvWithFields([], interruptionFields));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/history/import") {
    const text = await readBody(req);
    const rows = parseCsv(text);
    const header = rows.shift() || [];
    const labelToKey = new Map(interruptionFields.map(([key, label]) => [label, key]));
    const requiredLabels = interruptionFields
      .filter(([key]) => key !== "restoredAt")
      .map(([, label]) => label);
    const missingLabels = requiredLabels.filter((label) => !header.includes(label));
    if (missingLabels.length) {
      json(res, 400, { error: `导入文件缺少列：${missingLabels.join("、")}` });
      return;
    }
    const events = rows.map((row) => {
      const item = {};
      header.forEach((label, index) => {
        const key = labelToKey.get(label.trim());
        if (key) item[key] = row[index] || "";
      });
      return item;
    });
    if (!events.length) {
      json(res, 400, { error: "导入文件没有数据行。" });
      return;
    }
    let fileName = "历史中断数据.csv";
    try {
      if (req.headers["x-file-name"]) fileName = decodeURIComponent(req.headers["x-file-name"]);
    } catch {
      fileName = "历史中断数据.csv";
    }
    try {
      const result = interruptionRepository.importEvents(events, {
        fileName,
        dryRun: url.searchParams.get("dryRun") === "1"
      });
      if (!result.dryRun) {
        authRepository.audit({
          ...actor(req),
          action: "interruption.import",
          entityType: "interruption",
          entityId: result.batchId,
          details: { imported: result.imported, skipped: result.skipped, fileName }
        });
      }
      json(res, 200, result);
    } catch (error) {
      json(res, 400, { error: error.message });
    }
    return;
  }

  json(res, 404, { error: "Not found" });
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, "Forbidden", "text/plain; charset=utf-8");
    return;
  }
  try {
    const content = await fs.readFile(filePath);
    send(res, 200, content, mimeTypes[path.extname(filePath)] || "application/octet-stream");
  } catch {
    send(res, 404, "Not found", "text/plain; charset=utf-8");
  }
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(req, res);
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (error) {
    json(res, error.status || 500, { error: error.message });
  }
});

loadDotEnv()
  .then(() => {
    const databasePath = resolveDatabasePath(ROOT);
    riskRepository = new RiskRepository({
      databasePath,
      legacyJsonPath: LEGACY_DATA_FILE
    });
    interruptionRepository = new InterruptionRepository({ databasePath });
    authRepository = new AuthRepository({
      databasePath,
      initialAdminPassword: process.env.INITIAL_ADMIN_PASSWORD || "Admin@2026!"
    });
    console.log(`SQLite database ready at ${databasePath} (${riskRepository.count()} risks)`);
    writeRuntimeMarker(databasePath);
    server.listen(PORT, HOST, () => {
      console.log(`Network risk platform running locally at http://127.0.0.1:${PORT}`);
      for (const address of getLanAddresses()) {
        console.log(`LAN access: http://${address}:${PORT}`);
      }
    });
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (riskRepository) riskRepository.close();
    if (interruptionRepository) interruptionRepository.close();
    if (authRepository) authRepository.close();
    removeRuntimeMarker();
    server.close(() => process.exit(0));
  });
}

process.on("exit", removeRuntimeMarker);
