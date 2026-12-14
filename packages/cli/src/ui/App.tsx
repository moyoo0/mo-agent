import path from "node:path";
import type {
  AgentSession,
  ApprovalDecision,
  ApprovalHandler,
  ApprovalRequest,
  CheckpointManager,
  SessionSummary,
} from "@mo-agent/core";
import { Box, Static, Text, useApp, useInput } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionSwitcher } from "../commands/session-switcher.js";
import { GLYPHS, THEME } from "../theme/tokens.js";
import { ApprovalBox } from "./components/ApprovalBox.js";
import { HeaderBar } from "./components/HeaderBar.js";
import { InputBox } from "./components/InputBox.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { buildSessionPreviewEntries, SessionPicker } from "./components/SessionPicker.js";
import { ToolCard, type ToolCardItem } from "./components/ToolCard.js";
import { addUsage, type CumulativeUsage, EMPTY_USAGE, formatCostReport } from "./cost.js";
import { computeEditDiffPreview, type DiffLine } from "./diff-preview.js";
import { scanWorkspaceFiles } from "./file-mention.js";
import { MarkdownText } from "./markdown.js";
import { getRecommendedModels } from "./models.js";

type TimelineEntry =
  | { readonly id: string; readonly kind: "user"; readonly text: string }
  | { readonly id: string; readonly kind: "reasoning"; readonly text: string }
  | { readonly id: string; readonly kind: "assistant"; readonly text: string }
  | { readonly id: string; readonly kind: "tool"; readonly item: ToolCardItem }
  | { readonly id: string; readonly kind: "system"; readonly text: string }
  | { readonly id: string; readonly kind: "error"; readonly text: string };

interface PendingApproval {
  readonly request: ApprovalRequest;
  readonly diffLines?: readonly DiffLine[];
  readonly resolve: (decision: ApprovalDecision) => void;
}

export interface AppProps {
  readonly session: AgentSession;
  readonly sessionId: string;
  readonly provider: "anthropic" | "openai-compatible";
  readonly baseUrl: string;
  readonly initialModel: string;
  readonly cwd: string;
  readonly checkpointManager: CheckpointManager;
  readonly autoApprove: boolean;
  readonly sessionSwitcher?: SessionSwitcher;
  readonly resumedMessageCount?: number;
  readonly onClear?: () => Promise<void> | void;
}

function summarizeInput(input: Record<string, unknown>): string {
  const entries = Object.entries(input).slice(0, 2);
  return entries
    .map(([k, v]) => {
      const s = typeof v === "string" ? v : JSON.stringify(v);
      return `${k}=${s.length > 48 ? `${s.slice(0, 45)}...` : s}`;
    })
    .join(", ");
}

function formatDisplayPath(cwd: string, absPath: string): string {
  const rel = path.relative(cwd, absPath);
  return rel.length > 0 && !rel.startsWith("..") ? rel : absPath;
}

/**
 * `mo-agent` Ink 现代终端主应用，采用 `Static` 历史区 + 动态流式区分离架构以消除闪烁。
 */
