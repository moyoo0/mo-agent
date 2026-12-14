import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ChatMessage, ToolCall } from "../providers/provider.js";
import { AgentError } from "../shared/errors.js";
import { deriveSessionSummary } from "./summary.js";

const SESSION_ID_REGEX = /^[A-Za-z0-9_-]+$/;

const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  argumentsJson: z.string(),
});

const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  reasoningContent: z.string().optional(),
  toolCalls: z.array(ToolCallSchema).optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
});

const SessionMetaRecordSchema = z.object({
  type: z.literal("meta"),
  version: z.literal(1),
  sessionId: z.string().regex(SESSION_ID_REGEX),
  cwd: z.string(),
  model: z.string(),
  provider: z.string(),
  createdAt: z.string(),
});

const SessionMessageRecordSchema = z.object({
  type: z.literal("message"),
  timestamp: z.string(),
  message: ChatMessageSchema,
});

const SessionClearRecordSchema = z.object({
  type: z.literal("clear"),
  timestamp: z.string(),
});

const SessionCompactRecordSchema = z.object({
  type: z.literal("compact"),
  timestamp: z.string(),
  messages: z.array(ChatMessageSchema),
});

const SessionSummaryRecordSchema = z.object({
  type: z.literal("summary"),
  timestamp: z.string(),
  summary: z.string(),
});

const SessionRecordSchema = z.discriminatedUnion("type", [
  SessionMetaRecordSchema,
  SessionMessageRecordSchema,
  SessionClearRecordSchema,
  SessionCompactRecordSchema,
  SessionSummaryRecordSchema,
]);

export interface SessionMeta {
  readonly version: 1;
  readonly sessionId: string;
  readonly cwd: string;
  readonly model: string;
  readonly provider: string;
  readonly createdAt: string;
}

export interface LoadedSession {
  readonly meta: SessionMeta;
  readonly messages: readonly ChatMessage[];
  readonly summary?: string;
}

export interface SessionSummary {
  readonly sessionId: string;
  readonly cwd: string;
  readonly model: string;
  readonly provider: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly preview: string;
  readonly hasPersistedSummary?: boolean;
}

/**
 * 返回会话 JSONL 存储默认目录（优先 `MO_AGENT_SESSIONS_DIR`，其次 `$XDG_DATA_HOME/mo-agent/sessions`）。
 */
export function getDefaultSessionsDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env.MO_AGENT_SESSIONS_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }
  const dataHome = env.XDG_DATA_HOME?.trim();
  const base =
    dataHome !== undefined && dataHome.length > 0
      ? dataHome
      : path.join(os.homedir(), ".local", "share");
  return path.join(base, "mo-agent", "sessions");
}

/**
 * 生成按时间字典序可排序的会话 ID（格式：`YYYYMMDD-HHMMSS-<6hex>`）。
 */
export function generateSessionId(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const suffix = randomBytes(3).toString("hex");
  return `${datePart}-${timePart}-${suffix}`;
}

function normalizeChatMessage(raw: z.output<typeof ChatMessageSchema>): ChatMessage {
  const msg: {
    role: ChatMessage["role"];
    content: string;
    reasoningContent?: string;
    toolCalls?: readonly ToolCall[];
    toolCallId?: string;
    toolName?: string;
  } = {
    role: raw.role,
    content: raw.content,
  };
  if (raw.reasoningContent !== undefined) {
    msg.reasoningContent = raw.reasoningContent;
  }
  if (raw.toolCalls !== undefined) {
    msg.toolCalls = raw.toolCalls;
  }
  if (raw.toolCallId !== undefined) {
    msg.toolCallId = raw.toolCallId;
  }
  if (raw.toolName !== undefined) {
    msg.toolName = raw.toolName;
  }
  return msg;
}

function assertValidSessionId(sessionId: string): void {
  if (!SESSION_ID_REGEX.test(sessionId)) {
    throw new AgentError("CONFIG_INVALID", `非法的会话 ID: "${sessionId}"`);
  }
}

/**
 * 基于追加写入式 JSONL 文件的跨会话持久化存储，支持 `--resume` 恢复与历史列表检索。
 */
