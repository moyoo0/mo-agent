/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "所有包内部严禁出现循环依赖。",
      from: { path: "^packages/" },
      to: { circular: true },
    },
    {
      name: "core-no-cli-or-ui-imports",
      severity: "error",
      comment: "@mo-agent/core 必须保持对 UI 和 CLI 的完全无感隔离。",
      from: { path: "^packages/core/" },
      to: { path: "^packages/cli/|^(react|ink|commander)(/|$)" },
    },
    {
      name: "core-shared-is-leaf",
      severity: "error",
      comment: "core/shared 为最底层叶子模块，禁止反向依赖上层核心子系统。",
      from: { path: "^packages/core/src/shared/" },
      to: { path: "^packages/core/src/(agent|providers|tools|security|context|session|mcp)/" },
    },
    {
      name: "core-subsystems-no-agent-import",
      severity: "error",
      comment: "核心子系统禁止反向依赖 core/agent，确保单向依赖流。",
      from: { path: "^packages/core/src/(providers|tools|security|context|session|mcp)/" },
      to: { path: "^packages/core/src/agent/" },
    },
    {
      name: "cli-no-core-deep-imports",
      severity: "error",
      comment: "packages/cli 只能通过 @mo-agent/core 公开入口导入，禁止深层路径引用。",
      from: { path: "^packages/cli/" },
      to: { path: "^packages/core/src/" },
    },
  ],
  options: {
    doNotFollow: {
      path: ["node_modules", "/dist/"],
    },
    exclude: {
      path: ["(^|/)node_modules/", "(^|/)dist/"],
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.base.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["types", "import", "node", "default"],
      mainFields: ["types", "module", "main"],
    },
  },
};
