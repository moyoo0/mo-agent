import path from "node:path";
import type { ChatMessage, LLMProvider } from "../providers/provider.js";

const COMPACT_HEADER = "[会话历史压缩摘要]";
const GREETING_PATTERN =
  /^(?:你好|您好|nihao|zaima|hi|hello|hey|在吗|在不在|哈喽|早|晚上好|测试|test)[!！。.,，?？~\s]*$/i;
const SLASH_COMMAND_TEXT_PATTERN = /^\/[a-z0-9_-]+(?:\s+.*)?$/i;
const SUMMARY_SYSTEM_PROMPT = [
  "你是会话摘要助手。请根据下方编程对话记录，用一句话（12~28 个汉字）概括整个会话的核心主题与主要成果。",
  "要求：直接输出这一句话，不要加前缀（如“摘要：”）、编号、引号或换行。",
].join("\n");

export interface GenerateSessionSummaryOptions {
  readonly provider: LLMProvider;
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly signal?: AbortSignal;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= 3) {
    return text.slice(0, maxChars);
  }
  return `${text.slice(0, maxChars - 3)}...`;
}

function extractCompactGoal(content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith(COMPACT_HEADER) && !l.startsWith("以下是先前"));

  for (const line of lines) {
    const cleaned = line
      .replace(/^(?:\d+[.、]\s*)?(?:用户目标与约束条件|用户目标|核心目标)[：:]\s*/, "")
      .trim();
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  return collapseWhitespace(content.replace(COMPACT_HEADER, ""));
}

function extractTouchedFileNames(messages: readonly ChatMessage[]): string[] {
  const seen = new Set<string>();
  const files: string[] = [];

  for (const msg of messages) {
    if (msg.role !== "assistant" || msg.toolCalls === undefined) {
      continue;
    }
    for (const call of msg.toolCalls) {
      if (call.name !== "edit_file" && call.name !== "read_file") {
        continue;
      }
      try {
        const args = JSON.parse(call.argumentsJson) as { path?: unknown };
        if (typeof args.path === "string" && args.path.trim().length > 0) {
          const base = path.basename(args.path.trim());
          if (base.length > 0 && !seen.has(base)) {
            seen.add(base);
            files.push(base);
            if (files.length >= 2) {
              return files;
            }
          }
        }
      } catch {
        // 工具参数非完整 JSON 时忽略文件提取
      }
    }
  }
  return files;
}

/**
 * 基于完整 `messages[]` 确定性地提炼一句话历史会话摘要（跳过寒暄、解析压缩摘要并提取关键动作对象）。
 */
export function deriveSessionSummary(messages: readonly ChatMessage[], maxChars = 60): string {
  if (messages.length === 0) {
    return "(无对话内容)";
  }

  const rawUserTexts = messages
    .filter((m) => m.role === "user")
    .map((m) =>
      m.content.startsWith(COMPACT_HEADER)
        ? extractCompactGoal(m.content)
        : collapseWhitespace(m.content),
    )
    .filter((text) => text.length > 0);

  if (rawUserTexts.length === 0) {
    const lastAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && collapseWhitespace(m.content).length > 0);
    return lastAssistant !== undefined
      ? truncateText(collapseWhitespace(lastAssistant.content), maxChars)
      : "(无对话内容)";
  }

  const substantive = rawUserTexts.filter(
    (text) => !GREETING_PATTERN.test(text) && !SLASH_COMMAND_TEXT_PATTERN.test(text),
  );
  const candidates = substantive.length > 0 ? substantive : rawUserTexts;

  const first = candidates[0] ?? "";
  const last = candidates.at(-1) ?? first;

  let summary: string;
  if (candidates.length === 1 || first === last) {
    summary = first;
  } else {
    const budgetEach = Math.max(12, Math.floor((maxChars - 3) / 2));
    summary = `${truncateText(first, budgetEach)} · ${truncateText(last, budgetEach)}`;
  }

  const files = extractTouchedFileNames(messages);
  const missingFiles = files.filter((f) => !summary.includes(f));
  if (missingFiles.length > 0 && summary.length < maxChars - 8) {
    const tag = ` [${missingFiles.join(",")}]`;
    if (summary.length + tag.length <= maxChars) {
      summary += tag;
    }
  }

  return truncateText(summary, maxChars);
}

function formatMessagesForOneLineSummary(messages: readonly ChatMessage[]): string {
  const selected =
    messages.length <= 12 ? messages : [...messages.slice(0, 4), ...messages.slice(-8)];

  const lines: string[] = [];
  let charCount = 0;
  for (const msg of selected) {
    if (msg.role === "tool") {
      continue;
    }
    const text = collapseWhitespace(msg.content);
    if (text.length === 0 && (msg.toolCalls === undefined || msg.toolCalls.length === 0)) {
      continue;
    }
    const toolTag =
      msg.toolCalls !== undefined && msg.toolCalls.length > 0
        ? ` [调用: ${msg.toolCalls.map((c) => c.name).join(",")}]`
        : "";
    const line = `${msg.role}: ${truncateText(text, 400)}${toolTag}`;
    if (charCount + line.length + 1 > 6_000) {
      break;
    }
    lines.push(line);
    charCount += line.length + 1;
  }
  return lines.join("\n");
}

function cleanGeneratedSummary(raw: string, fallback: string, maxChars = 60): string {
  const cleaned = collapseWhitespace(raw)
    .replace(/^(?:摘要|总结|主题)[：:]\s*/, "")
    .replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, "")
    .trim();
  if (cleaned.length === 0) {
    return fallback;
  }
  return truncateText(cleaned, maxChars);
}

/**
 * 调用大模型为当前会话生成一句精炼中文主题摘要；模型返回空内容时自动降级为确定性启发式摘要。
 */
export async function generateSessionSummary(
  options: GenerateSessionSummaryOptions,
): Promise<string> {
  const fallback = deriveSessionSummary(options.messages);
  const transcript = formatMessagesForOneLineSummary(options.messages);
  if (transcript.length === 0) {
    return fallback;
  }

  let buffer = "";
  const stream = options.provider.streamChat({
    model: options.model,
    systemPrompt: SUMMARY_SYSTEM_PROMPT,
    messages: [{ role: "user", content: transcript }],
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });

  for await (const chunk of stream) {
    if (chunk.type === "text_delta") {
      buffer += chunk.delta;
    }
  }

  return cleanGeneratedSummary(buffer, fallback);
}
