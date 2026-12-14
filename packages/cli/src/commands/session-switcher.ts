import type { LoadedSession, SessionSummary } from "@mo-agent/core";

/**
 * 供交互式 TUI / REPL 浏览并热切换本地持久化历史会话的控制器契约。
 */
export interface SessionSwitcher {
  listSessions(limit?: number): Promise<readonly SessionSummary[]>;
  switchSession(targetSessionId: string): Promise<LoadedSession>;
  refreshSummary?: (force?: boolean) => void;
  backfillMissingSummaries?: (
    sessions: readonly SessionSummary[],
    onUpdated: (nextList: readonly SessionSummary[]) => void,
  ) => void;
  regenerateSummary?: (targetSessionId: string) => Promise<readonly SessionSummary[]>;
}
