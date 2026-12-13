import type { AgentError, ToolExecutionResult } from "../shared/errors.js";
import type { ApprovalDecision, TokenUsage } from "../shared/types.js";

export type { ApprovalDecision };

export type TurnStopReason = "end_turn" | "tool_use" | "max_turns" | "aborted";

/**
 * Agent Loop 对外输出的规范化事件流联合类型。
 * TUI、Headless CLI 与自动化评测仅作为事件流的下游消费者，不耦合核心调度状态。
 */
export type AgentEvent =
  | {
      readonly type: "turn_start";
      readonly turn: number;
    }
  | {
      readonly type: "text_delta";
      readonly delta: string;
    }
  | {
      readonly type: "reasoning_delta";
      readonly delta: string;
    }
  | {
      readonly type: "tool_call_start";
      readonly callId: string;
      readonly toolName: string;
      readonly input: Record<string, unknown>;
    }
  | {
      readonly type: "tool_approval_required";
      readonly callId: string;
      readonly toolName: string;
      readonly summary: string;
    }
  | {
      readonly type: "tool_output_delta";
      readonly callId: string;
      readonly toolName: string;
      readonly delta: string;
    }
  | {
      readonly type: "tool_call_end";
      readonly callId: string;
      readonly toolName: string;
      readonly result: ToolExecutionResult;
      readonly durationMs: number;
    }
  | {
      readonly type: "context_compacted";
      readonly beforeTokens: number;
      readonly afterTokens: number;
    }
  | {
      readonly type: "turn_end";
      readonly turn: number;
      readonly usage?: TokenUsage;
      readonly stopReason: TurnStopReason;
    }
  | {
      readonly type: "error";
      readonly error: AgentError;
    };
