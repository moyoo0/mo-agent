import { AgentError } from "@mo-agent/core";
import { createProgram } from "./commands/program.js";

async function main(): Promise<void> {
  const program = createProgram();
  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  if (error instanceof AgentError) {
    process.stderr.write(`错误 [${error.code}]: ${error.message}\n`);
  } else if (error instanceof Error) {
    process.stderr.write(`错误: ${error.message}\n`);
  } else {
    process.stderr.write("发生未知致命错误\n");
  }
  process.exitCode = 1;
});
