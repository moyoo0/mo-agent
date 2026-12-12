import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { AgentError } from "./errors.js";

/** `mo-agent` 运行时配置 Schema，支持 OpenAI 兼容接口与原生 Anthropic 接口。 */
export const MoAgentConfigSchema = z.object({
  provider: z.enum(["openai-compatible", "anthropic"]).default("openai-compatible"),
  baseUrl: z.string().url().default("https://api.deepseek.com/v1"),
  model: z.string().min(1).default("deepseek-chat"),
  apiKey: z.string().min(1).optional(),
  maxTurns: z.number().int().positive().max(100).default(20),
  timeoutMs: z.number().int().positive().default(60_000),
});

export type MoAgentConfig = z.output<typeof MoAgentConfigSchema>;
export type MoAgentConfigInput = z.input<typeof MoAgentConfigSchema>;

function pickNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 返回用户级配置文件默认路径（优先 `MO_AGENT_CONFIG`，其次 `$XDG_CONFIG_HOME/mo-agent/config.json`）。
 */
export function getDefaultConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = pickNonEmpty(env.MO_AGENT_CONFIG);
  if (explicit !== undefined) {
    return explicit;
  }
  const configHome = pickNonEmpty(env.XDG_CONFIG_HOME) ?? path.join(os.homedir(), ".config");
  return path.join(configHome, "mo-agent", "config.json");
}

/**
 * 读取用户级 JSON 配置文件；若文件不存在则返回空对象 `{}`。
 */
export function readUserConfigFile(configPath: string): Partial<MoAgentConfigInput> {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return {};
    }
    throw new AgentError("CONFIG_INVALID", `无法读取配置文件: ${configPath}`, {
      cause: error,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new AgentError("CONFIG_INVALID", `配置文件 JSON 格式不合法: ${configPath}`, {
      cause: error,
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AgentError("CONFIG_INVALID", `配置文件根节点必须是 JSON 对象: ${configPath}`);
  }

  return parsed as Partial<MoAgentConfigInput>;
}

/**
 * 加载并校验运行时配置。
 * 优先级：`CLI overrides` > `MO_AGENT_* 显式环境变量` > `用户配置文件` > `第三方通用环境变量 (ANTHROPIC_* / DEEPSEEK_API_KEY)` > `默认值`。
 * 将用户配置文件置于第三方环境变量之上，可避免宿主终端为其他工具设置的全局 `ANTHROPIC_*` 覆盖 `mo-agent` 自身配置。
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<MoAgentConfigInput> = {},
  fileConfig: Partial<MoAgentConfigInput> = {},
): MoAgentConfig {
  const rawMaxTurns = pickNonEmpty(env.MO_AGENT_MAX_TURNS);
  const parsedEnvMaxTurns = rawMaxTurns !== undefined ? Number(rawMaxTurns) : undefined;

  const rawInput: Record<string, unknown> = {
    provider: overrides.provider ?? pickNonEmpty(env.MO_AGENT_PROVIDER) ?? fileConfig.provider,
    baseUrl:
      overrides.baseUrl ??
      pickNonEmpty(env.MO_AGENT_BASE_URL) ??
      fileConfig.baseUrl ??
      pickNonEmpty(env.ANTHROPIC_BASE_URL),
    model: overrides.model ?? pickNonEmpty(env.MO_AGENT_MODEL) ?? fileConfig.model,
    apiKey:
      overrides.apiKey ??
      pickNonEmpty(env.MO_AGENT_API_KEY) ??
      fileConfig.apiKey ??
      pickNonEmpty(env.ANTHROPIC_API_KEY) ??
      pickNonEmpty(env.ANTHROPIC_AUTH_TOKEN) ??
      pickNonEmpty(env.DEEPSEEK_API_KEY),
    maxTurns: overrides.maxTurns ?? parsedEnvMaxTurns ?? fileConfig.maxTurns,
    timeoutMs: overrides.timeoutMs ?? fileConfig.timeoutMs,
  };

  // 移除显式 undefined 字段，确保在 exactOptionalPropertyTypes 下能正常触发 Zod 默认值。
  const sanitized = Object.fromEntries(
    Object.entries(rawInput).filter(([, value]) => value !== undefined),
  );

  const result = MoAgentConfigSchema.safeParse(sanitized);
  if (!result.success) {
    throw new AgentError("CONFIG_INVALID", "Invalid mo-agent configuration", {
      metadata: { issues: result.error.issues },
      cause: result.error,
    });
  }
  return result.data;
}

/**
 * 对 API Key 做脱敏处理用于诊断输出（例如 `sk-1...abcd`），避免泄露完整密钥。
 */
export function redactApiKey(key: string | undefined): string {
  if (key === undefined || key.trim().length === 0) {
    return "missing";
  }
  const trimmed = key.trim();
  if (trimmed.length <= 8) {
    return "****";
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}
