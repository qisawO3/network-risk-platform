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
  user: null,
  csrfToken: "",
  reviewingRiskId: "",
  selected: { radar: new Set(), detail: new Set() }
};

const optionSets = {
  company: ["全部", "城一", "城二", "城三", "滨海新区", "北辰", "东丽", "西青", "武清", "宁河", "静海", "宝坻", "津南", "蓟州", "需研判"],
  mobilePipeImpact: ["全部", "待确认", "是", "否"],
  businessLevel: ["全部", "家客", "接入层", "骨干光缆"],
  source: ["全部", "天津交通广播实时路况", "天津市公安局交管通知公告", "隐患雷达", "分公司上报", "客响中心上报"],
  resolved: ["全部", "未消除", "已消除"],
  riskLevel: ["无", "低", "中", "高"],
  constructionType: ["市政施工", "排水施工", "管线施工", "道路养护", "水利施工", "修复", "雨污分流"],
  customerImpact: ["待确认", "是", "否"],
  accessImpact: ["待确认", "是", "否"],
  backboneImpact: ["待确认", "是", "否"]
};

function qs(selector) {
  return document.querySelector(selector);
}

const passwordIcons = {
  show: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.1 12a10.9 10.9 0 0 1 19.8 0 10.9 10.9 0 0 1-19.8 0Z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
  hide: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m2 2 20 20"></path><path d="M6.7 6.7A10.8 10.8 0 0 0 2.1 12a10.9 10.9 0 0 0 15.2 5.3"></path><path d="M10.7 10.7a2 2 0 0 0 2.6 2.6"></path><path d="M9.9 4.2A10.8 10.8 0 0 1 21.9 12a10.7 10.7 0 0 1-2.2 3.2"></path></svg>`
};

function setPasswordVisibility(input, button, visible) {
  input.type = visible ? "text" : "password";
  button.dataset.visible = visible ? "true" : "false";
  button.setAttribute("aria-label", visible ? "隐藏密码" : "显示密码");
  button.title = visible ? "隐藏密码" : "显示密码";
  button.innerHTML = visible ? passwordIcons.hide : passwordIcons.show;
}

function setupPasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    if (input.parentElement.classList.contains("password-input-wrap")) return;
    const wrapper = document.createElement("span");
    wrapper.className = "password-input-wrap";
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "password-toggle";
    wrapper.appendChild(button);
    setPasswordVisibility(input, button, false);
    button.addEventListener("click", () => {
      setPasswordVisibility(input, button, button.dataset.visible !== "true");
      input.focus();
    });
    input.form?.addEventListener("reset", () => {
      setTimeout(() => setPasswordVisibility(input, button, false), 0);
    });
  });
}

async function apiFetch(url, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}) };
  if (state.csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    headers["x-csrf-token"] = state.csrfToken;
  }
  return fetch(url, { ...options, method, headers });
}

async function readResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showLogin("登录已失效，请重新登录。");
  }
  if (data.code === "PASSWORD_CHANGE_REQUIRED") openPasswordDialog(true);
  return data;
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
  params.set("view", scope);
  const response = await apiFetch(`/api/risks?${params}`);
  const data = await readResponse(response);
  if (!response.ok) return;
  state[scope] = data.items;
  renderTable(scope);
}

