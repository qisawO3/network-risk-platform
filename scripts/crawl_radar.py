#!/usr/bin/env python3
import argparse
import difflib
import hashlib
import html
import json
import os
import re
import signal
import subprocess
import sys
import ssl
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path


FIELDS = [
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
    "contact",
    "riskLevel",
    "measure",
    "resolved",
    "resolvedAt",
    "pipeTask",
    "pipeResult",
    "owner",
    "updatedAt",
    "detailBusiness",
    "mobilePipeImpact",
]

RADAR_FIELDS = {
    "company",
    "startDate",
    "source",
    "constructionInfo",
    "route",
    "constructionType",
    "owner",
    "updatedAt",
}

CONSTRUCTION_KEYWORDS = ["修路", "施工", "排水", "排水工程", "道路", "封闭", "占路", "管线", "市政", "迁改"]
FM_CONSTRUCTION_PATTERN = re.compile(
    r"施工|养护|改扩建|道路工程|排水工程|管线工程|迁改|围挡|修路|占路施工|施工占路"
)
FM_IMPACT_PATTERN = re.compile(r"封闭|断交|占路|围挡|禁止通行|改道|缓行")
DEDUPE_ACTIONS = ("封闭", "断交", "占路", "围挡", "养护", "改扩建", "排水", "管线", "迁改", "修路")

ALLOWED_COMPANIES = ["滨海新区", "北辰", "城一", "城二", "城三", "东丽", "西青", "武清", "宁河", "静海", "宝坻", "津南", "蓟州", "需研判"]
ALLOWED_CONSTRUCTION_TYPES = ["轨道施工", "排水施工", "道路养护", "水利施工", "管线施工", "市政施工"]

COMPANY_RULES = [
    (r"滨海新区", "滨海新区"),
    (r"北辰区?", "北辰"),
    (r"和平区", "城一"),
    (r"河西区", "城一"),
    (r"南开区", "城二"),
    (r"红桥区", "城二"),
    (r"河北区", "城三"),
    (r"河东区", "城三"),
    (r"东丽区?", "东丽"),
    (r"西青区?", "西青"),
    (r"武清区?", "武清"),
    (r"宁河区?", "宁河"),
    (r"静海区?", "静海"),
    (r"宝坻区?", "宝坻"),
    (r"津南区?", "津南"),
    (r"蓟州区?", "蓟州"),
]

DISTRICT_TO_COMPANY = {
    "和平区": "城一",
    "河西区": "城一",
    "南开区": "城二",
    "红桥区": "城二",
    "河北区": "城三",
    "河东区": "城三",
    "滨海新区": "滨海新区",
    "北辰区": "北辰",
    "东丽区": "东丽",
    "西青区": "西青",
    "武清区": "武清",
    "宁河区": "宁河",
    "静海区": "静海",
    "宝坻区": "宝坻",
    "津南区": "津南",
    "蓟州区": "蓟州",
}


def timeout_handler(signum, frame):
    raise TimeoutError("network request timed out")


def run_with_timeout(seconds, callback):
    previous = signal.signal(signal.SIGALRM, timeout_handler)
    signal.alarm(max(int(seconds), 1))
    try:
        return callback()
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, previous)


def load_dotenv(path):
    env_path = Path(path)
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("\"'")
        if key and not os.environ.get(key):
            os.environ[key] = value


