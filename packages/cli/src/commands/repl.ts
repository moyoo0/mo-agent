import { stdin as defaultStdin, stdout as defaultStdout } from "node:process";
import readline from "node:readline/promises";
import type { AgentSession } from "@mo-agent/core";
import { runAgentTurn } from "./runner.js";

export interface StartReplOptions {
  readonly session: AgentSession;
  readonly model: string;
  readonly cwd: string;
  readonly writeOut: (line: string) => void;
  readonly writeRaw: (chunk: string) => void;
  readonly writeErr: (line: string) => void;
}

/**
 * 启动 M1 极简终端交互式 REPL，支持多轮上下文保持、`Ctrl+C` 中断当前轮次及基础 Slash 命令。
 */
export async function startRepl(options: StartReplOptions): Promise<void> {
  const rl = readline.createInterface({
    input: defaultStdin,
    output: defaultStdout,
  });

  let activeTurnController: AbortController | undefined;

  const onSigint = () => {
    if (activeTurnController !== undefined) {
      activeTurnController.abort();
      return;
    }
    options.writeOut("\n输入 `/exit` 退出会话，或直接输入下一条指令。");
  };

  process.on("SIGINT", onSigint);
  options.writeOut(`mo-agent 交互式会话已启动（模型: ${options.model}，目录: ${options.cwd}）`);
  options.writeOut("输入 `/help` 查看命令，`/clear` 清空历史，`/exit` 退出。");

  try {
    while (true) {
      let line: string;
      try {
        line = await rl.question("\nmo-agent> ");
      } catch {
        // 输入流关闭（EOF / Ctrl+D）时正常退出。
        break;
      }

      const trimmed = line.trim();
      if (trimmed.length === 0) {
        continue;
      }

      if (trimmed === "/exit" || trimmed === "/quit") {
        break;
      }

      if (trimmed === "/help") {
        options.writeOut("可用内置命令:");
        options.writeOut("  /help   查看帮助");
        options.writeOut("  /clear  清空当前会话上下文");
        options.writeOut("  /exit   退出 mo-agent");
        continue;
      }

      if (trimmed === "/clear") {
        options.session.clear();
        options.writeOut("已清空当前会话上下文。");
        continue;
      }

      activeTurnController = new AbortController();
      try {
        await runAgentTurn(options.session, trimmed, {
          json: false,
          writeOut: options.writeOut,
          writeRaw: options.writeRaw,
          writeErr: options.writeErr,
          signal: activeTurnController.signal,
        });
      } finally {
        activeTurnController = undefined;
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
    rl.close();
  }
}