function renderTable(scope) {
  const table = qs(scope === "radar" ? "#radar-table" : "#detail-table");
  const selected = state.selected[scope];
  const header = [
    `<th class="check-cell"><input type="checkbox" data-check-all="${scope}"></th>`,
    "<th>序号</th>",
    ...(scope === "radar" ? ["<th>审核状态</th>"] : []),
    ...columns.map(([key, label]) => {
      const isReviewField = scope === "radar" && !radarActiveFields.has(key);
      const text = scope === "radar" && radarLabels[key] ? radarLabels[key] : label;
      return `<th class="${isReviewField ? "radar-review-field" : ""}">${text}</th>`;
    })
  ].join("");
  const rows = state[scope].map((item, index) => {
    const awaitingReview = item.workflowStage === "radar_pending";
    const cells = columns.map(([key]) => {
      const isReviewField = scope === "radar" && !radarActiveFields.has(key);
      const value = awaitingReview && isReviewField ? "待确认" : (item[key] || "");
      const className = [
        key === "riskLevel" && value === "高" ? "status-high" : "",
        key === "riskLevel" && value === "中" ? "status-mid" : "",
        awaitingReview && isReviewField ? "radar-pending" : ""
      ].filter(Boolean).join(" ");
      return `<td class="${className}" title="${escapeHtml(value)}">${escapeHtml(value)}</td>`;
    }).join("");
    const reviewCell = scope === "radar"
      ? (awaitingReview
        ? `<td class="review-cell"><span class="review-badge is-pending">待确认</span><button type="button" data-action="review-risk" data-risk-id="${escapeHtml(item.id)}">审核</button></td>`
        : `<td class="review-cell" title="审核人：${escapeHtml(item.reviewedBy || "")}；审核时间：${escapeHtml(item.reviewedAt || "")}"><span class="review-badge is-approved">已确认</span></td>`)
      : "";
    return `<tr><td class="check-cell"><input type="checkbox" data-id="${item.id}" data-scope="${scope}" ${selected.has(item.id) ? "checked" : ""}></td><td>${index + 1}</td>${reviewCell}${cells}</tr>`;
  }).join("");
  const columnCount = columns.length + 2 + (scope === "radar" ? 1 : 0);
  table.innerHTML = `<thead><tr>${header}</tr></thead><tbody>${rows || `<tr><td colspan="${columnCount}">暂无数据</td></tr>`}</tbody>`;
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

function buildRiskFormGrid(grid, { review = false } = {}) {
  grid.innerHTML = columns.map(([key, label]) => {
    const required = requiredRiskFields.has(key);
    const displayLabel = review && key === "owner" ? "审核人" : label;
    const requiredMark = required ? '<span class="required-mark">*</span>' : "";
    const requiredAttr = required ? " required" : "";
    if (optionSets[key]) {
      const options = optionSets[key].filter((value) => value !== "全部").map((value) => `<option value="${value}">${value}</option>`).join("");
      const placeholder = ["customerImpact", "accessImpact", "backboneImpact", "resolved", "riskLevel"].includes(key)
        ? ""
        : '<option value="" selected disabled>请选择</option>';
      return `<label><span>${displayLabel}${requiredMark}</span><select name="${key}"${requiredAttr}>${placeholder}${options}</select></label>`;
    }
    const type = key.toLowerCase().includes("date") || key === "updatedAt" || key === "resolvedAt" ? "date" : "text";
    const placeholder = key === "owner" ? ' placeholder="请填写处理人姓名"' : "";
    const readOnly = review && key === "owner" ? " readonly" : "";
    return `<label><span>${displayLabel}${requiredMark}</span><input name="${key}" type="${type}"${requiredAttr}${placeholder}${readOnly}></label>`;
  }).join("");
}

function setupForm() {
  buildRiskFormGrid(qs("#form-grid"));
  buildRiskFormGrid(qs("#review-form-grid"), { review: true });
  resetRiskForm();
}

function setFormDefaults(form) {
  form.reset();
  form.elements.namedItem("resolved").value = "未消除";
  form.elements.namedItem("riskLevel").value = "无";
  for (const name of ["customerImpact", "accessImpact", "backboneImpact"]) {
    form.elements.namedItem(name).value = "待确认";
  }
  form.elements.namedItem("mobilePipeImpact").value = "待确认";
}

function resetRiskForm() {
  setFormDefaults(qs("#risk-form"));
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
  const roleLabel = state.user.role === "admin" ? "管理员" : "维护人员";
  qs("#current-user").textContent = `${state.user.displayName}（${roleLabel}）`;
  qs("#app-view").classList.toggle("role-maintainer", state.user.role === "maintainer");
  document.querySelectorAll(".admin-only").forEach((element) => {
    element.hidden = state.user.role !== "admin";
  });
}

function showLogin(message = "") {
  state.user = null;
  state.csrfToken = "";
  qs("#app-view").hidden = true;
  qs("#login-view").hidden = false;
  qs("#login-status").textContent = message;
}

async function handleLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const submit = form.querySelector("button[type='submit']");
  submit.disabled = true;
  qs("#login-status").textContent = "正在验证账号...";
  const response = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: String(data.get("username") || "").trim(),
      password: String(data.get("password") || "")
    })
  });
  const result = await response.json().catch(() => ({}));
  submit.disabled = false;
  if (!response.ok) {
    qs("#login-status").textContent = result.error || "登录失败";
    return;
  }
  state.user = result.user;
  state.csrfToken = result.csrfToken;
  qs("#login-status").textContent = "";
  showApp();
  if (state.user.mustChangePassword) openPasswordDialog(true);
  else await reloadAll();
}