def strip_html(value):
    value = re.sub(r"<script[\s\S]*?</script>", " ", value, flags=re.I)
    value = re.sub(r"<style[\s\S]*?</style>", " ", value, flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    value = html.unescape(value)
    return re.sub(r"\s+", " ", value).strip()


def fetch_text(url, timeout=8):
    command = [
        "curl",
        "-L",
        "-s",
        "--max-time",
        str(timeout),
        "-A",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
        "-H",
        "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "-H",
        "Accept-Language: zh-CN,zh;q=0.9",
        "-e",
        "http://ga.tj.gov.cn/",
        url,
    ]
    result = subprocess.run(command, capture_output=True, timeout=timeout + 2)
    if result.returncode != 0:
        raise RuntimeError(curl_failure_message(result))
    return result.stdout.decode("utf-8", errors="replace")


def post_json(url, payload, headers=None, timeout=60):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    command = [
        "curl",
        "-s",
        "--max-time",
        str(timeout),
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@-",
    ]
    for key, value in (headers or {}).items():
        command.extend(["-H", f"{key}: {value}"])
    command.append(url)
    result = subprocess.run(command, input=data, capture_output=True, timeout=timeout + 2)
    if result.returncode != 0:
        raise RuntimeError(curl_failure_message(result))
    return json.loads(result.stdout.decode("utf-8", errors="replace"))


def curl_failure_message(result):
    if result.returncode == 28:
        return "请求超时（curl 28）"
    detail = result.stderr.decode("utf-8", errors="replace").strip()
    return detail or f"网络请求失败（curl {result.returncode}）"


def post_form_json(url, payload, timeout=30, referer=""):
    command = [
        "curl",
        "-L",
        "-s",
        "--max-time",
        str(timeout),
        "-X",
        "POST",
        "-H",
        "Content-Type: application/x-www-form-urlencoded; charset=UTF-8",
        "-H",
        "X-Requested-With: XMLHttpRequest",
        "--data",
        urllib.parse.urlencode(payload),
    ]
    if referer:
        command.extend(["-e", referer])
    command.append(url)
    result = subprocess.run(command, capture_output=True, timeout=timeout + 2)
    if result.returncode != 0:
        raise RuntimeError(curl_failure_message(result))
    return json.loads(result.stdout.decode("utf-8-sig", errors="replace"))


def build_page_url(base_url, index):
    base = base_url.rstrip("/")
    return f"{base}/index.html" if index == 0 else f"{base}/index_{index}.html"


def pick_company(text):
    for pattern, company in COMPANY_RULES:
        if re.search(pattern, text):
            return company
    return "需研判"


def company_from_district(value):
    district = strip_html(str(value or "")).strip()
    return DISTRICT_TO_COMPANY.get(district, "需研判")


def pick_construction_type(text):
    if "地铁" in text or "轨道" in text:
        return "轨道施工"
    if "排水" in text or "积水改造" in text:
        return "排水施工"
    if "养护" in text or "绿化施工" in text:
        return "道路养护"
    if "水闸" in text or re.search(r"河道(?:治理|清淤|工程|施工)", text):
        return "水利施工"
    if "管线" in text or "管道" in text:
        return "管线施工"
    if "修路" in text or "道路" in text or "施工" in text:
        return "市政施工"
    return "市政施工"


def pick_start_date(text, fallback=""):
    match = re.search(r"(?:自|于|从)?(20\d{2})[年/-](\d{1,2})[月/-](\d{1,2})[日号]?起?", text)
    if not match:
        return fallback
    return f"{match.group(1)}-{match.group(2).zfill(2)}-{match.group(3).zfill(2)}"


def pick_route(text):
    name = r"[\u4e00-\u9fa5A-Za-z0-9]{2,24}?(?:高速|大道|公路|大街|收费站|隧道|立交桥|立交|水闸|路|道|街|线|桥|站|口|河)"
    section = re.search(fr"({name})(?:由|从)({name})(?:向|至|到)({name})", text)
    if section:
        return f"{section.group(1)}（{section.group(2)}至{section.group(3)}）"
    matches = list(dict.fromkeys(re.findall(name, text)))
    if not matches:
        return "需研判"
    if len(matches) > 1 and matches[0].endswith("高速"):
        return "、".join(matches[:2])
    return matches[0]


def parse_date(value):
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return None


def filter_recent(items, days, base_date=None):
    dated_items = [(item, parse_date(item.get("updatedAt") or item.get("startDate"))) for item in items]
    dates = [item_date for _, item_date in dated_items if item_date]
    if not dates:
        return items, ""
    anchor = base_date or max(dates)
    start = anchor - timedelta(days=max(days - 1, 0))
    filtered = [item for item, item_date in dated_items if item_date and start <= item_date <= anchor]
    return filtered, f"{start.isoformat()} 至 {anchor.isoformat()}"


def dedupe_text(value):
    value = strip_html(str(value or ""))
    value = re.sub(r"20\d{2}[年/-]\d{1,2}[月/-]\d{1,2}[日号]?", "", value)
    return re.sub(r"[\W_]+", "", value).lower()


def action_signature(item):
    text = f"{item.get('constructionInfo', '')} {item.get('route', '')}"
    return tuple(action for action in DEDUPE_ACTIONS if action in text)


def dates_are_close(left, right, maximum_days=7):
    left_date = parse_date(left.get("startDate") or left.get("updatedAt"))
    right_date = parse_date(right.get("startDate") or right.get("updatedAt"))
    return not left_date or not right_date or abs((left_date - right_date).days) <= maximum_days


def is_cross_source_duplicate(left, right):
    if left.get("source") == right.get("source"):
        return False
    left_route = dedupe_text(left.get("route"))
    right_route = dedupe_text(right.get("route"))
    if not left_route or left_route == dedupe_text("需研判") or left_route != right_route:
        return False
    if left.get("constructionType") != right.get("constructionType"):
        return False
    left_actions = action_signature(left)
    right_actions = action_signature(right)
    if not left_actions or left_actions != right_actions or not dates_are_close(left, right):
        return False
    left_info = dedupe_text(left.get("constructionInfo"))
    right_info = dedupe_text(right.get("constructionInfo"))
    similarity = difflib.SequenceMatcher(None, left_info, right_info).ratio()
    return similarity >= 0.55


def dedupe_cross_sources(items):
    kept = []
    removed = 0
    for item in items:
        if any(is_cross_source_duplicate(existing, item) for existing in kept):
            removed += 1
            continue
        kept.append(item)
    return kept, removed


def radar_item(raw):
    item = {key: ("" if key in RADAR_FIELDS else "未涉及") for key in FIELDS}
    text = f"{raw.get('constructionInfo', '')} {raw.get('route', '')}"
    item["company"] = raw.get("company") or pick_company(text)
    item["startDate"] = raw.get("startDate", "")
    item["source"] = raw.get("source", "天津市公安局交管通知公告")
    item["constructionInfo"] = raw.get("constructionInfo", "")
    item["route"] = raw.get("route") or pick_route(text)
    item["constructionType"] = raw.get("constructionType") or pick_construction_type(text)
    item["owner"] = raw.get("owner", "Admin")
    item["updatedAt"] = raw.get("updatedAt") or date.today().isoformat()
    if raw.get("sourceUrl"):
        item["sourceUrl"] = raw["sourceUrl"]
    return item


def extract_json(text):
    text = (text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.I)
        text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"(\[[\s\S]*\]|\{[\s\S]*\})", text)
        if not match:
            raise
        return json.loads(match.group(1))


