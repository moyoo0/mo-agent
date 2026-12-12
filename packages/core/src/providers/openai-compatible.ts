import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { type Logger, noopLogger } from "../shared/logger.js";
import type { TokenUsage } from "../shared/types.js";
import type { ChatMessage, ChatStreamRequest, LLMProvider, LLMStreamChunk } from "./provider.js";
import { parseSseStream } from "./sse-parser.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface OpenAICompatibleProviderOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: FetchLike;
  readonly logger?: Logger;
}

const StreamToolCallDeltaSchema = z.object({
  index: z.number().int().nonnegative().default(0),
  id: z.string().optional(),
  function: z
    .object({
      name: z.string().optional(),
      arguments: z.string().optional(),
    })
    .optional(),
});

const StreamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullable().optional(),
            reasoning_content: z.string().nullable().optional(),
            tool_calls: z.array(StreamToolCallDeltaSchema).optional(),
          })
          .optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .optional(),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
      prompt_cache_hit_tokens: z.number().int().nonnegative().optional(),
      prompt_tokens_details: z
        .object({
          cached_tokens: z.number().int().nonnegative().optional(),
        })
        .optional(),
      completion_tokens_details: z
        .object({
          reasoning_tokens: z.number().int().nonnegative().optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
});

function serializeMessages(
  messages: readonly ChatMessage[],
  systemPrompt?: string,
): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  if (systemPrompt !== undefined && systemPrompt.length > 0) {
    result.push({ role: "system", content: systemPrompt });
  }

  for (const msg of messages) {
    if (msg.role === "assistant") {
      const payload: Record<string, unknown> = {
        role: "assistant",
        content: msg.content.length > 0 ? msg.content : null,
      };
      // DeepSeek Reasoner 在工具调用多轮续接时要求原样回传 assistant 的 reasoning_content。
      if (msg.reasoningContent !== undefined && msg.reasoningContent.length > 0) {
        payload.reasoning_content = msg.reasoningContent;
      }
      if (msg.toolCalls !== undefined && msg.toolCalls.length > 0) {
        payload.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.argumentsJson,
          },
        }));
      }
      result.push(payload);
      continue;
    }

    if (msg.role === "tool") {
      result.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "",
        content: msg.content,
      });
      continue;
    }

    result.push({
      role: msg.role,
      content: msg.content,
    });
  }

  return result;
}

function normalizeFinishReason(
  raw: string | null | undefined,
): "stop" | "tool_calls" | "length" | "unknown" {
  if (raw === "stop" || raw === "tool_calls" || raw === "length") {
    return raw;
  }
  return "unknown";
}

function classifyHttpError(status: number, bodyText: string): AgentError {
  const snippet = bodyText.trim().slice(0, 400);
  const suffix = snippet.length > 0 ? `: ${snippet}` : "";

  if (status === 401 || status === 403) {
    return new AgentError("PROVIDER_AUTH", `模型鉴权失败 (HTTP ${status})${suffix}`, {
      retryable: false,
      metadata: { status },
    });
  }
  if (status === 429) {
    return new AgentError("PROVIDER_RATE_LIMIT", `触发模型限流 (HTTP 429)${suffix}`, {
      retryable: true,
      metadata: { status },
    });
  }
  if (status >= 500) {
    return new AgentError("PROVIDER_NETWORK", `模型服务端异常 (HTTP ${status})${suffix}`, {
      retryable: true,
      metadata: { status },
    });
  }
  return new AgentError("PROVIDER_PROTOCOL", `模型请求被拒绝 (HTTP ${status})${suffix}`, {
    retryable: false,
    metadata: { status },
  });
}

function mapUsage(raw: NonNullable<z.output<typeof StreamChunkSchema>["usage"]>): TokenUsage {
  const usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
  } = {
    inputTokens: raw.prompt_tokens ?? 0,
    outputTokens: raw.completion_tokens ?? 0,
  };

  const reasoning = raw.completion_tokens_details?.reasoning_tokens;
  if (reasoning !== undefined) {
    usage.reasoningTokens = reasoning;
  }

  const cached = raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens;
  if (cached !== undefined) {
    usage.cachedInputTokens = cached;
  }

  return usage;
}

