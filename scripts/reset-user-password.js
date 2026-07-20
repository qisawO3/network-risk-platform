const fs = require("fs");
const path = require("path");
const { AuthRepository } = require("../lib/auth-repository");
const { loadDotEnvSync, resolveDatabasePath } = require("../lib/database-paths");

const root = path.join(__dirname, "..");
loadDotEnvSync(root);

function readHidden(prompt) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== "function") {
    throw new Error("请在交互式终端中运行此命令。");
  }
  return new Promise((resolve, reject) => {
    const characters = [];
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    const onData = (chunk) => {
      for (const character of String(chunk)) {
        if (character === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          reject(new Error("操作已取消。"));
          return;
        }
        if (character === "\r" || character === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(characters.join(""));
          return;
        }
        if (character === "\u007f" || character === "\b") {
          if (characters.length) {
            characters.pop();
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (character >= " " && character !== "\u001b") {
          characters.push(character);
          process.stdout.write("*");
        }
      }
    };
    process.stdout.write(prompt);
    process.stdin.setEncoding("utf8");
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

async function main() {
  const username = String(process.argv[2] || "Admin").trim();
  const databasePath = resolveDatabasePath(root);
  if (!fs.existsSync(databasePath)) throw new Error(`数据库不存在：${databasePath}`);

  const password = await readHidden(`请输入 ${username} 的临时密码：`);
  const confirmation = await readHidden("请再次输入临时密码：");
  if (password !== confirmation) throw new Error("两次输入的密码不一致，未执行重置。");

  const repository = new AuthRepository({ databasePath, seedInitialAdmin: false });
  try {
    const user = repository.resetPassword(username, password);
    console.log(`账号 ${user.username} 的密码已重置，旧登录会话已撤销。`);
    console.log("请使用临时密码登录，并按页面提示立即设置新的正式密码。");
  } finally {
    repository.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
