/**
 * `@mo-agent/core` 唯一对外公开入口。
 * 统一导出核心引擎会话、事件流契约、上下文工程、安全策略、会话持久化、模型 Provider、内置工具与配置工具。
 */

export const CORE_VERSION = "0.0.1";

export {
  type AgentRunOptions,
  AgentSession,
  type AgentSessionOptions,
} from "./agent/agent-loop.js";
export type {
  AgentEvent,
  ApprovalDecision,
  TurnStopReason,
} from "./agent/events.js";
export {
  buildDefaultSystemPrompt,
  type DefaultSystemPromptOptions,
} from "./agent/system-prompt.js";
export {
  type CompactConversationOptions,
  type CompactConversationResult,
  compactConversation,
  type PruneToolOutputsOptions,
  type PruneToolOutputsResult,
  pruneOldToolOutputs,
} from "./context/compactor.js";
export {
  formatProjectContext,
  type GitContextSummary,
  type LoadProjectContextOptions,
  loadProjectContext,
  type ProjectContextInfo,
} from "./context/project-context.js";
export {
  buildRepoMap,
  extractFileSymbols,
  type RepoMapOptions,
} from "./context/repo-map.js";
export {
  type ContextBudgetStatus,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  type EvaluateContextBudgetOptions,
  estimateMessagesTokens,
  estimateMessageTokens,
  estimateTextTokens,
  evaluateContextBudget,
  getModelContextWindow,
} from "./context/token-budget.js";
export {
  type AnthropicFetchLike,
  AnthropicProvider,
  type AnthropicProviderOptions,
} from "./providers/anthropic.js";
export { MockProvider, type MockTurnScript } from "./providers/mock.js";
export {
  type FetchLike,
  OpenAICompatibleProvider,
  type OpenAICompatibleProviderOptions,
} from "./providers/openai-compatible.js";
export type {
  ChatMessage,
  ChatRole,
  ChatStreamRequest,
  LLMProvider,
  LLMStreamChunk,
  ToolCall,
} from "./providers/provider.js";
export { parseSseStream, type SseEvent } from "./providers/sse-parser.js";
export {
  type ApprovalHandler,
  type ApprovalRequest,
  detectDangerousCommand,
  formatApprovalSummary,
  PermissionManager,
  type PermissionManagerOptions,
  type PermissionMode,
} from "./security/policy.js";
export { CheckpointManager, type UndoResult } from "./session/checkpoint.js";
export {
  generateSessionId,
  getDefaultSessionsDir,
  JsonlSessionStore,
  type LoadedSession,
  type SessionMeta,
  type SessionSummary,
} from "./session/jsonl-store.js";
export {
  deriveSessionSummary,
  type GenerateSessionSummaryOptions,
  generateSessionSummary,
} from "./session/summary.js";
export {
  getDefaultConfigPath,
  loadConfig,
  type MoAgentConfig,
  type MoAgentConfigInput,
  MoAgentConfigSchema,
  readUserConfigFile,
  redactApiKey,
} from "./shared/config.js";
export {
  AgentError,
  type AgentErrorCode,
  type AgentErrorOptions,
  type ToolExecutionResult,
} from "./shared/errors.js";
export {
  createIgnoreMatcher,
  DEFAULT_IGNORED_DIRS,
  type IgnoreMatcher,
  loadGitignoreMatcher,
} from "./shared/ignore.js";
export { type Logger, type LogLevel, noopLogger } from "./shared/logger.js";
export type { PermissionLevel, TokenUsage, ToolSchemaDefinition } from "./shared/types.js";
export { bashTool } from "./tools/bash.js";
export { createBuiltinToolRegistry } from "./tools/builtin.js";
export { editFileTool } from "./tools/edit-file.js";
export { type GrepOutputMode, grepTool } from "./tools/grep.js";
export { readFileTool } from "./tools/read-file.js";
export {
  type Tool,
  type ToolContext,
  ToolRegistry,
} from "./tools/tool.js";
