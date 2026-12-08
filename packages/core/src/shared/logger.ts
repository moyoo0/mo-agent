export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * 注入到 `@mo-agent/core` 各子系统的结构化日志契约。
 * 核心引擎禁止直接向 stdout/stderr 输出，避免污染 TUI 渲染或 `--json` 事件流。
 */
export interface Logger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

/** 嵌入式调用与单元测试使用的静默默认日志器。 */
export const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};
