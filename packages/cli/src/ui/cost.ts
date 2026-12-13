import type { TokenUsage } from "@mo-agent/core";

export interface CumulativeUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cachedInputTokens: number;
  readonly turns: number;
}

export const EMPTY_USAGE: CumulativeUsage = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedInputTokens: 0,
  turns: 0,
};

interface ModelPricingPerMillion {
  readonly inputUsd: number;
  readonly cachedInputUsd: number;
  readonly outputUsd: number;
}

const MODEL_PRICING_TABLE: ReadonlyArray<readonly [RegExp, ModelPricingPerMillion]> = [
  [/^glm-5/i, { inputUsd: 0.6, cachedInputUsd: 0.12, outputUsd: 2.2 }],
  [/^glm-4\.(5|6|7)/i, { inputUsd: 0.3, cachedInputUsd: 0.06, outputUsd: 1.2 }],
  [/^deepseek-chat/i, { inputUsd: 0.27, cachedInputUsd: 0.07, outputUsd: 1.1 }],
  [/^deepseek-reasoner/i, { inputUsd: 0.55, cachedInputUsd: 0.14, outputUsd: 2.19 }],
  [/^claude-sonnet/i, { inputUsd: 3.0, cachedInputUsd: 0.3, outputUsd: 15.0 }],
  [/^claude-opus/i, { inputUsd: 15.0, cachedInputUsd: 1.5, outputUsd: 75.0 }],
  [/^claude-haiku/i, { inputUsd: 0.8, cachedInputUsd: 0.08, outputUsd: 4.0 }],
];

export function addUsage(acc: CumulativeUsage, delta: TokenUsage | undefined): CumulativeUsage {
  if (delta === undefined) {
    return acc;
  }
  return {
    inputTokens: acc.inputTokens + delta.inputTokens,
    outputTokens: acc.outputTokens + delta.outputTokens,
    reasoningTokens: acc.reasoningTokens + (delta.reasoningTokens ?? 0),
    cachedInputTokens: acc.cachedInputTokens + (delta.cachedInputTokens ?? 0),
    turns: acc.turns + 1,
  };
}

/**
 * 依据主流模型公开单价估算累计参考费用（USD）；未知模型返回 `undefined`。
 */
export function estimateCostUsd(model: string, usage: CumulativeUsage): number | undefined {
  const matched = MODEL_PRICING_TABLE.find(([pattern]) => pattern.test(model));
  if (matched === undefined) {
    return undefined;
  }
  const pricing = matched[1];
  const cost =
    (usage.inputTokens / 1_000_000) * pricing.inputUsd +
    (usage.cachedInputTokens / 1_000_000) * pricing.cachedInputUsd +
    (usage.outputTokens / 1_000_000) * pricing.outputUsd;
  return cost;
}

export function formatTokenCount(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(2)}M`;
  }
  if (count >= 10_000) {
    return `${(count / 1_000).toFixed(1)}k`;
  }
  return String(count);
}

export function formatCostReport(usage: CumulativeUsage, model: string): string {
  const est = estimateCostUsd(model, usage);
  const costText = est !== undefined ? `~$${est.toFixed(4)} USD (参考估算)` : "未知模型单价";
  const lines = [
    `会话累计用量（模型: ${model}，推理请求 ${usage.turns} 次）：`,
    `  未命中缓存输入 : ${usage.inputTokens} tokens`,
    `  缓存命中输入   : ${usage.cachedInputTokens} tokens`,
    `  输出 Token     : ${usage.outputTokens} tokens`,
    `  思考 Token     : ${usage.reasoningTokens} tokens`,
    `  参考费用       : ${costText}`,
  ];
  return lines.join("\n");
}
