import type { ChatMessage, LLMProvider, ToolCall } from "../providers/provider.js";
import { AgentError, type ToolExecutionResult } from "../shared/errors.js";
import { type Logger, noopLogger } from "../shared/logger.js";
import type { TokenUsage } from "../shared/types.js";
import type { ToolRegistry } from "../tools/tool.js";
import type { AgentEvent, TurnStopReason } from "./events.js";
import { buildDefaultSystemPrompt } from "./system-prompt.js";

export interface AgentSessionOptions {
  readonly provider: LLMProvider;
  readonly tools: ToolRegistry;
  readonly model: string;
  readonly cwd: string;
  readonly systemPrompt?: string;
  readonly maxTurns?: number;
  readonly logger?: Logger;
  readonly initialMessages?: readonly ChatMessage[];
}

export interface AgentRunOptions {
  readonly signal?: AbortSignal;
}

interface ToolCallDraft {
  id: string;
  name: string;
  argumentsJson: string;
}

function finalizeToolCalls(drafts: Map<number, ToolCallDraft>): ToolCall[] {
  return Array.from(drafts.entries())
    .sort(([a], [b]) => a - b)
    .map(([index, item]) => ({
      id: item.id || `call_${index}`,
      name: item.name,
      argumentsJson: item.argumentsJson,
    }));
}

function formatToolResultForModel(result: ToolExecutionResult): string {
  if (result.ok) {
    return result.output;
  }
  const lines = [`[工具执行失败] ${result.error}`];
  if (result.hint !== undefined && result.hint.length > 0) {
    lines.push(`[建议] ${result.hint}`);
  }
  return lines.join("\n");
}

