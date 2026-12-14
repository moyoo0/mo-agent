import {
  type CompactConversationResult,
  compactConversation,
  pruneOldToolOutputs,
} from "../context/compactor.js";
import {
  type ContextBudgetStatus,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  evaluateContextBudget,
} from "../context/token-budget.js";
import type { ChatMessage, LLMProvider, ToolCall } from "../providers/provider.js";
import {
  type ApprovalHandler,
  type ApprovalRequest,
  detectDangerousCommand,
  formatApprovalSummary,
  type PermissionManager,
} from "../security/policy.js";
import type { CheckpointManager } from "../session/checkpoint.js";
import { AgentError, type ToolExecutionResult } from "../shared/errors.js";
import { type Logger, noopLogger } from "../shared/logger.js";
import type { TokenUsage } from "../shared/types.js";
import type { Tool, ToolContext, ToolRegistry } from "../tools/tool.js";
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
  readonly permissionManager?: PermissionManager;
  readonly approvalHandler?: ApprovalHandler;
  readonly checkpointManager?: CheckpointManager;
  readonly onMessage?: (message: ChatMessage) => Promise<void> | void;
  readonly onCompact?: (messages: readonly ChatMessage[]) => Promise<void> | void;
  readonly autoCompact?: boolean;
  readonly autoCompactThreshold?: number;
  readonly maxContextTokens?: number;
}

