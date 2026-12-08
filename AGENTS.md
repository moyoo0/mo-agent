# AGENTS.md — `mo-agent` 工程宪法

本文档是 `mo-agent` 项目的唯一开发约束基线，所有协作者（人类开发者与 AI Agent）在编写或修改任何代码前都必须遵守以下规则，防止随着上下文增长和需求演进出现代码腐化。

## 1. 架构与依赖边界（不可逾越）

`mo-agent` 采用 **六边形架构（Hexagonal）+ 事件驱动（Event-Driven）**，通过 pnpm Workspace 物理拆分为两个包：

- **`packages/core`（`@mo-agent/core`）**：纯无头（Headless）Agent 核心引擎。
  - **禁止 UI/CLI 耦合**：严禁导入 `packages/cli`、`react`、`ink`、`commander`。
  - **禁止直接输出终端**：`packages/core/src/**`（测试文件除外）严禁使用 `console.*`（由 Biome 强制拦截），日志一律通过注入的 `Logger` 输出。
  - **叶子层规则**：`core/src/shared/` 是最底层基础设施，禁止导入 `agent`、`providers`、`tools`、`security`、`context`、`session`、`mcp` 中任何模块。
  - **单向依赖流**：`providers`、`tools`、`security`、`context`、`session`、`mcp` 等子系统严禁反向依赖 `core/src/agent/`，只能由 `agent/` 向上编排各子系统。
- **`packages/cli`（`mo-agent`）**：终端交互与 CLI 适配外壳。
  - **禁止深层引用**：只能通过 `@mo-agent/core` 包名公共入口导入，禁止直接引入 `packages/core/src/*`。
  - **职责克制**：只消费 `AsyncGenerator<AgentEvent>` 事件流并下发用户输入与审批结果，严禁在 CLI 层编写 Agent 循环、SSE 解析或上下文压缩逻辑。

以上边界由 `.dependency-cruiser.cjs` 在每次 `pnpm depcheck` 与 CI 中自动机械校验。

## 2. TypeScript 与代码规范

- **严格编译基线**：开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`verbatimModuleSyntax`。
- **禁用 `any`**：Biome 设为 `error`；所有外部不可信输入（LLM 响应、Tool 参数、配置、JSONL 会话记录）必须使用 `unknown` + `zod` Schema 收窄。
- **ESM + `NodeNext`**：`.ts` 文件内的相对路径导入必须显式带上 `.js` 后缀（例如 `./errors.js`）。
- **命名与体量控制**：
  - 文件名统一 `kebab-case.ts`，单元测试就近命名为 `*.test.ts`。
  - 体量软红线：单文件尽量控制在 **300 行以内**，单函数控制在 **50 行以内**，超出及时拆分职责。
- **错误分层模型**：
  - **可恢复的工具执行错误**（文件不存在、Search-Replace 未匹配、Shell 非零退出）：**不要 throw**，返回 `ToolExecutionResult`（`{ ok: false, error, hint }`）喂回大模型自愈。
  - **系统级与 Provider 级故障**：统一抛出 `AgentError(code, message, { retryable, metadata, cause })`；严禁空 `catch` 吞错。
- **全链路取消**：所有网络请求、工具执行、子进程调用必须透传 `AbortSignal`，确保 `Ctrl+C` 可干净回收资源。

## 3. 注释与文档规范

- **语言要求**：项目文档、`AGENTS.md`、ADR、TSDoc 与代码注释**默认使用简洁清晰的中文**（技术专有名词、类型名、错误码保留英文）。
- **只写 Why，不写 What**：重点说明协议坑点（如 SSE 分包、换行符保留）、并发时序假设与安全不变量，不写复述代码的废话。
- **公开 API 必须有 TSDoc**：`packages/core/src/index.ts` 导出的类、接口与函数需附带简明 TSDoc。
- **重大决策写 ADR**：涉及关键架构取舍时，在 `docs/adr/NNNN-*.md` 留存决策记录。

## 4. 测试与验收标准（DoD）

- 新增核心逻辑或修复 Bug 时，必须补充确定性的 `vitest` 单测或集成测试（修复 Bug 遵循先写失败复现测试再修复）。
- 核心引擎测试必须可在离线环境运行（使用 `MockProvider` 与 `fs.mkdtemp` 临时目录）。
- 任何提交或 PR 合入前，**必须确保 `pnpm check` 全绿无警告**：
  1. `pnpm lint`（Biome 格式化与 Lint 检查）
  2. `pnpm build`（tsdown 构建 ESM 与 `.d.ts`）
  3. `pnpm typecheck`（TypeScript 严格类型检查）
  4. `pnpm depcheck`（dependency-cruiser 架构边界检查）
  5. `pnpm test`（Vitest 全量测试）

## 5. Git 分支与提交规范

- **`main` 主干保护**：永远保持可构建、全绿状态，不向主干提交半成品。
- **分支命名**：采用短生命周期分支（如 `feat/m1-sse-parser`、`fix/edit-crlf`、`docs/adr-session`），合入主干推荐使用 Squash & Merge。
- **Commit 规范**：遵循 Conventional Commits（由 `lefthook` 的 `commit-msg` 钩子强制校验）：
  `<type>(<scope>): <imperative summary>`
  例如：`feat(core): implement streaming SSE parser`、`fix(tools): preserve trailing newline`。
