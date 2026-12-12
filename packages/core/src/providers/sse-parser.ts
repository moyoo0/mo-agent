import { AgentError } from "../shared/errors.js";

/** 单条解析完成的 SSE（Server-Sent Events）事件。 */
export interface SseEvent {
  readonly event?: string;
  readonly data: string;
  readonly id?: string;
}

interface EventDraft {
  event: string | undefined;
  id: string | undefined;
  dataLines: string[];
}

function buildEvent(draft: EventDraft): SseEvent | undefined {
  if (draft.dataLines.length === 0) {
    return undefined;
  }
  const event: { event?: string; id?: string; data: string } = {
    data: draft.dataLines.join("\n"),
  };
  if (draft.event !== undefined) {
    event.event = draft.event;
  }
  if (draft.id !== undefined) {
    event.id = draft.id;
  }
  return event;
}

function applySseLine(line: string, draft: EventDraft): void {
  // 以冒号开头的行是 SSE 注释（常用于心跳保活），按规范忽略。
  if (line.startsWith(":")) {
    return;
  }
  const colonIdx = line.indexOf(":");
  const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
  let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
  // 按 WHATWG SSE 规范，字段冒号后的单个前导空格需剥离。
  if (value.startsWith(" ")) {
    value = value.slice(1);
  }

  if (field === "data") {
    draft.dataLines.push(value);
  } else if (field === "event") {
    draft.event = value;
  } else if (field === "id" && !value.includes("\0")) {
    draft.id = value;
  }
}

/**
 * 基于 Web `ReadableStream<Uint8Array>` 的零依赖 SSE 流式解析器。
 * 支持跨 chunk 拆行、UTF-8 多字节字符拆分、`\r\n` 归一化及 `AbortSignal` 中断。
 */
export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent> {
  if (signal?.aborted) {
    throw new AgentError("ABORTED", "SSE stream aborted before reading");
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let draft: EventDraft = { event: undefined, id: undefined, dataLines: [] };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        throw new AgentError("ABORTED", "SSE stream aborted");
      }

      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);

        if (line === "") {
          const ready = buildEvent(draft);
          draft = { event: undefined, id: undefined, dataLines: [] };
          if (ready !== undefined) {
            yield ready;
          }
        } else {
          applySseLine(line, draft);
        }

        newlineIdx = buffer.indexOf("\n");
      }
    }

    if (signal?.aborted) {
      throw new AgentError("ABORTED", "SSE stream aborted");
    }

    // 冲洗解码器残留字节并处理末尾无空行结束的最后一条事件。
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (buffer.length > 0) {
      for (const line of buffer.split("\n")) {
        if (line === "") {
          const ready = buildEvent(draft);
          draft = { event: undefined, id: undefined, dataLines: [] };
          if (ready !== undefined) {
            yield ready;
          }
        } else {
          applySseLine(line, draft);
        }
      }
    }

    const trailing = buildEvent(draft);
    if (trailing !== undefined) {
      yield trailing;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
