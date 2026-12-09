import path from "node:path";

/**
 * 将用户或模型传入的路径解析为受限于工作目录 `cwd` 内的安全绝对路径，
 * 防止通过 `..` 或绝对路径越权读写工作区之外的文件。
 */
export function resolveSafePath(
  cwd: string,
  targetPath: string,
):
  | { readonly ok: true; readonly absolutePath: string }
  | { readonly ok: false; readonly error: string } {
  const resolvedCwd = path.resolve(cwd);
  const resolvedTarget = path.resolve(resolvedCwd, targetPath);
  const relative = path.relative(resolvedCwd, resolvedTarget);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return {
      ok: false,
      error: `路径越界，禁止访问工作区之外的路径: ${targetPath}`,
    };
  }

  return { ok: true, absolutePath: resolvedTarget };
}

/**
 * 截断过长的工具输出，保留首尾上下文并附带明确的中文截断提示。
 */
export function truncateOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const headSize = Math.floor(maxChars * 0.7);
  const tailSize = maxChars - headSize;
  const omitted = text.length - headSize - tailSize;
  return `${text.slice(0, headSize)}\n\n... [已省略 ${omitted} 个字符以控制上下文体积] ...\n\n${text.slice(text.length - tailSize)}`;
}
