import { describe, expect, it } from "vitest";
import { AgentError } from "../shared/errors.js";
import { parseSseStream, type SseEvent } from "./sse-parser.js";

function streamFromChunks(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

async function collectEvents(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const events: SseEvent[] = [];
  for await (const evt of parseSseStream(stream, signal)) {
    events.push(evt);
  }
  return events;
}

describe("parseSseStream", () => {
  it("handles split lines, CRLF, keepalive comments, multi-line data, and EOF flush", async () => {
    const encoder = new TextEncoder();
    const rawParts = [
      ": keepalive\r\n\r\n",
      "event: delta\r\n",
      "id: 1\r\n",
      'data: {"part":',
      '"one"}\r\n\r\n',
      "data: line-a\n",
      "data: line-b\n\n",
      "data: trailing-without-blank-line",
    ];

    const stream = streamFromChunks(rawParts.map((part) => encoder.encode(part)));
    const events = await collectEvents(stream);

    expect(events).toEqual([
      { event: "delta", id: "1", data: '{"part":"one"}' },
      { data: "line-a\nline-b" },
      { data: "trailing-without-blank-line" },
    ]);
  });

  it("decodes multi-byte UTF-8 Chinese characters split across chunk boundaries", async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode('data: {"text":"你好世界"}\n\n');
    // 在中文 UTF-8 字节中间强制切分
    const firstHalf = bytes.slice(0, 17);
    const secondHalf = bytes.slice(17);

    const events = await collectEvents(streamFromChunks([firstHalf, secondHalf]));
    expect(events).toEqual([{ data: '{"text":"你好世界"}' }]);
  });

  it("throws AgentError ABORTED when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const stream = streamFromChunks([new TextEncoder().encode("data: hi\n\n")]);

    await expect(collectEvents(stream, controller.signal)).rejects.toSatisfy(
      (err: unknown) => err instanceof AgentError && err.code === "ABORTED",
    );
  });
});
