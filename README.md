# mo-agent

一个从零开始构建、以“后端级工程规范”为目标的 **CLI Coding Agent**——从手写大模型流式协议起步，逐层叠加工具调用、权限安全门控、上下文工程与现代终端交互体验。

## 系统架构

`mo-agent` 通过强类型事件流 `AsyncGenerator<AgentEvent>` 将核心引擎（`@mo-agent/core`）与终端外壳（`mo-agent` CLI）彻底物理隔离：

```mermaid
flowchart LR
  CLI["packages/cli (Ink TUI / Headless / Slash 命令)"]
  Agent["core/agent (AgentLoop 状态机与事件流)"]
  Providers["core/providers (SSE 解析 / DeepSeek / OpenAI / Anthropic / Mock)"]
  Tools["core/tools (read / edit / grep / bash)"]
  Security["core/security (分级权限与 Approval Gate)"]
  Context["core/context (Token 预算 / 自动压缩 / Repo Map)"]
  Session["core/session (JSONL 持久化与 /undo 回滚)"]

  CLI -- "用户输入与审批决策" --> Agent
  Agent -- "AsyncGenerator<AgentEvent>" --> CLI
  Agent --> Providers
  Agent --> Tools
  Agent --> Security
  Agent --> Context
  Agent --> Session
```

## 演进路线图

| 阶段                        | 核心目标                                                                                                                                                     | 状态   |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :----- |
| **M0：工程底座**            | pnpm Workspace、严格 TS、Biome、Vitest、dependency-cruiser、Lefthook、CI、核心契约与 `doctor` 命令                                                           | 已完成 |
| **M1：最小闭环引擎**        | 原生 SSE 流式解析、OpenAI 兼容接口（优先 DeepSeek）+ MockProvider、`AgentLoop`、`read`/`edit`/`grep`/`bash`、Headless `-p` 与基础 REPL                       | 已完成 |
| **M2：安全与持久化**        | 分级权限审批门控、全链路 `AbortSignal` (`Ctrl+C`)、JSONL 会话持久化 (`--resume`)、文件快照 `/undo`                                                           | 已完成 |
| **M3：现代 TUI 体验**       | Ink 终端 UI、流式 Markdown 与代码高亮、Diff 预览确认弹窗、Slash 命令、`@file` 路径补全                                                                       | 已完成 |
| **M4：Context Engineering** | Token 预算与 `Ctx` 占用监控、两级自动与 `/compact` 压缩、JSONL `compact` 快照、`AGENTS.md` + Git 上下文注入、轻量多语言 Repo Map 与 `.gitignore` 感知 `grep` | 已完成 |
| **M5：生态与作品集收官**    | MCP Client、只读 Research Subagent、Coding Eval 评测报告、`VHS` 高清 Demo GIF、npm 发布                                                                      | 计划中 |

## 技术栈

- **运行时与包管理**：Node.js 22+ & pnpm Workspace
- **语言与构建**：TypeScript（严格模式 + `NodeNext`）、`tsdown`
- **边界校验**：`zod` v4
- **CLI 交互**：`commander` + `ink` + `react` + `diff`
- **自动化工程护栏**：`Biome`（格式化 + Lint）、`dependency-cruiser`（架构依赖边界检查）、`Vitest`、`Lefthook`、GitHub Actions

## 本地开发与校验

```bash
pnpm install
pnpm check
```

检查本地 CLI 环境配置（默认已适配 DeepSeek API）：

```bash
export DEEPSEEK_API_KEY="sk-your-key"
mo-agent doctor
```

运行单次指令或进入交互式 REPL：

```bash
# 单次非交互式执行
mo-agent -p "检查当前项目结构并总结"

# 使用 DeepSeek Reasoner 模型并输出 NDJSON 事件流
mo-agent -m deepseek-reasoner -p "查找 TODO 注释" --json

# 进入 Ink 现代 TUI 终端对话（支持 @file 补全、Diff 审批预览、Ctx 占用监控、/sessions、/compact、/cost、/model、/undo、/clear）
mo-agent

# 强制使用纯文本 REPL（兼容旧终端或管道环境）
mo-agent --plain

# 禁用启动自动注入 AGENTS.md / Git 状态 / Repo Map
mo-agent --no-context -p "只按当前指令回答"

# 非交互模式自动放行常规写文件/命令（高危命令仍拦截）
mo-agent --yes -p "运行 pnpm test 并修复失败用例"

# 查看最近保存的会话并恢复最近一次上下文
mo-agent sessions
mo-agent --resume latest
```

## 项目文档

- [工程宪法与开发规范 (`AGENTS.md`)](./AGENTS.md)
- [系统架构设计](./docs/architecture.md)
- [分阶段路线图 (M0–M5)](./docs/roadmap.md)
- [ADR 0001：Workspace 拆包与事件流架构决策](./docs/adr/0001-workspace-and-event-stream-architecture.md)
- [ADR 0002：分级权限门控与 JSONL 会话持久化决策](./docs/adr/0002-permission-gate-and-jsonl-session.md)
- [ADR 0003：上下文工程、缓存友好型两级压缩与零原生依赖 Repo Map](./docs/adr/0003-context-engineering-and-repo-map.md)

## 开源协议

[MIT](./LICENSE)
