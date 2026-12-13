import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import { GLYPHS, THEME } from "../../theme/tokens.js";
import { applyFileMention, extractMentionQuery, filterFileSuggestions } from "../file-mention.js";

const SLASH_COMMANDS = [
  { cmd: "/help", desc: "查看可用命令与快捷键" },
  { cmd: "/cost", desc: "查看累计 Token 与估算费用" },
  { cmd: "/model", desc: "查看或切换模型（如 /model glm-4.7）" },
  { cmd: "/undo", desc: "回滚上一轮工作区文件修改" },
  { cmd: "/clear", desc: "清空当前会话上下文" },
  { cmd: "/exit", desc: "退出 mo-agent" },
] as const;

export interface InputBoxProps {
  readonly isDisabled: boolean;
  readonly workspaceFiles: readonly string[];
  readonly onSubmit: (value: string) => void;
}

/**
 * 底部交互输入区，支持 `@file` 路径补全、`/` Slash 命令提示、`Tab` 快速补全与历史翻阅。
 */
export function InputBox({ isDisabled, workspaceFiles, onSubmit }: InputBoxProps) {
  const [value, setValue] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const mentionQuery = useMemo(() => extractMentionQuery(value), [value]);

  const fileSuggestions = useMemo(() => {
    if (mentionQuery === undefined) {
      return [];
    }
    return filterFileSuggestions(workspaceFiles, mentionQuery, 6);
  }, [workspaceFiles, mentionQuery]);

  const slashSuggestions = useMemo(() => {
    if (!value.startsWith("/") || value.includes(" ")) {
      return [];
    }
    const q = value.toLowerCase();
    return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(q));
  }, [value]);

  const suggestionMode =
    fileSuggestions.length > 0 ? "file" : slashSuggestions.length > 0 ? "slash" : "none";
  const suggestionCount =
    suggestionMode === "file"
      ? fileSuggestions.length
      : suggestionMode === "slash"
        ? slashSuggestions.length
        : 0;

  useInput(
    (input, key) => {
      if (isDisabled) {
        return;
      }

      if (key.return) {
        const trimmed = value.trim();
        if (trimmed.length === 0) {
          return;
        }
        setHistory((prev) => [...prev, trimmed]);
        setHistoryIdx(-1);
        setSelectedIdx(0);
        setValue("");
        onSubmit(trimmed);
        return;
      }

      if (key.tab && suggestionCount > 0) {
        const safeIdx = Math.min(selectedIdx, suggestionCount - 1);
        if (suggestionMode === "file") {
          const picked = fileSuggestions[safeIdx];
          if (picked !== undefined) {
            setValue((prev) => applyFileMention(prev, picked));
            setSelectedIdx(0);
          }
        } else if (suggestionMode === "slash") {
          const picked = slashSuggestions[safeIdx];
          if (picked !== undefined) {
            setValue(picked.cmd === "/model" ? "/model " : picked.cmd);
            setSelectedIdx(0);
          }
        }
        return;
      }

      if (key.upArrow) {
        if (suggestionCount > 0) {
          setSelectedIdx((prev) => (prev - 1 + suggestionCount) % suggestionCount);
          return;
        }
        if (history.length > 0) {
          const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
          setHistoryIdx(nextIdx);
          setValue(history[nextIdx] ?? "");
        }
        return;
      }

      if (key.downArrow) {
        if (suggestionCount > 0) {
          setSelectedIdx((prev) => (prev + 1) % suggestionCount);
          return;
        }
        if (historyIdx !== -1) {
          const nextIdx = historyIdx + 1;
          if (nextIdx >= history.length) {
            setHistoryIdx(-1);
            setValue("");
          } else {
            setHistoryIdx(nextIdx);
            setValue(history[nextIdx] ?? "");
          }
        }
        return;
      }

      if (key.backspace || key.delete) {
        setValue((prev) => prev.slice(0, -1));
        setSelectedIdx(0);
        return;
      }

      if (!key.ctrl && !key.meta && input.length > 0) {
        const cleaned = input.replace(/[\r\n]/g, " ");
        setValue((prev) => prev + cleaned);
        setSelectedIdx(0);
      }
    },
    { isActive: !isDisabled },
  );

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box borderStyle="round" borderColor={isDisabled ? THEME.muted : THEME.brand} paddingX={1}>
        <Text color={isDisabled ? THEME.muted : THEME.brand}>{GLYPHS.user} </Text>
        {isDisabled ? (
          <Text dimColor>处理中…（按 Ctrl+C 中断当前轮次）</Text>
        ) : value.length === 0 ? (
          <Text dimColor>输入指令，支持 @file 补全或 /help 命令</Text>
        ) : (
          <Text>
            {value}
            <Text color={THEME.brand}>▋</Text>
          </Text>
        )}
      </Box>

      {!isDisabled && suggestionMode === "file" && (
        <Box flexDirection="column" marginLeft={2}>
          {fileSuggestions.map((file, idx) => {
            const active = idx === Math.min(selectedIdx, fileSuggestions.length - 1);
            return (
              <Text key={file} color={active ? THEME.brand : THEME.muted}>
                {active ? "› " : "  "}@{file}
              </Text>
            );
          })}
          <Text dimColor> [Tab] 补全路径 [↑/↓] 切换候选</Text>
        </Box>
      )}

      {!isDisabled && suggestionMode === "slash" && (
        <Box flexDirection="column" marginLeft={2}>
          {slashSuggestions.map((item, idx) => {
            const active = idx === Math.min(selectedIdx, slashSuggestions.length - 1);
            return (
              <Text key={item.cmd} color={active ? THEME.brand : THEME.muted}>
                {active ? "› " : "  "}
                {item.cmd} — {item.desc}
              </Text>
            );
          })}
          <Text dimColor> [Tab] 补全命令 [Enter] 直接执行</Text>
        </Box>
      )}
    </Box>
  );
}
