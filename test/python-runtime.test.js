const test = require("node:test");
const assert = require("node:assert/strict");
const {
  candidates,
  parseVersion,
  resolvePythonRuntime
} = require("../lib/python-runtime");

test("Windows 优先使用 py -3，并提供 python 和 python3 回退", () => {
  assert.deepEqual(candidates({ platform: "win32", configuredExecutable: "" }), [
    { executable: "py", prefixArgs: ["-3"] },
    { executable: "python", prefixArgs: [] },
    { executable: "python3", prefixArgs: [] }
  ]);
});

test("配置的 Python 路径优先且支持包含空格", () => {
  assert.deepEqual(candidates({
    platform: "win32",
    configuredExecutable: "C:\\Program Files\\Python311\\python.exe"
  }), [{
    executable: "C:\\Program Files\\Python311\\python.exe",
    prefixArgs: [],
    configured: true
  }]);
});

test("自动探测会跳过缺失命令并选择可用的 Python 3.10+", async () => {
  const calls = [];
  const runtime = await resolvePythonRuntime({
    platform: "win32",
    configuredExecutable: "",
    run: async (executable, args) => {
      calls.push({ executable, args });
      if (executable === "py") {
        const error = new Error("not found");
        error.code = "ENOENT";
        throw error;
      }
      return { stdout: "3.11.9\n", stderr: "" };
    }
  });
  assert.equal(runtime.executable, "python");
  assert.equal(runtime.version, "3.11.9");
  assert.deepEqual(calls[0].args.slice(0, 2), ["-3", "-c"]);
});

test("版本解析和低版本拒绝规则明确", async () => {
  assert.deepEqual(parseVersion("3.10.2\n"), { major: 3, minor: 10, patch: 2 });
  await assert.rejects(resolvePythonRuntime({
    platform: "linux",
    configuredExecutable: "/opt/python/bin/python",
    run: async () => ({ stdout: "3.9.18\n", stderr: "" })
  }), /需要 Python 3\.10\+/);
});
