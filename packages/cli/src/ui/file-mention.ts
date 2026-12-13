import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".venv",
  "target",
  "__pycache__",
]);

/**
 * 扫描工作区相对文件路径列表，供 `@file` 自动补全使用（自动跳过依赖与构建产物目录）。
 */
export async function scanWorkspaceFiles(cwd: string, maxFiles = 500): Promise<readonly string[]> {
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (results.length >= maxFiles) {
      return;
    }
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= maxFiles) {
        return;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          await walk(fullPath);
        }
      } else if (entry.isFile()) {
        const rel = path.relative(cwd, fullPath).split(path.sep).join("/");
        results.push(rel);
      }
    }
  }

  await walk(cwd);
  return results;
}

/**
 * 提取光标末尾正在输入的 `@path` 查询前缀；未处于 `@` 补全状态时返回 `undefined`。
 */
export function extractMentionQuery(input: string): string | undefined {
  const match = input.match(/(?:^|\s)@([^\s@]*)$/);
  return match?.[1];
}

/**
 * 根据查询词过滤并排序工作区候选文件（前缀命中优先于子串命中）。
 */
export function filterFileSuggestions(
  files: readonly string[],
  query: string,
  limit = 6,
): readonly string[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return files.slice(0, limit);
  }

  const startsWith: string[] = [];
  const includes: string[] = [];

  for (const file of files) {
    const lower = file.toLowerCase();
    const base = path.basename(lower);
    if (lower.startsWith(normalized) || base.startsWith(normalized)) {
      startsWith.push(file);
    } else if (lower.includes(normalized)) {
      includes.push(file);
    }
  }

  return [...startsWith, ...includes].slice(0, limit);
}

/**
 * 将输入框末尾的 `@query` 替换为完整选中的 `@selectedPath `。
 */
export function applyFileMention(input: string, selectedPath: string): string {
  return input.replace(/(^|\s)@[^\s@]*$/, `$1@${selectedPath} `);
}
