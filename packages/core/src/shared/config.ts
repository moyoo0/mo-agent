import { z } from "zod";
import { AgentError } from "./errors.js";

/** `mo-agent` 运行时配置 Schema，默认面向 DeepSeek OpenAI 兼容接口。 */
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
 * 从环境变量与 CLI 显式覆盖项加载并校验运行时配置。
 * 鉴权密钥优先读取 `MO_AGENT_API_KEY`，未设置时回退读取 `DEEPSEEK_API_KEY`。
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<MoAgentConfigInput> = {},
): MoAgentConfig {
  const rawMaxTurns = pickNonEmpty(env.MO_AGENT_MAX_TURNS);
  const parsedEnvMaxTurns = rawMaxTurns !== undefined ? Number(rawMaxTurns) : undefined;

  const rawInput: Record<string, unknown> = {
    provider: overrides.provider ?? pickNonEmpty(env.MO_AGENT_PROVIDER),
    baseUrl: overrides.baseUrl ?? pickNonEmpty(env.MO_AGENT_BASE_URL),
    model: overrides.model ?? pickNonEmpty(env.MO_AGENT_MODEL),
    apiKey:
      overrides.apiKey ?? pickNonEmpty(env.MO_AGENT_API_KEY) ?? pickNonEmpty(env.DEEPSEEK_API_KEY),
    maxTurns: overrides.maxTurns ?? parsedEnvMaxTurns,
    timeoutMs: overrides.timeoutMs,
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
