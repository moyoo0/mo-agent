import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyFileMention,
  extractMentionQuery,
  filterFileSuggestions,
  scanWorkspaceFiles,
} from "./file-mention.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-mention-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("file-mention utilities", () => {
  it("scans workspace files while skipping ignored directories", async () => {
    const cwd = await makeTempDir();
    await fs.mkdir(path.join(cwd, "src"), { recursive: true });
    await fs.mkdir(path.join(cwd, "node_modules/pkg"), { recursive: true });
    await fs.writeFile(path.join(cwd, "src/index.ts"), "", "utf8");
    await fs.writeFile(path.join(cwd, "README.md"), "", "utf8");
    await fs.writeFile(path.join(cwd, "node_modules/pkg/a.js"), "", "utf8");

    const files = await scanWorkspaceFiles(cwd);
    expect(files).toEqual(["README.md", "src/index.ts"]);
  });

  it("extracts @query, filters suggestions, and applies completion cleanly", () => {
    expect(extractMentionQuery("检查 @src/ind")).toBe("src/ind");
    expect(extractMentionQuery("@")).toBe("");
    expect(extractMentionQuery("普通文本")).toBeUndefined();

    const candidates = filterFileSuggestions(
      ["README.md", "packages/core/src/index.ts", "src/app.ts"],
      "index",
    );
    expect(candidates).toEqual(["packages/core/src/index.ts"]);

    expect(applyFileMention("帮我看看 @ind", "packages/core/src/index.ts")).toBe(
      "帮我看看 @packages/core/src/index.ts ",
    );
  });
});
