import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockProvider } from "../providers/mock.js";
import { createBuiltinToolRegistry } from "../tools/builtin.js";
import { AgentSession } from "./agent-loop.js";
import type { AgentEvent } from "./events.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-loop-"));
  tempDirs.push(dir);
  return dir;
}

async function collectEvents(gen: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const evt of gen) {
    events.push(evt);
  }
  return events;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("AgentSession", () => {
  it("streams single-turn reasoning and text deltas with usage", async () => {
    const cwd = await makeTempDir();
    const provider = new MockProvider([
      [
        { type: "reasoning_delta", delta: "先分析问题" },
        { type: "text_delta", delta: "你好，" },
        { type: "text_delta", delta: "世界！" },
        { type: "usage", usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 3 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-reasoner",
      cwd,
    });

    const events = await collectEvents(session.run("打个招呼"));
    expect(events.map((e) => e.type)).toEqual([
      "turn_start",
      "reasoning_delta",
      "text_delta",
      "text_delta",
      "turn_end",
    ]);

    const turnEnd = events.at(-1);
    expect(turnEnd).toMatchObject({
      type: "turn_end",
      turn: 1,
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 3 },
    });
  });

  it("executes multi-turn real file read -> edit -> verify loop", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "greeting.ts"), 'export const msg = "old";\n', "utf8");

    const provider = new MockProvider([
      // Turn 1: 读取文件
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_1",
          name: "read_file",
          argumentsDelta: '{"path":"greeting.ts"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Turn 2: 局部修改文件
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_2",
          name: "edit_file",
          argumentsDelta: '{"path":"greeting.ts","oldText":"\\"old\\"","newText":"\\"new\\""}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Turn 3: 最终总结
      [
        { type: "text_delta", delta: "已将 msg 更新为 new。" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-chat",
      cwd,
    });

    const events = await collectEvents(session.run("把 greeting.ts 里的 old 改成 new"));

    const updated = await fs.readFile(path.join(cwd, "greeting.ts"), "utf8");
    expect(updated).toBe('export const msg = "new";\n');

    expect(provider.recordedRequests).toHaveLength(3);
    const toolEnds = events.filter((e) => e.type === "tool_call_end");
    expect(toolEnds).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: "turn_end", turn: 3, stopReason: "end_turn" });
  });

  it("feeds invalid tool JSON and unknown tool errors back for self-correction", async () => {
    const cwd = await makeTempDir();
    const provider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "call_bad_json",
          name: "read_file",
          argumentsDelta: "{invalid",
        },
        {
          type: "tool_call_delta",
          index: 1,
          id: "call_unknown",
          name: "nonexistent_tool",
          argumentsDelta: "{}",
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "已收到错误并停止重试。" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-chat",
      cwd,
    });

    const events = await collectEvents(session.run("测试自愈"));
    const secondTurnMessages = provider.recordedRequests[1]?.messages ?? [];
    const toolMessages = secondTurnMessages.filter((m) => m.role === "tool");

    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0]?.content).toContain("[工具执行失败]");
    expect(toolMessages[1]?.content).toContain("未找到名为");
    expect(events.at(-1)).toMatchObject({ type: "turn_end", turn: 2, stopReason: "end_turn" });
  });

  it("stops with max_turns and handles AbortSignal cleanly", async () => {
    const cwd = await makeTempDir();
    const loopProvider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "grep",
          argumentsDelta: '{"pattern":"x"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c2",
          name: "grep",
          argumentsDelta: '{"pattern":"x"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
    ]);

    const session = new AgentSession({
      provider: loopProvider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-chat",
      cwd,
      maxTurns: 2,
    });

    const maxTurnEvents = await collectEvents(session.run("循环上限测试"));
    expect(maxTurnEvents.at(-1)).toMatchObject({ type: "turn_end", stopReason: "max_turns" });

    const abortController = new AbortController();
    abortController.abort();
    const abortedEvents = await collectEvents(
      session.run("取消测试", { signal: abortController.signal }),
    );
    expect(abortedEvents.at(-1)).toMatchObject({ type: "turn_end", stopReason: "aborted" });
  });
});
