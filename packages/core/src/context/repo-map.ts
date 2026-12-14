import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { loadGitignoreMatcher } from "../shared/ignore.js";

const DEFAULT_MAX_FILES = 60;
const DEFAULT_MAX_CHARS = 4_000;
const DEFAULT_MAX_DEPTH = 6;
const MAX_INSPECT_FILE_BYTES = 256 * 1024;
const MAX_SYMBOLS_PER_FILE = 12;

export interface RepoMapOptions {
  readonly maxFiles?: number;
  readonly maxChars?: number;
  readonly maxDepth?: number;
}

const TS_JS_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);

function addUniqueSymbol(list: string[], seen: Set<string>, symbol: string): void {
  if (list.length >= MAX_SYMBOLS_PER_FILE || symbol.length === 0 || seen.has(symbol)) {
    return;
  }
  seen.add(symbol);
  list.push(symbol);
}

/**
 * 无原生依赖的轻量级多语言公开符号提取器，支持 TypeScript/JavaScript、Python、Go、Java 与 Rust。
 */
export function extractFileSymbols(filePath: string, content: string): readonly string[] {
  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const symbols: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (symbols.length >= MAX_SYMBOLS_PER_FILE) {
      break;
    }

    if (TS_JS_EXTS.has(ext)) {
      const m = line.match(
        /^\s*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
      );
      if (m !== null && m[1] !== undefined && m[2] !== undefined) {
        const kind = m[1].replace(/\*$/, "");
        addUniqueSymbol(symbols, seen, `${kind} ${m[2]}`);
      }
      continue;
    }

    if (ext === ".py") {
      const m = line.match(/^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/);
      if (m !== null && m[1] !== undefined && m[2] !== undefined && !m[2].startsWith("_")) {
        addUniqueSymbol(symbols, seen, `${m[1]} ${m[2]}`);
      }
      continue;
    }

    if (ext === ".go") {
      const fnMatch = line.match(/^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/);
      if (fnMatch !== null && fnMatch[1] !== undefined) {
        addUniqueSymbol(symbols, seen, `func ${fnMatch[1]}`);
        continue;
      }
      const typeMatch = line.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)/);
      if (typeMatch !== null && typeMatch[1] !== undefined && typeMatch[2] !== undefined) {
        addUniqueSymbol(symbols, seen, `${typeMatch[2]} ${typeMatch[1]}`);
      }
      continue;
    }

    if (ext === ".java") {
      const m = line.match(
        /^\s*(?:public|protected)\s+(?:static\s+)?(?:abstract\s+|final\s+)?(class|interface|enum|record)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (m !== null && m[1] !== undefined && m[2] !== undefined) {
        addUniqueSymbol(symbols, seen, `${m[1]} ${m[2]}`);
      }
      continue;
    }

    if (ext === ".rs") {
      const m = line.match(
        /^\s*pub(?:\([^)]+\))?\s+(?:async\s+)?(fn|struct|enum|trait|type)\s+([A-Za-z_][A-Za-z0-9_]*)/,
      );
      if (m !== null && m[1] !== undefined && m[2] !== undefined) {
        addUniqueSymbol(symbols, seen, `${m[1]} ${m[2]}`);
      }
    }
  }

  return symbols;
}

/**
 * 扫描工作区文件并生成带核心导出符号的轻量仓库结构地图（Repo Map）。
 */
export async function buildRepoMap(cwd: string, options: RepoMapOptions = {}): Promise<string> {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const matcher = await loadGitignoreMatcher(cwd);

  const lines: string[] = [];
  let charCount = 0;
  let truncated = false;

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (lines.length >= maxFiles || truncated || depth > maxDepth) {
      return;
    }

    let entries: Dirent[];
    try {
      entries = (await fs.readdir(currentDir, { withFileTypes: true })) as Dirent[];
    } catch {
      return;
    }

    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? 1 : -1;
      }
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (lines.length >= maxFiles || truncated) {
        return;
      }

      const absPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(cwd, absPath).split(path.sep).join("/");
      const isDir = entry.isDirectory();

      if (matcher.isIgnored(relPosix, isDir)) {
        continue;
      }

      if (isDir) {
        if (depth < maxDepth) {
          await walk(absPath, depth + 1);
        } else {
          truncated = true;
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      let symbols: readonly string[] = [];
      try {
        const stats = await fs.stat(absPath);
        if (stats.size <= MAX_INSPECT_FILE_BYTES) {
          const buf = await fs.readFile(absPath);
          if (!buf.subarray(0, Math.min(buf.length, 2048)).includes(0)) {
            symbols = extractFileSymbols(absPath, buf.toString("utf8"));
          }
        }
      } catch {
        continue;
      }

      const entryLine = symbols.length > 0 ? `${relPosix}: ${symbols.join(", ")}` : relPosix;
      if (charCount + entryLine.length + 1 > maxChars) {
        truncated = true;
        return;
      }

      lines.push(entryLine);
      charCount += entryLine.length + 1;
    }
  }

  await walk(cwd, 1);

  if (lines.length === 0) {
    return "";
  }

  if (truncated || lines.length >= maxFiles) {
    lines.push("...(更多文件已省略，可使用 grep 精确检索)");
  }

  return lines.join("\n");
}
