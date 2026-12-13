export interface ModelOption {
  readonly id: string;
  readonly provider: "anthropic" | "openai-compatible";
  readonly group: "zhipu" | "anthropic" | "deepseek" | "custom";
  readonly description: string;
}

export const PRESET_MODELS: readonly ModelOption[] = [
  {
    id: "glm-5",
    provider: "anthropic",
    group: "zhipu",
    description: "智谱旗舰模型（默认推荐，支持思考流与工具调用）",
  },
  {
    id: "glm-4.7",
    provider: "anthropic",
    group: "zhipu",
    description: "智谱均衡编码模型",
  },
  {
    id: "glm-4.6",
    provider: "anthropic",
    group: "zhipu",
    description: "智谱轻量通用模型",
  },
  {
    id: "glm-4.5",
    provider: "anthropic",
    group: "zhipu",
    description: "智谱高性价比快速模型",
  },
  {
    id: "claude-sonnet-4-5",
    provider: "anthropic",
    group: "anthropic",
    description: "Anthropic 均衡旗舰模型",
  },
  {
    id: "claude-opus-4-1",
    provider: "anthropic",
    group: "anthropic",
    description: "Anthropic 深度推理模型",
  },
  {
    id: "claude-haiku-4-5",
    provider: "anthropic",
    group: "anthropic",
    description: "Anthropic 超快响应模型",
  },
  {
    id: "deepseek-chat",
    provider: "openai-compatible",
    group: "deepseek",
    description: "DeepSeek V3 通用对话与编码模型",
  },
  {
    id: "deepseek-reasoner",
    provider: "openai-compatible",
    group: "deepseek",
    description: "DeepSeek R1 深度思考推理模型",
  },
];

/**
 * 根据当前配置的协议类型与接口地址，返回按相关度排序的可选模型列表；
 * 若当前正在使用自定义模型名，会自动置顶保留在列表中。
 */
export function getRecommendedModels(
  provider: "anthropic" | "openai-compatible",
  baseUrl: string,
  currentModel: string,
): readonly ModelOption[] {
  let ordered: ModelOption[];

  if (provider === "anthropic") {
    const isZhipu = baseUrl.toLowerCase().includes("bigmodel.cn");
    const zhipu = PRESET_MODELS.filter((m) => m.group === "zhipu");
    const anthropic = PRESET_MODELS.filter((m) => m.group === "anthropic");
    ordered = isZhipu ? [...zhipu, ...anthropic] : [...anthropic, ...zhipu];
  } else {
    ordered = PRESET_MODELS.filter((m) => m.provider === "openai-compatible");
  }

  if (currentModel.trim().length > 0 && !ordered.some((m) => m.id === currentModel)) {
    ordered = [
      {
        id: currentModel,
        provider,
        group: "custom",
        description: "当前配置的自定义模型",
      },
      ...ordered,
    ];
  }

  return ordered;
}

/**
 * 根据用户输入前缀或子串过滤模型候选（前缀命中优先）。
 */
export function filterModelSuggestions(
  models: readonly ModelOption[],
  query: string,
  limit = 6,
): readonly ModelOption[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return models.slice(0, limit);
  }

  const startsWith: ModelOption[] = [];
  const includes: ModelOption[] = [];
  for (const item of models) {
    const lower = item.id.toLowerCase();
    if (lower.startsWith(normalized)) {
      startsWith.push(item);
    } else if (lower.includes(normalized)) {
      includes.push(item);
    }
  }
  return [...startsWith, ...includes].slice(0, limit);
}
