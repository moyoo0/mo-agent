import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getDefaultConfigPath, loadConfig, readUserConfigFile, redactApiKey } from "./config.js";
import { AgentError } from "./errors.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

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

  it("falls back to DEEPSEEK_API_KEY and ANTHROPIC_* env vars with proper priority", () => {
    const fallbackCfg = loadConfig({ DEEPSEEK_API_KEY: "sk-deepseek-12345678" });
    expect(fallbackCfg.apiKey).toBe("sk-deepseek-12345678");

    const anthropicCfg = loadConfig({
      ANTHROPIC_BASE_URL: "https://open.bigmodel.cn/api/anthropic",
      ANTHROPIC_API_KEY: "zhipu-key-1234",
      DEEPSEEK_API_KEY: "sk-deepseek-12345678",
    });
    expect(anthropicCfg.baseUrl).toBe("https://open.bigmodel.cn/api/anthropic");
    expect(anthropicCfg.apiKey).toBe("zhipu-key-1234");

    const preferredCfg = loadConfig({
      ANTHROPIC_API_KEY: "zhipu-key-1234",
      MO_AGENT_API_KEY: "sk-moagent-87654321",
    });
    expect(preferredCfg.apiKey).toBe("sk-moagent-87654321");
  });

  it("applies precedence overrides > MO_AGENT_* > fileConfig > fallback env > defaults", () => {
    const cfg = loadConfig(
      {
        MO_AGENT_MODEL: "glm-4.7",
        ANTHROPIC_BASE_URL: "https://other.proxy.example/anthropic",
        ANTHROPIC_API_KEY: "other-tool-key",
      },
      {
        maxTurns: 10,
      },
      {
        provider: "anthropic",
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        model: "glm-5",
        apiKey: "file-secret-key",
        maxTurns: 30,
      },
    );

    expect(cfg.provider).toBe("anthropic");
    expect(cfg.baseUrl).toBe("https://open.bigmodel.cn/api/anthropic");
    expect(cfg.model).toBe("glm-4.7");
    expect(cfg.apiKey).toBe("file-secret-key");
    expect(cfg.maxTurns).toBe(10);

    const overriddenByMoEnv = loadConfig(
      {
        MO_AGENT_BASE_URL: "https://custom.mo.example/v1",
        MO_AGENT_API_KEY: "mo-override-key",
      },
      {},
      {
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        apiKey: "file-secret-key",
      },
    );
    expect(overriddenByMoEnv.baseUrl).toBe("https://custom.mo.example/v1");
    expect(overriddenByMoEnv.apiKey).toBe("mo-override-key");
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

describe("readUserConfigFile & getDefaultConfigPath", () => {
  it("resolves MO_AGENT_CONFIG or XDG_CONFIG_HOME", () => {
    expect(getDefaultConfigPath({ MO_AGENT_CONFIG: "/tmp/custom.json" })).toBe("/tmp/custom.json");
    expect(getDefaultConfigPath({ XDG_CONFIG_HOME: "/tmp/xdg" })).toBe(
      "/tmp/xdg/mo-agent/config.json",
    );
  });

  it("returns empty object on missing file and parses valid JSON config", async () => {
    const dir = await makeTempDir();
    expect(readUserConfigFile(path.join(dir, "missing.json"))).toEqual({});

    const cfgPath = path.join(dir, "config.json");
    await fs.writeFile(cfgPath, JSON.stringify({ provider: "anthropic", model: "glm-5" }), "utf8");
    expect(readUserConfigFile(cfgPath)).toEqual({ provider: "anthropic", model: "glm-5" });

    const badPath = path.join(dir, "bad.json");
    await fs.writeFile(badPath, "{bad json", "utf8");
    expect(() => readUserConfigFile(badPath)).toThrowError(AgentError);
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
