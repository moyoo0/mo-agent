# 系统架构说明

## 1. 核心设计目标

1. **核心引擎零 UI 耦合**：`@mo-agent/core` 能够在 Ink TUI、CI 无头管道（`mo-agent -p "..." --json`）以及 `Vitest` 测试套件中无差别运行。
2. **协议层完全自主可控**：不引入重型 Agent 框架，直接基于流式 HTTP/SSE 构建 Provider 抽象，原生支持如 DeepSeek `reasoning_content` 等思考流字段与确定性离线回放。
3. **机械护栏防腐化**：通过 `dependency-cruiser`、`Biome` 与严格 TS 配置在本地提交与 CI 阶段自动拦截越层依赖和类型退化。

## 2. 包职责与模块边界

### `packages/core`（`@mo-agent/core`）

- `shared/`：最底层基础设施（`AgentError`、`ToolExecutionResult`、`Logger`、`loadConfig`、基础共享值类型），禁止依赖其他任何子系统。
- `providers/`：`LLMProvider` 接口、SSE 流式解析器、DeepSeek / OpenAI 兼容 / Anthropic 适配器及离线 `MockProvider`。
- `tools/`：`Tool` 契约、`ToolRegistry` 注册表与内置工具（`read_file`、`edit_file`、`grep`、`bash`）。
- `security/`：分级权限策略（`read` / `write` / `exec`）、`ApprovalGate` 审批门控与可选沙箱隔离。
- `context/`：Token 预算管理、历史摘要压缩、`AGENTS.md` 项目规范注入及 `tree-sitter` Repo Map。
- `session/`：追加写入式 JSONL 会话日志与文件快照回滚（`/undo`）。
- `mcp/`：Model Context Protocol 客户端桥接层。
- `agent/`：顶层 `AgentLoop` 编排器与 `AgentEvent` 规范化事件流；仅 `agent/` 允许统一协调上述子系统。

### `packages/cli`（`mo-agent`）

- 仅通过 `@mo-agent/core` 公开入口导入，严禁深层路径引用。
- `commands/`：`commander` 命令定义、`doctor` 环境自检、Headless NDJSON 输出与 Slash 命令。
- `ui/`：基于 Ink 的 React 终端界面组件（M3 阶段引入）。

## 3. 事件流契约

核心引擎对外唯一通信通道为 `AgentEvent` 联合类型：

- `turn_start` / `turn_end`（携带 `TokenUsage` 与 `TurnStopReason`）
- `reasoning_delta`（对齐 DeepSeek `reasoning_content` 或 Anthropic 思考块）
- `text_delta`
- `tool_call_start` / `tool_approval_required` / `tool_call_end`
- `context_compacted`
- `error`

## 4. 错误分层模型

- **可恢复工具错误**（`ToolExecutionResult` 且 `ok: false`）：附带清晰的 `error` 与 `hint` 反馈给大模型，由模型决定修正参数或更换工具重试。
- **系统级 / Provider 级异常**（`AgentError`）：携带 `code`、`retryable`、`metadata` 与 `cause`，交由重试策略或顶层入口优雅退出。