async function restoreSession() {
  const response = await fetch("/api/auth/me");
  if (!response.ok) {
    showLogin();
    return;
  }
  const result = await response.json();
  state.user = result.user;
  state.csrfToken = result.csrfToken;
  showApp();
  if (state.user.mustChangePassword) openPasswordDialog(true);
  else await reloadAll();
}

function openPasswordDialog(forced = false) {
  const dialog = qs("#password-dialog");
  dialog.dataset.forced = forced ? "true" : "false";
  qs("#password-close").hidden = forced;
  qs("#password-cancel").hidden = forced;
  qs("#password-notice").textContent = forced
    ? "首次登录必须修改临时密码后才能进入系统。"
    : "新密码至少 10 位，并包含字母、数字、特殊字符中的至少三类。";
  qs("#password-form").reset();
  if (!dialog.open) dialog.showModal();
}

function closePasswordDialog() {
  const dialog = qs("#password-dialog");
  if (dialog.dataset.forced === "true") return;
  dialog.close();
}

async function changePassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  if (payload.newPassword !== payload.confirmPassword) {
    qs("#password-notice").textContent = "两次输入的新密码不一致。";
    return;
  }
  const response = await apiFetch("/api/auth/change-password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: payload.currentPassword, newPassword: payload.newPassword })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    qs("#password-notice").textContent = result.error || "密码修改失败。";
    return;
  }
  state.user = result.user;
  state.csrfToken = result.csrfToken;
  qs("#password-dialog").dataset.forced = "false";
  qs("#password-dialog").close();
  showApp();
  await reloadAll();
  alert("密码修改成功，其他登录会话已失效。");
}

async function logout() {
  await apiFetch("/api/auth/logout", { method: "POST" });
  showLogin("已安全退出。");
}

async function addRisk(event) {
  event.preventDefault();
  const form = qs("#risk-form");
  if (!form.reportValidity()) return;
  const payload = Object.fromEntries(new FormData(form).entries());
  const response = await apiFetch("/api/risks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) {
    const data = await readResponse(response);
    alert(data.error || "保存失败");
    return;
  }
  qs("#risk-dialog").close();
  resetRiskForm();
  await reloadAll();
}

function openReviewDialog(riskId) {
  const item = state.radar.find((risk) => risk.id === riskId && risk.workflowStage === "radar_pending");
  if (!item) {
    alert("该雷达记录已审核或已被刷新，请重新查询。");
    return;
  }
  state.reviewingRiskId = item.id;
  const form = qs("#review-form");
  setFormDefaults(form);
  for (const [key] of columns) {
    const field = form.elements.namedItem(key);
    if (!field) continue;
    const rawValue = String(item[key] || "").trim();
    const value = ["未涉及", "待确认"].includes(rawValue) && !radarActiveFields.has(key) ? "" : rawValue;
    if (field.tagName === "SELECT") {
      const hasOption = [...field.options].some((option) => option.value === value);
      if (value && hasOption) field.value = value;
    } else if (value) {
      field.value = value;
    }
  }
  form.elements.namedItem("updatedAt").value = new Date().toISOString().slice(0, 10);
  form.elements.namedItem("owner").value = state.user.displayName || state.user.username;
  qs("#review-context").textContent = `${item.company || "需研判"} · ${item.route || "路段待研判"} · ${item.startDate || "日期待确认"}`;
  qs("#review-status").textContent = "红色星号字段填写完整后，记录才会进入隐患详情。";
  qs("#review-form-grid").scrollTop = 0;
  qs("#review-dialog").showModal();
}

function closeReviewDialog() {
  state.reviewingRiskId = "";
  qs("#review-dialog").close();
  qs("#review-form").reset();
}

