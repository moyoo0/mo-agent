# `mo-agent` 迭代路线图

## M0：工程底座与规范护栏（已完成）

- **交付物**：
  - pnpm Workspace 双包结构（`packages/core`、`packages/cli`）
  - 严格 `tsconfig.base.json`、`Biome` v2、`dependency-cruiser` 边界拦截、`Vitest`、`Lefthook` Git 钩子、GitHub Actions CI
  - 核心引擎基础契约（`AgentError`、`ToolExecutionResult`、`Logger`、适配 DeepSeek 默认值的 `loadConfig`、`AgentEvent`、`LLMProvider`、`ToolRegistry`）
  - CLI 骨架与 `mo-agent doctor`、`--version`
- **验收标准（DoD）**：`pnpm check` 5 项全绿无警告；`node packages/cli/dist/index.js doctor` 正常输出。

## M1：最小闭环引擎（已完成）

- **交付物**：
  - 原生 `fetch` SSE 流式解析器（处理分包/粘包与 `AbortSignal`）
  - `OpenAICompatibleProvider`（打通 DeepSeek `deepseek-chat` 与 `deepseek-reasoner`）+ `MockProvider`
  - `AgentLoop` 状态机，输出 `AsyncGenerator<AgentEvent>`
  - 核心四件套工具：`read_file`、`edit_file`（精准 Search-and-Replace）、`grep`（封装 `ripgrep`）、`bash`
  - Headless 模式（`-p` / `--json`）与极简终端 REPL
- **验收标准（DoD）**：基于 `MockProvider` 离线跑通多轮工具调用集成测试；使用 DeepSeek API 完成真实代码修改冒烟验证。

## M2：安全门控、中断取消与会话持久化（已完成）

- **交付物**：
  - 分级权限策略与交互式 `ApprovalGate`（`allow_once` / `allow_session` / `deny`）
  - 全链路 `AbortController`（`Ctrl+C` 立即终止网络流并清理子进程）
  - 追加式 JSONL 会话存储与 `--resume <session-id>`
  - 文件快照检查点与 `/undo` 一键回滚
- **验收标准（DoD）**：拒绝危险操作后能向模型反馈结构化拒绝原因；中断 Bash 不留孤儿进程；重启后无损恢复上下文。

## M3：现代 TUI 终端交互体验（已完成）

- **交付物**：
  - `Ink` 终端 UI、流式 Markdown 与代码语法高亮
  - 工具审批弹窗内的红绿 Diff 预览
  - 可折叠工具执行状态卡片、`/cost`、`/undo`、`/clear`、`/model` 与 `@file` 路径自动补全
- **验收标准（DoD）**：交互界面流畅无闪烁，同时 `-p --json` Headless 模式保持 100% 兼容。

## M4：Context Engineering（已完成）

- **交付物**：
  - CJK 感知 + 真实 Usage 校准的 Token 预算管理器与顶部状态栏 `Ctx:XX%` 占用监控
  - 缓存友好型两级压缩：L1 零成本历史工具输出折叠 + L2 自动/`/compact` 摘要压缩与 JSONL `compact` 快照持久化
  - 启动自动注入项目级 `AGENTS.md`/`CLAUDE.md` 与 `git` 仓库状态（支持 `--no-context` 关闭）
  - 零原生依赖多语言轻量 Repo Map（TS/JS/Python/Go/Java/Rust），以及升级 `.gitignore` 感知、`files_with_matches` 与早停保护的 `grep` 工具
- **验收标准（DoD）**：达预算阈值自动无缝压缩并维持 `--resume` 一致性，全局工作区定位支持 Repo Map + `grep` 协同。

## M5：生态扩展、评测与开源发布

- **交付物**：
  - MCP Client 接入外部工具生态 + 只读 Research Subagent
  - 10~20 题小型 Coding Eval 自动化基准测试与跑分报告
  - `VHS` 录制高质量 Demo GIF + npm 发版与 GitHub Release 自动化
- **验收标准（DoD）**：README 配备清晰架构图、Demo GIF 与 Eval 数据，外部用户可一行 `npx mo-agent` 体验。
