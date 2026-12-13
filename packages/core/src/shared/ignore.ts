import fs from "node:fs/promises";
import path from "node:path";

/** 默认忽略的构建产物、依赖缓存与版本控制目录。 */
export const DEFAULT_IGNORED_DIRS: readonly string[] = [
  ".git",
  "node_modules",
  "dist",
  "coverage",
  ".venv",
  "venv",
  "target",
  "__pycache__",
  ".next",
  ".turbo",
];

export interface IgnoreMatcher {
  /** 判断工作区相对 POSIX 路径是否应被忽略。 */
  isIgnored(relPosixPath: string, isDirectory: boolean): boolean;
}

interface IgnoreRule {
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly matchFullPath: boolean;
  readonly regex: RegExp;
}

function globPatternToRegexBody(pattern: string): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

function compileRule(rawLine: string): IgnoreRule | undefined {
  const trimmedEnd = rawLine.replace(/(?<!\\)\s+$/, "");
  if (trimmedEnd.length === 0 || trimmedEnd.startsWith("#")) {
    return undefined;
  }

  let body = trimmedEnd.replace(/^\\#/, "#").replace(/^\\!/, "!");
  let negated = false;
  if (trimmedEnd.startsWith("!")) {
    negated = true;
    body = trimmedEnd.slice(1);
  }

  if (body.length === 0) {
    return undefined;
  }

  let dirOnly = false;
  if (body.endsWith("/")) {
    dirOnly = true;
    body = body.slice(0, -1);
  }
  if (body.length === 0) {
    return undefined;
  }

  const anchored = body.startsWith("/");
  if (anchored) {
    body = body.slice(1);
  }

  const matchFullPath = anchored || body.includes("/");
  const regexBody = globPatternToRegexBody(body);
  const regex = matchFullPath ? new RegExp(`^${regexBody}(?:/.*)?$`) : new RegExp(`^${regexBody}$`);

  return {
    negated,
    dirOnly,
    matchFullPath,
    regex,
  };
}

function normalizeRelPath(relPosixPath: string): string {
  return relPosixPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function matchesRule(rule: IgnoreRule, normalizedPath: string, isDirectory: boolean): boolean {
  if (rule.dirOnly && !isDirectory) {
    // 若路径本身是文件，检查其任意祖先目录是否命中仅目录规则
    if (!rule.matchFullPath) {
      const segments = normalizedPath.split("/");
      for (let i = 0; i < segments.length - 1; i += 1) {
        const seg = segments[i] ?? "";
        if (rule.regex.test(seg)) {
          return true;
        }
      }
      return false;
    }
    return rule.regex.test(normalizedPath);
  }

  if (rule.matchFullPath) {
    return rule.regex.test(normalizedPath);
  }

  return normalizedPath.split("/").some((seg) => rule.regex.test(seg));
}

/**
 * 基于 `.gitignore` 模式行与默认忽略目录构造轻量忽略匹配器。
 */
export function createIgnoreMatcher(
  patterns: readonly string[],
  extraIgnoredDirs: readonly string[] = DEFAULT_IGNORED_DIRS,
): IgnoreMatcher {
  const defaultDirSet = new Set(extraIgnoredDirs);
  const rules: IgnoreRule[] = [];
  for (const line of patterns) {
    const rule = compileRule(line);
    if (rule !== undefined) {
      rules.push(rule);
    }
  }

  return {
    isIgnored(relPosixPath: string, isDirectory: boolean): boolean {
      const normalized = normalizeRelPath(relPosixPath);
      if (normalized.length === 0 || normalized === ".") {
        return false;
      }

      const segments = normalized.split("/");
      for (const seg of segments) {
        if (defaultDirSet.has(seg)) {
          return true;
        }
      }

      let ignored = false;
      for (const rule of rules) {
        if (matchesRule(rule, normalized, isDirectory)) {
          ignored = !rule.negated;
        }
      }
      return ignored;
    },
  };
}

/**
 * 从工作区根目录读取 `.gitignore` 并返回忽略匹配器；缺失 `.gitignore` 时仅应用默认忽略目录。
 */
export async function loadGitignoreMatcher(cwd: string): Promise<IgnoreMatcher> {
  try {
    const raw = await fs.readFile(path.join(cwd, ".gitignore"), "utf8");
    return createIgnoreMatcher(raw.split(/\r?\n/));
  } catch {
    return createIgnoreMatcher([]);
  }
}
