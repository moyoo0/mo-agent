/**
 * Ink TUI 视觉规范常量与图标集合。
 */
export const THEME = {
  brand: "cyan",
  accent: "blue",
  muted: "gray",
  success: "green",
  warning: "yellow",
  danger: "red",
  diffAdd: "green",
  diffDel: "red",
  diffHunk: "cyan",
} as const;

export const GLYPHS = {
  user: "❯",
  assistant: "●",
  tool: "▸",
  ok: "✓",
  fail: "✗",
  warn: "⚠",
} as const;

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