export function App({
  session,
  sessionId,
  provider,
  baseUrl,
  initialModel,
  cwd,
  checkpointManager,
  autoApprove,
  sessionSwitcher,
  resumedMessageCount,
  onClear,
}: AppProps) {
  const { exit } = useApp();
  const nextIdRef = useRef(1);
  const nextId = useCallback((prefix: string) => {
    const id = `${prefix}-${nextIdRef.current}`;
    nextIdRef.current += 1;
    return id;
  }, []);

  const [model, setModel] = useState(initialModel);
  const [activeSessionId, setActiveSessionId] = useState(sessionId);
  const [usage, setUsage] = useState<CumulativeUsage>(EMPTY_USAGE);
  const [contextRatio, setContextRatio] = useState(() => session.getContextBudget().usageRatio);
  const [clearEpoch, setClearEpoch] = useState(0);
  const [entries, setEntries] = useState<TimelineEntry[]>(() => {
    const init: TimelineEntry[] = [
      {
        id: "init-welcome",
        kind: "system",
        text:
          resumedMessageCount !== undefined && resumedMessageCount > 0
            ? `已恢复会话 ${sessionId}（历史消息 ${resumedMessageCount} 条）。输入 /help 查看命令。`
            : "终端交互已就绪。支持 @file 补全、Diff 审批预览、上下文自动压缩、/sessions、/compact、/model 与 /undo。",
      },
    ];
    return init;
  });

  const [isBusy, setIsBusy] = useState(false);
  const [liveReasoning, setLiveReasoning] = useState("");
  const [liveText, setLiveText] = useState("");
  const [liveTools, setLiveTools] = useState<ToolCardItem[]>([]);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | undefined>();
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [sessionPickerItems, setSessionPickerItems] = useState<
    readonly SessionSummary[] | undefined
  >();
  const [workspaceFiles, setWorkspaceFiles] = useState<readonly string[]>([]);

  const modelOptions = useMemo(
    () => getRecommendedModels(provider, baseUrl, model),
    [provider, baseUrl, model],
  );

  const abortControllerRef = useRef<AbortController | undefined>(undefined);
  const pendingApprovalRef = useRef<PendingApproval | undefined>(undefined);
  pendingApprovalRef.current = pendingApproval;

  const refreshFiles = useCallback(() => {
    void scanWorkspaceFiles(cwd).then(setWorkspaceFiles);
  }, [cwd]);

  const refreshContextRatio = useCallback(() => {
    setContextRatio(session.getContextBudget().usageRatio);
  }, [session]);

  useEffect(() => {
    refreshFiles();
  }, [refreshFiles]);

  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      if (showModelPicker) {
        setShowModelPicker(false);
        return;
      }
      if (sessionPickerItems !== undefined) {
        setSessionPickerItems(undefined);
        return;
      }
      if (isBusy) {
        abortControllerRef.current?.abort();
        if (pendingApprovalRef.current !== undefined) {
          const pending = pendingApprovalRef.current;
          setPendingApproval(undefined);
          pending.resolve("deny");
        }
        return;
      }
      exit();
    }
  });

  const pushEntry = useCallback((entry: TimelineEntry) => {
    setEntries((prev) => [...prev, entry]);
  }, []);

  const performSessionSwitch = useCallback(
    async (targetId: string) => {
      if (sessionSwitcher === undefined) {
        pushEntry({ id: nextId("sys"), kind: "system", text: "当前运行模式未启用会话切换。" });
        return;
      }
      if (targetId === activeSessionId) {
        setSessionPickerItems(undefined);
        pushEntry({ id: nextId("sys"), kind: "system", text: `当前已处于会话 ${targetId}。` });
        return;
      }
      try {
        const loaded = await sessionSwitcher.switchSession(targetId);
        setSessionPickerItems(undefined);
        setActiveSessionId(loaded.meta.sessionId);
        setUsage(EMPTY_USAGE);
        setClearEpoch((prev) => prev + 1);
        setEntries(buildSessionPreviewEntries(loaded, nextId));
        refreshContextRatio();
      } catch (error) {
        setSessionPickerItems(undefined);
        pushEntry({
          id: nextId("err"),
          kind: "error",
          text: `切换会话失败: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    },
    [activeSessionId, nextId, pushEntry, refreshContextRatio, sessionSwitcher],
  );

  const handleSlashCommand = useCallback(
    async (cmdLine: string) => {
      const [cmd, ...rest] = cmdLine.split(/\s+/);
      const arg = rest.join(" ").trim();

      if (cmd === "/exit" || cmd === "/quit") {
        exit();
        return;
      }

      if (cmd === "/help") {
        pushEntry({
          id: nextId("sys"),
          kind: "system",
          text: [
            "可用命令：",
            "  /help          查看命令说明",
            "  /cost          查看本会话累计 Token 与估算费用",
            "  /sessions [id] 浏览或热切换本地历史会话（别名 /resume）",
            "  /model [name]  查看或热切换当前模型",
            "  /compact       手动压缩较早会话历史以释放上下文窗口",
            "  /undo          回滚上一轮对工作区文件的改动",
            "  /clear         清空当前会话上下文",
            "  /exit          退出 mo-agent",
          ].join("\n"),
        });
        return;
      }

      if (cmd === "/cost") {
        pushEntry({ id: nextId("sys"), kind: "system", text: formatCostReport(usage, model) });
        return;
      }

      if (cmd === "/sessions" || cmd === "/resume") {
        if (sessionSwitcher === undefined) {
          pushEntry({ id: nextId("sys"), kind: "system", text: "当前运行模式未启用会话切换。" });
          return;
        }
        if (arg.length > 0) {
          await performSessionSwitch(arg);
          return;
        }
        const list = await sessionSwitcher.listSessions(12);
        setSessionPickerItems(list);
        sessionSwitcher.backfillMissingSummaries?.(list, (updatedList) => {
          setSessionPickerItems((prev) => (prev !== undefined ? updatedList : undefined));
        });
        return;
      }

      if (cmd === "/model") {
        if (arg.length === 0) {
          setShowModelPicker(true);
          return;
        }
        session.setModel(arg);
        setModel(session.getModel());
        refreshContextRatio();
        pushEntry({
          id: nextId("sys"),
          kind: "system",
          text: `已切换模型为: ${session.getModel()}`,
        });
        return;
      }

      if (cmd === "/compact") {
        setIsBusy(true);
        try {
          const res = await session.compact();
          refreshContextRatio();
          if (!res.compacted) {
            const budget = session.getContextBudget();
            pushEntry({
              id: nextId("sys"),
              kind: "system",
              text: `当前历史消息较少（估算 ${budget.usedTokens}/${budget.maxTokens} tokens），无需压缩。`,
            });
          } else {
            pushEntry({
              id: nextId("sys"),
              kind: "system",
              text: `[上下文已压缩] ${res.beforeTokens} → ${res.afterTokens} tokens`,
            });
          }
        } catch (error) {
          pushEntry({
            id: nextId("err"),
            kind: "error",
            text: `压缩失败: ${error instanceof Error ? error.message : String(error)}`,
          });
        } finally {
          setIsBusy(false);
        }
        return;
      }

      if (cmd === "/undo") {
        const res = await checkpointManager.undo();
        if (!res.ok) {
          pushEntry({ id: nextId("sys"), kind: "system", text: res.reason });
          return;
        }
        const details = [
          `已回滚上一轮文件改动（剩余 ${checkpointManager.getUndoDepth()} 步）：`,
          ...res.restoredFiles.map((f) => `  ↺ 恢复: ${formatDisplayPath(cwd, f)}`),
          ...res.deletedFiles.map((f) => `  ✕ 删除新建文件: ${formatDisplayPath(cwd, f)}`),
        ];
        pushEntry({ id: nextId("sys"), kind: "system", text: details.join("\n") });
        refreshFiles();
        return;
      }

      if (cmd === "/clear") {
        session.clear();
        await onClear?.();
        setClearEpoch((prev) => prev + 1);
        setUsage(EMPTY_USAGE);
        refreshContextRatio();
        setEntries([{ id: nextId("sys"), kind: "system", text: "已清空当前会话上下文。" }]);
        return;
      }

      pushEntry({
        id: nextId("err"),
        kind: "error",
        text: `未知命令: ${cmdLine}，输入 /help 查看支持命令。`,
      });
    },
    [
      checkpointManager,
      cwd,
      exit,
      model,
      nextId,
      onClear,
      performSessionSwitch,
      pushEntry,
      refreshContextRatio,
      refreshFiles,
      session,
      sessionSwitcher,
      usage,
    ],
  );

  const handleSubmit = useCallback(
    async (rawInput: string) => {
      if (rawInput.startsWith("/")) {
        await handleSlashCommand(rawInput);
        return;
      }

      pushEntry({ id: nextId("user"), kind: "user", text: rawInput });
      setIsBusy(true);
      setLiveReasoning("");
      setLiveText("");
      setLiveTools([]);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      let reasoningAcc = "";
      let textAcc = "";
      let activeTools: ToolCardItem[] = [];
      let modifiedFiles = false;

      const flushStreamingToStatic = () => {
        const flushed: TimelineEntry[] = [];
        if (reasoningAcc.trim().length > 0) {
          flushed.push({ id: nextId("reason"), kind: "reasoning", text: reasoningAcc.trim() });
          reasoningAcc = "";
          setLiveReasoning("");
        }
        if (activeTools.length > 0) {
          for (const t of activeTools) {
            flushed.push({ id: nextId("tool"), kind: "tool", item: t });
          }
          activeTools = [];
          setLiveTools([]);
        }
        if (textAcc.trim().length > 0) {
          flushed.push({ id: nextId("asst"), kind: "assistant", text: textAcc.trim() });
          textAcc = "";
          setLiveText("");
        }
        if (flushed.length > 0) {
          setEntries((prev) => [...prev, ...flushed]);
        }
      };

      const approvalHandler: ApprovalHandler = async (req, signal) => {
        const diffLines =
          req.toolName === "edit_file" ? await computeEditDiffPreview(cwd, req.input) : undefined;
        return new Promise<ApprovalDecision>((resolve) => {
          const onAbort = () => {
            setPendingApproval(undefined);
            resolve("deny");
          };
          signal.addEventListener("abort", onAbort, { once: true });
          setPendingApproval({
            request: req,
            ...(diffLines !== undefined ? { diffLines } : {}),
            resolve: (decision) => {
              signal.removeEventListener("abort", onAbort);
              setPendingApproval(undefined);
              resolve(decision);
            },
          });
        });
      };

      try {
        for await (const event of session.run(rawInput, {
          signal: controller.signal,
          approvalHandler,
        })) {
          switch (event.type) {
            case "reasoning_delta":
              reasoningAcc += event.delta;
              setLiveReasoning(reasoningAcc);
              break;
            case "text_delta":
              textAcc += event.delta;
              setLiveText(textAcc);
              break;
            case "tool_call_start": {
              if (reasoningAcc.trim().length > 0) {
                pushEntry({ id: nextId("reason"), kind: "reasoning", text: reasoningAcc.trim() });
                reasoningAcc = "";
                setLiveReasoning("");
              }
              if (textAcc.trim().length > 0) {
                pushEntry({ id: nextId("asst"), kind: "assistant", text: textAcc.trim() });
                textAcc = "";
                setLiveText("");
              }
              const newItem: ToolCardItem = {
                callId: event.callId,
                toolName: event.toolName,
                inputPreview: summarizeInput(event.input),
                status: "running",
              };
              activeTools = [...activeTools, newItem];
              setLiveTools(activeTools);
              break;
            }
            case "tool_output_delta": {
              activeTools = activeTools.map((item) => {
                if (item.callId !== event.callId) {
                  return item;
                }
                const combined = [...(item.outputTail ?? []), ...event.delta.split(/\r?\n/)]
                  .filter((line) => line.length > 0)
                  .slice(-5);
                return { ...item, outputTail: combined };
              });
              setLiveTools(activeTools);
              break;
            }
            case "tool_call_end": {
              if (event.toolName === "edit_file" && event.result.ok) {
                modifiedFiles = true;
              }
              activeTools = activeTools.map((item) => {
                if (item.callId !== event.callId) {
                  return item;
                }
                return {
                  ...item,
                  status: event.result.ok ? "ok" : "error",
                  durationMs: event.durationMs,
                  ...(event.result.ok ? {} : { error: event.result.error }),
                };
              });
              setLiveTools(activeTools);
              break;
            }
            case "context_compacted":
              pushEntry({
                id: nextId("sys"),
                kind: "system",
                text: `[上下文已自动压缩] ${event.beforeTokens} → ${event.afterTokens} tokens`,
              });
              refreshContextRatio();
              break;
            case "turn_end":
              if (event.usage !== undefined) {
                setUsage((prev) => addUsage(prev, event.usage));
              }
              refreshContextRatio();
              flushStreamingToStatic();
              if (event.stopReason === "aborted") {
                pushEntry({ id: nextId("sys"), kind: "system", text: "[已中断当前轮次]" });
              } else if (event.stopReason === "max_turns") {
                pushEntry({
                  id: nextId("sys"),
                  kind: "system",
                  text: `[已达到最大轮次上限 (${event.turn})]`,
                });
              }
              break;
            case "error":
              flushStreamingToStatic();
              pushEntry({
                id: nextId("err"),
                kind: "error",
                text: `错误 [${event.error.code}]: ${event.error.message}`,
              });
              break;
            case "turn_start":
            case "tool_approval_required":
              break;
          }
        }
      } finally {
        flushStreamingToStatic();
        abortControllerRef.current = undefined;
        setPendingApproval(undefined);
        setIsBusy(false);
        refreshContextRatio();
        sessionSwitcher?.refreshSummary?.();
        if (modifiedFiles) {
          refreshFiles();
        }
      }
    },
    [
      cwd,
      handleSlashCommand,
      nextId,
      pushEntry,
      refreshContextRatio,
      refreshFiles,
      session,
      sessionSwitcher,
    ],
  );

  return (
    <Box flexDirection="column">
      <HeaderBar
        model={model}
        sessionId={activeSessionId}
        cwd={cwd}
        usage={usage}
        autoApprove={autoApprove}
        contextUsageRatio={contextRatio}
      />

      <Static key={clearEpoch} items={entries}>
        {(entry) => (
          <Box key={entry.id} marginTop={entry.kind === "user" ? 1 : 0}>
            {entry.kind === "user" && (
              <Text bold color={THEME.brand}>
                {GLYPHS.user} {entry.text}
              </Text>
            )}
            {entry.kind === "reasoning" && (
              <Box flexDirection="column" marginLeft={1}>
                <Text dimColor italic>
                  [思考] {entry.text}
                </Text>
              </Box>
            )}
            {entry.kind === "assistant" && (
              <Box flexDirection="column" marginTop={0}>
                <MarkdownText content={entry.text} />
              </Box>
            )}
            {entry.kind === "tool" && <ToolCard item={entry.item} />}
            {entry.kind === "system" && <Text dimColor>{entry.text}</Text>}
            {entry.kind === "error" && <Text color={THEME.danger}>{entry.text}</Text>}
          </Box>
        )}
      </Static>

      {liveReasoning.length > 0 && (
        <Box marginLeft={1}>
          <Text dimColor italic>
            [思考] {liveReasoning}
          </Text>
        </Box>
      )}

      {liveTools.map((toolItem) => (
        <ToolCard key={toolItem.callId} item={toolItem} />
      ))}

      {liveText.length > 0 && (
        <Box flexDirection="column">
          <MarkdownText content={liveText} />
        </Box>
      )}

      {pendingApproval !== undefined && (
        <ApprovalBox
          request={pendingApproval.request}
          {...(pendingApproval.diffLines !== undefined
            ? { diffLines: pendingApproval.diffLines }
            : {})}
          onDecide={pendingApproval.resolve}
        />
      )}

      {showModelPicker && (
        <ModelPicker
          models={modelOptions}
          currentModel={model}
          onSelect={(chosenModel) => {
            session.setModel(chosenModel);
            setModel(session.getModel());
            refreshContextRatio();
            setShowModelPicker(false);
            pushEntry({
              id: nextId("sys"),
              kind: "system",
              text: `已切换模型为: ${session.getModel()}`,
            });
          }}
          onCancel={() => {
            setShowModelPicker(false);
          }}
        />
      )}

      {sessionPickerItems !== undefined && (
        <SessionPicker
          sessions={sessionPickerItems}
          currentSessionId={activeSessionId}
          onSelect={(chosenId) => {
            void performSessionSwitch(chosenId);
          }}
          onCancel={() => {
            setSessionPickerItems(undefined);
          }}
          {...(sessionSwitcher?.regenerateSummary !== undefined
            ? {
                onRegenerate: (targetId: string) => {
                  void sessionSwitcher
                    .regenerateSummary?.(targetId)
                    .then((updatedList) => {
                      setSessionPickerItems((prev) =>
                        prev !== undefined ? updatedList : undefined,
                      );
                    })
                    .catch(() => {});
                },
              }
            : {})}
        />
      )}

      <InputBox
        isDisabled={
          isBusy ||
          pendingApproval !== undefined ||
          showModelPicker ||
          sessionPickerItems !== undefined
        }
        workspaceFiles={workspaceFiles}
        modelOptions={modelOptions}
        onSubmit={(val) => {
          void handleSubmit(val);
        }}
      />
    </Box>
  );
}
