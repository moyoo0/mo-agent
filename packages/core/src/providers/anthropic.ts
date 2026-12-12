import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { type Logger, noopLogger } from "../shared/logger.js";
import type { TokenUsage } from "../shared/types.js";
import type { ChatMessage, ChatStreamRequest, LLMProvider, LLMStreamChunk } from "./provider.js";
import { parseSseStream } from "./sse-parser.js";

export type AnthropicFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AnthropicProviderOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly anthropicVersion?: string;
  readonly fetchFn?: AnthropicFetchLike;
  readonly logger?: Logger;
}

const AnthropicUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
});

const AnthropicEventSchema = z.object({
  type: z.string(),
  index: z.number().int().nonnegative().optional(),
  message: z
    .object({
      usage: AnthropicUsageSchema.optional(),
    })
    .optional(),
  content_block: z
    .object({
      type: z.string(),
      id: z.string().optional(),
      name: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
    })
    .optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
      partial_json: z.string().optional(),
      stop_reason: z.string().nullable().optional(),
    })
    .optional(),
  usage: AnthropicUsageSchema.optional(),
  error: z
    .object({
      type: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

function resolveMessagesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? `${trimmed}/messages` : `${trimmed}/v1/messages`;
}

function safeParseToolInput(rawJson: string): Record<string, unknown> {
  const source = rawJson.trim().length === 0 ? "{}" : rawJson;
  try {
    const parsed: unknown = JSON.parse(source);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 若历史记录存在残缺 JSON，降级为空对象以保证后续对话可序列化。
  }
  return {};
}

function serializeAnthropicMessages(messages: readonly ChatMessage[]): Record<string, unknown>[] {
  const serialized: Record<string, unknown>[] = [];
  let pendingToolBlocks: Record<string, unknown>[] = [];

  const flushToolBlocks = () => {
    if (pendingToolBlocks.length > 0) {
      serialized.push({
        role: "user",
        content: pendingToolBlocks,
      });
      pendingToolBlocks = [];
    }
  };

  for (const msg of messages) {
    if (msg.role === "tool") {
      pendingToolBlocks.push({
        type: "tool_result",
        tool_use_id: msg.toolCallId ?? "",
        content: msg.content,
      });
      continue;
    }

    if (msg.role === "user") {
      // Anthropic 协议要求 user 与 assistant 严格交替；若紧接在 tool_result 后出现 user 文本，合并入同一 user 消息。
      if (pendingToolBlocks.length > 0) {
        pendingToolBlocks.push({ type: "text", text: msg.content });
        flushToolBlocks();
      } else {
        serialized.push({ role: "user", content: msg.content });
      }
      continue;
    }

    flushToolBlocks();

    if (msg.role === "assistant") {
      const blocks: Record<string, unknown>[] = [];
      if (msg.content.length > 0) {
        blocks.push({ type: "text", text: msg.content });
      }
      if (msg.toolCalls !== undefined) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: safeParseToolInput(tc.argumentsJson),
          });
        }
      }
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: "" });
      }
      serialized.push({
        role: "assistant",
        content: blocks,
      });
    }
  }

  flushToolBlocks();
  return serialized;
}

function normalizeStopReason(
  raw: string | null | undefined,
): "stop" | "tool_calls" | "length" | "unknown" {
  if (raw === "end_turn" || raw === "stop_sequence") {
    return "stop";
  }
  if (raw === "tool_use") {
    return "tool_calls";
  }
  if (raw === "max_tokens") {
    return "length";
  }
  return "unknown";
}

