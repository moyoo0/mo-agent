import { Box, Text } from "ink";
import { THEME } from "../../theme/tokens.js";
import type { DiffLine } from "../diff-preview.js";

export interface DiffViewProps {
  readonly lines: readonly DiffLine[];
}

/**
 * 红绿 Unified Diff 预览组件，用于在文件写入审批框中展示精准变更行。
 */
export function DiffView({ lines }: DiffViewProps) {
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor={THEME.muted}
      paddingX={1}
      marginTop={1}
    >
      {lines.map((line, idx) => {
        const key = `${line.type}-${idx}`;
        if (line.type === "add") {
          return (
            <Text key={key} color={THEME.diffAdd}>
              {line.text}
            </Text>
          );
        }
        if (line.type === "del") {
          return (
            <Text key={key} color={THEME.diffDel}>
              {line.text}
            </Text>
          );
        }
        if (line.type === "hunk") {
          return (
            <Text key={key} color={THEME.diffHunk}>
              {line.text}
            </Text>
          );
        }
        if (line.type === "header") {
          return (
            <Text key={key} dimColor>
              {line.text}
            </Text>
          );
        }
        return (
          <Text key={key} dimColor>
            {line.text}
          </Text>
        );
      })}
    </Box>
  );
}
