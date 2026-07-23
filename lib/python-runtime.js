const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);
const MINIMUM_VERSION = { major: 3, minor: 10 };

function candidates({ platform = process.platform, configuredExecutable = process.env.PYTHON_EXECUTABLE } = {}) {
  const configured = String(configuredExecutable || "").trim();
  if (configured) return [{ executable: configured, prefixArgs: [], configured: true }];
  if (platform === "win32") {
    return [
      { executable: "py", prefixArgs: ["-3"] },
      { executable: "python", prefixArgs: [] },
      { executable: "python3", prefixArgs: [] }
    ];
  }
  return [
    { executable: "python3", prefixArgs: [] },
    { executable: "python", prefixArgs: [] }
  ];
}

function parseVersion(output) {
  const match = String(output || "").trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function isSupported(version) {
  return Boolean(version) && (
    version.major > MINIMUM_VERSION.major
    || (version.major === MINIMUM_VERSION.major && version.minor >= MINIMUM_VERSION.minor)
  );
}

function label(candidate) {
  return [candidate.executable, ...candidate.prefixArgs].join(" ");
}

async function resolvePythonRuntime(options = {}) {
  const run = options.run || execFileAsync;
  const attempted = [];
  for (const candidate of candidates(options)) {
    try {
      const { stdout, stderr } = await run(candidate.executable, [
        ...candidate.prefixArgs,
        "-c",
        "import sys; print('.'.join(map(str, sys.version_info[:3])))"
      ], { timeout: 5000, windowsHide: true });
      const version = parseVersion(stdout || stderr);
      if (!isSupported(version)) {
        attempted.push(`${label(candidate)}（需要 Python 3.10+）`);
        continue;
      }
      return { ...candidate, version: `${version.major}.${version.minor}.${version.patch}` };
    } catch (error) {
      attempted.push(`${label(candidate)}（${error.code === "ENOENT" ? "未找到" : "不可用"}）`);
    }
  }
  const configured = String(options.configuredExecutable || process.env.PYTHON_EXECUTABLE || "").trim();
  const guidance = configured
    ? "请检查 .env 中 PYTHON_EXECUTABLE 指向的 python.exe 是否存在且为 Python 3.10 或更高版本。"
    : "Windows 请安装 Python 3.10+，或在 .env 设置 PYTHON_EXECUTABLE=C:\\完整路径\\python.exe。";
  throw new Error(`未找到可用的 Python 3.10+ 运行环境。已尝试：${attempted.join("、")}。${guidance}`);
}

module.exports = {
  MINIMUM_VERSION,
  candidates,
  parseVersion,
  isSupported,
  resolvePythonRuntime
};
