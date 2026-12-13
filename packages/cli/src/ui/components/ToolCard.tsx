import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import { GLYPHS, SPINNER_FRAMES, THEME } from "../../theme/tokens.js";

export interface ToolCardItem {
  readonly callId: string;
  readonly toolName: string;
  readonly inputPreview: string;
  readonly status: "running" | "ok" | "error";
  readonly durationMs?: number;
  readonly outputTail?: readonly string[];
  readonly error?: string;
}

export interface ToolCardProps {
  readonly item: ToolCardItem;
}

/**
 * 单个工具执行状态卡片：运行中显示动态 Spinner 与实时尾部输出，完成后展示状态与耗时。
 */
export function ToolCard({ item }: ToolCardProps) {
  const [frameIdx, setFrameIdx] = useState(0);

  useEffect(() => {
    if (item.status !== "running") {
      return;
    }
    const timer = setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % SPINNER_FRAMES.length);
    }, 80);
    return () => clearInterval(timer);
  }, [item.status]);

  const icon =
    item.status === "running"
      ? (SPINNER_FRAMES[frameIdx] ?? "⠋")
      : item.status === "ok"
        ? GLYPHS.ok
        : GLYPHS.fail;

  const iconColor =
    item.status === "running" ? THEME.brand : item.status === "ok" ? THEME.success : THEME.danger;

  return (
    <Box flexDirection="column" marginLeft={1}>
      <Box gap={1}>
        <Text color={iconColor}>{icon}</Text>
        <Text bold>{item.toolName}</Text>
        {item.inputPreview.length > 0 && <Text dimColor>({item.inputPreview})</Text>}
        {item.durationMs !== undefined && <Text dimColor>{item.durationMs}ms</Text>}
      </Box>
      {item.status === "running" && item.outputTail !== undefined && item.outputTail.length > 0 && (
        <Box marginLeft={2}>
          <Text dimColor>{item.outputTail.map((line) => `│ ${line}`).join("\n")}</Text>
        </Box>
      )}
      {item.status === "error" && item.error !== undefined && (
        <Box marginLeft={2}>
          <Text color={THEME.danger}>{item.error}</Text>
        </Box>
      )}
    </Box>
  );
}
