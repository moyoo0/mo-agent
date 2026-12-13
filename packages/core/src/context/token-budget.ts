import type { ChatMessage } from "../providers/provider.js";

/** 触发自动上下文压缩的默认上下文窗口使用率阈值（80%）。 */
export const DEFAULT_AUTO_COMPACT_THRESHOLD = 0.8;

const DEFAULT_CONTEXT_WINDOW = 128_000;
const PER_MESSAGE_OVERHEAD_TOKENS = 4;

export interface ContextBudgetStatus {
  readonly usedTokens: number;
  readonly maxTokens: number;
  readonly usageRatio: number;
  readonly shouldCompact: boolean;
}

export interface EvaluateContextBudgetOptions {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly systemPrompt?: string;
  readonly observedTokens?: number;
  readonly observedMessageCount?: number;
  readonly threshold?: number;
  readonly maxTokensOverride?: number;
}

/**
 * 依据模型名称返回其标准上下文窗口上限（单位：token）。
 */
export function getModelContextWindow(model: string): number {
  const lower = model.trim().toLowerCase();
  if (lower.startsWith("claude-")) {
    return 200_000;
  }
  if (lower.startsWith("gemini-")) {
    return 1_000_000;
  }
  if (
    lower.startsWith("glm-5") ||
    lower.startsWith("glm-4") ||
    lower.startsWith("deepseek") ||
    lower.startsWith("gpt-4o") ||
    lower.startsWith("gpt-4.1") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3")
  ) {
    return 128_000;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

/**
 * 对中英混排文本进行轻量无分词器 Token 估算（CJK 约 0.7 token/字符，非 CJK 约 0.25 token/字符）。
 */
export function estimateTextTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  let cjkCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x3000 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)) {
      cjkCount += 1;
    }
  }
  const nonCjkCount = text.length - cjkCount;
  return Math.ceil(cjkCount * 0.7 + nonCjkCount * 0.25);
}

/**
 * 估算单条 `ChatMessage` 占用的上下文 Token 数，包含正文、推理内容及工具调用载荷。
 */
export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = PER_MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(message.content);
  if (message.reasoningContent !== undefined) {
    tokens += estimateTextTokens(message.reasoningContent);
  }
  if (message.toolCalls !== undefined) {
    for (const call of message.toolCalls) {
      tokens += estimateTextTokens(call.name) + estimateTextTokens(call.argumentsJson) + 4;
    }
  }
  return tokens;
}

/**
 * 估算整个消息列表与系统提示词的上下文 Token 总量。
 */
export function estimateMessagesTokens(
  messages: readonly ChatMessage[],
  systemPrompt?: string,
): number {
  let total = systemPrompt !== undefined ? estimateTextTokens(systemPrompt) + 4 : 0;
  for (const msg of messages) {
    total += estimateMessageTokens(msg);
  }
  return total;
}

/**
 * 评估当前上下文预算占用率，优先采用服务端最近一次真实回传的 Token 用量加增量估算。
 */
export function evaluateContextBudget(options: EvaluateContextBudgetOptions): ContextBudgetStatus {
  const maxTokens = options.maxTokensOverride ?? getModelContextWindow(options.model);
  const threshold = options.threshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD;

  let usedTokens: number;
  if (
    options.observedTokens !== undefined &&
    options.observedMessageCount !== undefined &&
    options.messages.length >= options.observedMessageCount
  ) {
    const deltaMessages = options.messages.slice(options.observedMessageCount);
    usedTokens = options.observedTokens + estimateMessagesTokens(deltaMessages);
  } else {
    usedTokens = estimateMessagesTokens(options.messages, options.systemPrompt);
  }

  const usageRatio = maxTokens > 0 ? usedTokens / maxTokens : 0;
  return {
    usedTokens,
    maxTokens,
    usageRatio,
    shouldCompact: usageRatio >= threshold,
  };
}
