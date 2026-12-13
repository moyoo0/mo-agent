import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

type FileSnapshot =
  | { readonly existed: true; readonly content: Buffer }
  | { readonly existed: false };

interface TurnSnapshotDraft {
  readonly label?: string;
  readonly files: Map<string, FileSnapshot>;
}

export type UndoResult =
  | {
      readonly ok: true;
      readonly restoredFiles: readonly string[];
      readonly deletedFiles: readonly string[];
      readonly label?: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

async function writeBufferAtomic(targetPath: string, content: Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${randomUUID()}.mo-undo-tmp`);
  await fs.writeFile(tmpPath, content);
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/**
 * 负责在 Agent 修改或创建文件前留存每轮轻量快照，支持 `/undo` 按轮次倒序原子回滚。
 */
export class CheckpointManager {
  private readonly stack: TurnSnapshotDraft[] = [];
  private activeTurn: TurnSnapshotDraft | undefined;

  beginTurn(label?: string): void {
    const draft: { label?: string; files: Map<string, FileSnapshot> } = {
      files: new Map(),
    };
    if (label !== undefined) {
      draft.label = label;
    }
    this.activeTurn = draft;
  }

  async captureFile(absolutePath: string): Promise<void> {
    if (this.activeTurn === undefined || this.activeTurn.files.has(absolutePath)) {
      return;
    }

    try {
      const content = await fs.readFile(absolutePath);
      this.activeTurn.files.set(absolutePath, { existed: true, content });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        this.activeTurn.files.set(absolutePath, { existed: false });
        return;
      }
      throw error;
    }
  }

  commitTurn(): void {
    if (this.activeTurn !== undefined && this.activeTurn.files.size > 0) {
      this.stack.push(this.activeTurn);
    }
    this.activeTurn = undefined;
  }

  getUndoDepth(): number {
    return this.stack.length;
  }

  clear(): void {
    this.stack.length = 0;
    this.activeTurn = undefined;
  }

  async undo(): Promise<UndoResult> {
    const latest = this.stack.pop();
    if (latest === undefined) {
      return {
        ok: false,
        reason: "当前没有可回滚的文件修改记录",
      };
    }

    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];

    for (const [absPath, snapshot] of latest.files.entries()) {
      if (snapshot.existed) {
        await writeBufferAtomic(absPath, snapshot.content);
        restoredFiles.push(absPath);
      } else {
        try {
          await fs.unlink(absPath);
          deletedFiles.push(absPath);
        } catch (error) {
          const err = error as NodeJS.ErrnoException;
          if (err.code !== "ENOENT") {
            throw error;
          }
        }
      }
    }

    const result: {
      ok: true;
      restoredFiles: readonly string[];
      deletedFiles: readonly string[];
      label?: string;
    } = {
      ok: true,
      restoredFiles,
      deletedFiles,
    };
    if (latest.label !== undefined) {
      result.label = latest.label;
    }
    return result;
  }
}
