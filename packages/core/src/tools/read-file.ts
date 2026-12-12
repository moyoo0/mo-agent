import fs from "node:fs/promises";
import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { resolveSafePathReal, truncateOutput } from "./path-utils.js";
import type { Tool } from "./tool.js";

const DEFAULT_LINE_LIMIT = 200;
const MAX_LINE_LIMIT = 500;
const MAX_OUTPUT_CHARS = 20_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export const ReadFileInputSchema = z.object({
  path: z.string().min(1).describe("相对于工作目录的文件路径"),
  startLine: z.number().int().positive().optional().describe("起始行号（从 1 开始，默认 1）"),
  endLine: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("结束行号（含该行，单次最多读取 500 行）"),
});

/** 读取工作区文件内容（带行号与分页），自动拦截二进制文件。 */
export const readFileTool: Tool<typeof ReadFileInputSchema> = {
  name: "read_file",
  description: "按行号范围读取工作区内的文本文件，返回带 1-based 行号的内容。",
  permissionLevel: "read",
  inputSchema: ReadFileInputSchema,
  async execute(input, ctx) {
    if (ctx.signal.aborted) {
      throw new AgentError("ABORTED", "read_file execution aborted");
    }

    const resolved = await resolveSafePathReal(ctx.cwd, input.path);
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error,
        hint: "请使用当前工作区内的相对路径。",
      };
    }

    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(resolved.absolutePath);
    } catch {
      return {
        ok: false,
        error: `文件不存在: ${input.path}`,
        hint: "请先用 grep 或 bash 确认精确文件路径。",
      };
    }

    if (stats.isDirectory()) {
      return {
        ok: false,
        error: `目标路径是目录而非文件: ${input.path}`,
        hint: "请指定具体文件路径，或使用 grep 搜索目录内容。",
      };
    }

    if (stats.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `文件过大 (${stats.size} 字节，超过 ${MAX_FILE_BYTES} 字节上限): ${input.path}`,
        hint: "请使用 grep 检索目标片段，或通过 bash 使用 sed/head 读取局部行。",
      };
    }

    const buffer = await fs.readFile(resolved.absolutePath);
    const probeLength = Math.min(buffer.length, 8192);
    if (buffer.subarray(0, probeLength).includes(0)) {
      return {
        ok: false,
        error: `检测到二进制文件，无法作为文本读取: ${input.path}`,
        hint: "read_file 仅支持文本文件。",
      };
    }

    const text = buffer.toString("utf8");
    const lines = text.split(/\r?\n/);
    const totalLines = lines.length;

    const startLine = input.startLine ?? 1;
    if (startLine > totalLines) {
      return {
        ok: false,
        error: `起始行号 ${startLine} 超出文件总行数 (${totalLines})`,
        hint: `请将 startLine 调整到 1..${totalLines} 范围内。`,
      };
    }

    const requestedEnd = input.endLine ?? startLine + DEFAULT_LINE_LIMIT - 1;
    if (requestedEnd < startLine) {
      return {
        ok: false,
        error: `结束行号 (${requestedEnd}) 小于起始行号 (${startLine})`,
        hint: "请确保 endLine >= startLine。",
      };
    }

    const cappedEnd = Math.min(totalLines, requestedEnd, startLine + MAX_LINE_LIMIT - 1);
    const width = String(cappedEnd).length;
    const numbered = lines
      .slice(startLine - 1, cappedEnd)
      .map((line, idx) => `${String(startLine + idx).padStart(width, " ")}: ${line}`)
      .join("\n");

    const header = `[${input.path}] 第 ${startLine}-${cappedEnd} 行（共 ${totalLines} 行）`;
    return {
      ok: true,
      output: truncateOutput(`${header}\n${numbered}`, MAX_OUTPUT_CHARS),
      metadata: { startLine, endLine: cappedEnd, totalLines },
    };
  },
};
