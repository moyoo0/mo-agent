import { bashTool } from "./bash.js";
import { editFileTool } from "./edit-file.js";
import { grepTool } from "./grep.js";
import { readFileTool } from "./read-file.js";
import { ToolRegistry } from "./tool.js";

/** 创建包含 M1 核心四件套工具（`read_file` / `edit_file` / `grep` / `bash`）的默认注册表。 */
export function createBuiltinToolRegistry(): ToolRegistry {
  return new ToolRegistry()
    .register(readFileTool)
    .register(editFileTool)
    .register(grepTool)
    .register(bashTool);
}
