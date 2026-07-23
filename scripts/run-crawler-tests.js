const path = require("path");
const { spawnSync } = require("child_process");
const { resolvePythonRuntime } = require("../lib/python-runtime");

async function main() {
  const root = path.resolve(__dirname, "..");
  const runtime = await resolvePythonRuntime();
  const result = spawnSync(runtime.executable, [
    ...runtime.prefixArgs,
    "-m",
    "unittest",
    "discover",
    "-s",
    "test",
    "-p",
    "test_crawl_radar.py"
  ], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      PYTHONUTF8: "1"
    }
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
