import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeEditDiffPreview } from "./diff-preview.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-diff-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("computeEditDiffPreview", () => {
  it("generates unified diff lines for an existing file replacement", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, "demo.ts"), "const a = 1;\nconst b = 2;\n", "utf8");

    const diff = await computeEditDiffPreview(cwd, {
      path: "demo.ts",
      oldText: "const b = 2;",
      newText: "const b = 42;",
    });

    expect(diff).toBeDefined();
    expect(diff?.some((l) => l.type === "del" && l.text === "-const b = 2;")).toBe(true);
    expect(diff?.some((l) => l.type === "add" && l.text === "+const b = 42;")).toBe(true);
  });

  it("generates creation diff when file does not exist and oldText is empty", async () => {
    const cwd = await makeTempDir();
    const diff = await computeEditDiffPreview(cwd, {
      path: "fresh.txt",
      oldText: "",
      newText: "line1\nline2\n",
    });

    expect(diff).toBeDefined();
    expect(diff?.[0]?.text).toBe("--- /dev/null");
    expect(diff?.some((l) => l.type === "add" && l.text === "+line1")).toBe(true);
  });
});
