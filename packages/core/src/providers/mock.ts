import { AgentError } from "../shared/errors.js";
import type { ChatStreamRequest, LLMProvider, LLMStreamChunk } from "./provider.js";

export type MockTurnScript =
  | readonly LLMStreamChunk[]
  | ((
      request: ChatStreamRequest,
      turnIndex: number,
    ) => readonly LLMStreamChunk[] | AsyncGenerator<LLMStreamChunk>);

/**
 * 确定性离线 MockProvider，用于在不消耗真实 API 额度的情况下回放多轮流式响应与工具调用。
 */
export class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly recordedRequests: ChatStreamRequest[] = [];

  private readonly scripts: readonly MockTurnScript[];
  private turnCursor = 0;

  constructor(scripts: readonly MockTurnScript[]) {
    this.scripts = scripts;
  }

  async *streamChat(request: ChatStreamRequest): AsyncGenerator<LLMStreamChunk> {
    if (request.signal?.aborted) {
      throw new AgentError("ABORTED", "MockProvider request aborted");
    }

    const turnIndex = this.turnCursor;
    this.turnCursor += 1;
    // 保存当前轮次的 messages 浅拷贝快照，避免后续轮次追加消息后影响历史请求断言。
    this.recordedRequests.push({
      ...request,
      messages: [...request.messages],
    });

    const script = this.scripts[turnIndex];
    if (script === undefined) {
      throw new AgentError(
        "INTERNAL",
        `MockProvider 脚本已耗尽：收到第 ${turnIndex + 1} 轮请求，但仅配置了 ${this.scripts.length} 轮`,
      );
    }

    const resolved = typeof script === "function" ? script(request, turnIndex) : script;

    if (Symbol.asyncIterator in resolved) {
      for await (const chunk of resolved) {
        if (request.signal?.aborted) {
          throw new AgentError("ABORTED", "MockProvider stream aborted");
        }
        yield chunk;
      }
      return;
    }

    for (const chunk of resolved) {
      if (request.signal?.aborted) {
        throw new AgentError("ABORTED", "MockProvider stream aborted");
      }
      yield chunk;
    }
  }
}