def normalize_llm_value(value, allowed, fallback):
    value = strip_html(str(value or "")).strip()
    return value if value in allowed else fallback


def apply_llm_row(item, row):
    company = normalize_llm_value(row.get("company"), ALLOWED_COMPANIES, item.get("company") or "需研判")
    deterministic_company = pick_company(f"{item.get('constructionInfo', '')} {item.get('route', '')}")
    if deterministic_company != "需研判":
        company = deterministic_company
    else:
        try:
            confidence = float(row.get("confidence", 0.75))
        except (TypeError, ValueError):
            confidence = 0.75
        district_company = company_from_district(row.get("district"))
        if confidence >= 0.55 and district_company != "需研判":
            company = district_company
    construction_type = normalize_llm_value(
        row.get("constructionType"),
        ALLOWED_CONSTRUCTION_TYPES,
        item.get("constructionType") or "市政施工",
    )
    start_date = row.get("startDate") or item.get("startDate") or ""
    if start_date and not re.match(r"^20\d{2}-\d{2}-\d{2}$", str(start_date)):
        start_date = item.get("startDate") or ""
    route = strip_html(str(row.get("route") or "")).strip() or item.get("route") or "需研判"
    if len(route) > 80:
        route = route[:80]
    item["company"] = company
    item["constructionType"] = construction_type
    item["startDate"] = start_date
    item["route"] = route
    return item


