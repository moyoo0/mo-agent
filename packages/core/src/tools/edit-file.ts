import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { resolveSafePathReal } from "./path-utils.js";
import type { Tool } from "./tool.js";

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${randomUUID()}.mo-tmp`);
  await fs.writeFile(tmpPath, content, "utf8");
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export const EditFileInputSchema = z.object({
  path: z.string().min(1).describe("相对于工作目录的文件路径"),
  oldText: z.string().describe("要替换的精确原文本片段；新建文件时传空字符串"),
  newText: z.string().describe("替换后的新文本内容"),
  replaceAll: z.boolean().optional().describe("是否替换全部匹配项（默认 false，要求唯一匹配）"),
});

/** 通过 Search-and-Replace 对文件进行局部精准修改，或创建新文件。 */
export const editFileTool: Tool<typeof EditFileInputSchema> = {
  name: "edit_file",
  description:
    "对文件执行局部精准文本替换（Search-and-Replace）；若文件不存在且 oldText 为空字符串，则创建新文件。",
  permissionLevel: "write",
  inputSchema: EditFileInputSchema,
  async execute(input, ctx) {
    if (ctx.signal.aborted) {
      throw new AgentError("ABORTED", "edit_file execution aborted");
    }

    const resolved = await resolveSafePathReal(ctx.cwd, input.path);
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error,
        hint: "请使用当前工作区内的相对路径。",
      };
    }

    let exists = true;
    try {
      const stats = await fs.stat(resolved.absolutePath);
      if (stats.isDirectory()) {
        return {
          ok: false,
          error: `目标路径是目录而非文件: ${input.path}`,
          hint: "请指定具体的文件路径。",
        };
      }
    } catch {
      exists = false;
    }

    if (!exists) {
      if (input.oldText !== "") {
        return {
          ok: false,
          error: `目标文件不存在: ${input.path}`,
          hint: "请先确认路径是否正确；若需新建文件，请将 oldText 设为空字符串。",
        };
      }
      await fs.mkdir(path.dirname(resolved.absolutePath), { recursive: true });
      await ctx.beforeWrite?.(resolved.absolutePath);
      await writeFileAtomic(resolved.absolutePath, input.newText);
      return {
        ok: true,
        output: `已创建新文件: ${input.path}（${input.newText.length} 字符）`,
        metadata: { created: true },
      };
    }

    if (input.oldText === "") {
      return {
        ok: false,
        error: `文件 ${input.path} 已存在，oldText 不能为空`,
        hint: "请先用 read_file 读取文件内容，再提供待替换的唯一 oldText 片段。",
      };
    }

    const rawContent = await fs.readFile(resolved.absolutePath, "utf8");
    const usesCrlf = rawContent.includes("\r\n");

    // 统一按 LF 进行匹配，写回时再还原文件原有的 CRLF/LF 换行风格。
    const normalizedContent = rawContent.replace(/\r\n/g, "\n");
    const normalizedOld = input.oldText.replace(/\r\n/g, "\n");
    const normalizedNew = input.newText.replace(/\r\n/g, "\n");

    const parts = normalizedContent.split(normalizedOld);
    const matchCount = parts.length - 1;

    if (matchCount === 0) {
      return {
        ok: false,
        error: `在 ${input.path} 中未找到匹配的 oldText`,
        hint: "请使用 read_file 重新核对精确缩进、空格与上下文后再尝试替换。",
      };
    }

    if (matchCount > 1 && input.replaceAll !== true) {
      return {
        ok: false,
        error: `在 ${input.path} 中找到 ${matchCount} 处匹配，存在歧义`,
        hint: "请在 oldText 中补充更多前后文使其唯一，或显式设置 replaceAll: true。",
      };
    }

    const replacedNormalized =
      input.replaceAll === true
        ? parts.join(normalizedNew)
        : `${parts[0] ?? ""}${normalizedNew}${parts.slice(1).join(normalizedOld)}`;

    const finalContent = usesCrlf ? replacedNormalized.replace(/\n/g, "\r\n") : replacedNormalized;
    await ctx.beforeWrite?.(resolved.absolutePath);
    await writeFileAtomic(resolved.absolutePath, finalContent);

    const countApplied = input.replaceAll === true ? matchCount : 1;
    return {
      ok: true,
      output: `已更新 ${input.path}（替换 ${countApplied} 处）`,
      metadata: { replacements: countApplied, preservedCrlf: usesCrlf },
    };
  },
};