function classifyHttpError(status: number, bodyText: string): AgentError {
  const snippet = bodyText.trim().slice(0, 400);
  const suffix = snippet.length > 0 ? `: ${snippet}` : "";

  if (status === 401 || status === 403) {
    return new AgentError("PROVIDER_AUTH", `Anthropic 协议鉴权失败 (HTTP ${status})${suffix}`, {
      retryable: false,
      metadata: { status },
    });
  }
  if (status === 429) {
    return new AgentError("PROVIDER_RATE_LIMIT", `触发 Anthropic 协议限流 (HTTP 429)${suffix}`, {
      retryable: true,
      metadata: { status },
    });
  }
  if (status >= 500) {
    return new AgentError("PROVIDER_NETWORK", `Anthropic 服务端异常 (HTTP ${status})${suffix}`, {
      retryable: true,
      metadata: { status },
    });
  }
  return new AgentError("PROVIDER_PROTOCOL", `Anthropic 请求被拒绝 (HTTP ${status})${suffix}`, {
    retryable: false,
    metadata: { status },
  });
}

/**
 * 原生 Anthropic Messages API 流式 Provider，兼容官方接口与智谱开放平台 Anthropic 兼容端点。
 */
export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly maxTokens: number;
  private readonly timeoutMs: number;
  private readonly anthropicVersion: string;
  private readonly fetchFn: AnthropicFetchLike;
  private readonly logger: Logger;

  constructor(options: AnthropicProviderOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.maxTokens = options.maxTokens ?? 8192;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.anthropicVersion = options.anthropicVersion ?? "2023-06-01";
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.logger = options.logger ?? noopLogger;
  }

  async *streamChat(request: ChatStreamRequest): AsyncGenerator<LLMStreamChunk> {
    if (this.apiKey.trim().length === 0) {
      throw new AgentError("PROVIDER_AUTH", "缺少 API Key，无法发起 Anthropic 模型请求", {
        retryable: false,
      });
    }

    const controller = new AbortController();
    const externalSignal = request.signal;

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };
    if (externalSignal?.aborted) {
      throw new AgentError("ABORTED", "请求在发起前已取消");
    }
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: this.maxTokens,
        stream: true,
        messages: serializeAnthropicMessages(request.messages),
      };

      if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
        body.system = request.systemPrompt;
      }

      if (request.tools !== undefined && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }));
      }

      const endpoint = resolveMessagesEndpoint(this.baseUrl);
      this.logger.debug("发起 Anthropic 流式对话请求", { endpoint, model: request.model });

      let response: Response;
      try {
        response = await this.fetchFn(endpoint, {
          method: "POST",
          headers: {
            "x-api-key": this.apiKey,
            "anthropic-version": this.anthropicVersion,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        if (externalSignal?.aborted) {
          throw new AgentError("ABORTED", "模型请求已取消", { cause: error });
        }
        if (timedOut) {
          throw new AgentError("PROVIDER_NETWORK", `模型请求超时 (${this.timeoutMs}ms)`, {
            retryable: true,
            cause: error,
          });
        }
        throw new AgentError("PROVIDER_NETWORK", "请求 Anthropic 接口时发生网络错误", {
          retryable: true,
          cause: error,
        });
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw classifyHttpError(response.status, text);
      }

      if (response.body === null) {
        throw new AgentError("PROVIDER_PROTOCOL", "模型响应体为空，无法读取 SSE 流", {
          retryable: false,
        });
      }

      let finishReason: "stop" | "tool_calls" | "length" | "unknown" | undefined;
      let emittedDone = false;
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedInputTokens: number | undefined;
      let hasUsage = false;

      const mergeUsage = (raw: z.output<typeof AnthropicUsageSchema> | undefined) => {
        if (raw === undefined) {
          return;
        }
        hasUsage = true;
        if (raw.input_tokens !== undefined && raw.input_tokens > 0) {
          inputTokens = raw.input_tokens;
        }
        if (raw.output_tokens !== undefined) {
          outputTokens = raw.output_tokens;
        }
        if (raw.cache_read_input_tokens !== undefined) {
          cachedInputTokens = raw.cache_read_input_tokens;
        }
      };

      for await (const sseEvent of parseSseStream(response.body, controller.signal)) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(sseEvent.data);
        } catch (error) {
          throw new AgentError("PROVIDER_PROTOCOL", "Anthropic SSE 事件体不是合法的 JSON", {
            metadata: { raw: sseEvent.data.slice(0, 200) },
            cause: error,
          });
        }

        const parsed = AnthropicEventSchema.safeParse(parsedJson);
        if (!parsed.success) {
          throw new AgentError("PROVIDER_PROTOCOL", "Anthropic 流式响应结构不符合预期", {
            metadata: { issues: parsed.error.issues },
            cause: parsed.error,
          });
        }

        const evt = parsed.data;
        if (evt.type === "ping" || evt.type === "content_block_stop") {
          continue;
        }

        if (evt.type === "error") {
          const msg = evt.error?.message ?? "Anthropic 流式事件返回错误";
          throw new AgentError("PROVIDER_PROTOCOL", msg, {
            metadata: { errorType: evt.error?.type },
          });
        }

        if (evt.type === "message_start") {
          mergeUsage(evt.message?.usage);
          continue;
        }

        if (evt.type === "content_block_start" && evt.content_block !== undefined) {
          const index = evt.index ?? 0;
          const block = evt.content_block;
          if (block.type === "tool_use") {
            const deltaChunk: {
              type: "tool_call_delta";
              index: number;
              id?: string;
              name?: string;
            } = {
              type: "tool_call_delta",
              index,
            };
            if (block.id !== undefined) {
              deltaChunk.id = block.id;
            }
            if (block.name !== undefined) {
              deltaChunk.name = block.name;
            }
            yield deltaChunk;
          } else if (
            block.type === "thinking" &&
            block.thinking !== undefined &&
            block.thinking.length > 0
          ) {
            yield { type: "reasoning_delta", delta: block.thinking };
          } else if (block.type === "text" && block.text !== undefined && block.text.length > 0) {
            yield { type: "text_delta", delta: block.text };
          }
          continue;
        }

        if (evt.type === "content_block_delta" && evt.delta !== undefined) {
          const index = evt.index ?? 0;
          const delta = evt.delta;
          if (
            delta.type === "thinking_delta" &&
            delta.thinking !== undefined &&
            delta.thinking.length > 0
          ) {
            yield { type: "reasoning_delta", delta: delta.thinking };
          } else if (
            delta.type === "text_delta" &&
            delta.text !== undefined &&
            delta.text.length > 0
          ) {
            yield { type: "text_delta", delta: delta.text };
          } else if (delta.type === "input_json_delta" && delta.partial_json !== undefined) {
            yield {
              type: "tool_call_delta",
              index,
              argumentsDelta: delta.partial_json,
            };
          }
          continue;
        }

        if (evt.type === "message_delta") {
          if (evt.delta?.stop_reason !== undefined && evt.delta.stop_reason !== null) {
            finishReason = normalizeStopReason(evt.delta.stop_reason);
          }
          mergeUsage(evt.usage);
          if (hasUsage) {
            const usage: {
              inputTokens: number;
              outputTokens: number;
              cachedInputTokens?: number;
            } = {
              inputTokens,
              outputTokens,
            };
            if (cachedInputTokens !== undefined) {
              usage.cachedInputTokens = cachedInputTokens;
            }
            yield { type: "usage", usage: usage satisfies TokenUsage };
          }
          continue;
        }

        if (evt.type === "message_stop") {
          yield {
            type: "done",
            finishReason: finishReason ?? "stop",
          };
          emittedDone = true;
          break;
        }
      }

      if (!emittedDone) {
        yield {
          type: "done",
          finishReason: finishReason ?? "unknown",
        };
      }
    } catch (error) {
      if (error instanceof AgentError) {
        throw error;
      }
      if (externalSignal?.aborted) {
        throw new AgentError("ABORTED", "模型流式响应已取消", { cause: error });
      }
      if (timedOut) {
        throw new AgentError("PROVIDER_NETWORK", `模型流式读取超时 (${this.timeoutMs}ms)`, {
          retryable: true,
          cause: error,
        });
      }
      throw new AgentError("PROVIDER_PROTOCOL", "读取 Anthropic 流式响应时发生未预期异常", {
        cause: error,
      });
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
