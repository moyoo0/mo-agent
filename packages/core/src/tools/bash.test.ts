import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentError } from "../shared/errors.js";
import { noopLogger } from "../shared/logger.js";
import { bashTool } from "./bash.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-bash-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("bashTool", () => {
  it("runs command in cwd and returns stdout on exit code 0", async () => {
    const cwd = await makeTempDir();
    const res = await bashTool.execute(
      { command: "echo hello-mo-agent" },
      { cwd, signal: new AbortController().signal, logger: noopLogger },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).toBe("hello-mo-agent");
    }
  });

  it("returns recoverable failure with captured output on non-zero exit", async () => {
    const cwd = await makeTempDir();
    const res = await bashTool.execute(
      { command: "echo fail-detail >&2; exit 2" },
      { cwd, signal: new AbortController().signal, logger: noopLogger },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("退出码 2");
      expect(res.hint).toContain("fail-detail");
    }
  });

  it("returns timeout error when command exceeds timeoutMs", async () => {
    const cwd = await makeTempDir();
    const res = await bashTool.execute(
      { command: "sleep 2", timeoutMs: 100 },
      { cwd, signal: new AbortController().signal, logger: noopLogger },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("超时");
    }
  });

  it("injects non-interactive PAGER and CI environment variables", async () => {
    const cwd = await makeTempDir();
    const res = await bashTool.execute(
      { command: 'printf "%s|%s|%s" "$CI" "$PAGER" "$GIT_TERMINAL_PROMPT"' },
      { cwd, signal: new AbortController().signal, logger: noopLogger },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.output).toBe("true|cat|0");
    }
  });

  it("rejects with AgentError ABORTED when AbortSignal fires", async () => {
    const cwd = await makeTempDir();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);

    await expect(
      bashTool.execute(
        { command: "sleep 2" },
        { cwd, signal: controller.signal, logger: noopLogger },
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof AgentError && err.code === "ABORTED");
  });
});
