import type { ApprovalDecision, PermissionLevel } from "../shared/types.js";

/**
 * 权限运行模式：
 * - `default`：`read` 类自动放行，`write`/`exec` 类需经审批
 * - `auto`：自动放行常规操作，但高危命令仍强制拦截审批
 * - `strict`：所有工具调用（含 `read`）均需审批
 */
export type PermissionMode = "default" | "auto" | "strict";

export interface ApprovalRequest {
  readonly callId: string;
  readonly toolName: string;
  readonly permissionLevel: PermissionLevel;
  readonly input: Record<string, unknown>;
  readonly summary: string;
  readonly riskWarning?: string;
}

export type ApprovalHandler = (
  request: ApprovalRequest,
  signal: AbortSignal,
) => Promise<ApprovalDecision>;

export interface PermissionManagerOptions {
  readonly mode?: PermissionMode;
}

interface DangerousPattern {
  readonly regex: RegExp;
  readonly reason: string;
}

const DANGEROUS_COMMAND_PATTERNS: readonly DangerousPattern[] = [
  {
    regex: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/(\s|$|\*)|~(\/|\s|$)|\*(\s|$)|\.\.(\/|\s|$))/,
    reason: "包含高危递归删除路径（如根目录、家目录或上级目录通配）",
  },
  {
    regex: /(^|[;&|]\s*)sudo\s+/,
    reason: "包含提权命令 sudo，可能影响系统级配置",
  },
  {
    regex: /\b(mkfs(\.[a-z0-9]+)?|dd\s+if=|fdisk|parted)\b/,
    reason: "包含磁盘格式化或底层块设备写入命令",
  },
  {
    regex: /\bchmod\s+-R\s+777\b/,
    reason: "包含全局递归赋权 chmod -R 777",
  },
  {
    regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: "检测到 Fork 炸弹模式",
  },
  {
    regex: /\b(curl|wget)\b[^|;\n]*\|\s*(sh|bash|zsh)\b/,
    reason: "检测到从远程直接下载并管道执行脚本（curl/wget | sh）",
  },
  {
    regex: /\bgit\s+push\b[^\n]*(\s--force(\s|$)|\s-f(\s|$))/,
    reason: "包含 git 强制推送（--force / -f），可能覆盖远端历史",
  },
  {
    regex: /\bgit\s+reset\s+--hard\b/,
    reason: "包含 git reset --hard，将不可逆丢弃未提交改动",
  },
];

/**
 * 检测 Shell 命令是否命中破坏性或远程脚本执行高危模式，命中时返回中文风险提示。
 */
export function detectDangerousCommand(command: string): string | undefined {
  for (const rule of DANGEROUS_COMMAND_PATTERNS) {
    if (rule.regex.test(command)) {
      return rule.reason;
    }
  }
  return undefined;
}

/**
 * 格式化给用户审批弹窗查看的简洁操作摘要。
 */
export function formatApprovalSummary(
  toolName: string,
  permissionLevel: PermissionLevel,
  input: Record<string, unknown>,
  riskWarning?: string,
): string {
  const details: string[] = [];
  if (typeof input.path === "string") {
    details.push(`path=${input.path}`);
  }
  if (typeof input.command === "string") {
    const compact = input.command.length > 100 ? `${input.command.slice(0, 97)}...` : input.command;
    details.push(`command="${compact}"`);
  }
  const detailSuffix = details.length > 0 ? ` (${details.join(", ")})` : "";
  const base = `[${permissionLevel}] ${toolName}${detailSuffix}`;
  return riskWarning !== undefined ? `${base} — ⚠ 高危提醒: ${riskWarning}` : base;
}

/**
 * 管理工具分级审批策略与单会话内的 `allow_session` 白名单缓存。
 */
export class PermissionManager {
  private readonly mode: PermissionMode;
  private readonly sessionAllowedTools = new Set<string>();

  constructor(options: PermissionManagerOptions = {}) {
    this.mode = options.mode ?? "default";
  }

  getMode(): PermissionMode {
    return this.mode;
  }

  evaluate(request: ApprovalRequest): "allow" | "ask" {
    // 命中高危规则时，无论当前是否处于 auto 模式或曾授予本会话白名单，一律强制二次确认。
    if (request.riskWarning !== undefined) {
      return "ask";
    }
    if (this.mode === "auto") {
      return "allow";
    }
    if (this.mode === "default" && request.permissionLevel === "read") {
      return "allow";
    }
    if (this.sessionAllowedTools.has(request.toolName)) {
      return "allow";
    }
    return "ask";
  }

  recordDecision(toolName: string, decision: ApprovalDecision, hasRiskWarning: boolean): void {
    if (decision === "allow_session" && !hasRiskWarning) {
      this.sessionAllowedTools.add(toolName);
    }
  }

  resetSessionApprovals(): void {
    this.sessionAllowedTools.clear();
  }
}
