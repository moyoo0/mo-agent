import { describe, expect, it } from "vitest";
import { addUsage, EMPTY_USAGE, estimateCostUsd, formatCostReport } from "./cost.js";

describe("cost utilities", () => {
  it("accumulates usage across turns and formats cost report", () => {
    let usage = EMPTY_USAGE;
    usage = addUsage(usage, {
      inputTokens: 1000,
      outputTokens: 500,
      reasoningTokens: 200,
      cachedInputTokens: 2000,
    });
    usage = addUsage(usage, {
      inputTokens: 500,
      outputTokens: 300,
    });

    expect(usage).toEqual({
      inputTokens: 1500,
      outputTokens: 800,
      reasoningTokens: 200,
      cachedInputTokens: 2000,
      turns: 2,
    });

    const est = estimateCostUsd("glm-5", usage);
    expect(est).toBeDefined();
    expect(est ?? 0).toBeGreaterThan(0);

    const report = formatCostReport(usage, "glm-5");
    expect(report).toContain("1500 tokens");
    expect(report).toContain("2000 tokens");
    expect(report).toContain("~$");
  });

  it("returns undefined cost for unknown custom model names", () => {
    const est = estimateCostUsd("my-local-ollama-model", {
      ...EMPTY_USAGE,
      inputTokens: 100,
      outputTokens: 50,
    });
    expect(est).toBeUndefined();
  });
});
