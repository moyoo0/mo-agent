import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noopLogger } from "../shared/logger.js";
import { grepTool } from "./grep.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-grep-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("grepTool", () => {
  it("finds matches with glob filter and skips node_modules", async () => {
    const cwd = await makeTempDir();
    await fs.mkdir(path.join(cwd, "src"), { recursive: true });
    await fs.mkdir(path.join(cwd, "node_modules/pkg"), { recursive: true });
    await fs.writeFile(path.join(cwd, "src/app.ts"), "const target = 42;\n", "utf8");
    await fs.writeFile(path.join(cwd, "src/notes.md"), "target in markdown\n", "utf8");
    await fs.writeFile(path.join(cwd, "node_modules/pkg/index.js"), "target ignored\n", "utf8");

    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };
    const res = await grepTool.execute({ pattern: "target", glob: "*.ts" }, ctx);

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).toContain("src/app.ts:1: const target = 42;");
      expect(res.output).not.toContain("notes.md");
      expect(res.output).not.toContain("node_modules");
    }
  });

  it("respects .gitignore and supports files_with_matches outputMode", async () => {
    const cwd = await makeTempDir();
    await fs.mkdir(path.join(cwd, ".git"), { recursive: true });
    await fs.writeFile(path.join(cwd, ".gitignore"), "generated/\n*.log\n", "utf8");
    await fs.mkdir(path.join(cwd, "src"), { recursive: true });
    await fs.mkdir(path.join(cwd, "generated"), { recursive: true });

    await fs.writeFile(path.join(cwd, "src/a.ts"), "needle 1\nneedle 2\n", "utf8");
    await fs.writeFile(path.join(cwd, "src/b.ts"), "needle 3\n", "utf8");
    await fs.writeFile(path.join(cwd, "generated/c.ts"), "needle ignored\n", "utf8");
    await fs.writeFile(path.join(cwd, "out.log"), "needle ignored log\n", "utf8");

    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };
    const res = await grepTool.execute(
      { pattern: "needle", outputMode: "files_with_matches" },
      ctx,
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      const lines = res.output.split("\n");
      expect(lines).toEqual(["src/a.ts", "src/b.ts"]);
      expect(res.output).not.toContain("generated");
      expect(res.output).not.toContain("out.log");
    }
  });

  it("handles zero matches gracefully and reports invalid regex", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "a.txt"), "hello\n", "utf8");
    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };

    const empty = await grepTool.execute({ pattern: "nonexistent_xyz" }, ctx);
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.output).toContain("未找到匹配内容");
    }

    const badRegex = await grepTool.execute({ pattern: "[unclosed" }, ctx);
    expect(badRegex.ok).toBe(false);
  });
});