def enrich_with_deepseek(items):
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        return items, {"mode": "disabled", "message": "未配置 DEEPSEEK_API_KEY，已使用规则解析结果。"}
    if not items:
        return items, {"mode": "skipped", "message": "没有可供大模型分类的公告。"}

    records = [
        {
            "index": index,
            "titleAndInfo": item.get("constructionInfo", ""),
            "routeGuess": item.get("route", ""),
            "companyGuess": item.get("company", ""),
            "typeGuess": item.get("constructionType", ""),
            "startDateGuess": item.get("startDate", ""),
            "updatedAt": item.get("updatedAt", ""),
            "needDistrictInference": item.get("company") == "需研判",
        }
        for index, item in enumerate(items)
    ]
    system_prompt = (
        "你是天津传输管线隐患雷达的数据结构化助手。"
        "请只输出 JSON 数组，不要输出解释文字。"
        "你的任务是根据天津市道路施工、排水、市政、管线、地铁等公告文本，识别精确道路/路段、行政区归属和施工类型。"
        "如果公告正文没有明确写行政区，请结合天津市道路地理常识判断该路名主要属于哪个区；"
        "例如常见道路、桥梁、高速、国省道可根据天津本地位置推断行政区。"
        "如果同一路名跨多个区或你没有把握，district 填空字符串、company 填需研判，confidence 小于0.55。"
        "分公司映射规则：和平区、河西区归城一；南开区、红桥区归城二；河北区、河东区归城三；"
        "滨海新区、北辰、东丽、西青、武清、宁河、静海、宝坻、津南、蓟州按本区名称归属；无法判断填需研判。"
        "施工类型只能从以下值选择：轨道施工、排水施工、道路养护、水利施工、管线施工、市政施工。"
        "开始日期使用 YYYY-MM-DD，无法判断时保留原值或空字符串。"
        "confidence 为0到1之间的小数，表示你对行政区归属的把握。"
    )
    user_prompt = {
        "outputSchema": [
            {
                "index": 0,
                "company": "城一",
                "district": "河西区",
                "route": "解放南路",
                "constructionType": "市政施工",
                "startDate": "2026-02-06",
                "confidence": 0.86,
            }
        ],
        "items": records,
    }
    payload = {
        "model": os.environ.get("DEEPSEEK_MODEL", "deepseek-chat"),
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": json.dumps(user_prompt, ensure_ascii=False)},
        ],
        "stream": False,
    }
    reasoning_effort = os.environ.get("DEEPSEEK_REASONING_EFFORT", "").strip()
    if reasoning_effort:
        payload["reasoning_effort"] = reasoning_effort
    try:
        response = post_json(
            "https://api.deepseek.com/chat/completions",
            payload,
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=int(os.environ.get("DEEPSEEK_TIMEOUT", "60")),
        )
        content = response["choices"][0]["message"]["content"]
        rows = extract_json(content)
        if isinstance(rows, dict):
            rows = rows.get("items") or rows.get("data") or []
        by_index = {int(row.get("index")): row for row in rows if isinstance(row, dict) and str(row.get("index", "")).isdigit()}
        enriched = [apply_llm_row(item, by_index[index]) if index in by_index else item for index, item in enumerate(items)]
        return enriched, {
            "mode": "success",
            "message": f"DeepSeek 已完成 {len(by_index)} 条公告的结构化分类。",
        }
    except Exception as exc:
        return items, {
            "mode": "error",
            "message": f"DeepSeek 智能增强未完成，已使用基础规则结果：{exc}",
        }


def parse_ga_list(source, html_text):
    old_style = parse_ga_com_items(source, html_text)
    if old_style:
        return old_style

    pattern = re.compile(
        r"<a\b[^>]*href=[\"']([^\"']*?/xxfb/tztg/jg1/[^\"']*?\.html)[\"'][^>]*>([\s\S]*?)</a>"
        r"\s*(?:</[^>]+>\s*)?(20\d{2}-\d{2}-\d{2})?",
        re.I,
    )
    links = []
    seen = set()
    for match in pattern.finditer(html_text):
        title = strip_html(match.group(2))
        if not title or not any(keyword in title for keyword in CONSTRUCTION_KEYWORDS):
            continue
        href = urllib.parse.urljoin(source["url"], match.group(1))
        if href in seen:
            continue
        seen.add(href)
        links.append({"title": title, "url": href, "publishedAt": match.group(3) or ""})
        if len(links) >= int(source.get("maxItems") or 25):
            break
    return links


