import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { THEME } from "../theme/tokens.js";

export type MarkdownBlock =
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | { readonly type: "code"; readonly language: string; readonly code: string }
  | { readonly type: "quote"; readonly text: string }
  | { readonly type: "list_item"; readonly marker: string; readonly text: string }
  | { readonly type: "paragraph"; readonly text: string };

/**
 * 将流式或完整 Markdown 文本解析为轻量块级结构，兼容尚未闭合的代码围栏。
 */
export function parseMarkdownBlocks(input: string): readonly MarkdownBlock[] {
  const lines = input.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let inCode = false;
  let codeLang = "";
  let codeLines: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ type: "paragraph", text: paragraphLines.join("\n") });
      paragraphLines = [];
    }
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^```([A-Za-z0-9_-]*)\s*$/);
    if (fenceMatch !== null) {
      if (!inCode) {
        flushParagraph();
        inCode = true;
        codeLang = fenceMatch[1] ?? "";
        codeLines = [];
      } else {
        blocks.push({ type: "code", language: codeLang, code: codeLines.join("\n") });
        inCode = false;
        codeLang = "";
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch !== null) {
      flushParagraph();
      blocks.push({
        type: "heading",
        level: headingMatch[1]?.length ?? 1,
        text: headingMatch[2] ?? "",
      });
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch !== null) {
      flushParagraph();
      blocks.push({ type: "quote", text: quoteMatch[1] ?? "" });
      continue;
    }

    const listMatch = line.match(/^\s*([-*]|\d+\.)\s+(.+)$/);
    if (listMatch !== null) {
      flushParagraph();
      blocks.push({
        type: "list_item",
        marker: listMatch[1] ?? "-",
        text: listMatch[2] ?? "",
      });
      continue;
    }

    paragraphLines.push(line);
  }

  if (inCode) {
    blocks.push({ type: "code", language: codeLang, code: codeLines.join("\n") });
  } else {
    flushParagraph();
  }

  return blocks;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts
    .filter((part) => part.length > 0)
    .map((part, idx) => {
      const key = `${idx}-${part.slice(0, 8)}`;
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return (
          <Text key={key} color={THEME.brand}>
            {part.slice(1, -1)}
          </Text>
        );
      }
      if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
        return (
          <Text key={key} bold>
            {part.slice(2, -2)}
          </Text>
        );
      }
      return <Text key={key}>{part}</Text>;
    });
}

export interface MarkdownTextProps {
  readonly content: string;
}

/**
 * 终端流式 Markdown 渲染组件，支持标题、列表、引用、行内加粗/代码与代码块围栏。
 */
export function MarkdownText({ content }: MarkdownTextProps) {
  const blocks = parseMarkdownBlocks(content);
  return (
    <Box flexDirection="column">
      {blocks.map((block, index) => {
        const key = `${block.type}-${index}`;
        switch (block.type) {
          case "heading":
            return (
              <Box key={key} marginTop={index > 0 ? 1 : 0}>
                <Text bold color={THEME.brand}>
                  {block.text}
                </Text>
              </Box>
            );
          case "code":
            return (
              <Box
                key={key}
                flexDirection="column"
                borderStyle="round"
                borderColor={THEME.muted}
                paddingX={1}
                marginY={0}
              >
                {block.language.length > 0 && <Text dimColor>{block.language}</Text>}
                <Text color={THEME.success}>{block.code}</Text>
              </Box>
            );
          case "quote":
            return (
              <Box key={key}>
                <Text color={THEME.muted}>│ {block.text}</Text>
              </Box>
            );
          case "list_item":
            return (
              <Box key={key}>
                <Text>
                  {"  "}
                  <Text color={THEME.brand}>
                    {block.marker === "-" || block.marker === "*" ? "•" : block.marker}
                  </Text>{" "}
                  {renderInlineMarkdown(block.text)}
                </Text>
              </Box>
            );
          default:
            return (
              <Box key={key}>
                <Text>{renderInlineMarkdown(block.text)}</Text>
              </Box>
            );
        }
      })}
    </Box>
  );
}
