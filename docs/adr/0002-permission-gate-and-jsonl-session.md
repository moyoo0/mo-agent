# ADR 0002：分级权限门控、JSONL 会话持久化与写前快照回滚

- **日期**：2026-12-13
- **状态**：已采纳（Accepted）

## 背景

M1 跑通了核心工具调用循环，但存在三项生产级风险：

1. `edit_file` 与 `bash` 会直接静默修改磁盘或执行命令，缺少用户审批与高危命令拦截。
2. 对话仅保存在内存 `AgentSession` 中，进程退出即丢失全部上下文，无法恢复断点。
3. Agent 改坏文件时缺乏与会话轮次绑定的便捷一键撤销机制。

## 决策

1. **分级权限门控（`PermissionManager` + 异步 `ApprovalHandler`）**：
   - 只读工具（`read_file`、`grep`）在默认模式自动放行；`write` / `exec` 工具向引擎外部发起 `tool_approval_required` 事件并等待注入的 `ApprovalHandler` 决策（`allow_once` / `allow_session` / `deny`）。
   - 命中破坏性或远程脚本管道执行规则的高危命令（如 `rm -rf /`、`sudo`、`curl | sh`、`git push --force`），即使处于 `--yes`（`auto`）模式或曾授予 `allow_session` 也强制二次确认。
   - 拒绝操作不抛出异常，而是以结构化 `ToolExecutionResult { ok: false }` 喂回模型，保持多轮上下文完整。
2. **追加写入式 JSONL 会话存储（`JsonlSessionStore`）**：
   - 相较于 SQLite，单会话单 `.jsonl` 文件天然兼容 Append-Only 写入、崩溃可恢复（最多损失最后半行）、人类可直接 `cat`/`jq` 检查，并完美契合 Prefix Cache 前缀追加语义。
   - `/clear` 操作同样作为一条 `type: "clear"` 事件追加写入，加载时只还原最后一次 `clear` 之后的消息，保留完整审计轨迹。
3. **写前磁盘快照回滚（`CheckpointManager`）**：
   - 通过 `ToolContext.beforeWrite` 钩子解耦工具与会话快照，每轮首次修改/创建某文件前记录原始 `Buffer`（或标记此前不存在），`/undo` 时按轮次倒序原子写回或删除新建文件，不干扰用户未通过 Agent 修改的工作区 Git 状态。

## 影响与权衡

- **收益**：核心引擎依然保持 100% UI 无关（`ApprovalHandler` 由 CLI/TUI 按需注入）；CLI 默认在 `-p` 非交互模式下自动拒绝未 `--yes` 的写/执行操作，防止误操作脚本失控。
- **代价**：当前 `/undo` 快照以内存栈保存于单次 REPL 生命周期内，且仅覆盖通过 `edit_file` 触发的修改；未来若需跨进程撤销或覆盖 `bash` 副作用，可在 M3/M4 结合 Git Worktree 或持久化快照扩展。
