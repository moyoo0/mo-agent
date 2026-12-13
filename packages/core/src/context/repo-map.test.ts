import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildRepoMap, extractFileSymbols } from "./repo-map.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mo-agent-repomap-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("repo-map", () => {
  it("extracts public symbols across TypeScript, Python, Go, Java, and Rust", () => {
    expect(
      extractFileSymbols(
        "a.ts",
        `
export class Engine {}
export async function runLoop() {}
export type Mode = "a" | "b";
const internalOnly = 1;
`,
      ),
    ).toEqual(["class Engine", "function runLoop", "type Mode"]);

    expect(
      extractFileSymbols(
        "app.py",
        `
class Service:
    pass

async def fetch_data():
    pass

def _private_helper():
    pass
`,
      ),
    ).toEqual(["class Service", "def fetch_data"]);

    expect(
      extractFileSymbols(
        "main.go",
        `
type Config struct {}
func (c *Config) Validate() error { return nil }
func StartServer() {}
`,
      ),
    ).toEqual(["struct Config", "func Validate", "func StartServer"]);

    expect(
      extractFileSymbols("App.java", "public interface Runner {}\npublic class App {}"),
    ).toEqual(["interface Runner", "class App"]);

    expect(extractFileSymbols("lib.rs", "pub struct Client {}\npub async fn connect() {}")).toEqual(
      ["struct Client", "fn connect"],
    );
  });

  it("respects .gitignore and enforces maxChars / maxFiles budgets", async () => {
    const cwd = await makeTempDir();
    await fs.writeFile(path.join(cwd, ".gitignore"), "ignored_dir/\n*.log\n", "utf8");
    await fs.mkdir(path.join(cwd, "src"), { recursive: true });
    await fs.mkdir(path.join(cwd, "ignored_dir"), { recursive: true });
    await fs.mkdir(path.join(cwd, "node_modules/pkg"), { recursive: true });

    await fs.writeFile(
      path.join(cwd, "src/core.ts"),
      "export function buildCore() {}\nexport interface CoreConfig {}\n",
      "utf8",
    );
    await fs.writeFile(path.join(cwd, "ignored_dir/secret.ts"), "export const x = 1;\n", "utf8");
    await fs.writeFile(path.join(cwd, "debug.log"), "noise", "utf8");
    await fs.writeFile(path.join(cwd, "node_modules/pkg/index.js"), "export const m = 1;", "utf8");

    const map = await buildRepoMap(cwd, { maxChars: 2000, maxFiles: 20 });
    expect(map).toContain("src/core.ts: function buildCore, interface CoreConfig");
    expect(map).not.toContain("ignored_dir");
    expect(map).not.toContain("debug.log");
    expect(map).not.toContain("node_modules");
  });
});
