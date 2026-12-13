import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createIgnoreMatcher, loadGitignoreMatcher } from "./ignore.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-ignore-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("ignore matcher", () => {
  it("ignores default directories at any nesting depth", () => {
    const matcher = createIgnoreMatcher([]);
    expect(matcher.isIgnored("node_modules", true)).toBe(true);
    expect(matcher.isIgnored("packages/core/dist/index.js", false)).toBe(true);
    expect(matcher.isIgnored(".git/config", false)).toBe(true);
    expect(matcher.isIgnored("src/index.ts", false)).toBe(false);
  });

  it("supports wildcards, dir-only, anchored paths, comments, and negation", () => {
    const matcher = createIgnoreMatcher([
      "# 注释行",
      "",
      "*.log",
      "!important.log",
      "build/",
      "/root-only.txt",
      "tmp/**/*.cache",
    ]);

    expect(matcher.isIgnored("app.log", false)).toBe(true);
    expect(matcher.isIgnored("logs/debug.log", false)).toBe(true);
    expect(matcher.isIgnored("important.log", false)).toBe(false);

    expect(matcher.isIgnored("build", false)).toBe(false);
    expect(matcher.isIgnored("build", true)).toBe(true);
    expect(matcher.isIgnored("build/output.js", false)).toBe(true);

    expect(matcher.isIgnored("root-only.txt", false)).toBe(true);
    expect(matcher.isIgnored("nested/root-only.txt", false)).toBe(false);

    expect(matcher.isIgnored("tmp/a/b/item.cache", false)).toBe(true);
    expect(matcher.isIgnored("src/main.ts", false)).toBe(false);
  });

  it("loads .gitignore from cwd and degrades cleanly when missing", async () => {
    const cwd = await makeTempDir();
    const emptyMatcher = await loadGitignoreMatcher(cwd);
    expect(emptyMatcher.isIgnored("secret.env", false)).toBe(false);
    expect(emptyMatcher.isIgnored("node_modules/a.js", false)).toBe(true);

    await fs.writeFile(path.join(cwd, ".gitignore"), "*.env\ncustom_out/\n", "utf8");
    const loaded = await loadGitignoreMatcher(cwd);
    expect(loaded.isIgnored("secret.env", false)).toBe(true);
    expect(loaded.isIgnored("custom_out/data.json", false)).toBe(true);
    expect(loaded.isIgnored("src/app.ts", false)).toBe(false);
  });
});
