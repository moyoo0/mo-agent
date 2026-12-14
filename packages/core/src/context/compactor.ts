import type { ChatMessage, LLMProvider } from "../providers/provider.js";
import { estimateMessagesTokens } from "./token-budget.js";

const FOLDED_MARKER = "[已折叠历史工具输出:";
const DEFAULT_KEEP_RECENT_L1 = 6;
const DEFAULT_MIN_CHARS_TO_FOLD = 600;
const DEFAULT_PREVIEW_CHARS = 120;
const DEFAULT_KEEP_RECENT_L2 = 4;
const MAX_TRANSCRIPT_CHARS_FOR_SUMMARY = 40_000;

const COMPACT_SYSTEM_PROMPT = [
  "你是上下文压缩助手。请将较早的编程协作对话浓缩为一份精准、客观、可继续执行的中文工作记忆摘要。",
  "请严格按以下四部分分点输出，只陈述对话中实际出现的文件路径、符号、命令结果与事实：",
  "1. 用户目标与约束条件",
  "2. 已阅读/修改的关键文件、符号与技术结论",
  "3. 已执行的命令、测试或检查结果",
  "4. 尚未完成或待跟进的事项",
].join("\n");

export interface PruneToolOutputsOptions {
  readonly keepRecentMessages?: number;
  readonly minCharsToFold?: number;
  readonly previewChars?: number;
}

export interface PruneToolOutputsResult {
  readonly messages: ChatMessage[];
  readonly prunedCount: number;
  readonly savedChars: number;
}

export interface CompactConversationOptions {
  readonly provider: LLMProvider;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly systemPrompt?: string;
  readonly keepRecentMessages?: number;
  readonly signal?: AbortSignal;
}

export interface CompactConversationResult {
  readonly compacted: boolean;
  readonly messages: ChatMessage[];
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly summary?: string;
}

/**
 * L1 上下文裁剪（零 LLM 成本）：将早期冗长的工具输出折叠为简明占位摘要，同时保留最近数条消息完整内容。
 */
export function pruneOldToolOutputs(
  messages: readonly ChatMessage[],
  options: PruneToolOutputsOptions = {},
): PruneToolOutputsResult {
  const keepRecent = options.keepRecentMessages ?? DEFAULT_KEEP_RECENT_L1;
  const minChars = options.minCharsToFold ?? DEFAULT_MIN_CHARS_TO_FOLD;
  const previewChars = options.previewChars ?? DEFAULT_PREVIEW_CHARS;
  const cutoff = Math.max(0, messages.length - keepRecent);

  let prunedCount = 0;
  let savedChars = 0;

  const nextMessages = messages.map((msg, idx) => {
    if (
      idx >= cutoff ||
      msg.role !== "tool" ||
      msg.content.length <= minChars ||
      msg.content.includes(FOLDED_MARKER)
    ) {
      return msg;
    }

    const preview = msg.content.slice(0, previewChars).replace(/\s+$/, "");
    const toolLabel = msg.toolName ?? "tool";
    const foldedContent = `${preview}...\n${FOLDED_MARKER} ${toolLabel}，原长 ${msg.content.length} 字符]`;
    if (foldedContent.length >= msg.content.length) {
      return msg;
    }

    prunedCount += 1;
    savedChars += msg.content.length - foldedContent.length;
    return {
      ...msg,
      content: foldedContent,
    };
  });

  return {
    messages: nextMessages,
    prunedCount,
    savedChars,
  };
}

function formatMessagesForSummary(messages: readonly ChatMessage[]): string {
  const pruned = pruneOldToolOutputs(messages, {
    keepRecentMessages: 0,
    minCharsToFold: 500,
    previewChars: 160,
  });

  const blocks: string[] = [];
  for (const msg of pruned.messages) {
    if (msg.role === "assistant" && msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
      const callsText = msg.toolCalls
        .map((c) => `${c.name}(${c.argumentsJson.slice(0, 200)})`)
        .join(", ");
      const body = msg.content.trim().length > 0 ? `${msg.content.trim()}\n` : "";
      blocks.push(`[ASSISTANT]\n${body}[调用工具]: ${callsText}`);
      continue;
    }
    if (msg.role === "tool") {
      blocks.push(`[TOOL:${msg.toolName ?? "unknown"}]\n${msg.content}`);
      continue;
    }
    blocks.push(`[${msg.role.toUpperCase()}]\n${msg.content}`);
  }

  const joined = blocks.join("\n\n---\n\n");
  if (joined.length <= MAX_TRANSCRIPT_CHARS_FOR_SUMMARY) {
    return joined;
  }
  return `${joined.slice(0, MAX_TRANSCRIPT_CHARS_FOR_SUMMARY)}\n\n...(更长历史已截断)`;
}

function computeSafeSplitIndex(messages: readonly ChatMessage[], keepRecent: number): number {
  let splitIndex = Math.max(0, messages.length - keepRecent);
  // 绝不将 assistant(toolCalls) 与紧随其后的 tool 返回消息从中间拆开
  while (splitIndex > 0 && messages[splitIndex]?.role === "tool") {
    splitIndex -= 1;
  }
  return splitIndex;
}

/**
 * L2 上下文摘要压缩：调用 `LLMProvider` 将较早对话压缩为结构化摘要，并与最近安全边界后的消息重组。
 */
export async function compactConversation(
  options: CompactConversationOptions,
): Promise<CompactConversationResult> {
  const beforeTokens = estimateMessagesTokens(options.messages, options.systemPrompt);
  const keepRecent = options.keepRecentMessages ?? DEFAULT_KEEP_RECENT_L2;
  const splitIndex = computeSafeSplitIndex(options.messages, keepRecent);

  if (splitIndex < 2) {
    return {
      compacted: false,
      messages: [...options.messages],
      beforeTokens,
      afterTokens: beforeTokens,
    };
  }

  const olderMessages = options.messages.slice(0, splitIndex);
  const recentMessages = options.messages.slice(splitIndex);
  const transcript = formatMessagesForSummary(olderMessages);

  let summaryBuffer = "";
  const stream = options.provider.streamChat({
    model: options.model,
    systemPrompt: COMPACT_SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `请压缩整理以下历史会话记录：\n\n${transcript}`,
      },
    ],
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });

  for await (const chunk of stream) {
    if (chunk.type === "text_delta") {
      summaryBuffer += chunk.delta;
    }
  }

  const summary =
    summaryBuffer.trim().length > 0
      ? summaryBuffer.trim()
      : "（模型未返回摘要文本，已保留最近轮次继续执行）";

  const compactedMessages: ChatMessage[] = [
    {
      role: "user",
      content: `[会话历史压缩摘要]\n以下是先前对话的结构化摘要，请在此上下文基础上继续协助：\n\n${summary}`,
    },
  ];

  // Anthropic 等严格角色交替接口不允许连续出现两条 user 消息
  if (recentMessages[0]?.role === "user") {
    compactedMessages.push({
      role: "assistant",
      content: "收到，已掌握上述会话摘要，将继续处理后续任务。",
    });
  }

  compactedMessages.push(...recentMessages);
  const afterTokens = estimateMessagesTokens(compactedMessages, options.systemPrompt);

  return {
    compacted: true,
    messages: compactedMessages,
    beforeTokens,
    afterTokens,
    summary,
  };
}
