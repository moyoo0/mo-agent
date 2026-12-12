/**
 * 跨子系统共享的基础领域值类型，置于 `shared/` 叶子层以维持核心引擎单向依赖。
 */

/** 工具权限分级：`read`（只读）、`write`（改写文件）、`exec`（执行命令）。 */
export type PermissionLevel = "read" | "write" | "exec";

/** 交互式权限审批决策结果。 */
export type ApprovalDecision = "allow_once" | "allow_session" | "deny";

/** 单轮对话或流式响应返回的 Token 用量统计。 */
export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly cachedInputTokens?: number;
}

/** 传给大模型 Provider 的工具 JSON Schema 描述。 */
export interface ToolSchemaDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}
