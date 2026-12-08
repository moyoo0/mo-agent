/**
 * `@mo-agent/core` 唯一对外公开入口。
 * 统一导出核心引擎契约、配置解析工具与工具注册原语。
 */

export const CORE_VERSION = "0.0.1";

export type {
  AgentEvent,
  ApprovalDecision,
  TurnStopReason,
} from "./agent/events.js";
export type {
  ChatMessage,
  ChatRole,
  ChatStreamRequest,
  LLMProvider,
  LLMStreamChunk,
  ToolCall,
} from "./providers/provider.js";
export {
  loadConfig,
  type MoAgentConfig,
  type MoAgentConfigInput,
  MoAgentConfigSchema,
  redactApiKey,
} from "./shared/config.js";
export {
  AgentError,
  type AgentErrorCode,
  type AgentErrorOptions,
  type ToolExecutionResult,
} from "./shared/errors.js";
export { type Logger, type LogLevel, noopLogger } from "./shared/logger.js";
export type { TokenUsage, ToolSchemaDefinition } from "./shared/types.js";
export {
  type PermissionLevel,
  type Tool,
  type ToolContext,
  ToolRegistry,
} from "./tools/tool.js";
