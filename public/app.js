const columns = [
  ["company", "分公司"],
  ["startDate", "开始日期"],
  ["source", "信息来源"],
  ["constructionInfo", "施工信息"],
  ["route", "具体路段"],
  ["constructionType", "施工类型"],
  ["businessLevel", "业务层级"],
  ["customerImpact", "影响家客"],
  ["accessImpact", "影响接入层"],
  ["backboneImpact", "影响骨干光缆"],
  ["contact", "联系人"],
  ["riskLevel", "风险等级"],
  ["measure", "采取措施"],
  ["resolved", "隐患是否消除"],
  ["resolvedAt", "隐患消除时间"],
  ["pipeTask", "管道修复任务"],
  ["pipeResult", "管道修复结果"],
  ["owner", "处理人"],
  ["updatedAt", "更新时间"],
  ["detailBusiness", "详细影响业务"],
  ["mobilePipeImpact", "影响移动管线"]
];

const radarActiveFields = new Set([
  "company",
  "startDate",
  "source",
  "constructionInfo",
  "route",
  "constructionType",
  "owner",
  "updatedAt"
]);

const radarLabels = {
  company: "事件发生地所属分公司"
};

const requiredRiskFields = new Set([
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
]);

const fieldLabels = Object.fromEntries(columns);

const state = {
  radar: [],
  detail: [],
  user: { name: "Admin", role: "admin" },
  selected: { radar: new Set(), detail: new Set() }
};

const optionSets = {
  company: ["全部", "城一", "城二", "城三", "滨海新区", "北辰", "东丽", "西青", "武清", "宁河", "静海", "宝坻", "津南", "蓟州", "需研判"],
  mobilePipeImpact: ["全部", "是", "否"],
  businessLevel: ["全部", "家客", "接入层", "骨干光缆"],
  source: ["全部", "隐患雷达", "分公司上报", "客响中心上报"],
  resolved: ["全部", "未消除", "已消除"],
  riskLevel: ["无", "低", "中", "高"],
  constructionType: ["市政施工", "排水施工", "水利施工", "修复", "雨污分流"],
  customerImpact: ["待确认", "是", "否"],
  accessImpact: ["待确认", "是", "否"],
  backboneImpact: ["待确认", "是", "否"]
};

function qs(selector) {
  return document.querySelector(selector);
}

function download(url) {
  window.location.href = url;
}

function formParams(form) {
  const data = new FormData(form);
  const params = new URLSearchParams();
  for (const [key, value] of data.entries()) {
    if (String(value).trim()) params.set(key, value);
  }
  return params;
}

async function fetchRisks(scope) {
  const form = scope === "radar" ? qs("#radar-filters") : qs("#detail-filters");
  const params = formParams(form);
  const response = await fetch(`/api/risks?${params}`);
  const data = await response.json();
  state[scope] = scope === "radar"
    ? data.items.filter((item) => item.source === "隐患雷达" || item.source === "天津市公安局交管通知公告")
    : data.items;
  renderTable(scope);
}

