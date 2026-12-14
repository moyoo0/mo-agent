import type { LoadedSession, SessionSummary } from "@mo-agent/core";
import { Box, Text, useInput, useStdout } from "ink";
import { useState } from "react";
import { THEME } from "../../theme/tokens.js";

export interface SessionPreviewEntry {
  readonly id: string;
  readonly kind: "user" | "assistant" | "system";
  readonly text: string;
}

/**
 * 将加载的历史会话最近消息转换为简洁的时间线展示条目，便于切换后快速预览前情。
 */
export function buildSessionPreviewEntries(
  loaded: LoadedSession,
  nextId: (prefix: string) => string,
  maxMessages = 16,
): SessionPreviewEntry[] {
  const recent = loaded.messages.slice(-maxMessages);
  const result: SessionPreviewEntry[] = [
    {
      id: nextId("sys"),
      kind: "system",
      text: `已切换至会话 ${loaded.meta.sessionId}（共 ${loaded.messages.length} 条历史消息，以下展示最近 ${recent.length} 条）：`,
    },
  ];

  for (const msg of recent) {
    if (msg.role === "user") {
      result.push({ id: nextId("user"), kind: "user", text: msg.content });
    } else if (msg.role === "assistant") {
      const body = msg.content.trim();
      if (body.length > 0) {
        result.push({ id: nextId("asst"), kind: "assistant", text: body });
      }
    } else if (msg.role === "tool") {
      const compact = msg.content.replace(/\s+/g, " ").trim();
      const preview = compact.length > 100 ? `${compact.slice(0, 97)}...` : compact;
      result.push({
        id: nextId("sys"),
        kind: "system",
        text: `[工具 ${msg.toolName ?? "tool"}] ${preview}`,
      });
    }
  }
  return result;
}

export interface SessionPickerProps {
  readonly sessions: readonly SessionSummary[];
  readonly currentSessionId: string;
  readonly onSelect: (sessionId: string) => void;
  readonly onCancel: () => void;
  readonly onRegenerate?: (sessionId: string) => void;
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 16);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function charDisplayWidth(codePoint: number): number {
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    codePoint >= 0x1f300
  ) {
    return 2;
  }
  return 1;
}

function stringDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += charDisplayWidth(ch.codePointAt(0) ?? 0);
  }
  return width;
}

function truncateByDisplayWidth(text: string, maxCols: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (maxCols <= 0) {
    return "";
  }
  if (stringDisplayWidth(singleLine) <= maxCols) {
    return singleLine;
  }
  if (maxCols <= 3) {
    return ".".repeat(maxCols);
  }

  let acc = "";
  let used = 0;
  const limit = maxCols - 3;
  for (const ch of singleLine) {
    const w = charDisplayWidth(ch.codePointAt(0) ?? 0);
    if (used + w > limit) {
      break;
    }
    acc += ch;
    used += w;
  }
  return `${acc}...`;
}

/**
 * 交互式历史会话选择弹窗，支持方向键浏览并回车一键切换上下文。
 */
export function SessionPicker({
  sessions,
  currentSessionId,
  onSelect,
  onCancel,
  onRegenerate,
}: SessionPickerProps) {
  const { stdout } = useStdout();
  const columns =
    "columns" in stdout && typeof stdout.columns === "number" && stdout.columns > 0
      ? stdout.columns
      : 100;

  const initialIndex = Math.max(
    0,
    sessions.findIndex((s) => s.sessionId === currentSessionId),
  );
  const [selectedIdx, setSelectedIdx] = useState(initialIndex);

  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === "q") {
      onCancel();
      return;
    }
    if (sessions.length === 0) {
      if (key.return) {
        onCancel();
      }
      return;
    }
    if (key.upArrow) {
      setSelectedIdx((prev) => (prev - 1 + sessions.length) % sessions.length);
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((prev) => (prev + 1) % sessions.length);
      return;
    }
    if (key.return) {
      const chosen = sessions[Math.min(selectedIdx, sessions.length - 1)];
      if (chosen !== undefined) {
        onSelect(chosen.sessionId);
      }
      return;
    }
    if (input.toLowerCase() === "r" && onRegenerate !== undefined) {
      const chosen = sessions[Math.min(selectedIdx, sessions.length - 1)];
      if (chosen !== undefined) {
        onRegenerate(chosen.sessionId);
      }
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={THEME.brand}
      paddingX={1}
      marginY={1}
    >
      <Text bold color={THEME.brand}>
        选择要切换的历史会话
      </Text>
      {sessions.length === 0 ? (
        <Box marginTop={1}>
          <Text dimColor>暂无已保存的历史会话</Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {sessions.map((item, idx) => {
            const active = idx === Math.min(selectedIdx, sessions.length - 1);
            const isCurrent = item.sessionId === currentSessionId;
            const timeText = formatShortTime(item.updatedAt);
            const countText = `${String(item.messageCount).padStart(2, " ")}条`;
            const modelTag = `[${item.model}]`;
            const currentTag = isCurrent ? " (当前)" : "";
            const leftPlain = `${active ? "›" : " "} ${item.sessionId}${currentTag} ${modelTag} ${countText} ${timeText} `;
            // 外框边框+paddingX(4列) 与两侧引号(2列)预留出来后，计算右侧摘要可用显示列宽
            const previewBudget = Math.max(12, columns - 4 - stringDisplayWidth(leftPlain) - 2);
            const previewText = truncateByDisplayWidth(item.preview, previewBudget);

            return (
              <Box key={item.sessionId} flexDirection="row">
                <Box flexShrink={0}>
                  <Text bold={active} {...(active ? { color: THEME.brand } : {})}>
                    {active ? "›" : " "} {item.sessionId}
                  </Text>
                  {isCurrent && <Text color={THEME.success}> (当前)</Text>}
                  <Text color={THEME.accent}> {modelTag}</Text>
                  <Text dimColor>
                    {" "}
                    {countText} {timeText}{" "}
                  </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1}>
                  <Text dimColor wrap="truncate-end">
                    "{previewText}"
                  </Text>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}
      <Box marginTop={1}>
        <Text dimColor>
          [↑/↓] 选择 [Enter] 确认切换{onRegenerate !== undefined ? " [r] 重算摘要" : ""} [Esc / q]
          取消
        </Text>
      </Box>
    </Box>
  );
}
