import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { formatProjectContext, loadProjectContext } from "./project-context.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-projctx-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("project-context", () => {
  it("prefers AGENTS.md over CLAUDE.md, falls back to CLAUDE.md, and truncates safely", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "CLAUDE.md"), "claude rule", "utf8");
    const fallback = await loadProjectContext(cwd, { includeGit: false });
    expect(fallback.instructionFile).toBe("CLAUDE.md");
    expect(fallback.instructionContent).toBe("claude rule");

    await fs.writeFile(path.join(cwd, "AGENTS.md"), "A".repeat(120), "utf8");
    const preferred = await loadProjectContext(cwd, {
      includeGit: false,
      maxInstructionChars: 50,
    });
    expect(preferred.instructionFile).toBe("AGENTS.md");
    expect(preferred.instructionTruncated).toBe(true);
    expect(preferred.instructionContent).toContain("内容已截断");

    const formatted = formatProjectContext(preferred);
    expect(formatted).toContain("项目开发规范 (AGENTS.md)");
  });

  it("collects git branch and dirty file count when inside a git repo", async () => {
    const cwd = await makeTempDir();
    await execFileAsync("git", ["init", "-b", "main"], { cwd });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd });
    await fs.writeFile(path.join(cwd, "README.md"), "# test\n", "utf8");
    await execFileAsync("git", ["add", "README.md"], { cwd });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd });
    await fs.writeFile(path.join(cwd, "dirty.txt"), "untracked", "utf8");

    const info = await loadProjectContext(cwd);
    expect(info.git?.branch).toBe("main");
    expect(info.git?.dirtyFiles).toBe(1);
    expect(info.git?.recentCommits[0]).toContain("init");

    const text = formatProjectContext(info);
    expect(text).toContain("当前分支: main");
    expect(text).toContain("工作区变更文件数: 1");
  });

  it("returns empty formatted string when directory has neither instructions nor git", async () => {
    const cwd = await makeTempDir();
    const info = await loadProjectContext(cwd);
    expect(info.instructionFile).toBeUndefined();
    expect(formatProjectContext(info)).toBe("");
  });
});
