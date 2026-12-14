import type { AgentSession, CheckpointManager } from "@mo-agent/core";
import { render } from "ink";
import type { SessionSwitcher } from "../commands/session-switcher.js";
import { App } from "./App.js";

export interface StartTuiOptions {
  readonly session: AgentSession;
  readonly sessionId: string;
  readonly provider: "anthropic" | "openai-compatible";
  readonly baseUrl: string;
  readonly model: string;
  readonly cwd: string;
  readonly checkpointManager: CheckpointManager;
  readonly autoApprove: boolean;
  readonly sessionSwitcher?: SessionSwitcher;
  readonly resumedMessageCount?: number;
  readonly onClear?: () => Promise<void> | void;
}

/**
 * 在支持 TTY 的终端中挂载 Ink TUI 并阻塞等待退出。
 */
export async function startTui(options: StartTuiOptions): Promise<void> {
  const instance = render(
    <App
      session={options.session}
      sessionId={options.sessionId}
      provider={options.provider}
      baseUrl={options.baseUrl}
      initialModel={options.model}
      cwd={options.cwd}
      checkpointManager={options.checkpointManager}
      autoApprove={options.autoApprove}
      {...(options.sessionSwitcher !== undefined
        ? { sessionSwitcher: options.sessionSwitcher }
        : {})}
      {...(options.resumedMessageCount !== undefined
        ? { resumedMessageCount: options.resumedMessageCount }
        : {})}
      {...(options.onClear !== undefined ? { onClear: options.onClear } : {})}
    />,
    { exitOnCtrlC: false },
  );

  await instance.waitUntilExit();
}
