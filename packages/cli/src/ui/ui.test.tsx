import { PassThrough } from "node:stream";
import { render } from "ink";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { DiffView } from "./components/DiffView.js";
import { HeaderBar } from "./components/HeaderBar.js";
import { ModelPicker } from "./components/ModelPicker.js";
import { SessionPicker } from "./components/SessionPicker.js";
import { ToolCard } from "./components/ToolCard.js";
import { EMPTY_USAGE } from "./cost.js";
import { getRecommendedModels } from "./models.js";

function renderToText(element: ReactNode, columns = 100): string {
  const stream = new PassThrough() as PassThrough & {
    columns: number;
    rows: number;
    isTTY: boolean;
  };
  stream.columns = columns;
  stream.rows = 30;
  stream.isTTY = false;

  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean;
    setRawMode: (mode: boolean) => void;
    ref: () => void;
    unref: () => void;
  };
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  stdin.ref = () => {};
  stdin.unref = () => {};

  const chunks: string[] = [];
  stream.on("data", (buf: Buffer) => {
    chunks.push(buf.toString("utf8"));
  });

  const instance = render(element, {
    stdout: stream as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    patchConsole: false,
  });
  instance.unmount();
  stdin.end();

  return chunks.join("");
}

describe("Ink UI components", () => {
  it("renders HeaderBar with model, session id, and token count", () => {
    const out = renderToText(
      <HeaderBar
        model="glm-5"
        sessionId="20261213-120000-abcdef"
        cwd="/tmp/mo-agent"
        usage={{ ...EMPTY_USAGE, inputTokens: 1200, outputTokens: 300, turns: 1 }}
        autoApprove={true}
        contextUsageRatio={0.42}
      />,
    );

    expect(out).toContain("mo-agent");
    expect(out).toContain("glm-5");
    expect(out).toContain("auto-yes");
    expect(out).toContain("Ctx:42%");
    expect(out).toContain("Tokens:1500");
  });

  it("renders DiffView additions, deletions, and ToolCard status", () => {
    const diffOut = renderToText(
      <DiffView
        lines={[
          { type: "header", text: "--- a/a.ts" },
          { type: "hunk", text: "@@ -1,1 +1,1 @@" },
          { type: "del", text: "-old" },
          { type: "add", text: "+new" },
        ]}
      />,
    );
    expect(diffOut).toContain("-old");
    expect(diffOut).toContain("+new");

    const cardOut = renderToText(
      <ToolCard
        item={{
          callId: "c1",
          toolName: "read_file",
          inputPreview: "path=package.json",
          status: "ok",
          durationMs: 4,
        }}
      />,
    );
    expect(cardOut).toContain("✓");
    expect(cardOut).toContain("read_file");
    expect(cardOut).toContain("4ms");
  });

  it("renders ModelPicker with current model marker and shortcuts", () => {
    const models = getRecommendedModels(
      "anthropic",
      "https://open.bigmodel.cn/api/anthropic",
      "glm-5",
    );
    const out = renderToText(
      <ModelPicker models={models} currentModel="glm-5" onSelect={() => {}} onCancel={() => {}} />,
    );

    expect(out).toContain("选择要切换的模型");
    expect(out).toContain("glm-5");
    expect(out).toContain("(当前)");
    expect(out).toContain("glm-4.7");
    expect(out).toContain("[Enter] 确认切换");
  });

  it("renders SessionPicker with current marker, preview, and empty state", () => {
    const out = renderToText(
      <SessionPicker
        sessions={[
          {
            sessionId: "20261214-140000-aa11bb",
            cwd: "/tmp/proj",
            model: "glm-5",
            provider: "anthropic",
            createdAt: "2026-12-14T06:00:00.000Z",
            updatedAt: "2026-12-14T06:10:00.000Z",
            messageCount: 6,
            preview: "排查认证拦截问题",
          },
          {
            sessionId: "20261213-120000-cc22dd",
            cwd: "/tmp/proj",
            model: "deepseek-chat",
            provider: "openai-compatible",
            createdAt: "2026-12-13T04:00:00.000Z",
            updatedAt: "2026-12-13T04:05:00.000Z",
            messageCount: 2,
            preview: "总结仓库结构",
          },
        ]}
        currentSessionId="20261214-140000-aa11bb"
        onSelect={() => {}}
        onCancel={() => {}}
        onRegenerate={() => {}}
      />,
    );

    expect(out).toContain("选择要切换的历史会话");
    expect(out).toContain("20261214-140000-aa11bb");
    expect(out).toContain("(当前)");
    expect(out).toContain("6条");
    expect(out).toContain("排查认证拦截问题");
    expect(out).toContain("[r] 重算摘要");
    expect(out).toContain("[Enter] 确认切换");

    const emptyOut = renderToText(
      <SessionPicker
        sessions={[]}
        currentSessionId="20261214-140000-aa11bb"
        onSelect={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(emptyOut).toContain("暂无已保存的历史会话");
  });

  it("keeps each SessionPicker entry on a single aligned row in narrow terminals with long CJK summaries", () => {
    const out = renderToText(
      <SessionPicker
        sessions={[
          {
            sessionId: "20261213-220019-ae57a5",
            cwd: "/tmp/proj",
            model: "glm-5",
            provider: "anthropic",
            createdAt: "2026-12-13T14:00:00.000Z",
            updatedAt: "2026-12-13T14:00:00.000Z",
            messageCount: 5,
            preview:
              "介绍了mo-agent代码助手在AeroSimWorkbench仓库中的读改代码、执行命令和自动测试能力并给出详细例子",
          },
          {
            sessionId: "20261213-161407-33b696",
            cwd: "/tmp/proj",
            model: "glm-5",
            provider: "anthropic",
            createdAt: "2026-12-13T08:14:00.000Z",
            updatedAt: "2026-12-13T08:17:00.000Z",
            messageCount: 12,
            preview: "用户误用斜杠命令后，查询了目录结构并在当前目录创建了 notes.txt 文件。",
          },
        ]}
        currentSessionId="20261213-220019-ae57a5"
        onSelect={() => {}}
        onCancel={() => {}}
      />,
      90,
    );

    const lines = out.split(/\r?\n/);
    const row1 = lines.find((line) => line.includes("20261213-220019-ae57a5")) ?? "";
    const row2 = lines.find((line) => line.includes("20261213-161407-33b696")) ?? "";
    expect(row1).toContain("[glm-5]");
    expect(row1).toContain(" 5条 ");
    expect(row2).toContain("[glm-5]");
    expect(row2).toContain("12条 ");
  });
});
