import { Box, Text, useInput } from "ink";
import { useState } from "react";
import { THEME } from "../../theme/tokens.js";
import type { ModelOption } from "../models.js";

export interface ModelPickerProps {
  readonly models: readonly ModelOption[];
  readonly currentModel: string;
  readonly onSelect: (modelId: string) => void;
  readonly onCancel: () => void;
}

/**
 * 交互式模型选择弹窗，输入 `/model` 后直接通过方向键与回车切换模型。
 */
export function ModelPicker({ models, currentModel, onSelect, onCancel }: ModelPickerProps) {
  const initialIndex = Math.max(
    0,
    models.findIndex((m) => m.id === currentModel),
  );
  const [selectedIdx, setSelectedIdx] = useState(initialIndex);

  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === "q") {
      onCancel();
      return;
    }
    if (models.length === 0) {
      return;
    }
    if (key.upArrow) {
      setSelectedIdx((prev) => (prev - 1 + models.length) % models.length);
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((prev) => (prev + 1) % models.length);
      return;
    }
    if (key.return) {
      const chosen = models[Math.min(selectedIdx, models.length - 1)];
      if (chosen !== undefined) {
        onSelect(chosen.id);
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
        选择要切换的模型
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {models.map((item, idx) => {
          const active = idx === Math.min(selectedIdx, models.length - 1);
          const isCurrent = item.id === currentModel;
          return (
            <Box key={item.id} gap={1}>
              <Text bold={active} {...(active ? { color: THEME.brand } : {})}>
                {active ? "›" : " "} {item.id}
              </Text>
              {isCurrent && <Text color={THEME.success}>(当前)</Text>}
              <Text dimColor>— {item.description}</Text>
            </Box>
          );
        })}
      </Box>
      <Box marginTop={1}>
        <Text dimColor>[↑/↓] 选择 [Enter] 确认切换 [Esc / q] 取消</Text>
      </Box>
    </Box>
  );
}
