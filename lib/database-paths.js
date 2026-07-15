const fs = require("fs");
const path = require("path");

function loadDotEnvSync(root) {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  fs.chmodSync(envPath, 0o600);
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const [key, ...parts] = line.split("=");
    const name = key.trim();
    const value = parts.join("=").trim().replace(/^["']|["']$/g, "");
    if (name && !process.env[name]) process.env[name] = value;
  }
}

function resolveConfiguredPath(root, configuredValue, fallback) {
  const value = configuredValue || fallback;
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}

function resolveDatabasePath(root) {
  return resolveConfiguredPath(root, process.env.DATABASE_PATH, path.join("data", "network-risk.db"));
}

function resolveBackupDirectory(root) {
  return resolveConfiguredPath(root, process.env.BACKUP_DIR, "backups");
}

module.exports = {
  loadDotEnvSync,
  resolveDatabasePath,
  resolveBackupDirectory
};
