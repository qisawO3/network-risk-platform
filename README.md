# 网络资源风险管控平台

面向局域网部署的传输管线隐患管理系统，包含公安交管公告与天津交通广播双来源采集、DeepSeek 辅助分类、隐患雷达人工审核、隐患详情、历史中断统计、用户权限和 SQLite 数据库备份恢复。

## 快速开始

### 运行环境

- Windows 10/11、macOS 或 Linux。
- Node.js 24 或更高版本。
- Python 3.10 或更高版本。
- 可用的 3000 端口；也可以通过 `PORT` 环境变量修改。
- 采集功能需要能访问天津市公安局交管通知公告和天津交通广播实时路况接口。
- DeepSeek API Key 可选；不配置时使用规则解析结果。

项目没有 npm 第三方依赖，Python 爬虫也只使用标准库，因此克隆后不需要执行 `npm install` 或 `pip install`。

### 全新安装

macOS/Linux：

```bash
git clone https://github.com/qisawO3/network-risk-platform.git network-risk-platform
cd network-risk-platform
cp .env.example .env
chmod 600 .env
```

Windows PowerShell：

```powershell
git clone https://github.com/qisawO3/network-risk-platform.git network-risk-platform
Set-Location network-risk-platform
Copy-Item .env.example .env
```

首次启动前编辑 `.env`，至少把 `INITIAL_ADMIN_PASSWORD` 改成独立强密码。需要 DeepSeek 分类时，再填写 `DEEPSEEK_API_KEY`。

爬虫会自动选择可用的 Python 3.10+。Windows 依次尝试 `py -3`、`python`、`python3`；只有自动探测失败时，才需要在 `.env` 中指定实际解释器：

```text
PYTHON_EXECUTABLE=C:\Users\用户名\AppData\Local\Programs\Python\Python313\python.exe
```

```bash
npm start
```

启动后访问：

- 本机：`http://127.0.0.1:3000`
- 局域网：终端启动日志显示的 `http://局域网IP:3000`

首次数据库为空时会创建 `Admin` 账号，密码为 `.env` 中的 `INITIAL_ADMIN_PASSWORD`，登录后必须立即修改密码。

完整安装、配置、数据迁移和服务器部署说明见 [部署与运行指南](./docs/部署与运行指南.md)。

## 交接入口

- [项目交接手册](./docs/项目交接手册.md)
- [运维与故障排查](./docs/运维与故障排查.md)
- [开发接续清单](./docs/开发接续清单.md)
- [技术方案](./docs/技术方案.md)
- [分阶段交付记录](./docs/分阶段交付记录.md)

## 日常启动

```bash
cd network-risk-platform
npm start
```

本机访问 `http://127.0.0.1:3000`，局域网设备访问启动日志中显示的 LAN 地址。

## 登录与用户管理

首次启动会创建管理员账号：

```text
账号：Admin
临时密码：取自 .env 的 INITIAL_ADMIN_PASSWORD
```

首次登录必须修改临时密码。Admin 登录后可在顶部“用户管理”中创建或删除管理员、维护人员，并记录电话号码和工作单位；新用户同样必须在首次登录时修改临时密码。

权限规则：

- 管理员：用户管理、采集、删除、批量导入、历史真实数据导入，以及全部查询和录入功能。
- 维护人员：查询、导出、新增隐患和修改本人密码；不能管理用户、采集、删除或批量导入。
- 系统不允许删除当前登录用户，也不允许删除最后一个有效管理员。

必须在首次启动前用 `.env` 的 `INITIAL_ADMIN_PASSWORD` 设置独立强密码。数据库已有用户后，该配置不会重置现有密码。

### 忘记密码时本机重置

先停止网站并备份数据库，然后在部署机的交互式终端执行：

```bash
npm run db:backup
npm run user:reset-password -- Admin
```

