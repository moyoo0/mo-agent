import { describe, expect, it } from "vitest";
import { AgentError } from "../shared/errors.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";
import type { LLMStreamChunk } from "./provider.js";

function createSseResponse(lines: readonly string[], status = 200): Response {
  const payload = lines.join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("OpenAICompatibleProvider", () => {
  it("serializes request with DeepSeek reasoning_content & tools and streams chunks", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const provider = new OpenAICompatibleProvider({
      baseUrl: "https://api.deepseek.com/v1/",
      apiKey: "sk-test-key",
      fetchFn: async (url, init) => {
        capturedUrl = url;
        capturedInit = init;
        return createSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"先检查文件"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"好的，"}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":25,"prompt_cache_hit_tokens":60,"completion_tokens_details":{"reasoning_tokens":10}}}\n\n',
          "data: [DONE]\n\n",
        ]);
      },
    });

    const chunks: LLMStreamChunk[] = [];
    for await (const chunk of provider.streamChat({
      model: "deepseek-reasoner",
      systemPrompt: "You are a coding agent.",
      messages: [
        { role: "user", content: "看看 a.ts" },
        {
          role: "assistant",
          content: "",
          reasoningContent: "之前思考",
          toolCalls: [{ id: "call_0", name: "grep", argumentsJson: '{"pattern":"foo"}' }],
        },
        { role: "tool", toolCallId: "call_0", toolName: "grep", content: "a.ts:1:foo" },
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

    expect(capturedUrl).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(capturedInit?.headers).toMatchObject({
      Authorization: "Bearer sk-test-key",
      "Content-Type": "application/json",
    });

    const sentBody = JSON.parse(String(capturedInit?.body)) as {
      messages: Array<Record<string, unknown>>;
      tools: unknown[];
      stream: boolean;
    };
    expect(sentBody.stream).toBe(true);
    expect(sentBody.tools).toHaveLength(1);
    expect(sentBody.messages[0]).toEqual({ role: "system", content: "You are a coding agent." });
    expect(sentBody.messages[2]).toMatchObject({
      role: "assistant",
      reasoning_content: "之前思考",
    });

    expect(chunks).toEqual([
      { type: "reasoning_delta", delta: "先检查文件" },
      { type: "text_delta", delta: "好的，" },
      {
        type: "tool_call_delta",
        index: 0,
        id: "call_1",
        name: "read_file",
        argumentsDelta: '{"path":"a.ts"}',
      },
      {
        type: "usage",
        usage: {
          inputTokens: 100,
          outputTokens: 25,
          reasoningTokens: 10,
          cachedInputTokens: 60,
        },
      },
      { type: "done", finishReason: "tool_calls" },
    ]);
  });

  it("classifies HTTP 401, 429, and 500 responses into structured AgentErrors", async () => {
    const cases: Array<{ status: number; code: string; retryable: boolean }> = [
      { status: 401, code: "PROVIDER_AUTH", retryable: false },
      { status: 429, code: "PROVIDER_RATE_LIMIT", retryable: true },
      { status: 503, code: "PROVIDER_NETWORK", retryable: true },
    ];

    for (const c of cases) {
      const provider = new OpenAICompatibleProvider({
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        fetchFn: async () => new Response("err body", { status: c.status }),
      });

      const iter = provider.streamChat({
        model: "deepseek-chat",
        messages: [{ role: "user", content: "hi" }],
      });

      await expect(iter.next()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AgentError && err.code === c.code && err.retryable === c.retryable,
      );
    }
  });
});
