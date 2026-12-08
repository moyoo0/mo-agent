import { describe, expect, it } from "vitest";
import { loadConfig, redactApiKey } from "./config.js";
import { AgentError } from "./errors.js";

describe("loadConfig", () => {
  it("provides DeepSeek defaults when env and overrides are empty", () => {
    const cfg = loadConfig({});

    expect(cfg).toEqual({
      provider: "openai-compatible",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      maxTurns: 20,
      timeoutMs: 60_000,
    });
  });

  it("falls back to DEEPSEEK_API_KEY and prefers MO_AGENT_API_KEY", () => {
    const fallbackCfg = loadConfig({ DEEPSEEK_API_KEY: "sk-deepseek-12345678" });
    expect(fallbackCfg.apiKey).toBe("sk-deepseek-12345678");

    const preferredCfg = loadConfig({
      DEEPSEEK_API_KEY: "sk-deepseek-12345678",
      MO_AGENT_API_KEY: "sk-moagent-87654321",
    });
    expect(preferredCfg.apiKey).toBe("sk-moagent-87654321");
  });

  it("applies CLI overrides over environment variables", () => {
    const cfg = loadConfig(
      {
        MO_AGENT_MODEL: "deepseek-chat",
        MO_AGENT_BASE_URL: "https://api.deepseek.com/v1",
      },
      {
        model: "deepseek-reasoner",
        maxTurns: 10,
      },
    );

    expect(cfg.model).toBe("deepseek-reasoner");
    expect(cfg.maxTurns).toBe(10);
  });

  it("throws AgentError CONFIG_INVALID on malformed inputs", () => {
    expect(() => loadConfig({ MO_AGENT_BASE_URL: "not-a-url" })).toThrowError(AgentError);

    try {
      loadConfig({ MO_AGENT_MAX_TURNS: "-5" });
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AgentError);
      expect((error as AgentError).code).toBe("CONFIG_INVALID");
    }
  });
});

describe("redactApiKey", () => {
  it("redacts long keys, masks short keys, and handles missing keys", () => {
    expect(redactApiKey(undefined)).toBe("missing");
    expect(redactApiKey("   ")).toBe("missing");
    expect(redactApiKey("short")).toBe("****");
    expect(redactApiKey("sk-1234567890abcd")).toBe("sk-1...abcd");
  });
});
