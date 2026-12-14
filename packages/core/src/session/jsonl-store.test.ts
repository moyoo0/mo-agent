import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentError } from "../shared/errors.js";
import { generateSessionId, getDefaultSessionsDir, JsonlSessionStore } from "./jsonl-store.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-session-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("JsonlSessionStore", () => {
  it("creates, appends, loads, and clears sessions losslessly", async () => {
    const dir = await makeTempDir();
    const store = new JsonlSessionStore(dir);
    const id = generateSessionId(new Date("2026-12-13T02:00:00Z"));

    await store.create({
      sessionId: id,
      cwd: "/tmp/proj",
      model: "glm-5",
      provider: "anthropic",
    });

    await store.appendMessage(id, { role: "user", content: "第一轮问题" });
    await store.appendMessage(id, {
      role: "assistant",
      content: "收到",
      reasoningContent: "思考内容",
      toolCalls: [{ id: "c1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
    });
    await store.appendMessage(id, {
      role: "tool",
      toolCallId: "c1",
      toolName: "read_file",
      content: "file content",
    });

    const loaded = await store.load(id);
    expect(loaded.meta.model).toBe("glm-5");
    expect(loaded.messages).toHaveLength(3);
    expect(loaded.messages[1]?.reasoningContent).toBe("思考内容");
    expect(loaded.messages[1]?.toolCalls).toHaveLength(1);

    await store.appendClear(id);
    await store.appendMessage(id, { role: "user", content: "清空后的新问题" });
    const afterClear = await store.load(id);
    expect(afterClear.messages).toEqual([{ role: "user", content: "清空后的新问题" }]);

    await store.appendCompact(id, [
      { role: "user", content: "[会话历史压缩摘要] 前情提要" },
      { role: "assistant", content: "收到" },
    ]);
    await store.appendMessage(id, { role: "user", content: "压缩后新提问" });
    const afterCompact = await store.load(id);
    expect(afterCompact.messages).toEqual([
      { role: "user", content: "[会话历史压缩摘要] 前情提要" },
      { role: "assistant", content: "收到" },
      { role: "user", content: "压缩后新提问" },
    ]);
  });

  it("lists sessions sorted newest-first and rejects unsafe session IDs", async () => {
    const dir = await makeTempDir();
    const store = new JsonlSessionStore(dir);

    await store.create({
      sessionId: "s-old",
      cwd: "/tmp/a",
      model: "glm-5",
      provider: "anthropic",
    });
    await store.appendMessage("s-old", { role: "user", content: "旧会话" });

    // 显式拉开文件 mtime 差值以验证排序确定性
    await new Promise((r) => setTimeout(r, 20));

    await store.create({
      sessionId: "s-new",
      cwd: "/tmp/b",
      model: "deepseek-chat",
      provider: "openai-compatible",
    });
    await store.appendMessage("s-new", { role: "user", content: "新会话预览" });

    const list = await store.list();
    expect(list.map((s) => s.sessionId)).toEqual(["s-new", "s-old"]);
    expect(list[0]?.preview).toBe("新会话预览");

    await expect(store.load("../escape")).rejects.toSatisfy(
      (err: unknown) => err instanceof AgentError && err.code === "CONFIG_INVALID",
    );
  });

  it("resolves MO_AGENT_SESSIONS_DIR and XDG_DATA_HOME", () => {
    expect(getDefaultSessionsDir({ MO_AGENT_SESSIONS_DIR: "/tmp/my-sessions" })).toBe(
      "/tmp/my-sessions",
    );
    expect(getDefaultSessionsDir({ XDG_DATA_HOME: "/tmp/xdg-data" })).toBe(
      "/tmp/xdg-data/mo-agent/sessions",
    );
  });

  it("prefers persisted summary in list(), clears it on clear, and falls back to derived summary", async () => {
    const dir = await makeTempDir();
    const store = new JsonlSessionStore(dir);

    await store.create({
      sessionId: "s-sum",
      cwd: "/tmp/proj",
      model: "glm-5",
      provider: "anthropic",
    });
    await store.appendMessage("s-sum", { role: "user", content: "你好" });
    await store.appendMessage("s-sum", { role: "assistant", content: "你好！" });
    await store.appendMessage("s-sum", { role: "user", content: "排查单测超时问题" });

    // 无显式 summary 时应跳过寒暄并提取有效诉求
    let list = await store.list();
    expect(list[0]?.preview).toBe("排查单测超时问题");
    expect(list[0]?.hasPersistedSummary).toBe(false);

    await store.appendSummary("s-sum", "定位并修复 Vitest 单测超时问题");
    list = await store.list();
    expect(list[0]?.preview).toBe("定位并修复 Vitest 单测超时问题");
    expect(list[0]?.hasPersistedSummary).toBe(true);

    await store.appendClear("s-sum");
    const afterClear = await store.load("s-sum");
    expect(afterClear.summary).toBeUndefined();
    list = await store.list();
    expect(list[0]?.preview).toBe("(无对话内容)");
  });
});
