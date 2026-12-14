import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type ApprovalHandler, type MoAgentConfigInput, MockProvider } from "@mo-agent/core";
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
  options: {
    env?: Record<string, string | undefined>;
    cwd?: string;
    fileConfig?: Partial<MoAgentConfigInput>;
    sessionsDir?: string;
    approvalHandler?: ApprovalHandler;
    provider?: MockProvider;
  } = {},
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
    ...(options.fileConfig !== undefined ? { fileConfig: options.fileConfig } : {}),
    ...(options.sessionsDir !== undefined ? { sessionsDir: options.sessionsDir } : {}),
    ...(options.approvalHandler !== undefined ? { approvalHandler: options.approvalHandler } : {}),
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
  it("prints CLI version on --version and includes --plain in help", async () => {
    const { program, out } = createTestHarness();

    await expect(program.parseAsync(["node", "mo-agent", "--version"])).rejects.toThrowError(
      CommanderError,
    );
    expect(out.join("\n")).toContain(CLI_VERSION);
    expect(program.helpInformation()).toContain("--plain");
  });

  it("reports missing API key hint in doctor when unset", async () => {
    const { program, out } = createTestHarness({});

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("https://api.deepseek.com/v1");
    expect(text).toContain("deepseek-chat");
    expect(text).toContain("未配置 — 请设置 DEEPSEEK_API_KEY");
  });

  it("redacts API key in doctor output and never leaks full secret", async () => {
    const secret = "sk-deepseek-supersecret-9876";
    const { program, out } = createTestHarness({ env: { DEEPSEEK_API_KEY: secret } });

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("已配置 (sk-d...9876)");
    expect(text).not.toContain(secret);
  });

  it("loads injected user fileConfig for anthropic provider and respects CLI overrides", async () => {
    const { program, out } = createTestHarness({
      fileConfig: {
        provider: "anthropic",
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        model: "glm-5",
        apiKey: "zhipu-secret-key-abcd",
      },
    });

    await program.parseAsync(["node", "mo-agent", "-m", "glm-4.7", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("anthropic");
    expect(text).toContain("https://open.bigmodel.cn/api/anthropic");
    expect(text).toContain("glm-4.7");
    expect(text).toContain("已配置 (zhip...abcd)");
    expect(text).not.toContain("zhipu-secret-key-abcd");
  });

  it("prints friendly missing API key error when running -p without credentials", async () => {
    const { program, err, getExitCode } = createTestHarness({ env: {} });

    await program.parseAsync(["node", "mo-agent", "-p", "hello"]);
    expect(getExitCode()).toBe(1);
    expect(err.join("\n")).toContain("缺少 API Key");
  });

  it("runs -p in human text mode with MockProvider and auto-runs read tools", async () => {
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

  it("blocks unapproved edit_file in -p mode and allows it when --yes is passed", async () => {
    const cwd = await makeTempDir();
    const targetFile = path.join(cwd, "target.txt");
    await fs.writeFile(targetFile, "before", "utf8");

    const deniedProvider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "edit_file",
          argumentsDelta: '{"path":"target.txt","oldText":"before","newText":"after"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "未获授权" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const deniedRun = createTestHarness({ cwd, provider: deniedProvider });
    await deniedRun.program.parseAsync(["node", "mo-agent", "-p", "修改 target.txt"]);
    expect(await fs.readFile(targetFile, "utf8")).toBe("before");
    expect(deniedRun.err.join("\n")).toContain("需要审批");

    const allowedProvider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c2",
          name: "edit_file",
          argumentsDelta: '{"path":"target.txt","oldText":"before","newText":"after"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "已修改" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const allowedRun = createTestHarness({ cwd, provider: allowedProvider });
    await allowedRun.program.parseAsync(["node", "mo-agent", "--yes", "-p", "修改 target.txt"]);
    expect(await fs.readFile(targetFile, "utf8")).toBe("after");
  });

  it("persists JSONL sessions, lists them, and restores history via --resume latest", async () => {
    const cwd = await makeTempDir();
    const sessionsDir = await makeTempDir();

    const firstProvider = new MockProvider([
      [
        { type: "text_delta", delta: "你好，我是首轮回复。" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const first = createTestHarness({ cwd, sessionsDir, provider: firstProvider });
    await first.program.parseAsync(["node", "mo-agent", "-p", "记住暗号 42"]);

    const listCmd = createTestHarness({ cwd, sessionsDir });
    await listCmd.program.parseAsync(["node", "mo-agent", "sessions", "--json"]);
    const sessions = JSON.parse(listCmd.out.join("\n")) as Array<{
      sessionId: string;
      preview: string;
      messageCount: number;
    }>;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.preview).toContain("记住暗号 42");
    expect(sessions[0]?.messageCount).toBe(2);

    const secondProvider = new MockProvider([
      [
        { type: "text_delta", delta: "暗号是 42。" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const resumed = createTestHarness({ cwd, sessionsDir, provider: secondProvider });
    await resumed.program.parseAsync([
      "node",
      "mo-agent",
      "--resume",
      "latest",
      "-p",
      "暗号是什么",
    ]);

    const sentMessages = secondProvider.recordedRequests[0]?.messages ?? [];
    expect(sentMessages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(sentMessages[0]?.content).toBe("记住暗号 42");
    expect(sentMessages[1]?.content).toBe("你好，我是首轮回复。");
    expect(sentMessages[2]?.content).toBe("暗号是什么");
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

  it("injects AGENTS.md and repo map into systemPrompt by default and skips them with --no-context", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "AGENTS.md"), "项目规范：禁止使用 console.log", "utf8");
    await fs.mkdir(path.join(cwd, "src"), { recursive: true });
    await fs.writeFile(path.join(cwd, "src/main.ts"), "export function bootstrap() {}\n", "utf8");

    const withCtxProvider = new MockProvider([
      [
        { type: "text_delta", delta: "ok" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const withCtx = createTestHarness({ cwd, provider: withCtxProvider });
    await withCtx.program.parseAsync(["node", "mo-agent", "-p", "hi"]);
    const promptWithCtx = withCtxProvider.recordedRequests[0]?.systemPrompt ?? "";
    expect(promptWithCtx).toContain("项目规范：禁止使用 console.log");
    expect(promptWithCtx).toContain("src/main.ts: function bootstrap");

    const noCtxProvider = new MockProvider([
      [
        { type: "text_delta", delta: "ok" },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const noCtx = createTestHarness({ cwd, provider: noCtxProvider });
    await noCtx.program.parseAsync(["node", "mo-agent", "--no-context", "-p", "hi"]);
    const promptNoCtx = noCtxProvider.recordedRequests[0]?.systemPrompt ?? "";
    expect(promptNoCtx).not.toContain("项目规范：禁止使用 console.log");
    expect(promptNoCtx).not.toContain("src/main.ts: function bootstrap");
  });
});
