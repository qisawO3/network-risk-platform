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

## 备份与恢复

网站运行期间可以安全备份：

```bash
npm run db:backup
```

恢复前先停止网站，再执行：

```bash
npm run db:restore -- backups/network-risk-时间.db
```

恢复工具会先生成一份 `pre-restore` 安全备份，再替换数据库。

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