/**
 * 基于原生 `fetch` 与手写 SSE 解析实现的 OpenAI 兼容协议 Provider，
 * 已针对 DeepSeek (`deepseek-chat` / `deepseek-reasoner`) 适配思考流与缓存用量字段。
 */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = "openai-compatible";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;
  private readonly logger: Logger;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.logger = options.logger ?? noopLogger;
  }

  async *streamChat(request: ChatStreamRequest): AsyncGenerator<LLMStreamChunk> {
    if (this.apiKey.trim().length === 0) {
      throw new AgentError("PROVIDER_AUTH", "缺少 API Key，无法发起模型请求", {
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
        messages: serializeMessages(request.messages, request.systemPrompt),
        stream: true,
        stream_options: { include_usage: true },
      };

      if (request.tools !== undefined && request.tools.length > 0) {
        body.tools = request.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        }));
      }

      const endpoint = `${this.baseUrl}/chat/completions`;
      this.logger.debug("发起流式对话请求", { endpoint, model: request.model });

      let response: Response;
      try {
        response = await this.fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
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
        throw new AgentError("PROVIDER_NETWORK", "请求模型接口时发生网络错误", {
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

      for await (const sseEvent of parseSseStream(response.body, controller.signal)) {
        if (sseEvent.data === "[DONE]") {
          yield {
            type: "done",
            finishReason: finishReason ?? "stop",
          };
          emittedDone = true;
          break;
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(sseEvent.data);
        } catch (error) {
          throw new AgentError("PROVIDER_PROTOCOL", "SSE 事件体不是合法的 JSON", {
            metadata: { raw: sseEvent.data.slice(0, 200) },
            cause: error,
          });
        }

        const chunkResult = StreamChunkSchema.safeParse(parsedJson);
        if (!chunkResult.success) {
          throw new AgentError("PROVIDER_PROTOCOL", "模型流式响应结构不符合预期", {
            metadata: { issues: chunkResult.error.issues },
            cause: chunkResult.error,
          });
        }

        const chunk = chunkResult.data;
        const firstChoice = chunk.choices?.[0];
        if (firstChoice !== undefined) {
          const delta = firstChoice.delta;
          if (delta?.reasoning_content !== undefined && delta.reasoning_content !== null) {
            if (delta.reasoning_content.length > 0) {
              yield { type: "reasoning_delta", delta: delta.reasoning_content };
            }
          }
          if (delta?.content !== undefined && delta.content !== null && delta.content.length > 0) {
            yield { type: "text_delta", delta: delta.content };
          }
          if (delta?.tool_calls !== undefined) {
            for (const tc of delta.tool_calls) {
              const deltaChunk: {
                type: "tool_call_delta";
                index: number;
                id?: string;
                name?: string;
                argumentsDelta?: string;
              } = {
                type: "tool_call_delta",
                index: tc.index,
              };
              if (tc.id !== undefined) {
                deltaChunk.id = tc.id;
              }
              if (tc.function?.name !== undefined) {
                deltaChunk.name = tc.function.name;
              }
              if (tc.function?.arguments !== undefined) {
                deltaChunk.argumentsDelta = tc.function.arguments;
              }
              yield deltaChunk;
            }
          }

          if (firstChoice.finish_reason !== undefined && firstChoice.finish_reason !== null) {
            finishReason = normalizeFinishReason(firstChoice.finish_reason);
          }
        }

        if (chunk.usage !== undefined && chunk.usage !== null) {
          yield { type: "usage", usage: mapUsage(chunk.usage) };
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
      throw new AgentError("PROVIDER_PROTOCOL", "读取模型流式响应时发生未预期异常", {
        cause: error,
      });
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
