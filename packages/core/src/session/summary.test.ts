import { describe, expect, it } from "vitest";
import { MockProvider } from "../providers/mock.js";
import type { ChatMessage } from "../providers/provider.js";
import { deriveSessionSummary, generateSessionSummary } from "./summary.js";

describe("session summary", () => {
  it("skips greetings, pinyin greetings, and stray slash commands when substantive user messages follow", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "你好！" },
      { role: "assistant", content: "你好，请问需要什么帮助？" },
      { role: "user", content: "帮我排查登录鉴权 Token 失效的问题" },
    ];
    expect(deriveSessionSummary(messages)).toBe("帮我排查登录鉴权 Token 失效的问题");

    expect(
      deriveSessionSummary([
        { role: "user", content: "nihao" },
        { role: "assistant", content: "你好！" },
        { role: "user", content: "你现在是什么模型" },
      ]),
    ).toBe("你现在是什么模型");

    expect(
      deriveSessionSummary([
        { role: "user", content: "/sessions" },
        { role: "assistant", content: "已收到" },
        { role: "user", content: "在当前目录下新建一个txt文件" },
      ]),
    ).toBe("在当前目录下新建一个txt文件");
  });

  it("extracts goal from compacted summary messages and combines multi-turn topics with files", () => {
    const compactedFirst: ChatMessage[] = [
      {
        role: "user",
        content:
          "[会话历史压缩摘要]\n以下是先前对话的结构化摘要：\n\n1. 用户目标与约束条件：重构 Context 预算模块\n2. 已修改：token-budget.ts",
      },
      {
        role: "assistant",
        content: "收到",
        toolCalls: [{ id: "c1", name: "edit_file", argumentsJson: '{"path":"src/budget.ts"}' }],
      },
      { role: "user", content: "补充预算超限单测" },
    ];

    const summary = deriveSessionSummary(compactedFirst, 60);
    expect(summary).toContain("重构 Context 预算模块");
    expect(summary).toContain("补充预算超限单测");
    expect(summary).toContain("[budget.ts]");
  });

  it("keeps single short user prompt clean and falls back to assistant when user missing", () => {
    expect(deriveSessionSummary([{ role: "user", content: "记住暗号 42" }])).toBe("记住暗号 42");
    expect(deriveSessionSummary([{ role: "assistant", content: "初始化就绪" }])).toBe("初始化就绪");
    expect(deriveSessionSummary([])).toBe("(无对话内容)");
  });

  it("generates cleaned one-line summary via LLMProvider and degrades when empty", async () => {
    const okProvider = new MockProvider([
      [
        { type: "text_delta", delta: '摘要："修复 grep 软链相对路径并补充测试"\n' },
        { type: "done", finishReason: "stop" },
      ],
    ]);
    const msgs: ChatMessage[] = [
      { role: "user", content: "grep 在 macOS 临时目录返回了 ../private/var" },
      { role: "assistant", content: "已使用 realCwd 修复并验证通过。" },
    ];

    const generated = await generateSessionSummary({
      provider: okProvider,
      model: "glm-5",
      messages: msgs,
    });
    expect(generated).toBe("修复 grep 软链相对路径并补充测试");

    const emptyProvider = new MockProvider([[{ type: "done", finishReason: "stop" }]]);
    const fallback = await generateSessionSummary({
      provider: emptyProvider,
      model: "glm-5",
      messages: msgs,
    });
    expect(fallback).toContain("grep 在 macOS 临时目录返回了");
  });
});