def parse_ga_com_items(source, html_text):
    items = []
    seen = set()
    for match in re.finditer(r"<li\b[^>]*class=[\"'][^\"']*comItem[^\"']*[\"'][^>]*>([\s\S]*?)</li>", html_text, re.I):
        block = match.group(1)
        href_match = re.search(r"<a\b[^>]*href=[\"']\.?([^\"']+)[\"'][^>]*>", block, re.I)
        title_match = re.search(r"<div\b[^>]*class=[\"'][^\"']*title textOverflow[^\"']*[\"'][^>]*title=[\"']([^\"']+)[\"']", block, re.I)
        date_match = re.search(r"(20\d{2}-\d{2}-\d{2})", block)
        if not href_match:
            continue
        title = strip_html(title_match.group(1) if title_match else block)
        if not title or not any(keyword in title for keyword in CONSTRUCTION_KEYWORDS):
            continue
        href = urllib.parse.urljoin(source["url"].rstrip("/") + "/", href_match.group(1).lstrip("/"))
        if href in seen:
            continue
        seen.add(href)
        items.append({"title": title, "url": href, "publishedAt": date_match.group(1) if date_match else ""})
        if len(items) >= int(source.get("maxItems") or 25):
            break
    return items


def parse_ga_detail(source, list_item, html_text):
    title_match = re.search(r"<h1[^>]*>([\s\S]*?)</h1>", html_text, re.I)
    source_match = re.search(r"来源：\s*([^<\s]+)[\s\S]*?发布时间：\s*(20\d{2}-\d{2}-\d{2})", html_text)
    title = strip_html(title_match.group(1) if title_match else list_item["title"]) or list_item["title"]
    text = strip_html(html_text)
    old_start = re.search(r"自\s*([^，。；;]*?20?\d{2}[^，。；;]*?)\s*起", text)
    old_end = re.search(r"至\s*([^，。；;]*?)\s*止", text)
    old_reason = re.search(r"因([^。]*)。", text)
    sentences = [part.strip() for part in re.split(r"[。；;！？!?]", text) if part.strip()]
    sentence = next((part for part in sentences if any(keyword in part for keyword in CONSTRUCTION_KEYWORDS)), title)
    if old_reason:
        sentence = f"因{old_reason.group(1)}"
    published_at = source_match.group(2) if source_match else list_item.get("publishedAt", "")
    start_date = pick_start_date(text, published_at)
    if old_start:
        start_date = normalize_cn_date(old_start.group(1), published_at)
    construction_info = f"{title}：{sentence}"[:220]
    if old_end:
        construction_info = f"{construction_info}；结束时间：{strip_html(old_end.group(1))}"[:220]
    return radar_item(
        {
            "company": pick_company(f"{title} {sentence}"),
            "startDate": start_date,
            "source": source["name"],
            "constructionInfo": construction_info,
            "route": pick_route(f"{title} {sentence}"),
            "constructionType": pick_construction_type(f"{title} {sentence}"),
            "owner": "Admin",
            "updatedAt": published_at or date.today().isoformat(),
            "sourceUrl": list_item["url"],
        }
    )


def parse_ga_fallback(source, list_item, reason=""):
    title = strip_html(list_item.get("title", ""))
    published_at = list_item.get("publishedAt", "")
    item = radar_item(
        {
            "company": pick_company(title),
            "startDate": published_at,
            "source": source["name"],
            "constructionInfo": title,
            "route": pick_route(title),
            "constructionType": pick_construction_type(title),
            "owner": "Admin",
            "updatedAt": published_at or date.today().isoformat(),
            "sourceUrl": list_item.get("url", ""),
        }
    )
    if reason:
        item["crawlNote"] = reason
    return item


def html_lines(value):
    value = html.unescape(str(value or ""))
    value = re.sub(r"<br\s*/?>", "\n", value, flags=re.I)
    value = re.sub(r"<[^>]+>", " ", value)
    return [re.sub(r"\s+", " ", line).strip(" \t\r\n；;") for line in value.splitlines() if line.strip()]


def fm_project_lines(content):
    lines = html_lines(content)
    if not FM_CONSTRUCTION_PATTERN.search(" ".join(lines)):
        return []
    projects = []
    reason = ""
    for line in lines:
        if not line or line in {"【施工信息】", "施工信息"}:
            continue
        if re.fullmatch(r".{0,8}(?:施工预告|施工信息)[:：]?", line):
            continue
        if re.match(r"^因.{0,80}(?:施工|工程)[，,。；;]?$", line):
            reason = line.rstrip("，,。；;")
            continue
        if FM_CONSTRUCTION_PATTERN.search(line):
            projects.append(f"{reason}，{line}" if reason and not line.startswith("因") else line)
            continue
        if reason and FM_IMPACT_PATTERN.search(line):
            projects.append(f"{reason}，{line}")
    return list(dict.fromkeys(projects))


