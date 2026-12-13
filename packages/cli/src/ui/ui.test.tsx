import { PassThrough } from "node:stream";
import { render } from "ink";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { DiffView } from "./components/DiffView.js";
import { HeaderBar } from "./components/HeaderBar.js";
import { ToolCard } from "./components/ToolCard.js";
import { EMPTY_USAGE } from "./cost.js";

function renderToText(element: ReactNode): string {
  const stream = new PassThrough() as PassThrough & {
    columns: number;
    rows: number;
    isTTY: boolean;
  };
  stream.columns = 100;
  stream.rows = 30;
  stream.isTTY = false;

  const chunks: string[] = [];
  stream.on("data", (buf: Buffer) => {
    chunks.push(buf.toString("utf8"));
  });

  const instance = render(element, {
    stdout: stream as unknown as NodeJS.WriteStream,
    patchConsole: false,
  });
  instance.unmount();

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
      />,
    );

    expect(out).toContain("mo-agent");
    expect(out).toContain("glm-5");
    expect(out).toContain("auto-yes");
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
});
