import { CommanderError } from "commander";
import { describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./program.js";

function createTestHarness(env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const program = createProgram({
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    env,
  });
  program.exitOverride();
  return { program, out, err };
}

describe("mo-agent CLI", () => {
  it("prints CLI version on --version", async () => {
    const { program, out } = createTestHarness();

    await expect(program.parseAsync(["node", "mo-agent", "--version"])).rejects.toThrowError(
      CommanderError,
    );
    expect(out.join("\n")).toContain(CLI_VERSION);
  });

  it("prints M0 scaffold status on default command", async () => {
    const { program, out } = createTestHarness();

    await program.parseAsync(["node", "mo-agent"]);
    expect(out.join("\n")).toContain(`mo-agent v${CLI_VERSION}`);
    expect(out.join("\n")).toContain("mo-agent doctor");
  });

  it("reports missing API key hint in doctor when unset", async () => {
    const { program, out } = createTestHarness({});

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("https://api.deepseek.com/v1");
    expect(text).toContain("deepseek-chat");
    expect(text).toContain("未配置 — 请设置 DEEPSEEK_API_KEY 或 MO_AGENT_API_KEY");
  });

  it("redacts API key in doctor output and never leaks full secret", async () => {
    const secret = "sk-deepseek-supersecret-9876";
    const { program, out } = createTestHarness({ DEEPSEEK_API_KEY: secret });

    await program.parseAsync(["node", "mo-agent", "doctor"]);
    const text = out.join("\n");
    expect(text).toContain("已配置 (sk-d...9876)");
    expect(text).not.toContain(secret);
  });
});
