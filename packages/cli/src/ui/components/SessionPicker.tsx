import type { LoadedSession, SessionSummary } from "@mo-agent/core";
import { Box, Text, useInput } from "ink";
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

function truncatePreview(text: string, maxChars = 48): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxChars - 3)}...`;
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
            return (
              <Box key={item.sessionId} gap={1}>
                <Text bold={active} {...(active ? { color: THEME.brand } : {})}>
                  {active ? "›" : " "} {item.sessionId}
                </Text>
                {isCurrent && <Text color={THEME.success}>(当前)</Text>}
                <Text color={THEME.accent}>[{item.model}]</Text>
                <Text dimColor>{item.messageCount}条</Text>
                <Text dimColor>{formatShortTime(item.updatedAt)}</Text>
                <Text dimColor>"{truncatePreview(item.preview)}"</Text>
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
