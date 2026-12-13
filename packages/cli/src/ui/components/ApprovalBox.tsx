import type { ApprovalDecision, ApprovalRequest } from "@mo-agent/core";
import { Box, Text, useInput } from "ink";
import { GLYPHS, THEME } from "../../theme/tokens.js";
import type { DiffLine } from "../diff-preview.js";
import { DiffView } from "./DiffView.js";

export interface ApprovalBoxProps {
  readonly request: ApprovalRequest;
  readonly diffLines?: readonly DiffLine[];
  readonly onDecide: (decision: ApprovalDecision) => void;
}

/**
 * 交互式工具审批弹窗，支持内嵌红绿 Diff 预览及单键快捷决策（y / a / n）。
 */
export function ApprovalBox({ request, diffLines, onDecide }: ApprovalBoxProps) {
  useInput((input, key) => {
    const lower = input.toLowerCase();
    if (lower === "y") {
      onDecide("allow_once");
      return;
    }
    if (lower === "a") {
      onDecide("allow_session");
      return;
    }
    if (lower === "n" || key.escape) {
      onDecide("deny");
    }
  });

  const isDangerous = request.riskWarning !== undefined;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={isDangerous ? THEME.danger : THEME.warning}
      paddingX={1}
      marginY={1}
    >
      <Text bold color={isDangerous ? THEME.danger : THEME.warning}>
        {GLYPHS.warn} 需要权限审批：{request.summary}
      </Text>
      {diffLines !== undefined && diffLines.length > 0 && <DiffView lines={diffLines} />}
      <Box marginTop={1} gap={2}>
        <Text color={THEME.success}>[Y] 允许本次</Text>
        {!isDangerous && <Text color={THEME.brand}>[A] 本会话始终允许</Text>}
        <Text color={THEME.danger}>[N / Esc] 拒绝</Text>
      </Box>
    </Box>
  );
}
