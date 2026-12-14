import { spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AgentError } from "../shared/errors.js";
import { type IgnoreMatcher, loadGitignoreMatcher } from "../shared/ignore.js";
import { resolveSafePathReal, truncateOutput } from "./path-utils.js";
import type { Tool } from "./tool.js";

const DEFAULT_MAX_RESULTS = 100;
const MAX_ALLOWED_RESULTS = 500;
const MAX_OUTPUT_CHARS = 16_000;
const MAX_RG_STDOUT_BYTES = 256 * 1024;

export type GrepOutputMode = "content" | "files_with_matches";

export const GrepInputSchema = z.object({
  pattern: z.string().min(1).describe("正则表达式搜索模式"),
  path: z.string().optional().describe("限定搜索的子目录或文件路径（默认当前工作区）"),
  glob: z.string().optional().describe("文件名过滤通配模式，例如 *.ts"),
  maxResults: z.number().int().positive().max(MAX_ALLOWED_RESULTS).optional(),
  outputMode: z
    .enum(["content", "files_with_matches"])
    .optional()
    .describe("输出模式：content（默认，返回匹配行）或 files_with_matches（仅返回匹配文件路径）"),
});

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, ".");
  return new RegExp(`(^|/)${escaped}$`);
}

async function runRipgrep(
  cwd: string,
  targetPath: string,
  pattern: string,
  glob: string | undefined,
  maxResults: number,
  outputMode: GrepOutputMode,
  signal: AbortSignal,
): Promise<
  | { readonly available: true; readonly matches: string[]; readonly error?: string }
  | { readonly available: false }
> {
  return new Promise((resolve, reject) => {
    const args =
      outputMode === "files_with_matches"
        ? ["--files-with-matches", "--color", "never"]
        : ["--line-number", "--no-heading", "--color", "never", "--max-count", String(maxResults)];

    if (glob !== undefined && glob.length > 0) {
      args.push("--glob", glob);
    }
    args.push("--", pattern, targetPath);

    const child = spawn("rg", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let newlineCount = 0;
    let stderr = "";
    let settled = false;
    let earlyStopped = false;

    const onAbort = () => {
      child.kill("SIGTERM");
    };
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (earlyStopped) {
        return;
      }
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
      for (const byte of chunk) {
        if (byte === 10) {
          newlineCount += 1;
        }
      }
      if (stdoutBytes >= MAX_RG_STDOUT_BYTES || newlineCount >= maxResults * 2) {
        earlyStopped = true;
        child.kill("SIGTERM");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      signal.removeEventListener("abort", onAbort);
      if (settled) {
        return;
      }
      settled = true;
      if (err.code === "ENOENT") {
        resolve({ available: false });
        return;
      }
      reject(err);
    });

    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      if (settled) {
        return;
      }
      settled = true;
      if (signal.aborted) {
        reject(new AgentError("ABORTED", "grep execution aborted"));
        return;
      }
      if (!earlyStopped && code === 2) {
        resolve({ available: true, matches: [], error: stderr.trim() || "ripgrep 执行错误" });
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const lines = stdout
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .slice(0, maxResults);
      resolve({ available: true, matches: lines });
    });
  });
}

