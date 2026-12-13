import { spawn } from "node:child_process";
import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { truncateOutput } from "./path-utils.js";
import type { Tool } from "./tool.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 16_000;

export const BashInputSchema = z.object({
  command: z.string().min(1).describe("要在工作目录执行的 Shell 命令"),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(MAX_TIMEOUT_MS)
    .optional()
    .describe("超时时间（毫秒，默认 30000，上限 120000）"),
});

function killProcessGroup(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  // 使用负 PID 向整个进程组发送 SIGTERM，确保 shell 派生的子进程一并清理。
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return;
  }
  const forceTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // 进程已退出时忽略 ESRCH。
    }
  }, 500);
  forceTimer.unref();
}

/** 在工作目录执行 Shell 命令，支持进程组级超时清理与 `AbortSignal` 取消。 */
export const bashTool: Tool<typeof BashInputSchema> = {
  name: "bash",
  description: "在工作目录执行 Shell 命令（如测试、构建、git 状态查看），返回标准输出与退出码。",
  permissionLevel: "exec",
  inputSchema: BashInputSchema,
  execute(input, ctx) {
    if (ctx.signal.aborted) {
      return Promise.reject(new AgentError("ABORTED", "bash execution aborted"));
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      const child = spawn("/bin/sh", ["-c", input.command], {
        cwd: ctx.cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          CI: "true",
          PAGER: "cat",
          GIT_PAGER: "cat",
          GIT_TERMINAL_PROMPT: "0",
          TERM: "dumb",
        },
      });

      const chunks: string[] = [];
      let timedOut = false;
      let settled = false;

      child.stdout.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        chunks.push(text);
        ctx.onOutput?.(text);
      });
      child.stderr.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        chunks.push(text);
        ctx.onOutput?.(text);
      });

      const cleanup = () => {
        clearTimeout(timeoutHandle);
        ctx.signal.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        killProcessGroup(child.pid);
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child.pid);
      }, timeoutMs);

      child.on("error", (err) => {
        cleanup();
        if (settled) {
          return;
        }
        settled = true;
        resolve({
          ok: false,
          error: `启动 Shell 进程失败: ${err.message}`,
          hint: "请检查命令格式及当前系统环境。",
        });
      });

      child.on("close", (code, signalName) => {
        cleanup();
        if (settled) {
          return;
        }
        settled = true;

        if (ctx.signal.aborted) {
          reject(new AgentError("ABORTED", "命令执行已被用户取消"));
          return;
        }

        const combined = truncateOutput(chunks.join("").trimEnd(), MAX_OUTPUT_CHARS);

        if (timedOut) {
          resolve({
            ok: false,
            error: `命令执行超时 (${timeoutMs}ms)`,
            hint:
              combined.length > 0
                ? `可缩小命令范围或调大 timeoutMs。超时前输出:\n${combined}`
                : "可缩小命令范围或调大 timeoutMs 后重试。",
          });
          return;
        }

        if (code !== 0) {
          const reason =
            code !== null ? `退出码 ${code}` : `被信号 ${signalName ?? "unknown"} 终止`;
          resolve({
            ok: false,
            error: `命令执行失败（${reason}）`,
            hint: combined.length > 0 ? `命令输出:\n${combined}` : "命令未产生输出。",
          });
          return;
        }

        resolve({
          ok: true,
          output: combined.length > 0 ? combined : "(命令执行成功，无输出)",
          metadata: { exitCode: 0 },
        });
      });
    });
  },
};
