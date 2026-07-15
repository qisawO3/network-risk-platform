# 网络资源风险管控平台

## 启动

运行环境要求 Node.js 24 或更高版本、Python 3。

```bash
cd "/Users/dongdong/Documents/New project/network-risk-platform"
npm start
```

本机访问 `http://127.0.0.1:3000`，局域网设备访问启动日志中显示的 LAN 地址。

## 数据库

系统使用 SQLite，默认数据库文件为 `data/network-risk.db`。首次启动时，如果数据库为空且存在旧的 `data/risks.json`，会自动将旧数据迁入数据库。迁移完成后，新增、删除、导入、采集和导出都直接使用数据库。

可在 `.env` 中覆盖路径：

```text
DATABASE_PATH=data/network-risk.db
BACKUP_DIR=backups
```

## 历史中断数据

“历史中断次数明细”来自数据库中的逐次中断事件，由数据库实时计算中断次数和最近中断日期。初始页面显示明确标记的演示数据；成功导入第一批真实数据后，查询会自动隐藏演示数据。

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

## 备份与恢复

网站运行期间可以安全备份：

```bash
npm run db:backup
```

恢复前先停止网站，再执行：

```bash
npm run db:restore -- backups/network-risk-时间.db
```

恢复工具会先生成一份 `pre-restore` 安全备份，再替换数据库，并同时核对隐患记录数和历史中断事件数。

## 迁移到服务器

1. 在本机执行 `npm run db:backup`。
2. 将整个项目目录和生成的 `.db` 备份传到服务器。
3. 服务器安装 Node.js 24+ 和 Python 3。
4. 将备份文件恢复为服务器的 `data/network-risk.db`。
5. 配置服务器 `.env`，执行 `HOST=0.0.0.0 PORT=3000 npm start`。
6. 放通服务器 3000 端口，局域网终端使用服务器 IP 访问。

## 验证

```bash
npm test
npm run test:api
```