def fm_record_date(value):
    match = re.match(r"^(20\d{2}-\d{2}-\d{2})", str(value or ""))
    return match.group(1) if match else ""


def pick_fm_start_date(text, fallback):
    explicit = re.search(
        r"(?:自|于|从)\s*((?:20\d{2})[年/-]\d{1,2}[月/-]\d{1,2}[日号]?)",
        text,
    )
    if explicit:
        return normalize_cn_date(explicit.group(1), fallback)
    timed = re.search(
        r"预计\s*((?:20\d{2})[年/-]\d{1,2}[月/-]\d{1,2}[日号]?)\s*"
        r"(?:凌晨|早晨|上午|中午|下午|晚间|晚上|\d{1,2}[时点])",
        text,
    )
    return normalize_cn_date(timed.group(1), fallback) if timed else fallback


def fm_source_url(source, project):
    digest = hashlib.sha256(re.sub(r"\s+", "", project).encode("utf-8")).hexdigest()[:20]
    public_url = source.get("publicUrl") or "https://fm1068.vbegin.cn/wechat/traffic"
    return f"{public_url.split('#', 1)[0]}#project-{digest}"


def parse_fm_record(source, record):
    report_date = fm_record_date(record.get("submit") or record.get("start"))
    items = []
    for project in fm_project_lines(record.get("content")):
        route_text = re.sub(r"^因[^，,]{0,100}(?:施工|工程)[，,]\s*", "", project)
        items.append(
            radar_item(
                {
                    "company": pick_company(project),
                    "startDate": pick_fm_start_date(project, report_date),
                    "source": source["name"],
                    "constructionInfo": project[:220],
                    "route": pick_route(route_text),
                    "constructionType": pick_construction_type(project),
                    "owner": "Admin",
                    "updatedAt": report_date or date.today().isoformat(),
                    "sourceUrl": fm_source_url(source, project),
                }
            )
        )
    return items


def normalize_cn_date(value, fallback=""):
    value = strip_html(value)
    match = re.search(r"(20\d{2})[年/-](\d{1,2})[月/-](\d{1,2})", value)
    if not match:
        return fallback
    return f"{match.group(1)}-{match.group(2).zfill(2)}-{match.group(3).zfill(2)}"


def crawl_ga_traffic(source):
    list_items = []
    errors = []
    page_count = int(source.get("pages") or 2)
    timeout = int(source.get("timeout") or 15)
    for page_index in range(page_count):
        page_url = build_page_url(source["url"], page_index)
        try:
            list_html = fetch_text(page_url, timeout=timeout)
            page_items = parse_ga_list(source, list_html)
            list_items.extend(page_items)
            if page_index == 0 and not page_items:
                errors.append({"source": page_url, "error": "首页未解析出公告列表"})
        except Exception as exc:
            errors.append({"source": page_url, "error": str(exc)})
            if page_index == 0:
                return [], errors, 0
    seen = set()
    list_items = [item for item in list_items if not (item["url"] in seen or seen.add(item["url"]))]
    recent_days = int(source.get("recentDays") or 5)
    list_dates = [parse_date(item.get("publishedAt")) for item in list_items]
    list_dates = [item_date for item_date in list_dates if item_date]
    anchor = max(list_dates) if list_dates else None
    if anchor:
        start = anchor - timedelta(days=max(recent_days - 1, 0))
        list_items = [
            item for item in list_items
            if parse_date(item.get("publishedAt")) and start <= parse_date(item.get("publishedAt")) <= anchor
        ]
    max_records = int(source.get("maxRecords") or source.get("maxItems") or 25)
    max_details = int(source.get("maxDetails") or 8)
    list_items = list_items[:max_records]
    items = []
    for index, list_item in enumerate(list_items):
        if index >= max_details:
            items.append(parse_ga_fallback(source, list_item, "超过详情页读取上限，使用列表标题整理"))
            continue
        try:
            detail_html = fetch_text(list_item["url"], timeout=timeout)
            items.append(parse_ga_detail(source, list_item, detail_html))
        except Exception as exc:
            errors.append({"source": list_item["title"], "error": str(exc)})
            items.append(parse_ga_fallback(source, list_item, "详情页读取失败，使用列表标题整理"))
    return items, errors, len(list_items)


