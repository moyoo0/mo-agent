import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noopLogger } from "../shared/logger.js";
import { readFileTool } from "./read-file.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-read-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("readFileTool", () => {
  it("reads a line range with 1-based line numbers", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "sample.txt"), "alpha\nbeta\ngamma\ndelta\n", "utf8");

    const res = await readFileTool.execute(
      { path: "sample.txt", startLine: 2, endLine: 3 },
      { cwd, signal: new AbortController().signal, logger: noopLogger },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).toContain("第 2-3 行（共 5 行）");
      expect(res.output).toContain("2: beta");
      expect(res.output).toContain("3: gamma");
      expect(res.output).not.toContain("alpha");
    }
  });

  it("returns recoverable errors for missing, binary, or out-of-workspace paths", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "bin.dat"), Buffer.from([0x41, 0x00, 0x42]));
    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };

    const missing = await readFileTool.execute({ path: "nope.txt" }, ctx);
    expect(missing.ok).toBe(false);

    const binary = await readFileTool.execute({ path: "bin.dat" }, ctx);
    expect(binary.ok).toBe(false);
    if (!binary.ok) {
      expect(binary.error).toContain("二进制");
    }

    const escaped = await readFileTool.execute({ path: "../outside.txt" }, ctx);
    expect(escaped.ok).toBe(false);
    if (!escaped.ok) {
      expect(escaped.error).toContain("越界");
    }

    const outsideDir = await makeTempDir();
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await fs.writeFile(outsideSecret, "top-secret", "utf8");
    await fs.symlink(outsideSecret, path.join(cwd, "escape-link.txt"));

    const symlinkEscape = await readFileTool.execute({ path: "escape-link.txt" }, ctx);
    expect(symlinkEscape.ok).toBe(false);
    if (!symlinkEscape.ok) {
      expect(symlinkEscape.error).toContain("符号链接越界");
    }
  });
});
