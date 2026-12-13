import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_INSTRUCTION_CHARS = 6_000;
const GIT_TIMEOUT_MS = 3_000;
const INSTRUCTION_CANDIDATES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface GitContextSummary {
  readonly branch: string;
  readonly dirtyFiles: number;
  readonly recentCommits: readonly string[];
}

export interface ProjectContextInfo {
  readonly instructionFile?: string;
  readonly instructionContent?: string;
  readonly instructionTruncated?: boolean;
  readonly git?: GitContextSummary;
}

export interface LoadProjectContextOptions {
  readonly maxInstructionChars?: number;
  readonly includeGit?: boolean;
}

async function runGitCommand(cwd: string, args: readonly string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function loadGitSummary(cwd: string): Promise<GitContextSummary | undefined> {
  const branch = await runGitCommand(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch === undefined || branch.length === 0) {
    return undefined;
  }

  const [statusOut, logOut] = await Promise.all([
    runGitCommand(cwd, ["status", "--porcelain"]),
    runGitCommand(cwd, ["log", "-n", "3", "--oneline"]),
  ]);

  const dirtyFiles =
    statusOut === undefined || statusOut.length === 0
      ? 0
      : statusOut.split(/\r?\n/).filter((l) => l.trim().length > 0).length;

  const recentCommits =
    logOut === undefined || logOut.length === 0
      ? []
      : logOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0);

  return {
    branch,
    dirtyFiles,
    recentCommits,
  };
}

/**
 * 自动发现项目规范文档（`AGENTS.md` 优先，其次 `CLAUDE.md`）并采集轻量 Git 仓库状态摘要。
 */
export async function loadProjectContext(
  cwd: string,
  options: LoadProjectContextOptions = {},
): Promise<ProjectContextInfo> {
  const maxChars = options.maxInstructionChars ?? DEFAULT_MAX_INSTRUCTION_CHARS;
  const includeGit = options.includeGit ?? true;

  let instructionFile: string | undefined;
  let instructionContent: string | undefined;
  let instructionTruncated: boolean | undefined;

  for (const candidate of INSTRUCTION_CANDIDATES) {
    try {
      const raw = await fs.readFile(path.join(cwd, candidate), "utf8");
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        continue;
      }
      instructionFile = candidate;
      if (trimmed.length > maxChars) {
        instructionContent = `${trimmed.slice(0, maxChars)}\n\n...(内容已截断，完整规范请阅读 ${candidate})`;
        instructionTruncated = true;
      } else {
        instructionContent = trimmed;
        instructionTruncated = false;
      }
      break;
    } catch {
      // 文件不存在或不可读时继续尝试下一个候选规范文件
    }
  }

  const git = includeGit ? await loadGitSummary(cwd) : undefined;

  const info: {
    instructionFile?: string;
    instructionContent?: string;
    instructionTruncated?: boolean;
    git?: GitContextSummary;
  } = {};

  if (instructionFile !== undefined) {
    info.instructionFile = instructionFile;
  }
  if (instructionContent !== undefined) {
    info.instructionContent = instructionContent;
  }
  if (instructionTruncated !== undefined) {
    info.instructionTruncated = instructionTruncated;
  }
  if (git !== undefined) {
    info.git = git;
  }
  return info;
}

/**
 * 将项目上下文信息格式化为简洁且确定性的系统提示词片段；无有效信息时返回空字符串。
 */
export function formatProjectContext(info: ProjectContextInfo): string {
  const sections: string[] = [];

  if (info.git !== undefined) {
    const gitLines = [
      "### Git 仓库状态",
      `- 当前分支: ${info.git.branch}`,
      `- 工作区变更文件数: ${info.git.dirtyFiles}`,
    ];
    if (info.git.recentCommits.length > 0) {
      gitLines.push("- 最近提交:");
      for (const commit of info.git.recentCommits) {
        gitLines.push(`  - ${commit}`);
      }
    }
    sections.push(gitLines.join("\n"));
  }

  if (info.instructionFile !== undefined && info.instructionContent !== undefined) {
    sections.push(`### 项目开发规范 (${info.instructionFile})\n${info.instructionContent}`);
  }

  return sections.join("\n\n");
}
