import path from "node:path";
import { stdin as defaultStdin, stdout as defaultStdout } from "node:process";
import readline from "node:readline/promises";
import type {
  AgentSession,
  ApprovalDecision,
  ApprovalHandler,
  CheckpointManager,
} from "@mo-agent/core";
import { addUsage, type CumulativeUsage, EMPTY_USAGE, formatCostReport } from "../ui/cost.js";
import { getRecommendedModels } from "../ui/models.js";
import { runAgentTurn } from "./runner.js";
import type { SessionSwitcher } from "./session-switcher.js";

export interface StartReplOptions {
  readonly session: AgentSession;
  readonly sessionId: string;
  readonly provider: "anthropic" | "openai-compatible";
  readonly baseUrl: string;
  readonly model: string;
  readonly cwd: string;
  readonly checkpointManager: CheckpointManager;
  readonly sessionSwitcher?: SessionSwitcher;
  readonly resumedMessageCount?: number;
  readonly onClear?: () => Promise<void> | void;
  readonly writeOut: (line: string) => void;
  readonly writeRaw: (chunk: string) => void;
  readonly writeErr: (line: string) => void;
}

function parseApprovalAnswer(raw: string): ApprovalDecision {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "y" || normalized === "yes") {
    return "allow_once";
  }
  if (normalized === "a" || normalized === "always") {
    return "allow_session";
  }
  return "deny";
}

function formatDisplayPath(cwd: string, absPath: string): string {
  const rel = path.relative(cwd, absPath);
  return rel.length > 0 && !rel.startsWith("..") ? rel : absPath;
}

/**
 * 启动终端交互式 REPL，支持多轮上下文、分级交互审批、`/undo` 回滚、`Ctrl+C` 中断及 Slash 命令。
 */
