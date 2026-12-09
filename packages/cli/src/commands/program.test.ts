import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MockProvider } from "@mo-agent/core";
import { CommanderError } from "commander";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./program.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function createTestHarness(
  options: { env?: Record<string, string | undefined>; cwd?: string; provider?: MockProvider } = {},
) {
  const out: string[] = [];
  const raw: string[] = [];
  const err: string[] = [];
  let exitCode = 0;

  const program = createProgram({
    stdout: (line) => out.push(line),
    writeRaw: (chunk) => raw.push(chunk),
    stderr: (line) => err.push(line),
    env: options.env ?? {},
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.provider !== undefined
      ? { createProvider: () => options.provider as MockProvider }
      : {}),
    setExitCode: (code) => {
      exitCode = code;
    },
  });
  program.exitOverride();
  return { program, out, raw, err, getExitCode: () => exitCode };
}

describe("mo-agent CLI", () => {
  it("prints CLI version on --version", async () => {
    const { program, out } = createTestHarness();

    await expect(program.parseAsync(["node", "mo-agent", "--version"])).rejects.toThrowError(
      CommanderError,
    );
    expect(out.join("\n")).toContain(CLI_VERSION);
  });

  it("reports missing API key hint in doctor when unset", async () => {
    const { program, out } = createTestHarness({});

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("https://api.deepseek.com/v1");
    expect(text).toContain("deepseek-chat");
    expect(text).toContain("未配置 — 请设置 DEEPSEEK_API_KEY 或 MO_AGENT_API_KEY");
  });

  it("redacts API key in doctor output and never leaks full secret", async () => {
    const secret = "sk-deepseek-supersecret-9876";
    const { program, out } = createTestHarness({ env: { DEEPSEEK_API_KEY: secret } });

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("已配置 (sk-d...9876)");
    expect(text).not.toContain(secret);
  });

  it("prints friendly missing API key error when running -p without credentials", async () => {
    const { program, err, getExitCode } = createTestHarness({ env: {} });

    await program.parseAsync(["node", "mo-agent", "-p", "hello"]);
    expect(getExitCode()).toBe(1);
    expect(err.join("\n")).toContain("缺少 API Key");
  });

  it("runs -p in human text mode with MockProvider and executes tools", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "README.txt"), "hello-m1\n", "utf8");

    const provider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "read_file",
          argumentsDelta: '{"path":"README.txt"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "文件内容是 hello-m1。" },
        { type: "usage", usage: { inputTokens: 12, outputTokens: 6 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const { program, raw, err, getExitCode } = createTestHarness({ cwd, provider });
    await program.parseAsync(["node", "mo-agent", "-p", "读取 README.txt"]);

    expect(getExitCode()).toBe(0);
    expect(raw.join("")).toContain("文件内容是 hello-m1。");
    expect(err.join("\n")).toContain("工具调用: read_file");
    expect(err.join("\n")).toContain("[Token 用量] 输入 12 / 输出 6");
  });

  it("emits valid NDJSON events in -p --json mode", async () => {
    const cwd = await makeTempDir();
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "ok" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const { program, out, getExitCode } = createTestHarness({ cwd, provider });
    await program.parseAsync(["node", "mo-agent", "-p", "hi", "--json"]);

    expect(getExitCode()).toBe(0);
    const parsed = out.map((line) => JSON.parse(line) as { type: string });
    expect(parsed.map((e) => e.type)).toEqual(["turn_start", "text_delta", "turn_end"]);
  });
});
