import {
  AgentError,
  AgentSession,
  AnthropicProvider,
  type ApprovalHandler,
  buildDefaultSystemPrompt,
  buildRepoMap,
  type ChatMessage,
  CheckpointManager,
  CORE_VERSION,
  createBuiltinToolRegistry,
  formatProjectContext,
  generateSessionId,
  generateSessionSummary,
  getDefaultConfigPath,
  getDefaultSessionsDir,
  JsonlSessionStore,
  type LLMProvider,
  loadConfig,
  loadProjectContext,
  type MoAgentConfig,
  type MoAgentConfigInput,
  OpenAICompatibleProvider,
  PermissionManager,
  readUserConfigFile,
  redactApiKey,
} from "@mo-agent/core";
import { Command } from "commander";
import { startTui } from "../ui/start-tui.js";
import { startRepl } from "./repl.js";
import { runAgentTurn } from "./runner.js";
import type { SessionSwitcher } from "./session-switcher.js";

export const CLI_VERSION = "0.0.1";

export interface CliIO {
  readonly stdout?: (line: string) => void;
  readonly writeRaw?: (chunk: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: Record<string, string | undefined>;
  readonly cwd?: string;
  readonly configPath?: string;
  readonly fileConfig?: Partial<MoAgentConfigInput>;
  readonly sessionsDir?: string;
  readonly approvalHandler?: ApprovalHandler;
  readonly createProvider?: (config: MoAgentConfig) => LLMProvider;
  readonly setExitCode?: (code: number) => void;
}

interface RootOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly prompt?: string;
  readonly baseUrl?: string;
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly resume?: string;
  readonly save?: boolean;
  readonly context?: boolean;
  readonly plain?: boolean;
}

function buildOverrides(opts: RootOptions): Partial<MoAgentConfigInput> {
  const overrides: Record<string, unknown> = {};
  if (opts.provider !== undefined) {
    overrides.provider = opts.provider;
  }
  if (opts.model !== undefined) {
    overrides.model = opts.model;
  }
  if (opts.baseUrl !== undefined) {
    overrides.baseUrl = opts.baseUrl;
  }
  return overrides as Partial<MoAgentConfigInput>;
}

function resolveProvider(
  cfg: MoAgentConfig,
  io: CliIO,
  writeErr: (line: string) => void,
  setExitCode: (code: number) => void,
): LLMProvider | undefined {
  if (io.createProvider !== undefined) {
    return io.createProvider(cfg);
  }
  if (cfg.apiKey === undefined) {
    writeErr(
      "错误: 缺少 API Key。请设置环境变量 DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / MO_AGENT_API_KEY，或在 ~/.config/mo-agent/config.json 中配置。",
    );
    setExitCode(1);
    return undefined;
  }
  if (cfg.provider === "anthropic") {
    return new AnthropicProvider({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      timeoutMs: cfg.timeoutMs,
    });
  }
  return new OpenAICompatibleProvider({
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    timeoutMs: cfg.timeoutMs,
  });
}

/**
 * 构建 `mo-agent` CLI 命令树，支持注入自定义 IO、环境变量、会话目录与审批处理器以便离线测试。
 */
