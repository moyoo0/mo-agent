import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  estimateMessagesTokens,
  estimateTextTokens,
  evaluateContextBudget,
  getModelContextWindow,
} from "./token-budget.js";

describe("token-budget", () => {
  it("resolves known model context windows with safe default", () => {
    expect(getModelContextWindow("claude-sonnet-4-6")).toBe(200_000);
    expect(getModelContextWindow("gemini-2.5-pro")).toBe(1_000_000);
    expect(getModelContextWindow("glm-5")).toBe(128_000);
    expect(getModelContextWindow("deepseek-chat")).toBe(128_000);
    expect(getModelContextWindow("custom-local-model")).toBe(128_000);
  });

  it("estimates ASCII and CJK token counts reasonably", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("你好世界你好世界")).toBe(6);

    const total = estimateMessagesTokens(
      [
        { role: "user", content: "hello world" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "c1", name: "read_file", argumentsJson: '{"path":"a.ts"}' }],
        },
      ],
      "system prompt",
    );
    expect(total).toBeGreaterThan(15);
  });

  it("uses observed server tokens plus incremental message delta when available", () => {
    const messages = [
      { role: "user" as const, content: "first" },
      { role: "assistant" as const, content: "reply" },
      { role: "user" as const, content: "a".repeat(400) },
    ];

    const status = evaluateContextBudget({
      model: "glm-5",
      messages,
      observedTokens: 800,
      observedMessageCount: 2,
      maxTokensOverride: 1000,
    });

    // 800 + (4 + 400 * 0.25) = 904
    expect(status.usedTokens).toBe(904);
    expect(status.usageRatio).toBeCloseTo(0.904, 3);
    expect(status.shouldCompact).toBe(true);

    const below = evaluateContextBudget({
      model: "glm-5",
      messages: messages.slice(0, 2),
      observedTokens: 700,
      observedMessageCount: 2,
      maxTokensOverride: 1000,
    });
    expect(DEFAULT_AUTO_COMPACT_THRESHOLD).toBe(0.8);
    expect(below.shouldCompact).toBe(false);
  });
});
