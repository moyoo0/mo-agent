import { CORE_VERSION, loadConfig, type MoAgentConfigInput, redactApiKey } from "@mo-agent/core";
import { Command } from "commander";

export const CLI_VERSION = "0.0.1";

export interface CliIO {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: Record<string, string | undefined>;
}

interface RootOptions {
  readonly model?: string;
  readonly prompt?: string;
  readonly baseUrl?: string;
  readonly json?: boolean;
}

function buildOverrides(opts: RootOptions): Partial<MoAgentConfigInput> {
  const overrides: Partial<MoAgentConfigInput> = {};
  if (opts.model !== undefined) {
    overrides.model = opts.model;
  }
  if (opts.baseUrl !== undefined) {
    overrides.baseUrl = opts.baseUrl;
  }
  return overrides;
}

/**
 * 构建 `mo-agent` CLI 命令树，支持注入自定义 IO 与环境变量以便离线单元测试。
 */
export function createProgram(io: CliIO = {}): Command {
  const writeOut = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const writeErr = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const env = io.env ?? process.env;

  const program = new Command();
  program
    .name("mo-agent")
    .description("从零构建、核心引擎与终端解耦的 CLI Coding Agent")
    .version(CLI_VERSION, "-v, --version", "查看 mo-agent CLI 版本")
    .option("-m, --model <model>", "覆盖模型名称（默认: deepseek-chat）")
    .option("-p, --prompt <text>", "执行单次非交互式指令（将于 M1 阶段接入）")
    .option("--base-url <url>", "覆盖 OpenAI 兼容接口地址")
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
      const cfg = loadConfig(env, buildOverrides(opts));
      const keyStatus =
        cfg.apiKey !== undefined
          ? `已配置 (${redactApiKey(cfg.apiKey)})`
          : "未配置 — 请设置 DEEPSEEK_API_KEY 或 MO_AGENT_API_KEY";

      if (opts.json === true) {
        writeOut(
          JSON.stringify({
            cliVersion: CLI_VERSION,
            coreVersion: CORE_VERSION,
            nodeVersion: process.version,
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
      writeOut(`  Provider  : ${cfg.provider}`);
      writeOut(`  接口地址  : ${cfg.baseUrl}`);
      writeOut(`  默认模型  : ${cfg.model}`);
      writeOut(`  API Key   : ${keyStatus}`);
    });

  program.action((opts: RootOptions) => {
    const cfg = loadConfig(env, buildOverrides(opts));
    if (opts.prompt !== undefined) {
      writeOut(
        `[M0 脚手架] 已接收模型 ${cfg.model} (${cfg.baseUrl}) 的指令，M1 将接入核心执行循环。`,
      );
      return;
    }
    writeOut(`mo-agent v${CLI_VERSION}（M0 工程底座已就绪）`);
    writeOut("运行 `mo-agent doctor` 检查配置，或运行 `mo-agent --help` 查看可用参数。");
  });

  return program;
}
