import { describe, expect, it } from "vitest";
import { AgentError } from "../shared/errors.js";
import { AnthropicProvider } from "./anthropic.js";
import type { LLMStreamChunk } from "./provider.js";

function createSseResponse(lines: readonly string[], status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join("")));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("AnthropicProvider", () => {
  it("serializes Anthropic messages/tools, merges consecutive tool results, and streams chunks", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const provider = new AnthropicProvider({
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      apiKey: "zhipu-test-key",
      fetchFn: async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return createSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":0,"output_tokens":0}}}\n\n',
          'event: ping\ndata: {"type":"ping"}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先分析需求"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"马上读取文件"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"call_1","name":"read_file"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\"}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":159,"output_tokens":18,"cache_read_input_tokens":40}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    });

    const chunks: LLMStreamChunk[] = [];
    for await (const chunk of provider.streamChat({
      model: "glm-5",
      systemPrompt: "You are mo-agent.",
      messages: [
        { role: "user", content: "检查文件" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "c1", name: "read_file", argumentsJson: '{"path":"a.ts"}' },
            { id: "c2", name: "read_file", argumentsJson: '{"path":"b.ts"}' },
          ],
        },
        { role: "tool", toolCallId: "c1", toolName: "read_file", content: "content a" },
        { role: "tool", toolCallId: "c2", toolName: "read_file", content: "content b" },
      ],
      tools: [
        {
          name: "read_file",
          description: "Read file",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
    })) {
      chunks.push(chunk);
    }

    expect(capturedUrl).toBe("https://open.bigmodel.cn/api/anthropic/v1/messages");
    expect(capturedInit?.headers).toMatchObject({
      "x-api-key": "zhipu-test-key",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    });

    const body = JSON.parse(String(capturedInit?.body)) as {
      system: string;
      tools: Array<{ name: string; input_schema: unknown }>;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.system).toBe("You are mo-agent.");
    expect(body.tools[0]?.input_schema).toBeDefined();
    // 连续两条 tool 结果应合并为单条 user 消息
    expect(body.messages).toHaveLength(3);
    expect(body.messages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "c1", content: "content a" },
        { type: "tool_result", tool_use_id: "c2", content: "content b" },
      ],
    });

    expect(chunks).toEqual([
      { type: "reasoning_delta", delta: "先分析需求" },
      { type: "text_delta", delta: "马上读取文件" },
      { type: "tool_call_delta", index: 2, id: "call_1", name: "read_file" },
      { type: "tool_call_delta", index: 2, argumentsDelta: '{"path":"a.ts"}' },
      {
        type: "usage",
        usage: { inputTokens: 159, outputTokens: 18, cachedInputTokens: 40 },
      },
      { type: "done", finishReason: "tool_calls" },
    ]);
  });

  it("avoids duplicating /v1 when baseUrl already ends with /v1", async () => {
    let capturedUrl = "";
    const provider = new AnthropicProvider({
      baseUrl: "https://api.anthropic.com/v1/",
      apiKey: "sk-ant-test",
      fetchFn: async (url) => {
        capturedUrl = url;
        return createSseResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
      },
    });

    for await (const _chunk of provider.streamChat({
      model: "claude-sonnet-4-5",
      messages: [{ role: "user", content: "hi" }],
    })) {
      // consume
    }

    expect(capturedUrl).toBe("https://api.anthropic.com/v1/messages");
  });

  it("classifies HTTP 401, 429, and 500 responses into structured AgentErrors", async () => {
    const cases: Array<{ status: number; code: string; retryable: boolean }> = [
      { status: 401, code: "PROVIDER_AUTH", retryable: false },
      { status: 429, code: "PROVIDER_RATE_LIMIT", retryable: true },
      { status: 500, code: "PROVIDER_NETWORK", retryable: true },
    ];

    for (const c of cases) {
      const provider = new AnthropicProvider({
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        apiKey: "sk-test",
        fetchFn: async () => new Response("error", { status: c.status }),
      });

      const iter = provider.streamChat({
        model: "glm-5",
        messages: [{ role: "user", content: "hi" }],
      });

      await expect(iter.next()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AgentError && err.code === c.code && err.retryable === c.retryable,
      );
    }
  });
});
