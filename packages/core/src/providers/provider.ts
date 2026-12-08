import type { TokenUsage, ToolSchemaDefinition } from "../shared/types.js";

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
}

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string;
  readonly reasoningContent?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallId?: string;
  readonly toolName?: string;
}

export type LLMStreamChunk =
  | {
      readonly type: "text_delta";
      readonly delta: string;
    }
  | {
      readonly type: "reasoning_delta";
      readonly delta: string;
    }
  | {
      readonly type: "tool_call_delta";
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly argumentsDelta?: string;
    }
  | {
      readonly type: "usage";
      readonly usage: TokenUsage;
    }
  | {
      readonly type: "done";
      readonly finishReason: "stop" | "tool_calls" | "length" | "aborted" | "unknown";
    };

export interface ChatStreamRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ToolSchemaDefinition[];
  readonly systemPrompt?: string;
  readonly signal?: AbortSignal;
}

/**
 * 与具体大模型厂商解耦的流式对话抽象契约，
 * 供 OpenAI 兼容接口（含 DeepSeek）、Anthropic 与离线 MockProvider 统一实现。
 */
export interface LLMProvider {
  readonly name: string;
  streamChat(request: ChatStreamRequest): AsyncGenerator<LLMStreamChunk>;
}
