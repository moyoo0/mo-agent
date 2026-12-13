# ADR 0003：上下文工程、缓存友好型两级压缩与零原生依赖 Repo Map

- **日期**：2026-12-13
- **状态**：已采纳（Accepted）

## 背景

随着编程任务进入多文件定位与长周期多轮迭代阶段，仅靠原始 `messages[]` 直接拼接存在四类典型工程问题：

1. **盲目膨胀导致超窗失败**：`read_file`、`grep`、`bash` 的大段输出长期驻留历史消息，容易快速触及 128k/200k 上下文上限。
2. **滑动修改破坏 Prompt Cache**：如果在每一轮都逐条删改或滑动裁剪早期消息，会导致发送到模型端的消息前缀逐轮变化，使 Anthropic / DeepSeek 前缀缓存命中率归零。
3. **缺少工作区全局先验信息**：Agent 每次启动都从零摸索项目规范（`AGENTS.md` / `CLAUDE.md`）、当前 Git 分支状态和目录符号结构，浪费前数轮探索调用。
4. **AST 方案的构建与跨平台负担**：若在核心库强依赖 `web-tree-sitter` WASM 或将完整 TypeScript 编译器打入运行产物，会显著增加包体积、CI 环境复杂度与分发摩擦。

## 决策

1. **真实 Usage 校准 + CJK 感知 Token 预算监控（`token-budget.ts`）**：
   - 采用轻量双口径估算：`evaluateContextBudget` 优先采用上一轮大模型返回的服务端真实 Token 用量（`input + cached + output`）作为基线，再叠加增量消息的中英混排启发式估算（CJK 约 0.7 token/字符，ASCII 约 0.25 token/字符），并在 Ink `HeaderBar` 实时展示 `Ctx:XX%`。
   - 为主流模型家族（Claude 200k、Gemini 1M、GLM-4/5 与 DeepSeek 128k）预设上下文窗口上限，默认在占用率达到 80%（`DEFAULT_AUTO_COMPACT_THRESHOLD = 0.8`）时触发自动压缩。
2. **Prompt Cache 友好型两级压缩（`compactor.ts` + JSONL `compact` 快照）**：
   - **未达阈值前绝对静态前置**：对话历史处于安全区间时绝不改动已有历史前缀，确保最大化的 Prompt Cache 复用。
   - **L1 工具输出折叠（零 LLM 成本）**：超阈值时优先保留末尾最近轮次不动，将更早的大段 `tool` 消息原地折叠为 `[已折叠历史工具输出: <toolName>，原长 N 字符]` 占位文本，无需发起额外模型请求。
   - **L2 摘要压缩与安全边界**：若 L1 仍不足以释放足够空间，或用户手动执行 `/compact`，调用 `LLMProvider` 生成四段式结构化中文工作记忆摘要；切分时保证绝不拆散 `assistant(toolCalls)` 与紧随其后的 `tool` 响应，并在首条近期消息同为 `user` 时自动插入助手承接消息以兼容 Anthropic 严格角色交替要求。
   - **持久化一致性**：`JsonlSessionStore` 新增 `type: "compact"` 记录，通过 `appendCompact` 追加快照；`--resume` 重放时直接以压缩快照作为基线并继续还原后续新消息，不丢失原有审计轨迹。
3. **稳定前缀注入与轻量多语言 Repo Map（`project-context.ts` + `repo-map.ts`）**：
   - 启动时在稳定基础系统提示词之后追加 `AGENTS.md`（优先）/ `CLAUDE.md`（备选，限幅截断）、`git` 分支与工作区状态摘要及 Repo Map（支持 `--no-context` 关闭），既提供仓库全景先验又不破坏会话内 Prefix Cache。
   - `buildRepoMap` 采用零原生依赖、零 WASM 的正则+边界扫描器提取 TS/JS、Python、Go、Java、Rust 的公开符号签名，并与升级后的 `grep` 工具共用 `packages/core/src/shared/ignore.ts` `.gitignore` 规则匹配器；同时为 `grep` 补齐 `files_with_matches` 输出模式与 `rg` 256KB 流式早停保护。

## 影响与权衡

- **收益**：`@mo-agent/core` 继续保持零原生扩展与零外部 WASM 资源依赖，`tsdown` 单文件打包和离线 CI 运行秒级完成；长对话在 80% 预算内自动自愈压缩并可无损持久化恢复。
- **代价**：正则式多语言符号提取无法覆盖复杂宏展开或跨行语法糖的 100% 边界情况（此时依赖 `grep` 与 `read_file` 精确下钻）；估算模型窗口为内置常见映射表，冷门模型按 128k 兜底。若未来在 M5 之后需要精准跨文件引用图，可在保持 `RepoMap` 接口不变的前提下插拔增量 AST 索引实现。