function parseToolArguments(
  rawJson: string,
):
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const source = rawJson.trim().length === 0 ? "{}" : rawJson;
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return {
      ok: false,
      error: `工具参数不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: "工具参数根节点必须是 JSON 对象",
    };
  }
  return { ok: true, args: parsed as Record<string, unknown> };
}

/**
 * 维护单次会话的多轮对话历史并驱动 `Think -> Tool Call -> Observe` 核心循环。
 * 对外仅通过 `AsyncGenerator<AgentEvent>` 暴露状态变更，与任何终端 UI 实现完全解耦。
 */
export class AgentSession {
  private readonly provider: LLMProvider;
  private readonly tools: ToolRegistry;
  private readonly model: string;
  private readonly cwd: string;
  private readonly systemPrompt: string;
  private readonly maxTurns: number;
  private readonly logger: Logger;
  private messages: ChatMessage[];

  constructor(options: AgentSessionOptions) {
    this.provider = options.provider;
    this.tools = options.tools;
    this.model = options.model;
    this.cwd = options.cwd;
    this.systemPrompt = options.systemPrompt ?? buildDefaultSystemPrompt(options.cwd);
    this.maxTurns = options.maxTurns ?? 20;
    this.logger = options.logger ?? noopLogger;
    this.messages = options.initialMessages !== undefined ? [...options.initialMessages] : [];
  }

  getMessages(): readonly ChatMessage[] {
    return this.messages;
  }

  clear(): void {
    this.messages = [];
  }

  private emitTurnEnd(
    turn: number,
    stopReason: TurnStopReason,
    usage: TokenUsage | undefined,
  ): AgentEvent {
    const evt: {
      type: "turn_end";
      turn: number;
      stopReason: TurnStopReason;
      usage?: TokenUsage;
    } = {
      type: "turn_end",
      turn,
      stopReason,
    };
    if (usage !== undefined) {
      evt.usage = usage;
    }
    return evt;
  }

  private async executeSingleToolCall(
    call: ToolCall,
    signal: AbortSignal,
  ): Promise<{ readonly input: Record<string, unknown>; readonly result: ToolExecutionResult }> {
    const parsedArgs = parseToolArguments(call.argumentsJson);
    if (!parsedArgs.ok) {
      return {
        input: { _rawArguments: call.argumentsJson },
        result: {
          ok: false,
          error: parsedArgs.error,
          hint: "请严格按照工具 JSON Schema 输出合法的 JSON 对象参数。",
        },
      };
    }

    const tool = this.tools.get(call.name);
    if (tool === undefined) {
      return {
        input: parsedArgs.args,
        result: {
          ok: false,
          error: `未找到名为 "${call.name}" 的工具`,
          hint: `可用工具列表: ${this.tools
            .list()
            .map((t) => t.name)
            .join(", ")}`,
        },
      };
    }

    const validated = tool.inputSchema.safeParse(parsedArgs.args);
    if (!validated.success) {
      return {
        input: parsedArgs.args,
        result: {
          ok: false,
          error: `工具 "${call.name}" 参数校验失败: ${validated.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
          hint: "请核对必填字段与数据类型后重新调用。",
        },
      };
    }

    const result = await tool.execute(validated.data, {
      cwd: this.cwd,
      signal,
      logger: this.logger,
    });
    return { input: parsedArgs.args, result };
  }

  async *run(userInput: string, options: AgentRunOptions = {}): AsyncGenerator<AgentEvent> {
    const signal = options.signal ?? new AbortController().signal;
    const toolSchemas = this.tools.toSchemaDefinitions();

    if (signal.aborted) {
      yield this.emitTurnEnd(0, "aborted", undefined);
      return;
    }

    this.messages.push({ role: "user", content: userInput });

    let currentTurn = 0;
    try {
      for (let turn = 1; turn <= this.maxTurns; turn += 1) {
        currentTurn = turn;
        if (signal.aborted) {
          yield this.emitTurnEnd(turn, "aborted", undefined);
          return;
        }

        yield { type: "turn_start", turn };

        let textBuffer = "";
        let reasoningBuffer = "";
        let turnUsage: TokenUsage | undefined;
        const toolDrafts = new Map<number, ToolCallDraft>();

        const stream = this.provider.streamChat({
          model: this.model,
          systemPrompt: this.systemPrompt,
          messages: this.messages,
          tools: toolSchemas,
          signal,
        });

        for await (const chunk of stream) {
          if (chunk.type === "reasoning_delta") {
            reasoningBuffer += chunk.delta;
            yield { type: "reasoning_delta", delta: chunk.delta };
          } else if (chunk.type === "text_delta") {
            textBuffer += chunk.delta;
            yield { type: "text_delta", delta: chunk.delta };
          } else if (chunk.type === "tool_call_delta") {
            const existing = toolDrafts.get(chunk.index) ?? {
              id: "",
              name: "",
              argumentsJson: "",
            };
            if (chunk.id !== undefined) {
              existing.id = chunk.id;
            }
            if (chunk.name !== undefined) {
              existing.name += chunk.name;
            }
            if (chunk.argumentsDelta !== undefined) {
              existing.argumentsJson += chunk.argumentsDelta;
            }
            toolDrafts.set(chunk.index, existing);
          } else if (chunk.type === "usage") {
            turnUsage = chunk.usage;
          }
        }

        const toolCalls = finalizeToolCalls(toolDrafts);
        const assistantMessage: {
          role: "assistant";
          content: string;
          reasoningContent?: string;
          toolCalls?: readonly ToolCall[];
        } = {
          role: "assistant",
          content: textBuffer,
        };
        if (reasoningBuffer.length > 0) {
          assistantMessage.reasoningContent = reasoningBuffer;
        }
        if (toolCalls.length > 0) {
          assistantMessage.toolCalls = toolCalls;
        }
        this.messages.push(assistantMessage);

        if (toolCalls.length === 0) {
          yield this.emitTurnEnd(turn, "end_turn", turnUsage);
          return;
        }

        for (const call of toolCalls) {
          if (signal.aborted) {
            yield this.emitTurnEnd(turn, "aborted", turnUsage);
            return;
          }

          const startedAt = Date.now();
          const parsedPreview = parseToolArguments(call.argumentsJson);
          yield {
            type: "tool_call_start",
            callId: call.id,
            toolName: call.name,
            input: parsedPreview.ok ? parsedPreview.args : { _rawArguments: call.argumentsJson },
          };

          let result: ToolExecutionResult;
          try {
            const executed = await this.executeSingleToolCall(call, signal);
            result = executed.result;
          } catch (error) {
            if (error instanceof AgentError && error.code === "ABORTED") {
              throw error;
            }
            result = {
              ok: false,
              error: `工具 "${call.name}" 发生未捕获异常: ${error instanceof Error ? error.message : String(error)}`,
              hint: "请检查参数或换一种方式完成该操作。",
            };
          }

          const durationMs = Date.now() - startedAt;
          yield {
            type: "tool_call_end",
            callId: call.id,
            toolName: call.name,
            result,
            durationMs,
          };

          this.messages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: formatToolResultForModel(result),
          });
        }

        yield this.emitTurnEnd(turn, "tool_use", turnUsage);
      }

      yield this.emitTurnEnd(this.maxTurns, "max_turns", undefined);
    } catch (error) {
      if (error instanceof AgentError && error.code === "ABORTED") {
        yield this.emitTurnEnd(currentTurn, "aborted", undefined);
        return;
      }
      const wrapped =
        error instanceof AgentError
          ? error
          : new AgentError("INTERNAL", error instanceof Error ? error.message : String(error), {
              cause: error,
            });
      this.logger.error("AgentSession 执行失败", { code: wrapped.code, message: wrapped.message });
      yield { type: "error", error: wrapped };
    }
  }
}
