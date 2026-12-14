import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MockProvider } from "../providers/mock.js";
import type { ChatMessage } from "../providers/provider.js";
import { PermissionManager } from "../security/policy.js";
import { CheckpointManager } from "../session/checkpoint.js";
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

  it("enforces approval gate, caches allow_session, and re-prompts on dangerous commands", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "note.txt"), "keep", "utf8");

    const approvalCalls: string[] = [];
    const provider = new MockProvider([
      // Turn 1: 尝试写文件，被拒绝
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "edit_file",
          argumentsDelta: '{"path":"note.txt","oldText":"keep","newText":"changed"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Turn 2: 执行普通命令，审批返回 allow_session
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c2",
          name: "bash",
          argumentsDelta: '{"command":"echo safe-ok"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      // Turn 3: 再次执行普通命令，应命中 allow_session 自动放行；同轮高危命令必须重新审批
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c3",
          name: "bash",
          argumentsDelta: '{"command":"echo cached-ok"}',
        },
        {
          type: "tool_call_delta",
          index: 1,
          id: "c4",
          name: "bash",
          argumentsDelta: '{"command":"rm -rf /"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "完成安全测试" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const recordedMessages: ChatMessage[] = [];
    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-chat",
      cwd,
      permissionManager: new PermissionManager({ mode: "default" }),
      onMessage: (m) => {
        recordedMessages.push(m);
      },
      approvalHandler: async (req) => {
        approvalCalls.push(`${req.toolName}:${req.riskWarning ? "risky" : "normal"}`);
        if (req.toolName === "edit_file") {
          return "deny";
        }
        if (req.riskWarning !== undefined) {
          return "deny";
        }
        return "allow_session";
      },
    });

    const events = await collectEvents(session.run("测试权限拦截"));
    expect(await fs.readFile(path.join(cwd, "note.txt"), "utf8")).toBe("keep");
    expect(approvalCalls).toEqual(["edit_file:normal", "bash:normal", "bash:risky"]);

    const approvalEvents = events.filter((e) => e.type === "tool_approval_required");
    expect(approvalEvents).toHaveLength(3);
    expect(recordedMessages.length).toBeGreaterThanOrEqual(7);
  });

  it("captures pre-write checkpoints and reverts modifications and created files on undo", async () => {
    const cwd = await makeTempDir();
    const targetFile = path.join(cwd, "app.ts");
    const newFile = path.join(cwd, "extra.ts");
    await fs.writeFile(targetFile, "const v = 1;\n", "utf8");

    const provider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "edit_file",
          argumentsDelta: '{"path":"app.ts","oldText":"const v = 1;","newText":"const v = 2;"}',
        },
        {
          type: "tool_call_delta",
          index: 1,
          id: "c2",
          name: "edit_file",
          argumentsDelta: '{"path":"extra.ts","oldText":"","newText":"export const extra = true;"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "已修改并新建文件" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const ckpt = new CheckpointManager();
    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "deepseek-chat",
      cwd,
      checkpointManager: ckpt,
    });

    await collectEvents(session.run("修改 app.ts 并创建 extra.ts"));
    expect(await fs.readFile(targetFile, "utf8")).toBe("const v = 2;\n");
    expect(await fs.readFile(newFile, "utf8")).toBe("export const extra = true;");
    expect(ckpt.getUndoDepth()).toBe(1);

    const undoResult = await ckpt.undo();
    expect(undoResult.ok).toBe(true);
    expect(await fs.readFile(targetFile, "utf8")).toBe("const v = 1;\n");
    await expect(fs.stat(newFile)).rejects.toThrow();
  });

  it("supports hot-switching model via setModel and streams live tool_output_delta from bash", async () => {
    const cwd = await makeTempDir();
    const provider = new MockProvider([
      [
        {
          type: "tool_call_delta",
          index: 0,
          id: "c1",
          name: "bash",
          argumentsDelta: '{"command":"echo line-1; sleep 0.05; echo line-2"}',
        },
        { type: "done", finishReason: "tool_calls" },
      ],
      [
        { type: "text_delta", delta: "ok" },
        { type: "done", finishReason: "stop" },
      ],
      [
        { type: "text_delta", delta: "second model reply" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "glm-5",
      cwd,
    });

    const events = await collectEvents(session.run("跑两行输出"));
    const outputDeltas = events
      .filter(
        (e): e is Extract<AgentEvent, { type: "tool_output_delta" }> =>
          e.type === "tool_output_delta",
      )
      .map((e) => e.delta)
      .join("");
    expect(outputDeltas).toContain("line-1");
    expect(outputDeltas).toContain("line-2");
    expect(provider.recordedRequests[0]?.model).toBe("glm-5");

    session.setModel("glm-4.7");
    expect(session.getModel()).toBe("glm-4.7");
    await collectEvents(session.run("用新模型回复"));
    expect(provider.recordedRequests[2]?.model).toBe("glm-4.7");
  });

  it("supports manual compact() with onCompact persistence hook", async () => {
    const cwd = await makeTempDir();
    const compactSnapshots: number[] = [];
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "摘要：已完成前期分析" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const initialMessages: ChatMessage[] = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
      { role: "user", content: "q3" },
      { role: "assistant", content: "a3" },
    ];

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "glm-5",
      cwd,
      initialMessages,
      onCompact: (msgs) => {
        compactSnapshots.push(msgs.length);
      },
    });

    const result = await session.compact();
    expect(result.compacted).toBe(true);
    expect(result.summary).toContain("已完成前期分析");
    expect(compactSnapshots).toHaveLength(1);
    expect(session.getMessages()[0]?.content).toContain("[会话历史压缩摘要]");
  });

  it("automatically triggers L1/L2 context compaction when context budget exceeds threshold", async () => {
    const cwd = await makeTempDir();
    const bulky = "data-line\n".repeat(300);
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "基于压缩后的上下文继续回答。" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "glm-5",
      cwd,
      maxContextTokens: 800,
      autoCompactThreshold: 0.7,
      initialMessages: [
        { role: "user", content: "读大文件" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "read_file", argumentsJson: '{"path":"big.txt"}' }],
        },
        { role: "tool", toolCallId: "c1", toolName: "read_file", content: bulky },
        { role: "assistant", content: "已读完第一段" },
        { role: "user", content: "继续分析" },
        { role: "assistant", content: "好的，请说" },
        { role: "user", content: "整理结论" },
        { role: "assistant", content: "收到" },
      ],
    });

    expect(session.getContextBudget().shouldCompact).toBe(true);
    const events = await collectEvents(session.run("给出最终答案"));
    const compactEvents = events.filter(
      (e): e is Extract<AgentEvent, { type: "context_compacted" }> =>
        e.type === "context_compacted",
    );
    expect(compactEvents.length).toBeGreaterThanOrEqual(1);
    expect(
      (compactEvents[0]?.afterTokens ?? Infinity) < (compactEvents[0]?.beforeTokens ?? 0),
    ).toBe(true);
  });

  it("replaces messages and resets observed token baseline via replaceMessages()", async () => {
    const cwd = await makeTempDir();
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "ok" },
        { type: "usage", usage: { inputTokens: 900, outputTokens: 50 } },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: "glm-5",
      cwd,
      maxContextTokens: 1000,
    });

    await collectEvents(session.run("hi"));
    expect(session.getContextBudget().usedTokens).toBeGreaterThanOrEqual(900);

    session.replaceMessages([
      { role: "user", content: "switched question" },
      { role: "assistant", content: "switched answer" },
    ]);
    expect(session.getMessages()).toHaveLength(2);
    expect(session.getContextBudget().usedTokens).toBeLessThan(200);
  });
});
