import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { ToolRegistry } from "./tool.js";

describe("ToolRegistry", () => {
  it("registers tools, retrieves them, and exports JSON schemas", () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "read_file",
      description: "Reads a file from disk",
      permissionLevel: "read",
      inputSchema: z.object({
        path: z.string().describe("Relative file path"),
      }),
      execute: async () => ({ ok: true, output: "content" }),
    });

    expect(registry.has("read_file")).toBe(true);
    expect(registry.get("read_file")?.permissionLevel).toBe("read");

    const schemas = registry.toSchemaDefinitions();
    expect(schemas).toHaveLength(1);
    expect(schemas[0]?.name).toBe("read_file");
    expect(schemas[0]?.parameters).toMatchObject({
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path" },
      },
      required: ["path"],
    });
  });

  it("throws AgentError INTERNAL on duplicate tool names", () => {
    const registry = new ToolRegistry();
    const dummyTool = {
      name: "bash",
      description: "Runs shell command",
      permissionLevel: "exec" as const,
      inputSchema: z.object({ command: z.string() }),
      execute: async () => ({ ok: true as const, output: "" }),
    };

    registry.register(dummyTool);
    expect(() => registry.register(dummyTool)).toThrowError(AgentError);
  });
});
