import {
  AgentSession,
  AnthropicProvider,
  CORE_VERSION,
  createBuiltinToolRegistry,
  getDefaultConfigPath,
  type LLMProvider,
  loadConfig,
  type MoAgentConfig,
  type MoAgentConfigInput,
  OpenAICompatibleProvider,
  readUserConfigFile,
  redactApiKey,
} from "@mo-agent/core";
import { Command } from "commander";
import { startRepl } from "./repl.js";
import { runAgentTurn } from "./runner.js";

export const CLI_VERSION = "0.0.1";

export interface CliIO {
  readonly stdout?: (line: string) => void;
  readonly writeRaw?: (chunk: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: Record<string, string | undefined>;
  readonly cwd?: string;
  readonly configPath?: string;
  readonly fileConfig?: Partial<MoAgentConfigInput>;
  readonly createProvider?: (config: MoAgentConfig) => LLMProvider;
  readonly setExitCode?: (code: number) => void;
}

interface RootOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly prompt?: string;
  readonly baseUrl?: string;
  readonly json?: boolean;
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
 * 构建 `mo-agent` CLI 命令树，支持注入自定义 IO、环境变量、配置文件与 Provider 以便离线测试。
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
  const loadFileConfig = (): Partial<MoAgentConfigInput> => {
    if (io.fileConfig !== undefined) {
      return io.fileConfig;
    }
    // 测试环境下若注入了 mock env 且未显式提供 fileConfig，保持与宿主机配置文件隔离。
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
      writeOut(`  Provider  : ${cfg.provider}`);
      writeOut(`  接口地址  : ${cfg.baseUrl}`);
      writeOut(`  默认模型  : ${cfg.model}`);
      writeOut(`  API Key   : ${keyStatus}`);
    });

  program.action(async (opts: RootOptions) => {
    const cfg = loadConfig(env, buildOverrides(opts), loadFileConfig());
    const provider = resolveProvider(cfg, io, writeErr, setExitCode);
    if (provider === undefined) {
      return;
    }

    const session = new AgentSession({
      provider,
      tools: createBuiltinToolRegistry(),
      model: cfg.model,
      cwd,
      maxTurns: cfg.maxTurns,
    });

    if (opts.prompt !== undefined) {
      const result = await runAgentTurn(session, opts.prompt, {
        json: opts.json === true,
        writeOut,
        writeRaw,
        writeErr,
      });
      if (result.hasError) {
        setExitCode(1);
      }
      return;
    }

    await startRepl({
      session,
      model: cfg.model,
      cwd,
      writeOut,
      writeRaw,
      writeErr,
    });
  });

  return program;
}
