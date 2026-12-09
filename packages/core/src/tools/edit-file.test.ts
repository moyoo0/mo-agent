import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noopLogger } from "../shared/logger.js";
import { editFileTool } from "./edit-file.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-edit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("editFileTool", () => {
  it("creates a new file with nested directories when oldText is empty", async () => {
    const cwd = await makeTempDir();
    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };

    const res = await editFileTool.execute(
      { path: "src/hello.ts", oldText: "", newText: "export const x = 1;\n" },
      ctx,
    );

    expect(res.ok).toBe(true);
    const written = await fs.readFile(path.join(cwd, "src/hello.ts"), "utf8");
    expect(written).toBe("export const x = 1;\n");
  });

  it("performs surgical replacement and preserves CRLF line endings", async () => {
    const cwd = await makeTempDir();
    const filePath = path.join(cwd, "win.txt");
    await fs.writeFile(filePath, "line1\r\noldValue\r\nline3\r\n", "utf8");
    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };

    const res = await editFileTool.execute(
      { path: "win.txt", oldText: "oldValue", newText: "newValue" },
      ctx,
    );

    expect(res.ok).toBe(true);
    const updated = await fs.readFile(filePath, "utf8");
    expect(updated).toBe("line1\r\nnewValue\r\nline3\r\n");
  });

  it("rejects ambiguous matches unless replaceAll is true", async () => {
    const cwd = await makeTempDir();
    const filePath = path.join(cwd, "dup.txt");
    await fs.writeFile(filePath, "foo\nbar\nfoo\n", "utf8");
    const ctx = { cwd, signal: new AbortController().signal, logger: noopLogger };

    const ambiguous = await editFileTool.execute(
      { path: "dup.txt", oldText: "foo", newText: "baz" },
      ctx,
    );
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.error).toContain("2 处匹配");
    }

    const replaceAll = await editFileTool.execute(
      { path: "dup.txt", oldText: "foo", newText: "baz", replaceAll: true },
      ctx,
    );
    expect(replaceAll.ok).toBe(true);
    const updated = await fs.readFile(filePath, "utf8");
    expect(updated).toBe("baz\nbar\nbaz\n");
  });
});