def crawl_fm1068_traffic(source):
    response = post_form_json(
        source["url"],
        {"length": int(source.get("maxItems") or 100)},
        timeout=int(source.get("timeout") or 30),
        referer=source.get("publicUrl") or source["url"],
    )
    if int(response.get("status") or 0) != 200:
        raise RuntimeError(response.get("error") or f"交通数据接口返回状态 {response.get('status')}")
    records = response.get("data")
    if not isinstance(records, list):
        raise RuntimeError("交通数据接口未返回有效列表")

    recent_days = int(source.get("recentDays") or 5)
    dated_records = [(record, parse_date(fm_record_date(record.get("submit") or record.get("start")))) for record in records]
    dates = [record_date for _, record_date in dated_records if record_date]
    if dates:
        anchor = max(dates)
        start = anchor - timedelta(days=max(recent_days - 1, 0))
        records = [
            record for record, record_date in dated_records
            if record_date and start <= record_date <= anchor
        ]

    items = []
    for record in records:
        items.extend(parse_fm_record(source, record))
    unique = {}
    for item in items:
        unique.setdefault(item.get("sourceUrl") or item.get("constructionInfo"), item)
    max_records = int(source.get("maxRecords") or 50)
    return list(unique.values())[:max_records], [], len(records)


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def main():
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
    load_dotenv(Path.cwd() / ".env")

    parser = argparse.ArgumentParser()
    parser.add_argument("--sources", required=True)
    parser.add_argument("--cache", required=True)
    parser.add_argument("--recent-days", type=int, default=5)
    args = parser.parse_args()

    sources = [source for source in load_json(args.sources) if source.get("enabled") and source.get("url")]
    all_items = []
    all_errors = []
    scanned = 0

    for source in sources:
        try:
            if source.get("siteType") == "tj-ga-traffic":
                items, errors, count = crawl_ga_traffic(source)
            elif source.get("siteType") == "fm1068-traffic":
                items, errors, count = crawl_fm1068_traffic(source)
            else:
                html_text = fetch_text(source["url"])
                text = strip_html(html_text)
                parts = [part.strip() for part in re.split(r"[。；;！？!?]", text) if part.strip()]
                candidates = [part for part in parts if any(keyword in part for keyword in CONSTRUCTION_KEYWORDS)]
                items = [
                    radar_item(
                        {
                            "company": pick_company(candidate),
                            "startDate": pick_start_date(candidate),
                            "source": source["name"],
                            "constructionInfo": candidate[:160],
                            "route": pick_route(candidate),
                            "constructionType": pick_construction_type(candidate),
                            "owner": "Admin",
                            "updatedAt": date.today().isoformat(),
                        }
                    )
                    for candidate in candidates[:20]
                ]
                errors = []
                count = len(items)
                items, _ = filter_recent(items, int(source.get("recentDays") or args.recent_days))
            all_items.extend(items)
            all_errors.extend(errors)
            scanned += count
        except Exception as exc:
            all_errors.append(
                {
                    "source": source.get("name", source.get("url", "unknown")),
                    "error": str(exc),
                    "hint": "目标网站可能限制程序化访问，本次未导入任何缓存数据。",
                }
            )

    mode = "online"
    window = ""
    if not all_items:
        all_items = []
        scanned = 0
        mode = "failed"
    else:
        all_items, window = filter_recent(all_items, args.recent_days)
        scanned = len(all_items)

    if mode == "online":
        all_items, llm_result = enrich_with_deepseek(all_items)
        all_items, deduplicated = dedupe_cross_sources(all_items)
        scanned = len(all_items)
    else:
        deduplicated = 0
        llm_result = {
            "mode": "skipped",
            "message": "实时采集失败，未调用 DeepSeek 分类。",
        }

    payload = {
        "mode": mode,
        "llmMode": llm_result["mode"],
        "llmMessage": llm_result["message"],
        "source": "、".join(source["name"] for source in sources),
        "activeSources": [source["name"] for source in sources],
        "replaceSources": list(dict.fromkeys(
            replaced
            for source in sources
            for replaced in source.get("replaces", [])
            if replaced
        )),
        "recentDays": args.recent_days,
        "window": window,
        "scanned": scanned,
        "deduplicated": deduplicated,
        "items": all_items,
        "errors": all_errors,
        "message": (
            "在线采集完成，已整理为隐患雷达记录。"
            if mode == "online"
            else "目标站在线访问受限，本次未导入任何数据；请稍后重试。"
        ),
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
