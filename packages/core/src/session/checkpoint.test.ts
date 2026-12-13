import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CheckpointManager } from "./checkpoint.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-ckpt-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("CheckpointManager", () => {
  it("restores modified files and deletes newly created files on undo", async () => {
    const dir = await makeTempDir();
    const existingFile = path.join(dir, "existing.txt");
    const createdFile = path.join(dir, "created.txt");
    await fs.writeFile(existingFile, "v1", "utf8");

    const ckpt = new CheckpointManager();
    ckpt.beginTurn("turn 1");

    // 同一轮对同一文件多次快照应保留首次写前状态 v1
    await ckpt.captureFile(existingFile);
    await fs.writeFile(existingFile, "v2", "utf8");
    await ckpt.captureFile(existingFile);
    await fs.writeFile(existingFile, "v3", "utf8");

    await ckpt.captureFile(createdFile);
    await fs.writeFile(createdFile, "new file", "utf8");
    ckpt.commitTurn();

    expect(ckpt.getUndoDepth()).toBe(1);

    const undoRes = await ckpt.undo();
    expect(undoRes.ok).toBe(true);
    if (undoRes.ok) {
      expect(undoRes.restoredFiles).toEqual([existingFile]);
      expect(undoRes.deletedFiles).toEqual([createdFile]);
      expect(undoRes.label).toBe("turn 1");
    }

    expect(await fs.readFile(existingFile, "utf8")).toBe("v1");
    await expect(fs.stat(createdFile)).rejects.toThrow();
    expect(ckpt.getUndoDepth()).toBe(0);

    const emptyUndo = await ckpt.undo();
    expect(emptyUndo.ok).toBe(false);
  });
});