function renderTable(scope) {
  const table = qs(scope === "radar" ? "#radar-table" : "#detail-table");
  const selected = state.selected[scope];
  const header = [
    `<th class="check-cell"><input type="checkbox" data-check-all="${scope}"></th>`,
    "<th>序号</th>",
    ...columns.map(([key, label]) => {
      const isPending = scope === "radar" && !radarActiveFields.has(key);
      const text = scope === "radar" && radarLabels[key] ? radarLabels[key] : label;
      return `<th class="${isPending ? "radar-pending" : ""}">${text}</th>`;
    })
  ].join("");
  const rows = state[scope].map((item, index) => {
    const cells = columns.map(([key]) => {
      const isPending = scope === "radar" && !radarActiveFields.has(key);
      const value = isPending ? (item[key] || "未涉及") : (item[key] || "");
      const className = [
        key === "riskLevel" && value === "高" ? "status-high" : "",
        key === "riskLevel" && value === "中" ? "status-mid" : "",
        isPending ? "radar-pending" : ""
      ].filter(Boolean).join(" ");
      return `<td class="${className}" title="${escapeHtml(value)}">${escapeHtml(value)}</td>`;
    }).join("");
    return `<tr><td class="check-cell"><input type="checkbox" data-id="${item.id}" data-scope="${scope}" ${selected.has(item.id) ? "checked" : ""}></td><td>${index + 1}</td>${cells}</tr>`;
  }).join("");
  table.innerHTML = `<thead><tr>${header}</tr></thead><tbody>${rows || `<tr><td colspan="${columns.length + 2}">暂无数据</td></tr>`}</tbody>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  }[char]));
}

function setupFilters() {
  document.querySelectorAll("select[name]").forEach((select) => {
    const values = optionSets[select.name];
    if (!values) return;
    select.innerHTML = values.map((value) => `<option value="${value}">${value}</option>`).join("");
  });
}

function setupForm() {
  const grid = qs("#form-grid");
  grid.innerHTML = columns.map(([key, label]) => {
    const required = requiredRiskFields.has(key);
    const requiredMark = required ? '<span class="required-mark">*</span>' : "";
    const requiredAttr = required ? " required" : "";
    if (optionSets[key]) {
      const options = optionSets[key].filter((value) => value !== "全部").map((value) => `<option value="${value}">${value}</option>`).join("");
      const placeholder = ["customerImpact", "accessImpact", "backboneImpact", "resolved", "riskLevel"].includes(key)
        ? ""
        : '<option value="" selected disabled>请选择</option>';
      return `<label><span>${label}${requiredMark}</span><select name="${key}"${requiredAttr}>${placeholder}${options}</select></label>`;
    }
    const type = key.toLowerCase().includes("date") || key === "updatedAt" || key === "resolvedAt" ? "date" : "text";
    const placeholder = key === "owner" ? ' placeholder="请填写处理人姓名"' : "";
    return `<label><span>${label}${requiredMark}</span><input name="${key}" type="${type}"${requiredAttr}${placeholder}></label>`;
  }).join("");
  resetRiskForm();
}

function resetRiskForm() {
  const form = qs("#risk-form");
  form.reset();
  qs("select[name='resolved']").value = "未消除";
  qs("select[name='riskLevel']").value = "无";
  for (const name of ["customerImpact", "accessImpact", "backboneImpact"]) {
    qs(`select[name='${name}']`).value = "待确认";
  }
}

function cancelRisk() {
  const form = qs("#risk-form");
  const missing = [...form.querySelectorAll("[required]")]
    .filter((field) => !String(field.value || "").trim())
    .map((field) => fieldLabels[field.name] || field.name);
  qs("#risk-dialog").close();
  resetRiskForm();
  if (missing.length) {
    alert(`信息未填写完整，未保存。\n缺少：${missing.join("、")}`);
  } else {
    alert("已取消，未保存。");
  }
}

function showApp() {
  qs("#login-view").hidden = true;
  qs("#app-view").hidden = false;
  qs("#current-user").textContent = state.user.name || "Admin";
}

function showLogin() {
  qs("#app-view").hidden = true;
  qs("#login-view").hidden = false;
}

function handleLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  state.user = {
    name: String(data.get("username") || "Admin").trim() || "Admin",
    role: String(data.get("role") || "admin")
  };
  showApp();
}

async function addRisk(event) {
  event.preventDefault();
  const form = qs("#risk-form");
  if (!form.reportValidity()) return;
  const payload = Object.fromEntries(new FormData(form).entries());
  const response = await fetch("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    alert(data.error || "保存失败");
    return;
  }
  qs("#risk-dialog").close();
  resetRiskForm();
  await reloadAll();
}

async function deleteSelected(scope) {
  const ids = [...state.selected[scope]];
  if (!ids.length) {
    alert("请先勾选需要删除的数据");
    return;
  }
  if (!confirm(`确认删除 ${ids.length} 条记录？`)) return;
  const response = await fetch("/api/risks", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids })
  });
  if (!response.ok) {
    alert("删除失败");
    return;
  }
  state.selected[scope].clear();
  await reloadAll();
}

async function importCsv(file) {
  if (!file) return;
  const text = await file.text();
  const response = await fetch("/api/import", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body: text
  });
  const data = await response.json();
  alert(`导入完成：${data.imported} 条`);
  await reloadAll();
}

async function crawlRadar() {
  const panel = qs("#radar-panel");
  const status = qs("#radar-crawl-status");
  panel.classList.add("is-crawling");
  status.hidden = false;
  status.className = "radar-crawl-status";
  status.textContent = "DeepSeek 正在全力分析市政动态，请稍候...";
  try {
    const response = await fetch("/api/radar/crawl", { method: "POST" });
    const data = await response.json();
    if (!response.ok) {
      status.className = "radar-crawl-status status-error";
      status.textContent = data.error || "采集失败";
      return;
    }
    await reloadAll();
    const isOnline = data.mode === "online";
    const modeText = isOnline ? "在线采集" : "实时采集失败";
    const windowText = data.window ? `；公告发布时间范围：${escapeHtml(data.window)}` : "";
    const errorText = data.errors && data.errors.length ? `；在线访问提示：${escapeHtml(data.errors[0].error)}` : "";
    const llmText = data.llmMessage ? `；智能增强：${escapeHtml(data.llmMessage)}` : "";
    status.className = isOnline ? "radar-crawl-status status-success" : "radar-crawl-status status-warning";
    status.innerHTML = `<strong>${modeText}</strong> 来源：${escapeHtml(data.source || "天津市公安局交管通知公告")}；最近 ${data.recentDays || 5} 天公告；实时整理 ${data.scanned} 条，新增 ${data.imported} 条${windowText}。${escapeHtml(data.message || "")}${llmText}${errorText}`;
  } finally {
    panel.classList.remove("is-crawling");
  }
}

async function showHistory() {
  const params = formParams(qs("#detail-filters"));
  const response = await fetch(`/api/history?${params}`);
  const data = await response.json();
  const status = qs("#history-status");
  const isDemo = data.mode === "demo";
  status.className = `history-status ${isDemo ? "is-demo" : "is-real"}`;
  status.textContent = isDemo
    ? `当前展示系统演示数据，共 ${data.totalEvents} 次中断；导入真实数据后将自动替换展示。`
    : `当前展示真实中断数据，共 ${data.totalEvents} 次中断。`;
  const rows = data.items.map((item) => `
    <tr>
      <td>${escapeHtml(item.company)}</td>
      <td>${escapeHtml(item.business)}</td>
      <td>${escapeHtml(item.interrupted)}</td>
      <td>${escapeHtml(item.lastDate)}</td>
      <td>${escapeHtml(item.source)}</td>
    </tr>
  `).join("");
  qs("#history-table").innerHTML = `
    <thead><tr><th>分公司</th><th>影响业务</th><th>中断次数</th><th>最近中断日期</th><th>数据来源</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5">当前筛选条件下暂无历史中断数据</td></tr>'}</tbody>
  `;
  qs("#history-dialog").showModal();
}

async function importHistoryCsv(file) {
  if (!file) return;
  const body = await file.text();
  const headers = {
    "content-type": "text/csv; charset=utf-8",
    "x-file-name": encodeURIComponent(file.name)
  };
  const validationResponse = await fetch("/api/history/import?dryRun=1", {
    method: "POST",
    headers,
    body
  });
  const validation = await validationResponse.json();
  if (!validationResponse.ok) {
    alert(`历史数据校验失败：${validation.error || "文件格式不正确"}`);
    return;
  }
  if (!confirm(`已校验 ${validation.validated} 条中断事件，确认导入真实数据库？`)) return;
  const response = await fetch("/api/history/import", { method: "POST", headers, body });
  const result = await response.json();
  if (!response.ok) {
    alert(`历史数据导入失败：${result.error || "未知错误"}`);
    return;
  }
  alert(`导入完成：新增 ${result.imported} 条，重复跳过 ${result.skipped} 条。`);
  await showHistory();
}

async function reloadAll() {
  await Promise.all([fetchRisks("radar"), fetchRisks("detail")]);
}

function bindEvents() {
  qs("#login-form").addEventListener("submit", handleLogin);
  qs("#radar-filters").addEventListener("submit", (event) => {
    event.preventDefault();
    fetchRisks("radar");
  });
  qs("#detail-filters").addEventListener("submit", (event) => {
    event.preventDefault();
    fetchRisks("detail");
  });
  qs("#risk-form").addEventListener("submit", addRisk);
  qs("#risk-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    cancelRisk();
  });
  qs("#radar-import").addEventListener("change", (event) => importCsv(event.target.files[0]));
  qs("#detail-import").addEventListener("change", (event) => importCsv(event.target.files[0]));
  qs("#history-import").addEventListener("change", async (event) => {
    await importHistoryCsv(event.target.files[0]);
    event.target.value = "";
  });

  document.body.addEventListener("change", (event) => {
    const checkbox = event.target;
    if (checkbox.matches("[data-id][data-scope]")) {
      const selected = state.selected[checkbox.dataset.scope];
      checkbox.checked ? selected.add(checkbox.dataset.id) : selected.delete(checkbox.dataset.id);
    }
    if (checkbox.matches("[data-check-all]")) {
      const scope = checkbox.dataset.checkAll;
      state.selected[scope] = new Set(checkbox.checked ? state[scope].map((item) => item.id) : []);
      renderTable(scope);
    }
  });

  document.body.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    if (action === "add") qs("#risk-dialog").showModal();
    if (action === "cancel-risk") cancelRisk();
    if (action === "delete") deleteSelected(button.dataset.table);
    if (action === "template") download("/api/template");
    if (action === "export") {
      const form = button.dataset.scope === "radar" ? qs("#radar-filters") : qs("#detail-filters");
      download(`/api/export?${formParams(form)}`);
    }
    if (action === "history") showHistory();
    if (action === "history-template") download("/api/history/template");
    if (action === "close-history") qs("#history-dialog").close();
    if (action === "logout") showLogin();
    if (action === "crawl-radar") crawlRadar();
  });
}

setupFilters();
setupForm();
bindEvents();
reloadAll();