命令会隐藏输入并要求确认临时密码；密码至少 10 位，并包含大写字母、小写字母、数字、特殊字符中的至少三类。成功后会撤销该账号的全部旧会话并写入审计日志。使用临时密码登录后，必须按页面提示设置新的正式密码。

## 数据库

系统使用 SQLite，默认数据库文件为 `data/network-risk.db`。首次启动时，如果数据库为空且存在旧的 `data/risks.json`，会自动将旧数据迁入数据库。迁移完成后，新增、删除、导入、采集和导出都直接使用数据库。

可在 `.env` 中覆盖路径：

```text
DATABASE_PATH=data/network-risk.db
BACKUP_DIR=backups
```

## 历史中断数据

“历史中断次数明细”来自数据库中的逐次中断事件，由数据库实时计算中断次数和最近中断日期。执行 `npm run seed:history` 可写入 12 条可重复测试的数据；测试数据会明确标记，成功导入第一批真实数据后会自动隐藏测试与演示数据。

在历史中断窗口点击“模板下载”，按以下字段填写 CSV：

```text
事件编号,分公司,影响业务,中断时间,恢复时间,数据来源
```

规则：

- 事件编号、分公司、影响业务、中断时间、数据来源必填。
- 中断时间支持 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm:ss`。
- 恢复时间可空，但不能早于中断时间。
- 同一数据来源下事件编号唯一，重复导入会跳过。
- 导入前先校验整份文件，存在错误时整批不写入。
- 数据库保存导入批次、导入数量和重复跳过数量。

## 隐患雷达审核联动

两个来源最近 5 天的施工候选信息经来源内指纹去重和保守的跨来源去重后，先进入“雷达待确认”，不会直接出现在隐患详情。管理员或维护人员点击雷达记录中的“审核”，补齐必填字段后执行“确认并导入隐患详情”。

审核规则：

- 待确认记录只出现在隐患雷达，未采集字段统一显示“待确认”。
- 审核成功后，同一条记录在雷达中标记“已确认”，并立即进入隐患详情。
- 数据库记录审核账号和审核时间，审核操作写入审计日志。
- 再次采集只刷新待确认记录；已确认记录及人工补充内容不会被覆盖。
- 管理员和维护人员均可审核；删除和采集仍仅限管理员。

## 备份与恢复

网站运行期间可以安全备份：

```bash
npm run db:backup
```

恢复前先停止网站，再执行：

```bash
npm run db:restore -- backups/network-risk-时间.db
```

恢复工具会先生成一份 `pre-restore` 安全备份，再替换数据库，并同时核对隐患记录、历史中断事件、用户和审计日志数量。

## 安全边界

当前版本已使用 scrypt 加盐密码哈希、数据库会话、HttpOnly Cookie、CSRF 校验、登录限流、角色权限、安全响应头和操作审计；`.env`、数据库及备份默认限制为当前系统用户可读写。

这些措施不能承诺绝对安全。当前局域网地址使用 HTTP，服务器正式部署时应通过 Nginx/Caddy 配置 HTTPS，并同时启用主机账号隔离、防火墙白名单、操作系统磁盘加密、异机加密备份和定期补丁。HTTPS 后将 `.env` 中的 `COOKIE_SECURE` 改为 `1`。

## 迁移到服务器

1. 在本机执行 `npm run db:backup`。
2. 将整个项目目录和生成的 `.db` 备份传到服务器。
3. 服务器安装 Node.js 24+ 和 Python 3。
4. 将备份文件恢复为服务器的 `data/network-risk.db`。
5. 配置服务器 `.env`，执行 `HOST=0.0.0.0 PORT=3000 npm start`。
6. 放通服务器 3000 端口，局域网终端使用服务器 IP 访问。

生产部署建议让 Node 只监听 `127.0.0.1`，由 Nginx/Caddy 提供 HTTPS；具体配置见 [部署与运行指南](./docs/部署与运行指南.md)。

## 验证

```bash
npm test
npm run test:crawler
npm run test:api
```