async function searchNodeFallback(
  cwd: string,
  targetAbsPath: string,
  regex: RegExp,
  globRegex: RegExp | undefined,
  maxResults: number,
  outputMode: GrepOutputMode,
  matcher: IgnoreMatcher,
  signal: AbortSignal,
): Promise<string[]> {
  const matches: string[] = [];

  async function scanFile(filePath: string): Promise<void> {
    if (signal.aborted) {
      throw new AgentError("ABORTED", "grep execution aborted");
    }
    if (matches.length >= maxResults) {
      return;
    }

    const relPath = path.relative(cwd, filePath).split(path.sep).join("/");
    if (globRegex !== undefined && !globRegex.test(relPath)) {
      return;
    }

    const buf = await fs.readFile(filePath);
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) {
      return;
    }

    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      regex.lastIndex = 0;
      if (regex.test(line)) {
        if (outputMode === "files_with_matches") {
          matches.push(relPath);
          return;
        }
        matches.push(`${relPath}:${i + 1}: ${line}`);
        if (matches.length >= maxResults) {
          return;
        }
      }
    }
  }

  async function walk(currentPath: string): Promise<void> {
    if (signal.aborted) {
      throw new AgentError("ABORTED", "grep execution aborted");
    }
    if (matches.length >= maxResults) {
      return;
    }

    const stats = await fs.stat(currentPath);
    if (stats.isFile()) {
      await scanFile(currentPath);
      return;
    }

    const entries = (await fs.readdir(currentPath, { withFileTypes: true })) as Dirent[];
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (matches.length >= maxResults) {
        return;
      }
      const childAbs = path.join(currentPath, entry.name);
      const relPosix = path.relative(cwd, childAbs).split(path.sep).join("/");
      const isDir = entry.isDirectory();
      if (matcher.isIgnored(relPosix, isDir)) {
        continue;
      }
      if (isDir || entry.isFile()) {
        await walk(childAbs);
      }
    }
  }

  await walk(targetAbsPath);
  return matches;
}

/** 在工作区内按正则检索文本内容，优先调用 `rg`（支持早停与字节封顶），缺失时自动降级为遵循 `.gitignore` 的纯 Node 遍历搜索。 */
export const grepTool: Tool<typeof GrepInputSchema> = {
  name: "grep",
  description:
    "使用正则表达式检索工作区文件内容（自动遵守 .gitignore），支持返回匹配行（content）或仅返回匹配文件路径（files_with_matches）。",
  permissionLevel: "read",
  inputSchema: GrepInputSchema,
  async execute(input, ctx) {
    if (ctx.signal.aborted) {
      throw new AgentError("ABORTED", "grep execution aborted");
    }

    let compiledRegex: RegExp;
    try {
      compiledRegex = new RegExp(input.pattern);
    } catch (error) {
      return {
        ok: false,
        error: `无效的正则表达式 "${input.pattern}": ${error instanceof Error ? error.message : String(error)}`,
        hint: "请检查正则转义或括号是否成对。",
      };
    }

    const targetSubpath = input.path ?? ".";
    const resolved = await resolveSafePathReal(ctx.cwd, targetSubpath);
    if (!resolved.ok) {
      return {
        ok: false,
        error: resolved.error,
        hint: "请将搜索路径限定在当前工作区内。",
      };
    }

    try {
      await fs.stat(resolved.absolutePath);
    } catch {
      return {
        ok: false,
        error: `搜索路径不存在: ${targetSubpath}`,
        hint: "请核对目录或文件路径是否存在。",
      };
    }

    const realCwd = await fs.realpath(path.resolve(ctx.cwd)).catch(() => path.resolve(ctx.cwd));
    const maxResults = input.maxResults ?? DEFAULT_MAX_RESULTS;
    const outputMode: GrepOutputMode = input.outputMode ?? "content";
    const relTarget = path.relative(realCwd, resolved.absolutePath) || ".";

    const rgResult = await runRipgrep(
      realCwd,
      relTarget,
      input.pattern,
      input.glob,
      maxResults,
      outputMode,
      ctx.signal,
    );

    let matches: string[];
    let backend = "ripgrep";

    if (rgResult.available) {
      if (rgResult.error !== undefined) {
        return {
          ok: false,
          error: rgResult.error,
          hint: "请调整正则表达式或 glob 参数后重试。",
        };
      }
      matches = rgResult.matches;
    } else {
      backend = "node-fallback";
      const matcher = await loadGitignoreMatcher(realCwd);
      const globRegex =
        input.glob !== undefined && input.glob.length > 0 ? globToRegex(input.glob) : undefined;
      matches = await searchNodeFallback(
        realCwd,
        resolved.absolutePath,
        compiledRegex,
        globRegex,
        maxResults,
        outputMode,
        matcher,
        ctx.signal,
      );
    }

    if (matches.length === 0) {
      return {
        ok: true,
        output: "未找到匹配内容",
        metadata: { count: 0, backend, outputMode },
      };
    }

    return {
      ok: true,
      output: truncateOutput(matches.join("\n"), MAX_OUTPUT_CHARS),
      metadata: { count: matches.length, backend, outputMode },
    };
  },
};
