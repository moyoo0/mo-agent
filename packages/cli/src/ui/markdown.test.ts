import { describe, expect, it } from "vitest";
import { parseMarkdownBlocks } from "./markdown.js";

describe("parseMarkdownBlocks", () => {
  it("parses headings, lists, quotes, paragraphs, and fenced code blocks", () => {
    const md = [
      "# 标题一",
      "",
      "普通段落包含 **加粗** 和 `code`。",
      "",
      "- 第一项",
      "2. 第二项",
      "> 引用说明",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toEqual([
      { type: "heading", level: 1, text: "标题一" },
      { type: "paragraph", text: "普通段落包含 **加粗** 和 `code`。" },
      { type: "list_item", marker: "-", text: "第一项" },
      { type: "list_item", marker: "2.", text: "第二项" },
      { type: "quote", text: "引用说明" },
      { type: "code", language: "ts", code: "const x = 1;" },
    ]);
  });

  it("handles unclosed code fences gracefully during streaming", () => {
    const blocks = parseMarkdownBlocks('```json\n{"a": 1');
    expect(blocks).toEqual([{ type: "code", language: "json", code: '{"a": 1' }]);
  });
});
