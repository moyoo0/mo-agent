import fs from "node:fs/promises";
import path from "node:path";
import { structuredPatch } from "diff";

export interface DiffLine {
  readonly type: "header" | "hunk" | "add" | "del" | "context";
  readonly text: string;
}

/**
 * 预计算 `edit_file` 工具拟执行修改的 Unified Diff 预览行，供审批弹窗直接展示给用户。
 * 若无法解析或匹配失败（如目标文件待工具报错提示），返回 `undefined`。
 */
export async function computeEditDiffPreview(
  cwd: string,
  input: Record<string, unknown>,
  maxLines = 36,
): Promise<readonly DiffLine[] | undefined> {
  if (
    typeof input.path !== "string" ||
    typeof input.oldText !== "string" ||
    typeof input.newText !== "string"
  ) {
    return undefined;
  }

  const resolvedCwd = path.resolve(cwd);
  const resolvedTarget = path.resolve(resolvedCwd, input.path);
  const rel = path.relative(resolvedCwd, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return undefined;
  }

  let beforeContent = "";
  let fileExists = true;
  try {
    beforeContent = await fs.readFile(resolvedTarget, "utf8");
  } catch {
    fileExists = false;
  }

  let afterContent: string;
  if (!fileExists) {
    if (input.oldText !== "") {
      return undefined;
    }
    afterContent = input.newText;
  } else {
    if (input.oldText === "") {
      return undefined;
    }
    const normalizedBefore = beforeContent.replace(/\r\n/g, "\n");
    const normalizedOld = input.oldText.replace(/\r\n/g, "\n");
    const normalizedNew = input.newText.replace(/\r\n/g, "\n");
    const parts = normalizedBefore.split(normalizedOld);
    const matchCount = parts.length - 1;
    if (matchCount === 0 || (matchCount > 1 && input.replaceAll !== true)) {
      return undefined;
    }
    beforeContent = normalizedBefore;
    afterContent =
      input.replaceAll === true
        ? parts.join(normalizedNew)
        : `${parts[0] ?? ""}${normalizedNew}${parts.slice(1).join(normalizedOld)}`;
  }

  const displayPath = rel.split(path.sep).join("/") || input.path;
  const patch = structuredPatch(displayPath, displayPath, beforeContent, afterContent, "", "", {
    context: 2,
  });

  if (patch.hunks.length === 0) {
    return undefined;
  }

  const lines: DiffLine[] = [
    { type: "header", text: fileExists ? `--- a/${displayPath}` : "--- /dev/null" },
    { type: "header", text: `+++ b/${displayPath}` },
  ];

  for (const hunk of patch.hunks) {
    lines.push({
      type: "hunk",
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    });
    for (const line of hunk.lines) {
      if (line.startsWith("+")) {
        lines.push({ type: "add", text: line });
      } else if (line.startsWith("-")) {
        lines.push({ type: "del", text: line });
      } else {
        lines.push({ type: "context", text: line });
      }
    }
  }

  if (lines.length <= maxLines) {
    return lines;
  }

  const omitted = lines.length - (maxLines - 1);
  return [
    ...lines.slice(0, maxLines - 1),
    { type: "header", text: `... [还有 ${omitted} 行 Diff 已折叠]` },
  ];
}
