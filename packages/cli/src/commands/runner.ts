import type { AgentEvent, AgentSession, ApprovalHandler, TokenUsage } from "@mo-agent/core";

export interface RunAgentTurnOptions {
  readonly json: boolean;
  readonly writeOut: (line: string) => void;
  readonly writeRaw: (chunk: string) => void;
  readonly writeErr: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly approvalHandler?: ApprovalHandler;
}

export interface RunAgentTurnResult {
  readonly hasError: boolean;
  readonly usages: readonly TokenUsage[];
}

function serializeEventForJson(event: AgentEvent): string {
  if (event.type === "error") {
    return JSON.stringify({
      type: "error",
      error: {
        code: event.error.code,
        message: event.error.message,
        retryable: event.error.retryable,
      },
    });
  }
  return JSON.stringify(event);
}

function summarizeToolInput(input: Record<string, unknown>): string {
  const entries = Object.entries(input).slice(0, 2);
  if (entries.length === 0) {
    return "";
  }
  return entries
    .map(([key, val]) => {
      const str = typeof val === "string" ? val : JSON.stringify(val);
      const compact = str.length > 60 ? `${str.slice(0, 57)}...` : str;
      return `${key}=${compact}`;
    })
    .join(", ");
}

/**
 * 消费 `AgentSession.run()` 产出的事件流，按 `--json` NDJSON 或人类可读终端文本渲染输出。
 */
export async function runAgentTurn(
  session: AgentSession,
  prompt: string,
  options: RunAgentTurnOptions,
): Promise<RunAgentTurnResult> {
  let hasError = false;
  let inReasoning = false;
  let wroteStreamedChars = false;
  const usages: TokenUsage[] = [];

  const runOpts: { signal?: AbortSignal; approvalHandler?: ApprovalHandler } = {};
  if (options.signal !== undefined) {
    runOpts.signal = options.signal;
  }
  if (options.approvalHandler !== undefined) {
    runOpts.approvalHandler = options.approvalHandler;
  }

  for await (const event of session.run(prompt, runOpts)) {
    if (options.json) {
      options.writeOut(serializeEventForJson(event));
      if (event.type === "error") {
        hasError = true;
      }
      continue;
    }

    switch (event.type) {
      case "turn_start":
        wroteStreamedChars = false;
        break;
      case "reasoning_delta":
        if (!inReasoning) {
          options.writeRaw("[思考]\n");
          inReasoning = true;
        }
        options.writeRaw(event.delta);
        wroteStreamedChars = true;
        break;
      case "text_delta":
        if (inReasoning) {
          options.writeRaw("\n[/思考]\n\n");
          inReasoning = false;
        }
        options.writeRaw(event.delta);
        wroteStreamedChars = true;
        break;
      case "tool_call_start": {
        if (inReasoning) {
          options.writeRaw("\n[/思考]\n");
          inReasoning = false;
        } else if (wroteStreamedChars) {
          options.writeRaw("\n");
          wroteStreamedChars = false;
        }
        const preview = summarizeToolInput(event.input);
        const suffix = preview.length > 0 ? ` (${preview})` : "";
        options.writeErr(`▸ 工具调用: ${event.toolName}${suffix}`);
        break;
      }
      case "tool_approval_required":
        options.writeErr(`⚠ 需要审批: ${event.summary}`);
        break;
      case "tool_call_end": {
        const status = event.result.ok ? "完成" : `失败: ${event.result.error}`;
        options.writeErr(`  ↳ ${event.toolName} ${status} (${event.durationMs}ms)`);
        break;
      }
      case "turn_end":
        if (inReasoning) {
          options.writeRaw("\n[/思考]\n");
          inReasoning = false;
        } else if (wroteStreamedChars) {
          options.writeRaw("\n");
          wroteStreamedChars = false;
        }
        if (event.stopReason === "aborted") {
          options.writeErr("[已中断当前轮次]");
        } else if (event.stopReason === "max_turns") {
          options.writeErr(`[已达到最大轮次上限 (${event.turn})]`);
        }
        if (event.stopReason === "end_turn" && event.usage !== undefined) {
          const u = event.usage;
          usages.push(u);
          const extra: string[] = [];
          if (u.reasoningTokens !== undefined) {
            extra.push(`思考 ${u.reasoningTokens}`);
          }
          if (u.cachedInputTokens !== undefined) {
            extra.push(`缓存命中 ${u.cachedInputTokens}`);
          }
          const extraStr = extra.length > 0 ? `（${extra.join("，")}）` : "";
          options.writeErr(
            `[Token 用量] 输入 ${u.inputTokens} / 输出 ${u.outputTokens}${extraStr}`,
          );
        }
        break;
      case "error":
        hasError = true;
        options.writeErr(`错误 [${event.error.code}]: ${event.error.message}`);
        break;
      case "context_compacted":
        options.writeErr(`[上下文已压缩] ${event.beforeTokens} → ${event.afterTokens} tokens`);
        break;
      case "tool_output_delta":
        break;
    }
  }

  return { hasError, usages };
}