export function createProgram(io: CliIO = {}): Command {
  const writeOut = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const writeRaw =
    io.writeRaw ??
    (io.stdout !== undefined
      ? (chunk: string) => writeOut(chunk)
      : (chunk: string) => process.stdout.write(chunk));
  const writeErr = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const resolvedConfigPath = io.configPath ?? getDefaultConfigPath(env);
  const resolvedSessionsDir = io.sessionsDir ?? getDefaultSessionsDir(env);
  const isolatedTestEnv =
    io.env !== undefined &&
    io.sessionsDir === undefined &&
    io.env.MO_AGENT_SESSIONS_DIR === undefined;

  const loadFileConfig = (): Partial<MoAgentConfigInput> => {
    if (io.fileConfig !== undefined) {
      return io.fileConfig;
    }
    if (io.env !== undefined && io.configPath === undefined) {
      return {};
    }
    return readUserConfigFile(resolvedConfigPath);
  };

  const setExitCode =
    io.setExitCode ??
    ((code: number) => {
      process.exitCode = code;
    });

  const program = new Command();
  program
    .name("mo-agent")
    .description("从零构建、核心引擎与终端解耦的 CLI Coding Agent")
    .version(CLI_VERSION, "-v, --version", "查看 mo-agent CLI 版本")
    .option("--provider <provider>", "协议类型（openai-compatible 或 anthropic）")
    .option("-m, --model <model>", "覆盖模型名称（默认: deepseek-chat）")
    .option("-p, --prompt <text>", "执行单次非交互式指令")
    .option("--base-url <url>", "覆盖模型 API 基础地址")
    .option("-y, --yes", "自动放行常规写文件/命令操作（高危命令仍拦截）")
    .option("--resume <sessionId>", "恢复历史会话（支持传 latest 恢复最近一次会话）")
    .option("--no-save", "本次运行不保存 JSONL 会话记录")
    .option("--no-context", "禁用项目上下文（AGENTS.md / git / Repo Map）自动注入")
    .option("--plain", "强制使用纯文本 REPL，禁用 Ink 现代终端界面")
    .option("--json", "输出机器可读的 NDJSON 事件流");

  if (io.stdout !== undefined || io.stderr !== undefined) {
    program.configureOutput({
      writeOut: (str) => writeOut(str.replace(/\n$/, "")),
      writeErr: (str) => writeErr(str.replace(/\n$/, "")),
    });
  }

  program
    .command("doctor")
    .description("检查运行环境、默认配置与 API Key 状态")
    .action(() => {
      const opts = program.opts<RootOptions>();
      const fileConfig = loadFileConfig();
      const cfg = loadConfig(env, buildOverrides(opts), fileConfig);
      const hasFileConfig = Object.keys(fileConfig).length > 0;
      const keyStatus =
        cfg.apiKey !== undefined
          ? `已配置 (${redactApiKey(cfg.apiKey)})`
          : "未配置 — 请设置 DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / MO_AGENT_API_KEY 或 ~/.config/mo-agent/config.json";

      if (opts.json === true) {
        writeOut(
          JSON.stringify({
            cliVersion: CLI_VERSION,
            coreVersion: CORE_VERSION,
            nodeVersion: process.version,
            configPath: resolvedConfigPath,
            configFileLoaded: hasFileConfig,
            sessionsDir: resolvedSessionsDir,
            provider: cfg.provider,
            baseUrl: cfg.baseUrl,
            model: cfg.model,
            apiKey: cfg.apiKey !== undefined ? redactApiKey(cfg.apiKey) : null,
          }),
        );
        return;
      }

      writeOut("mo-agent 环境诊断 (doctor)");
      writeOut(`  CLI 版本  : ${CLI_VERSION}`);
      writeOut(`  Core 版本 : ${CORE_VERSION}`);
      writeOut(`  Node.js   : ${process.version}`);
      writeOut(`  配置文件  : ${resolvedConfigPath} (${hasFileConfig ? "已加载" : "未配置"})`);
      writeOut(`  会话目录  : ${resolvedSessionsDir}`);
      writeOut(`  Provider  : ${cfg.provider}`);
      writeOut(`  接口地址  : ${cfg.baseUrl}`);
      writeOut(`  默认模型  : ${cfg.model}`);
      writeOut(`  API Key   : ${keyStatus}`);
    });

  program
    .command("sessions")
    .description("列出本地已保存的历史会话（用于 --resume 恢复）")
    .action(async () => {
      const opts = program.opts<RootOptions>();
      const store = new JsonlSessionStore(resolvedSessionsDir);
      const list = await store.list(20);

      if (opts.json === true) {
        writeOut(JSON.stringify(list));
        return;
      }

      if (list.length === 0) {
        writeOut("暂无已保存的会话记录。");
        return;
      }

      writeOut("最近会话记录:");
      for (const item of list) {
        writeOut(
          `  ${item.sessionId}  [${item.model}]  ${item.messageCount} 条消息  ${item.updatedAt}  "${item.preview}"`,
        );
      }
    });

  program.action(async (opts: RootOptions) => {
    const cfg = loadConfig(env, buildOverrides(opts), loadFileConfig());
    const provider = resolveProvider(cfg, io, writeErr, setExitCode);
    if (provider === undefined) {
      return;
    }

    const store = new JsonlSessionStore(resolvedSessionsDir);
    const saveEnabled = opts.save !== false && !isolatedTestEnv;
    let sessionId = generateSessionId();
    let sessionCreated = false;
    let initialMessages: readonly ChatMessage[] | undefined;

    if (opts.resume !== undefined) {
      let targetId = opts.resume;
      if (targetId === "latest") {
        const recent = await store.list(1);
        const latest = recent[0];
        if (latest === undefined) {
          writeErr("错误: 未找到可恢复的历史会话。");
          setExitCode(1);
          return;
        }
        targetId = latest.sessionId;
      }

      try {
        const loaded = await store.load(targetId);
        sessionId = loaded.meta.sessionId;
        initialMessages = loaded.messages;
        sessionCreated = true;
      } catch (error) {
        const msg =
          error instanceof AgentError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error);
        writeErr(`错误: ${msg}`);
        setExitCode(1);
        return;
      }
    }

    const permissionManager = new PermissionManager({
      mode: opts.yes === true ? "auto" : "default",
    });
    const checkpointManager = new CheckpointManager();

    const ensureSessionCreated = async () => {
      if (!sessionCreated) {
        await store.create({
          sessionId,
          cwd,
          model: cfg.model,
          provider: cfg.provider,
        });
        sessionCreated = true;
      }
    };

    const isInteractive = opts.prompt === undefined;
    let summarizedAtCount = initialMessages?.length ?? 0;
    let summaryInFlight = false;
    let backfillInFlight = false;
    let sessionRef: AgentSession | undefined;

    const generateAndSaveSummary = async (
      targetId: string,
      messages: readonly ChatMessage[],
      modelName: string,
      preserveMtime: boolean,
    ): Promise<boolean> => {
      if (messages.length < 2) {
        return false;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const summary = await generateSessionSummary({
          provider,
          model: modelName,
          messages,
          signal: controller.signal,
        });
        if (summary.trim().length > 0) {
          await store.appendSummary(targetId, summary, { preserveMtime });
          return true;
        }
        return false;
      } finally {
        clearTimeout(timer);
      }
    };

    const triggerSummaryRefresh = (force = false) => {
      if (!isInteractive || !saveEnabled || !sessionCreated || summaryInFlight) {
        return;
      }
      const activeSession = sessionRef;
      if (activeSession === undefined) {
        return;
      }
      const msgs = activeSession.getMessages();
      if (msgs.length < 2) {
        return;
      }
      if (!force && summarizedAtCount > 0 && msgs.length - summarizedAtCount < 6) {
        return;
      }

      const targetSessionId = sessionId;
      summaryInFlight = true;
      void generateAndSaveSummary(targetSessionId, msgs, activeSession.getModel(), false)
        .then((saved) => {
          if (saved && sessionId === targetSessionId) {
            summarizedAtCount = msgs.length;
          }
        })
        .catch(() => {
          // 后台摘要生成失败时静默降级为启发式规则，不阻塞主交互
        })
        .finally(() => {
          summaryInFlight = false;
        });
    };

    const onMessage = saveEnabled
      ? async (msg: ChatMessage) => {
          await ensureSessionCreated();
          await store.appendMessage(sessionId, msg);
        }
      : undefined;

    const onCompact = saveEnabled
      ? async (messages: readonly ChatMessage[]) => {
          await ensureSessionCreated();
          await store.appendCompact(sessionId, messages);
          triggerSummaryRefresh(true);
        }
      : undefined;

    let systemPrompt: string;
    if (opts.context !== false) {
      const [projectCtx, repoMap] = await Promise.all([loadProjectContext(cwd), buildRepoMap(cwd)]);
      const formattedCtx = formatProjectContext(projectCtx);
      systemPrompt = buildDefaultSystemPrompt(cwd, {
        ...(formattedCtx.length > 0 ? { projectContext: formattedCtx } : {}),
        ...(repoMap.length > 0 ? { repoMap } : {}),
      });
    } else {
      systemPrompt = buildDefaultSystemPrompt(cwd);
    }

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: cfg.model,
      cwd,
      systemPrompt,
      maxTurns: cfg.maxTurns,
      permissionManager,
      checkpointManager,
      ...(initialMessages !== undefined ? { initialMessages } : {}),
      ...(onMessage !== undefined ? { onMessage } : {}),
      ...(onCompact !== undefined ? { onCompact } : {}),
      ...(io.approvalHandler !== undefined ? { approvalHandler: io.approvalHandler } : {}),
    });
    sessionRef = session;

    if (opts.prompt !== undefined) {
      const result = await runAgentTurn(session, opts.prompt, {
        json: opts.json === true,
        writeOut,
        writeRaw,
        writeErr,
        ...(io.approvalHandler !== undefined ? { approvalHandler: io.approvalHandler } : {}),
      });
      if (result.hasError) {
        setExitCode(1);
      }
      return;
    }

    const interactiveTty = process.stdout.isTTY === true && process.stdin.isTTY === true;
    const clearHandler = saveEnabled
      ? {
          onClear: async () => {
            summarizedAtCount = 0;
            if (sessionCreated) {
              await store.appendClear(sessionId);
            }
          },
        }
      : {};

    const sessionSwitcher: SessionSwitcher = {
      listSessions: (limit = 15) => store.list(limit),
      switchSession: async (targetSessionId: string) => {
        let resolvedId = targetSessionId.trim();
        if (resolvedId === "latest") {
          const recent = await store.list(1);
          const latest = recent[0];
          if (latest === undefined) {
            throw new AgentError("CONFIG_INVALID", "未找到可恢复的历史会话");
          }
          resolvedId = latest.sessionId;
        }
        const loaded = await store.load(resolvedId);
        sessionId = loaded.meta.sessionId;
        sessionCreated = true;
        summarizedAtCount = loaded.messages.length;
        session.replaceMessages(loaded.messages);
        checkpointManager.clear();
        return loaded;
      },
      refreshSummary: triggerSummaryRefresh,
      backfillMissingSummaries: (sessions, onUpdated) => {
        if (!isInteractive || backfillInFlight) {
          return;
        }
        const targets = sessions
          .filter((s) => s.hasPersistedSummary !== true && s.messageCount >= 2)
          .slice(0, 5);
        if (targets.length === 0) {
          return;
        }
        backfillInFlight = true;
        const modelName = session.getModel();
        void (async () => {
          for (const item of targets) {
            try {
              const loaded = await store.load(item.sessionId);
              const saved = await generateAndSaveSummary(
                item.sessionId,
                loaded.messages,
                modelName,
                true,
              );
              if (saved) {
                const updatedList = await store.list(12);
                onUpdated(updatedList);
              }
            } catch {
              // 单条补全失败不影响其余历史会话补全
            }
          }
        })().finally(() => {
          backfillInFlight = false;
        });
      },
      regenerateSummary: async (targetSessionId) => {
        const loaded = await store.load(targetSessionId);
        await generateAndSaveSummary(targetSessionId, loaded.messages, session.getModel(), true);
        return store.list(12);
      },
    };

    if (opts.plain !== true && interactiveTty) {
      await startTui({
        session,
        sessionId,
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        cwd,
        checkpointManager,
        autoApprove: opts.yes === true,
        sessionSwitcher,
        ...(initialMessages !== undefined ? { resumedMessageCount: initialMessages.length } : {}),
        ...clearHandler,
      });
      return;
    }

    await startRepl({
      session,
      sessionId,
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      cwd,
      checkpointManager,
      sessionSwitcher,
      ...(initialMessages !== undefined ? { resumedMessageCount: initialMessages.length } : {}),
      ...clearHandler,
      writeOut,
      writeRaw,
      writeErr,
    });
  });

  return program;
}
