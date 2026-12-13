import { describe, expect, it } from "vitest";
import { MockProvider } from "../providers/mock.js";
import type { ChatMessage } from "../providers/provider.js";
import { compactConversation, pruneOldToolOutputs } from "./compactor.js";

describe("context compactor", () => {
  it("prunes old bulky tool outputs idempotently while keeping recent messages intact", () => {
    const bulky = "line\n".repeat(300);
    const recentBulky = "recent\n".repeat(300);
    const messages: ChatMessage[] = [
      { role: "user", content: "q1" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
      },
      { role: "tool", toolCallId: "c1", toolName: "read_file", content: bulky },
      { role: "user", content: "q2" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c2", name: "grep", argumentsJson: '{"pattern":"x"}' }],
      },
      { role: "tool", toolCallId: "c2", toolName: "grep", content: recentBulky },
    ];

    const once = pruneOldToolOutputs(messages, {
      keepRecentMessages: 3,
      minCharsToFold: 200,
      previewChars: 40,
    });

    expect(once.prunedCount).toBe(1);
    expect(once.savedChars).toBeGreaterThan(500);
    expect(once.messages[2]?.content).toContain("[已折叠历史工具输出: read_file");
    expect(once.messages[5]?.content).toBe(recentBulky);
    // 原数组不被就地修改
    expect(messages[2]?.content).toBe(bulky);

    const twice = pruneOldToolOutputs(once.messages, {
      keepRecentMessages: 3,
      minCharsToFold: 200,
      previewChars: 40,
    });
    expect(twice.prunedCount).toBe(0);
    expect(twice.savedChars).toBe(0);
  });

  it("compacts older turns via provider without splitting assistant toolCalls from tool results", async () => {
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "1. 目标：重构鉴权\n2. 已修改 auth.ts" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const messages: ChatMessage[] = [
      { role: "user", content: "开始重塑 auth.ts".repeat(20) },
      { role: "assistant", content: "好的，先检查配置。".repeat(20) },
      { role: "user", content: "继续读文件" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "c1", name: "read_file", argumentsJson: '{"path":"auth.ts"}' }],
      },
      { role: "tool", toolCallId: "c1", toolName: "read_file", content: "export const ok = true;" },
      { role: "user", content: "下一步怎么改" },
    ];

    // keepRecentMessages=2 原本会切在 index 4（tool 消息），安全边界应回退到 index 3（assistant toolCalls）
    const res = await compactConversation({
      provider,
      model: "glm-5",
      messages,
      keepRecentMessages: 2,
    });

    expect(res.compacted).toBe(true);
    expect(res.summary).toContain("重构鉴权");
    expect(res.messages[0]?.role).toBe("user");
    expect(res.messages[0]?.content).toContain("[会话历史压缩摘要]");
    // 原 index 3 是 assistant(toolCalls)，不应插入冗余 assistant 占位
    expect(res.messages[1]?.role).toBe("assistant");
    expect(res.messages[1]?.toolCalls?.[0]?.id).toBe("c1");
    expect(res.messages[2]?.role).toBe("tool");
    expect(res.messages[3]?.role).toBe("user");
    expect(provider.recordedRequests).toHaveLength(1);
  });

  it("inserts assistant bridge when first recent message is user and skips when history is too short", async () => {
    const provider = new MockProvider([
      [
        { type: "text_delta", delta: "摘要完成" },
        { type: "done", finishReason: "stop" },
      ],
    ]);

    const shortRes = await compactConversation({
      provider,
      model: "glm-5",
      messages: [{ role: "user", content: "hi" }],
      keepRecentMessages: 4,
    });
    expect(shortRes.compacted).toBe(false);
    expect(provider.recordedRequests).toHaveLength(0);

    const messages: ChatMessage[] = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
      { role: "assistant", content: "a2" },
    ];
    const compacted = await compactConversation({
      provider,
      model: "glm-5",
      messages,
      keepRecentMessages: 2,
    });
    expect(compacted.compacted).toBe(true);
    expect(compacted.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(compacted.messages[1]?.content).toContain("已掌握上述会话摘要");
    expect(compacted.messages[2]?.content).toBe("q2");
  });
});
