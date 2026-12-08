# ADR 0001：pnpm Workspace 拆包与事件流驱动架构

- **日期**：2026-12-08
- **状态**：已采纳（Accepted）

## 背景

CLI Coding Agent 在演进过程中极易退化为紧耦合单体项目：终端 UI 渲染、Prompt 拼接、SSE 流式解析以及本地文件 IO 常常交织在同一调用链里。这会导致核心逻辑难以做离线单元测试、无法干净支持 CI 无头模式（Headless），且后期接入 TUI 或新模型时牵一发动全身。

## 决策

1. **双包 Workspace 物理隔离**：
   - `@mo-agent/core`：纯粹的无头核心引擎，零 UI/CLI 依赖，并由 Biome 禁止在源码中调用 `console.*`。
   - `mo-agent`：CLI 与后续 Ink TUI 适配层，仅允许通过 `@mo-agent/core` 公开入口进行调用。
2. **统一事件流契约（`AsyncGenerator<AgentEvent>`）**：
   - Agent Loop 不直接读写终端，而是向外持续产出强类型事件（`turn_start`、`reasoning_delta`、`text_delta`、`tool_call_start`、`tool_approval_required`、`tool_call_end`、`turn_end`、`error`）。
3. **机械化工程护栏**：
   - 使用 `dependency-cruiser` 在 CI 与本地校验中阻断循环依赖与跨层越权导入。
   - 使用 `Biome` 强制禁用 `any`、要求 `import type` 并保障代码风格一致。

## 影响与权衡

- **收益**：核心引擎可通过 `MockProvider` 在毫秒级完成全链路集成测试；Headless `--json`、Ink TUI 与 Eval 评测器共用同一套引擎。
- **代价**：初期需维护多包构建（`tsdown` + `NodeNext`）与依赖边界配置，已通过根目录统一的 `pnpm check` 脚本将日常校验成本降至单条命令。
