import { describe, expect, it } from "vitest";
import { filterModelSuggestions, getRecommendedModels } from "./models.js";

describe("model catalog utilities", () => {
  it("prioritizes Zhipu GLM models for bigmodel.cn anthropic endpoint", () => {
    const models = getRecommendedModels(
      "anthropic",
      "https://open.bigmodel.cn/api/anthropic",
      "glm-5",
    );
    expect(models[0]?.id).toBe("glm-5");
    expect(models.some((m) => m.id === "glm-4.7")).toBe(true);
    expect(models.some((m) => m.id === "claude-sonnet-4-5")).toBe(true);
    expect(models.some((m) => m.id === "deepseek-chat")).toBe(false);
  });

  it("prioritizes DeepSeek models for openai-compatible and preserves custom active model", () => {
    const models = getRecommendedModels(
      "openai-compatible",
      "https://api.deepseek.com/v1",
      "my-custom-vllm",
    );
    expect(models[0]?.id).toBe("my-custom-vllm");
    expect(models[1]?.id).toBe("deepseek-chat");
    expect(models[2]?.id).toBe("deepseek-reasoner");
  });

  it("filters model suggestions with prefix priority", () => {
    const models = getRecommendedModels(
      "anthropic",
      "https://open.bigmodel.cn/api/anthropic",
      "glm-5",
    );
    expect(filterModelSuggestions(models, "glm-4").map((m) => m.id)).toEqual([
      "glm-4.7",
      "glm-4.6",
      "glm-4.5",
    ]);
  });
});
