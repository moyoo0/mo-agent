import { z } from "zod";
import { AgentError, type ToolExecutionResult } from "../shared/errors.js";
import type { Logger } from "../shared/logger.js";
import type { PermissionLevel, ToolSchemaDefinition } from "../shared/types.js";

export type { PermissionLevel };

export interface ToolContext {
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly logger: Logger;
  /** 写操作前由引擎注入的快照钩子，用于在修改或创建目标文件前保留原始状态。 */
  readonly beforeWrite?: (absolutePath: string) => Promise<void>;
  /** 耗时工具（如 bash）可选调用的实时输出回调，用于流式向 UI 推送进展。 */
  readonly onOutput?: (chunk: string) => void;
}

/** 单个 Agent 工具的元数据、参数 Schema 与执行契约。 */
export interface Tool<TInput extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly permissionLevel: PermissionLevel;
  readonly inputSchema: TInput;
  execute(input: z.infer<TInput>, ctx: ToolContext): Promise<ToolExecutionResult>;
}

/**
 * 工具注册表，负责维护可用工具并导出供大模型消费的标准 JSON Schema。
 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register<TInput extends z.ZodType>(tool: Tool<TInput>): this {
    if (this.tools.has(tool.name)) {
      throw new AgentError("INTERNAL", `Duplicate tool registration: "${tool.name}"`);
    }
    this.tools.set(tool.name, tool as unknown as Tool);
    return this;
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): readonly Tool[] {
    return Array.from(this.tools.values());
  }

  toSchemaDefinitions(): readonly ToolSchemaDefinition[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: z.toJSONSchema(tool.inputSchema) as Record<string, unknown>,
    }));
  }
}