export async function startRepl(options: StartReplOptions): Promise<void> {
  const rl = readline.createInterface({
    input: defaultStdin,
    output: defaultStdout,
  });

  let activeTurnController: AbortController | undefined;
  let cumulativeUsage: CumulativeUsage = EMPTY_USAGE;
  let currentSessionId = options.sessionId;

  const onSigint = () => {
    if (activeTurnController !== undefined) {
      activeTurnController.abort();
      return;
    }
    options.writeOut("\n输入 `/exit` 退出会话，或直接输入下一条指令。");
  };

  const approvalHandler: ApprovalHandler = async (_req, signal) => {
    try {
      const answer = await rl.question(
        "  允许执行？[y] 允许本次 / [a] 本会话始终允许 / [n] 拒绝 (默认 n): ",
        { signal },
      );
      return parseApprovalAnswer(answer);
    } catch {
      return "deny";
    }
  };

  process.on("SIGINT", onSigint);
  options.writeOut(
    `mo-agent 交互式会话已启动（模型: ${options.model}，会话: ${options.sessionId}，目录: ${options.cwd}）`,
  );
  if (options.resumedMessageCount !== undefined && options.resumedMessageCount > 0) {
    options.writeOut(`已从历史记录恢复 ${options.resumedMessageCount} 条消息。`);
  }
  options.writeOut(
    "输入 `/help` 查看命令，`/sessions` 切换历史会话，`/undo` 回滚文件改动，`/clear` 清空历史，`/exit` 退出。",
  );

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
        options.writeOut("  /help          查看帮助");
        options.writeOut("  /cost          查看本会话累计 Token 与估算费用");
        options.writeOut("  /sessions [id] 浏览或热切换本地历史会话（别名 /resume）");
        options.writeOut("  /model [name]  查看或热切换当前模型");
        options.writeOut("  /compact       手动压缩较早会话上下文");
        options.writeOut("  /undo          回滚上一轮对工作区文件的修改或创建");
        options.writeOut("  /clear         清空当前会话上下文");
        options.writeOut("  /exit          退出 mo-agent");
        continue;
      }

      if (trimmed === "/cost") {
        options.writeOut(formatCostReport(cumulativeUsage, options.session.getModel()));
        continue;
      }

      if (
        trimmed === "/sessions" ||
        trimmed.startsWith("/sessions ") ||
        trimmed === "/resume" ||
        trimmed.startsWith("/resume ")
      ) {
        if (options.sessionSwitcher === undefined) {
          options.writeOut("当前运行模式未启用会话切换。");
          continue;
        }
        const arg = trimmed.replace(/^\/(sessions|resume)\s*/, "").trim();
        let targetId = arg;
        if (targetId.length === 0) {
          const list = await options.sessionSwitcher.listSessions(15);
          if (list.length === 0) {
            options.writeOut("暂无已保存的历史会话。");
            continue;
          }
          options.writeOut("最近历史会话列表：");
          list.forEach((item, idx) => {
            const mark = item.sessionId === currentSessionId ? " (当前)" : "";
            options.writeOut(
              `  [${idx + 1}] ${item.sessionId}${mark}  [${item.model}]  ${item.messageCount}条  "${item.preview}"`,
            );
          });
          try {
            const picked = (await rl.question("输入编号或会话 ID (直接回车取消): ")).trim();
            if (picked.length === 0) {
              continue;
            }
            const num = Number(picked);
            targetId =
              Number.isInteger(num) && num >= 1 && num <= list.length
                ? (list[num - 1]?.sessionId ?? picked)
                : picked;
          } catch {
            continue;
          }
        }
        try {
          const loaded = await options.sessionSwitcher.switchSession(targetId);
          currentSessionId = loaded.meta.sessionId;
          cumulativeUsage = EMPTY_USAGE;
          options.writeOut(
            `已切换至会话 ${currentSessionId}（共恢复 ${loaded.messages.length} 条历史消息）。`,
          );
          const lastText = [...loaded.messages]
            .reverse()
            .find(
              (m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0,
            );
          if (lastText !== undefined) {
            const snippet = lastText.content.replace(/\s+/g, " ").trim().slice(0, 100);
            options.writeOut(`  最近一条[${lastText.role}]: ${snippet}`);
          }
        } catch (error) {
          options.writeOut(
            `切换会话失败: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        continue;
      }

      if (trimmed === "/model" || trimmed.startsWith("/model ")) {
        const nextModel = trimmed.slice("/model".length).trim();
        if (nextModel.length === 0) {
          const current = options.session.getModel();
          const models = getRecommendedModels(options.provider, options.baseUrl, current);
          options.writeOut(`当前模型: ${current}，可选模型列表：`);
          models.forEach((m, idx) => {
            const mark = m.id === current ? " (当前)" : "";
            options.writeOut(`  [${idx + 1}] ${m.id}${mark} — ${m.description}`);
          });
          try {
            const picked = (await rl.question("输入编号或模型名 (直接回车取消): ")).trim();
            if (picked.length > 0) {
              const num = Number(picked);
              const target =
                Number.isInteger(num) && num >= 1 && num <= models.length
                  ? (models[num - 1]?.id ?? picked)
                  : picked;
              options.session.setModel(target);
              options.writeOut(`已切换模型为: ${options.session.getModel()}`);
            }
          } catch {
            // 输入中断时保持原模型不变
          }
        } else {
          options.session.setModel(nextModel);
          options.writeOut(`已切换模型为: ${options.session.getModel()}`);
        }
        continue;
      }

      if (trimmed === "/compact") {
        options.writeOut("正在执行上下文摘要压缩...");
        const res = await options.session.compact();
        if (!res.compacted) {
          const budget = options.session.getContextBudget();
          options.writeOut(
            `当前历史消息较少（估算 ${budget.usedTokens}/${budget.maxTokens} tokens），无需压缩。`,
          );
        } else {
          options.writeOut(`上下文压缩完成：${res.beforeTokens} → ${res.afterTokens} tokens。`);
        }
        continue;
      }

      if (trimmed === "/undo") {
        const res = await options.checkpointManager.undo();
        if (!res.ok) {
          options.writeOut(res.reason);
          continue;
        }
        options.writeOut(
          `已回滚上一轮文件修改（剩余可回滚 ${options.checkpointManager.getUndoDepth()} 步）：`,
        );
        for (const f of res.restoredFiles) {
          options.writeOut(`  ↺ 恢复: ${formatDisplayPath(options.cwd, f)}`);
        }
        for (const f of res.deletedFiles) {
          options.writeOut(`  ✕ 删除新建文件: ${formatDisplayPath(options.cwd, f)}`);
        }
        continue;
      }

      if (trimmed === "/clear") {
        options.session.clear();
        cumulativeUsage = EMPTY_USAGE;
        await options.onClear?.();
        options.writeOut("已清空当前会话上下文。");
        continue;
      }

      activeTurnController = new AbortController();
      try {
        const res = await runAgentTurn(options.session, trimmed, {
          json: false,
          writeOut: options.writeOut,
          writeRaw: options.writeRaw,
          writeErr: options.writeErr,
          signal: activeTurnController.signal,
          approvalHandler,
        });
        for (const u of res.usages) {
          cumulativeUsage = addUsage(cumulativeUsage, u);
        }
        options.sessionSwitcher?.refreshSummary?.();
      } finally {
        activeTurnController = undefined;
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
    rl.close();
  }
}