export class JsonlSessionStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  getSessionFilePath(sessionId: string): string {
    assertValidSessionId(sessionId);
    return path.join(this.dir, `${sessionId}.jsonl`);
  }

  async create(
    input: Omit<SessionMeta, "version" | "createdAt"> & { readonly createdAt?: string },
  ): Promise<SessionMeta> {
    assertValidSessionId(input.sessionId);
    await fs.mkdir(this.dir, { recursive: true });

    const meta: SessionMeta = {
      version: 1,
      sessionId: input.sessionId,
      cwd: input.cwd,
      model: input.model,
      provider: input.provider,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };

    const record = { type: "meta" as const, ...meta };
    await fs.writeFile(
      this.getSessionFilePath(input.sessionId),
      `${JSON.stringify(record)}\n`,
      "utf8",
    );
    return meta;
  }

  async appendMessage(sessionId: string, message: ChatMessage): Promise<void> {
    const filePath = this.getSessionFilePath(sessionId);
    const line = JSON.stringify({
      type: "message",
      timestamp: new Date().toISOString(),
      message,
    });
    await fs.appendFile(filePath, `${line}\n`, "utf8");
  }

  async appendClear(sessionId: string): Promise<void> {
    const filePath = this.getSessionFilePath(sessionId);
    const line = JSON.stringify({
      type: "clear",
      timestamp: new Date().toISOString(),
    });
    await fs.appendFile(filePath, `${line}\n`, "utf8");
  }

  /**
   * 写入上下文压缩后的消息快照，恢复会话时将以该快照替代更早的冗余历史。
   */
  async appendCompact(sessionId: string, messages: readonly ChatMessage[]): Promise<void> {
    const filePath = this.getSessionFilePath(sessionId);
    const line = JSON.stringify({
      type: "compact",
      timestamp: new Date().toISOString(),
      messages,
    });
    await fs.appendFile(filePath, `${line}\n`, "utf8");
  }

  /**
   * 写入当前会话的一句话语义摘要，供 `/sessions` 与 `sessions` 列表快速展示。
   */
  async appendSummary(
    sessionId: string,
    summary: string,
    options: { readonly preserveMtime?: boolean } = {},
  ): Promise<void> {
    const filePath = this.getSessionFilePath(sessionId);
    const prevStats = options.preserveMtime === true ? await fs.stat(filePath) : undefined;
    const line = JSON.stringify({
      type: "summary",
      timestamp: new Date().toISOString(),
      summary,
    });
    await fs.appendFile(filePath, `${line}\n`, "utf8");
    if (prevStats !== undefined) {
      await fs.utimes(filePath, prevStats.atime, prevStats.mtime);
    }
  }

  async load(sessionId: string): Promise<LoadedSession> {
    const filePath = this.getSessionFilePath(sessionId);
    let raw: string;
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        throw new AgentError("CONFIG_INVALID", `未找到会话记录: ${sessionId}`);
      }
      throw new AgentError("INTERNAL", `读取会话文件失败: ${filePath}`, { cause: error });
    }

    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    let meta: SessionMeta | undefined;
    let messages: ChatMessage[] = [];
    let summary: string | undefined;

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? "";
      let json: unknown;
      try {
        json = JSON.parse(lineText);
      } catch (error) {
        throw new AgentError(
          "CONFIG_INVALID",
          `会话文件第 ${i + 1} 行 JSON 解析失败 (${sessionId})`,
          { cause: error },
        );
      }

      const parsed = SessionRecordSchema.safeParse(json);
      if (!parsed.success) {
        throw new AgentError("CONFIG_INVALID", `会话文件第 ${i + 1} 行结构非法 (${sessionId})`, {
          metadata: { issues: parsed.error.issues },
        });
      }

      const record = parsed.data;
      if (record.type === "meta") {
        meta = {
          version: record.version,
          sessionId: record.sessionId,
          cwd: record.cwd,
          model: record.model,
          provider: record.provider,
          createdAt: record.createdAt,
        };
      } else if (record.type === "clear") {
        messages = [];
        summary = undefined;
      } else if (record.type === "compact") {
        messages = record.messages.map(normalizeChatMessage);
      } else if (record.type === "summary") {
        summary = record.summary;
      } else {
        messages.push(normalizeChatMessage(record.message));
      }
    }

    if (meta === undefined) {
      throw new AgentError("CONFIG_INVALID", `会话文件缺少 meta 元信息 (${sessionId})`);
    }

    return {
      meta,
      messages,
      ...(summary !== undefined ? { summary } : {}),
    };
  }

  async list(limit = 20): Promise<readonly SessionSummary[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.dir);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const summaries: SessionSummary[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".jsonl")) {
        continue;
      }
      const sessionId = entry.slice(0, -".jsonl".length);
      if (!SESSION_ID_REGEX.test(sessionId)) {
        continue;
      }

      try {
        const filePath = this.getSessionFilePath(sessionId);
        const [loaded, stats] = await Promise.all([this.load(sessionId), fs.stat(filePath)]);
        const persistedSummary = loaded.summary?.trim();
        const hasPersistedSummary = persistedSummary !== undefined && persistedSummary.length > 0;
        const preview = hasPersistedSummary
          ? persistedSummary
          : deriveSessionSummary(loaded.messages, 80);

        summaries.push({
          sessionId: loaded.meta.sessionId,
          cwd: loaded.meta.cwd,
          model: loaded.meta.model,
          provider: loaded.meta.provider,
          createdAt: loaded.meta.createdAt,
          updatedAt: stats.mtime.toISOString(),
          messageCount: loaded.messages.length,
          preview,
          hasPersistedSummary,
        });
      } catch {
        // 列表展示时跳过损坏或非标准格式的残留文件，避免阻塞恢复其它正常会话。
      }
    }

    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return summaries.slice(0, limit);
  }
}
