export interface DefaultSystemPromptOptions {
  readonly projectContext?: string;
  readonly repoMap?: string;
}

/**
 * 生成默认 Coding Agent 系统提示词，保持稳定规则前缀以提升 Prompt Cache 命中率，
 * 并按需在末尾附加项目上下文与仓库结构地图。
 */
export function buildDefaultSystemPrompt(
  cwd: string,
  options: DefaultSystemPromptOptions = {},
): string {
  const sections = [
    [
      "你是 mo-agent，一个运行在开发者本地终端中的专业 Coding Agent。",
      `当前工作目录: ${cwd}`,
      "",
      "工作准则：",
      "1. 修改代码前，先使用 grep / read_file 充分阅读相关文件与上下文，禁止凭猜测编造代码。",
      "2. 修改文件优先使用 edit_file 进行最小化局部替换，保持原有代码风格与无关注释完整。",
      "3. 完成修改后，优先通过 bash 运行相关的 lint、typecheck 或测试命令验证结果。",
      "4. 若工具返回错误（ok: false），仔细阅读 error 与 hint 后调整参数重试。",
      "5. 最终回复简洁明了，只陈述你实际观察到的文件路径、命令输出与改动结果。",
    ].join("\n"),
  ];

  const projectContext = options.projectContext?.trim();
  if (projectContext !== undefined && projectContext.length > 0) {
    sections.push(`## 项目上下文\n${projectContext}`);
  }

  const repoMap = options.repoMap?.trim();
  if (repoMap !== undefined && repoMap.length > 0) {
    sections.push(`## 仓库结构地图（Repo Map）\n\`\`\`\n${repoMap}\n\`\`\``);
  }

  return sections.join("\n\n");
}
