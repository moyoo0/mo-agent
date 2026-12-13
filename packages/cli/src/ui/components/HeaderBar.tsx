import os from "node:os";
import { Box, Text } from "ink";
import { THEME } from "../../theme/tokens.js";
import { type CumulativeUsage, estimateCostUsd, formatTokenCount } from "../cost.js";

export interface HeaderBarProps {
  readonly model: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly usage: CumulativeUsage;
  readonly autoApprove: boolean;
}

function shortenCwd(cwd: string): string {
  const home = os.homedir();
  if (cwd.startsWith(home)) {
    return `~${cwd.slice(home.length) || ""}`;
  }
  return cwd;
}

/**
 * 顶部状态栏，实时显示当前模型、会话 ID、工作目录以及累计 Token 与费用估算。
 */
export function HeaderBar({ model, sessionId, cwd, usage, autoApprove }: HeaderBarProps) {
  const totalTokens = usage.inputTokens + usage.cachedInputTokens + usage.outputTokens;
  const est = estimateCostUsd(model, usage);
  const costBadge = est !== undefined ? `~$${est.toFixed(4)}` : "";

  return (
    <Box
      borderStyle="round"
      borderColor={THEME.brand}
      paddingX={1}
      justifyContent="space-between"
      flexWrap="wrap"
    >
      <Box gap={1}>
        <Text bold color={THEME.brand}>
          mo-agent
        </Text>
        <Text dimColor>│</Text>
        <Text color={THEME.accent}>{model}</Text>
        {autoApprove && (
          <>
            <Text dimColor>│</Text>
            <Text color={THEME.warning}>auto-yes</Text>
          </>
        )}
        <Text dimColor>│</Text>
        <Text dimColor>{shortenCwd(cwd)}</Text>
      </Box>
      <Box gap={1}>
        <Text dimColor>会话:{sessionId.slice(-8)}</Text>
        <Text dimColor>│</Text>
        <Text dimColor>
          Tokens:{formatTokenCount(totalTokens)}
          {costBadge.length > 0 ? ` (${costBadge})` : ""}
        </Text>
      </Box>
    </Box>
  );
}
