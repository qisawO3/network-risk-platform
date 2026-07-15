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

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const LEGACY_DATA_FILE = path.join(ROOT, "data", "risks.json");
const RADAR_SOURCES_FILE = path.join(ROOT, "data", "radar-sources.json");
const RADAR_CACHE_FILE = path.join(ROOT, "data", "radar-cache.json");
const RADAR_CRAWLER_SCRIPT = path.join(ROOT, "scripts", "crawl_radar.py");
const execFileAsync = promisify(execFile);
const RUNTIME_DIR = path.join(ROOT, ".runtime");
const RUNTIME_FILE = path.join(RUNTIME_DIR, "server.json");
let riskRepository;
let interruptionRepository;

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
    const { stdout, stderr } = await execFileAsync("python3", [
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
      timeout: 240000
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
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function filtersFromSearchParams(params) {
  return Object.fromEntries(params.entries());
}

async function handleApi(req, res, url) {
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
    item.updatedAt = item.updatedAt || new Date().toISOString().slice(0, 10);
    json(res, 201, { item: riskRepository.create(item) });
    return;
  }

  if (req.method === "DELETE" && url.pathname === "/api/risks") {
    const payload = JSON.parse(await readBody(req) || "{}");
    json(res, 200, { deleted: riskRepository.deleteByIds(payload.ids || []) });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/import") {
    const text = await readBody(req);
    const rows = parseCsv(text);
    const header = rows.shift() || [];
    const labelToKey = new Map(fields.map(([key, label]) => [label, key]));
    const imported = rows.map((row) => {
      const item = { id: crypto.randomUUID(), updatedAt: new Date().toISOString().slice(0, 10) };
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
    json(res, 200, { imported: imported.length });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/radar/crawl") {
    const crawlerResult = await runRadarCrawler();
    const fetched = (crawlerResult.items || []).map(normalizeRadarItem);
    const isOnline = crawlerResult.mode === "online";
    const risks = riskRepository.list();
    const beforeKeys = new Set(risks.map((item) => item.sourceUrl || [item.company, item.startDate, item.source, item.route, item.constructionInfo].join("|")));
    let imported = 0;
    if (isOnline) {
      const currentSource = crawlerResult.source || "天津市公安局交管通知公告";
      const uniqueFetched = dedupeRisks(fetched);
      riskRepository.replaceRadarSources([currentSource, "隐患雷达"], uniqueFetched);
      imported = uniqueFetched.filter((item) => !beforeKeys.has(item.sourceUrl || [item.company, item.startDate, item.source, item.route, item.constructionInfo].join("|"))).length;
    }
    json(res, 200, {
      imported,
      scanned: isOnline ? (crawlerResult.scanned || fetched.length) : 0,
      cachedCount: 0,
      mode: crawlerResult.mode || "online",
      source: crawlerResult.source || "天津市公安局交管通知公告",
      recentDays: crawlerResult.recentDays || 5,
      window: crawlerResult.window || "",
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
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (error) {
    json(res, 500, { error: error.message });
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
    removeRuntimeMarker();
    server.close(() => process.exit(0));
  });
}

process.on("exit", removeRuntimeMarker);