export interface AgentRunOptions {
  readonly signal?: AbortSignal;
  readonly approvalHandler?: ApprovalHandler;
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

function buildApprovalRequest(
  callId: string,
  tool: Tool,
  input: Record<string, unknown>,
  validatedData: unknown,
): ApprovalRequest {
  const command =
    tool.name === "bash" &&
    typeof validatedData === "object" &&
    validatedData !== null &&
    "command" in validatedData &&
    typeof validatedData.command === "string"
      ? validatedData.command
      : undefined;

  const riskWarning = command !== undefined ? detectDangerousCommand(command) : undefined;
  const req: {
    callId: string;
    toolName: string;
    permissionLevel: Tool["permissionLevel"];
    input: Record<string, unknown>;
    summary: string;
    riskWarning?: string;
  } = {
    callId,
    toolName: tool.name,
    permissionLevel: tool.permissionLevel,
    input,
    summary: formatApprovalSummary(tool.name, tool.permissionLevel, input, riskWarning),
  };
  if (riskWarning !== undefined) {
    req.riskWarning = riskWarning;
  }
  return req;
}

function makeTurnEndEvent(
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

/**
 * 维护单次会话的多轮对话历史并驱动 `Think -> Tool Call -> Observe` 核心循环。
 * 对外仅通过 `AsyncGenerator<AgentEvent>` 暴露状态变更，与任何终端 UI 实现完全解耦。
 */
export class AgentSession {
  private readonly provider: LLMProvider;
  private readonly tools: ToolRegistry;
  private model: string;
  private readonly cwd: string;
  private readonly systemPrompt: string;
  private readonly maxTurns: number;
  private readonly logger: Logger;
  private readonly permissionManager: PermissionManager | undefined;
  private readonly approvalHandler: ApprovalHandler | undefined;
  private readonly checkpointManager: CheckpointManager | undefined;
  private readonly onMessage: ((message: ChatMessage) => Promise<void> | void) | undefined;
  private readonly onCompact:
    | ((messages: readonly ChatMessage[]) => Promise<void> | void)
    | undefined;
  private readonly autoCompact: boolean;
  private readonly autoCompactThreshold: number;
  private readonly maxContextTokens: number | undefined;
  private observedContextTokens: number | undefined;
  private observedMessageCount: number | undefined;
  private messages: ChatMessage[];

  constructor(options: AgentSessionOptions) {
    this.provider = options.provider;
    this.tools = options.tools;
    this.model = options.model;
    this.cwd = options.cwd;
    this.systemPrompt = options.systemPrompt ?? buildDefaultSystemPrompt(options.cwd);
    this.maxTurns = options.maxTurns ?? 20;
    this.logger = options.logger ?? noopLogger;
    this.permissionManager = options.permissionManager;
    this.approvalHandler = options.approvalHandler;
    this.checkpointManager = options.checkpointManager;
    this.onMessage = options.onMessage;
    this.onCompact = options.onCompact;
    this.autoCompact = options.autoCompact ?? true;
    this.autoCompactThreshold = options.autoCompactThreshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD;
    this.maxContextTokens = options.maxContextTokens;
    this.messages = options.initialMessages !== undefined ? [...options.initialMessages] : [];
  }

  getMessages(): readonly ChatMessage[] {
    return this.messages;
  }

  getModel(): string {
    return this.model;
  }

  setModel(model: string): void {
    const trimmed = model.trim();
    if (trimmed.length === 0) {
      throw new AgentError("CONFIG_INVALID", "模型名称不能为空");
    }
    this.model = trimmed;
  }

  clear(): void {
    this.messages = [];
    this.observedContextTokens = undefined;
    this.observedMessageCount = undefined;
  }

  /**
   * 以指定历史消息列表替换当前会话上下文（用于交互式 `/sessions` 切换），并重置观测 Token 基线。
   */
  replaceMessages(messages: readonly ChatMessage[]): void {
    this.messages = [...messages];
    this.observedContextTokens = undefined;
    this.observedMessageCount = undefined;
  }

  /**
   * 评估当前会话的上下文窗口占用与压缩建议状态。
   */
  getContextBudget(): ContextBudgetStatus {
    return evaluateContextBudget({
      model: this.model,
      messages: this.messages,
      systemPrompt: this.systemPrompt,
      threshold: this.autoCompactThreshold,
      ...(this.observedContextTokens !== undefined
        ? { observedTokens: this.observedContextTokens }
        : {}),
      ...(this.observedMessageCount !== undefined
        ? { observedMessageCount: this.observedMessageCount }
        : {}),
      ...(this.maxContextTokens !== undefined ? { maxTokensOverride: this.maxContextTokens } : {}),
    });
  }

  /**
   * 手动触发 L2 会话摘要压缩，若消息数过少则返回 `compacted: false`。
   */
  async compact(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<CompactConversationResult> {
    const result = await compactConversation({
      provider: this.provider,
      model: this.model,
      messages: this.messages,
      systemPrompt: this.systemPrompt,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (result.compacted) {
      this.messages = result.messages;
      this.observedContextTokens = undefined;
      this.observedMessageCount = undefined;
      await this.onCompact?.(this.messages);
    }
    return result;
  }

  private async runAutoCompaction(signal: AbortSignal): Promise<AgentEvent[]> {
    if (!this.autoCompact || this.messages.length < 6 || !this.getContextBudget().shouldCompact) {
      return [];
    }

    const events: AgentEvent[] = [];
    const beforeL1 = this.getContextBudget().usedTokens;
    const l1 = pruneOldToolOutputs(this.messages);
    if (l1.prunedCount > 0) {
      this.messages = l1.messages;
      this.observedContextTokens = undefined;
      this.observedMessageCount = undefined;
      await this.onCompact?.(this.messages);
      const afterL1 = this.getContextBudget().usedTokens;
      events.push({
        type: "context_compacted",
        beforeTokens: beforeL1,
        afterTokens: afterL1,
      });
    }

    const budgetAfterL1 = this.getContextBudget();
    if (budgetAfterL1.usageRatio >= this.autoCompactThreshold * 0.85) {
      const l2 = await this.compact({ signal });
      if (l2.compacted) {
        events.push({
          type: "context_compacted",
          beforeTokens: l2.beforeTokens,
          afterTokens: l2.afterTokens,
        });
      }
    }

    return events;
  }

  private async appendMessage(msg: ChatMessage): Promise<void> {
    this.messages.push(msg);
    await this.onMessage?.(msg);
  }

  private prepareToolCall(call: ToolCall):
    | {
        readonly ok: true;
        readonly tool: Tool;
        readonly previewInput: Record<string, unknown>;
        readonly validatedData: unknown;
      }
    | {
        readonly ok: false;
        readonly previewInput: Record<string, unknown>;
        readonly result: ToolExecutionResult;
      } {
    const parsedArgs = parseToolArguments(call.argumentsJson);
    if (!parsedArgs.ok) {
      return {
        ok: false,
        previewInput: { _rawArguments: call.argumentsJson },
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
        ok: false,
        previewInput: parsedArgs.args,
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
        ok: false,
        previewInput: parsedArgs.args,
        result: {
          ok: false,
          error: `工具 "${call.name}" 参数校验失败: ${validated.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
          hint: "请核对必填字段与数据类型后重新调用。",
        },
      };
    }

    return {
      ok: true,
      tool,
      previewInput: parsedArgs.args,
      validatedData: validated.data,
    };
  }

  private buildToolContext(signal: AbortSignal, onOutput?: (chunk: string) => void): ToolContext {
    const ctx: {
      cwd: string;
      signal: AbortSignal;
      logger: Logger;
      beforeWrite?: (absolutePath: string) => Promise<void>;
      onOutput?: (chunk: string) => void;
    } = {
      cwd: this.cwd,
      signal,
      logger: this.logger,
    };
    const ckpt = this.checkpointManager;
    if (ckpt !== undefined) {
      ctx.beforeWrite = (absPath) => ckpt.captureFile(absPath);
    }
    if (onOutput !== undefined) {
      ctx.onOutput = onOutput;
    }
    return ctx;
  }

  async *run(userInput: string, options: AgentRunOptions = {}): AsyncGenerator<AgentEvent> {
    const signal = options.signal ?? new AbortController().signal;
    const toolSchemas = this.tools.toSchemaDefinitions();

    if (signal.aborted) {
      yield makeTurnEndEvent(0, "aborted", undefined);
      return;
    }

    this.checkpointManager?.beginTurn(userInput);
    await this.appendMessage({ role: "user", content: userInput });

    let currentTurn = 0;
    try {
      for (let turn = 1; turn <= this.maxTurns; turn += 1) {
        currentTurn = turn;
        if (signal.aborted) {
          yield makeTurnEndEvent(turn, "aborted", undefined);
          return;
        }

        yield { type: "turn_start", turn };

        const compactEvents = await this.runAutoCompaction(signal);
        for (const compactEvt of compactEvents) {
          yield compactEvt;
        }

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
        await this.appendMessage(assistantMessage);
        if (turnUsage !== undefined) {
          this.observedContextTokens =
            turnUsage.inputTokens + (turnUsage.cachedInputTokens ?? 0) + turnUsage.outputTokens;
          this.observedMessageCount = this.messages.length;
        }

        if (toolCalls.length === 0) {
          yield makeTurnEndEvent(turn, "end_turn", turnUsage);
          return;
        }

        for (const call of toolCalls) {
          if (signal.aborted) {
            yield makeTurnEndEvent(turn, "aborted", turnUsage);
            return;
          }

          const startedAt = Date.now();
          const prepared = this.prepareToolCall(call);
          yield {
            type: "tool_call_start",
            callId: call.id,
            toolName: call.name,
            input: prepared.previewInput,
          };

          let result: ToolExecutionResult;
          if (!prepared.ok) {
            result = prepared.result;
          } else {
            let deniedResult: ToolExecutionResult | undefined;

            if (this.permissionManager !== undefined) {
              const req = buildApprovalRequest(
                call.id,
                prepared.tool,
                prepared.previewInput,
                prepared.validatedData,
              );
              if (this.permissionManager.evaluate(req) === "ask") {
                yield {
                  type: "tool_approval_required",
                  callId: call.id,
                  toolName: call.name,
                  summary: req.summary,
                };
                const handler = options.approvalHandler ?? this.approvalHandler;
                if (handler === undefined) {
                  deniedResult = {
                    ok: false,
                    error: "当前为非交互模式且未授权写/执行操作",
                    hint: "请确认安全后使用 --yes 参数运行，或改用交互式 REPL 审批。",
                  };
                } else {
                  const decision = await handler(req, signal);
                  if (signal.aborted) {
                    throw new AgentError("ABORTED", "审批过程已取消");
                  }
                  this.permissionManager.recordDecision(
                    prepared.tool.name,
                    decision,
                    req.riskWarning !== undefined,
                  );
                  if (decision === "deny") {
                    deniedResult = {
                      ok: false,
                      error: "用户拒绝了本次工具调用",
                      hint: "请尊重用户决定，不要强行重试该敏感操作，可说明原因或询问替代方案。",
                    };
                  }
                }
              }
            }

            if (deniedResult !== undefined) {
              result = deniedResult;
            } else {
              const outputQueue: string[] = [];
              let notifyOutput: (() => void) | undefined;
              let toolDone = false;
              let toolError: unknown;
              let toolResult: ToolExecutionResult | undefined;

              const pushOutput = (chunk: string) => {
                if (chunk.length === 0) {
                  return;
                }
                outputQueue.push(chunk);
                const wake = notifyOutput;
                notifyOutput = undefined;
                wake?.();
              };

              const execPromise = prepared.tool
                .execute(prepared.validatedData, this.buildToolContext(signal, pushOutput))
                .then((res) => {
                  toolResult = res;
                })
                .catch((err: unknown) => {
                  toolError = err;
                })
                .finally(() => {
                  toolDone = true;
                  const wake = notifyOutput;
                  notifyOutput = undefined;
                  wake?.();
                });

              while (!toolDone || outputQueue.length > 0) {
                while (outputQueue.length > 0) {
                  const delta = outputQueue.shift();
                  if (delta !== undefined) {
                    yield {
                      type: "tool_output_delta",
                      callId: call.id,
                      toolName: call.name,
                      delta,
                    };
                  }
                }
                if (!toolDone) {
                  await new Promise<void>((resolve) => {
                    notifyOutput = resolve;
                  });
                }
              }

              await execPromise;

              if (toolError !== undefined) {
                if (toolError instanceof AgentError && toolError.code === "ABORTED") {
                  throw toolError;
                }
                result = {
                  ok: false,
                  error: `工具 "${call.name}" 发生未捕获异常: ${toolError instanceof Error ? toolError.message : String(toolError)}`,
                  hint: "请检查参数或换一种方式完成该操作。",
                };
              } else {
                result = toolResult ?? {
                  ok: false,
                  error: `工具 "${call.name}" 未返回结果`,
                };
              }
            }
          }

          const durationMs = Date.now() - startedAt;
          yield {
            type: "tool_call_end",
            callId: call.id,
            toolName: call.name,
            result,
            durationMs,
          };

          await this.appendMessage({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: formatToolResultForModel(result),
          });
        }

        yield makeTurnEndEvent(turn, "tool_use", turnUsage);
      }

      yield makeTurnEndEvent(this.maxTurns, "max_turns", undefined);
    } catch (error) {
      if (error instanceof AgentError && error.code === "ABORTED") {
        yield makeTurnEndEvent(currentTurn, "aborted", undefined);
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
    } finally {
      this.checkpointManager?.commitTurn();
    }
  }
}