async function approveRadar(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const submit = form.querySelector("button[type='submit']");
  submit.disabled = true;
  qs("#review-status").textContent = "正在确认并写入隐患详情...";
  const response = await apiFetch(`/api/risks/${encodeURIComponent(state.reviewingRiskId)}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
  });
  const data = await readResponse(response);
  submit.disabled = false;
  if (!response.ok) {
    qs("#review-status").textContent = data.error || "审核失败，未导入隐患详情。";
    return;
  }
  closeReviewDialog();
  await reloadAll();
  alert("审核完成，已导入隐患详情。");
}

async function deleteSelected(scope) {
  const ids = [...state.selected[scope]];
  if (!ids.length) {
    alert("请先勾选需要删除的数据");
    return;
  }
  if (!confirm(`确认删除 ${ids.length} 条记录？`)) return;
  const response = await apiFetch("/api/risks", {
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
  const response = await apiFetch("/api/import", {
    method: "POST",
    headers: { "content-type": "text/csv; charset=utf-8" },
    body: text
  });
  const data = await readResponse(response);
  if (!response.ok) {
    alert(data.error || "导入失败");
    return;
  }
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
    const response = await apiFetch("/api/radar/crawl", { method: "POST" });
    const data = await readResponse(response);
    if (!response.ok) {
      status.className = "radar-crawl-status status-error";
      status.textContent = data.error || "采集失败";
      return;
    }
    await reloadAll();
    const isOnline = data.mode === "online";
    const modeText = isOnline ? "在线采集" : "实时采集失败";
    const windowText = data.window ? `；路况发布时间范围：${escapeHtml(data.window)}` : "";
    const dedupeText = data.deduplicated ? `，跨来源去重 ${data.deduplicated} 条` : "";
    const errorText = data.errors && data.errors.length
      ? `；在线访问提示：${data.errors.slice(0, 2).map((item) => `${escapeHtml(item.source || "未知来源")}：${escapeHtml(item.error || "访问失败")}`).join("；")}`
      : "";
    const llmText = data.llmMessage ? `；智能增强：${escapeHtml(data.llmMessage)}` : "";
    status.className = isOnline ? "radar-crawl-status status-success" : "radar-crawl-status status-warning";
    status.innerHTML = `<strong>${modeText}</strong> 来源：${escapeHtml(data.source || "实时交通信息")}；最近 ${data.recentDays || 5} 天信息；实时整理 ${data.scanned} 条，新增 ${data.imported} 条${dedupeText}${windowText}。${escapeHtml(data.message || "")}${llmText}${errorText}`;
  } finally {
    panel.classList.remove("is-crawling");
  }
}

async function showHistory() {
  const params = formParams(qs("#detail-filters"));
  const response = await apiFetch(`/api/history?${params}`);
  const data = await readResponse(response);
  if (!response.ok) return;
  const status = qs("#history-status");
  const isDemo = data.mode === "demo";
  const isTest = data.mode === "test";
  status.className = `history-status ${isDemo ? "is-demo" : (isTest ? "is-test" : "is-real")}`;
  status.textContent = isDemo
    ? `当前展示系统演示数据，共 ${data.totalEvents} 次中断；测试或真实数据会自动优先展示。`
    : (isTest
      ? `当前展示功能测试数据，共 ${data.totalEvents} 次中断；导入真实数据后将自动替换展示。`
      : `当前展示真实中断数据，共 ${data.totalEvents} 次中断。`);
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
  const validationResponse = await apiFetch("/api/history/import?dryRun=1", {
    method: "POST",
    headers,
    body
  });
  const validation = await readResponse(validationResponse);
  if (!validationResponse.ok) {
    alert(`历史数据校验失败：${validation.error || "文件格式不正确"}`);
    return;
  }
  if (!confirm(`已校验 ${validation.validated} 条中断事件，确认导入真实数据库？`)) return;
  const response = await apiFetch("/api/history/import", { method: "POST", headers, body });
  const result = await readResponse(response);
  if (!response.ok) {
    alert(`历史数据导入失败：${result.error || "未知错误"}`);
    return;
  }
  alert(`导入完成：新增 ${result.imported} 条，重复跳过 ${result.skipped} 条。`);
  await showHistory();
}

function renderUsers(items) {
  const rows = items.map((user) => {
    const isCurrent = user.id === state.user.id;
    const role = user.role === "admin" ? "管理员" : "维护人员";
    const passwordState = user.mustChangePassword ? "首次登录待改密" : "正常";
    const action = isCurrent
      ? '<span class="current-user-mark">当前用户</span>'
      : `<button type="button" class="danger-button" data-action="delete-user" data-user-id="${escapeHtml(user.id)}" data-user-name="${escapeHtml(user.username)}">删除</button>`;
    return `
      <tr>
        <td>${escapeHtml(user.username)}</td>
        <td>${escapeHtml(user.displayName)}</td>
        <td>${escapeHtml(user.phone || "")}</td>
        <td>${escapeHtml(user.workUnit || "")}</td>
        <td>${role}</td>
        <td>${passwordState}</td>
        <td>${escapeHtml(String(user.createdAt || "").slice(0, 10))}</td>
        <td>${action}</td>
      </tr>
    `;
  }).join("");
  qs("#user-table").innerHTML = `
    <thead><tr><th>账号</th><th>姓名</th><th>电话号码</th><th>工作单位</th><th>角色</th><th>账号状态</th><th>创建日期</th><th>操作</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8">暂无用户</td></tr>'}</tbody>
  `;
}

async function loadUsers() {
  const response = await apiFetch("/api/users");
  const data = await readResponse(response);
  if (!response.ok) {
    qs("#user-status").textContent = data.error || "用户列表加载失败。";
    return;
  }
  renderUsers(data.items || []);
  qs("#user-status").textContent = `共 ${data.items.length} 个有效账号`;
}

async function showUsers() {
  const dialog = qs("#user-dialog");
  qs("#user-form").reset();
  qs("#user-status").textContent = "正在加载用户...";
  if (!dialog.open) dialog.showModal();
  await loadUsers();
}

async function createUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector("button[type='submit']");
  submit.disabled = true;
  qs("#user-status").textContent = "正在创建账号...";
  const response = await apiFetch("/api/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(Object.fromEntries(new FormData(form).entries()))
  });
  const data = await readResponse(response);
  submit.disabled = false;
  if (!response.ok) {
    qs("#user-status").textContent = data.error || "用户创建失败。";
    return;
  }
  form.reset();
  qs("#user-status").textContent = `账号 ${data.item.username} 已创建，首次登录时必须修改临时密码。`;
  await loadUsers();
}

async function deleteUser(button) {
  const username = button.dataset.userName;
  if (!confirm(`确认删除账号 ${username}？该账号的所有登录会话将立即失效。`)) return;
  button.disabled = true;
  const response = await apiFetch(`/api/users/${encodeURIComponent(button.dataset.userId)}`, { method: "DELETE" });
  const data = await readResponse(response);
  if (!response.ok) {
    button.disabled = false;
    qs("#user-status").textContent = data.error || "用户删除失败。";
    return;
  }
  qs("#user-status").textContent = `账号 ${data.item.username} 已删除。`;
  await loadUsers();
}

async function reloadAll() {
  await Promise.all([fetchRisks("radar"), fetchRisks("detail")]);
}

function bindEvents() {
  qs("#login-form").addEventListener("submit", handleLogin);
  qs("#user-form").addEventListener("submit", createUser);
  qs("#password-form").addEventListener("submit", changePassword);
  qs("#password-dialog").addEventListener("cancel", (event) => {
    if (event.currentTarget.dataset.forced === "true") event.preventDefault();
  });
  qs("#radar-filters").addEventListener("submit", (event) => {
    event.preventDefault();
    fetchRisks("radar");
  });
  qs("#detail-filters").addEventListener("submit", (event) => {
    event.preventDefault();
    fetchRisks("detail");
  });
  qs("#risk-form").addEventListener("submit", addRisk);
  qs("#review-form").addEventListener("submit", approveRadar);
  qs("#risk-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    cancelRisk();
  });
  qs("#review-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeReviewDialog();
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
    if (action === "review-risk") openReviewDialog(button.dataset.riskId);
    if (action === "close-review") closeReviewDialog();
    if (action === "delete") deleteSelected(button.dataset.table);
    if (action === "template") download("/api/template");
    if (action === "export") {
      const form = button.dataset.scope === "radar" ? qs("#radar-filters") : qs("#detail-filters");
      const params = formParams(form);
      params.set("view", button.dataset.scope);
      download(`/api/export?${params}`);
    }
    if (action === "history") showHistory();
    if (action === "history-template") download("/api/history/template");
    if (action === "close-history") qs("#history-dialog").close();
    if (action === "users") showUsers();
    if (action === "close-users") qs("#user-dialog").close();
    if (action === "delete-user") deleteUser(button);
    if (action === "change-password") openPasswordDialog(false);
    if (action === "close-password") closePasswordDialog();
    if (action === "logout") logout();
    if (action === "crawl-radar") crawlRadar();
  });
}

setupFilters();
setupForm();
setupPasswordToggles();
bindEvents();
restoreSession();
