/**
 * 系统级与模型 Provider 级异常的标准化错误码。
 * 可恢复的工具执行失败（如文件不存在、编辑匹配失败）应返回 {@link ToolExecutionResult}，而非直接抛出异常。
 */
export type AgentErrorCode =
  | "CONFIG_INVALID"
  | "PROVIDER_AUTH"
  | "PROVIDER_RATE_LIMIT"
  | "PROVIDER_NETWORK"
  | "PROVIDER_PROTOCOL"
  | "TOOL_NOT_FOUND"
  | "TOOL_VALIDATION"
  | "PERMISSION_DENIED"
  | "ABORTED"
  | "MAX_TURNS_EXCEEDED"
  | "INTERNAL";

export interface AgentErrorOptions {
  readonly retryable?: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly cause?: unknown;
}

/**
 * `@mo-agent/core` 抛出的统一结构化异常，用于不可恢复或需由策略层统一处理的故障。
 */
export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly retryable: boolean;
  readonly metadata?: Record<string, unknown>;

  constructor(code: AgentErrorCode, message: string, options: AgentErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AgentError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.metadata !== undefined) {
      this.metadata = options.metadata;
    }
  }
}

/**
 * 工具执行的结构化返回结果，供模型观察错误原因与提示后自行修正。
 */
export type ToolExecutionResult =
  | {
      readonly ok: true;
      readonly output: string;
      readonly metadata?: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly hint?: string;
    };
