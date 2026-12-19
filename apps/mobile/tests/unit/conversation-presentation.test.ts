import { it, expect } from "vite-plus/test";
import { fileIcon, fileTones } from "@codexbun/presentation/fileIcons";
import { messageFileDestinations } from "@codexbun/presentation/markdown";
import { projectMarkdownTarget } from "@codexbun/presentation/projectFileLink";
import { stableMarkdownEnd } from "../../src/features/transcript/streamingMarkdown";
it("uses the same file kinds for mobile labels and desktop icons", () => {
  expect(
    ["Book.XLSX", "note.docx", "package.json", "src/app.test.ts", "unknown.zzz"].map(fileIcon),
  ).toEqual(["excel", "word", "package", "test", "file"]);
  expect(fileTones.get("excel")).toHaveLength(2);
});
it("does not split markdown containers or references during streaming", () => {
  for (const tail of ["```ts", "- list", "> mention", "a | b", "[label][ref]", "    code"]) {
    const prefix = "# Heading\n\n";
    expect(stableMarkdownEnd(prefix + tail + "\n\nmore")).toBe(prefix.length);
  }
});

it("preserves literal citation filenames without changing ordinary Markdown URL decoding", () => {
  for (const [root, path, name] of [
    ["/work", "/work/report%20final.docx", "report%20final.docx"],
    ["C:/work", "C:/work/100% #1.xlsx", "100% #1.xlsx"],
    ["C:/work", String.raw`C:\work\#1.pptx`, "#1.pptx"],
  ]) {
    const { links } = messageFileDestinations(
      `报告 :codex-file-citation{path="${path}" purpose="output"} [source](docs/a%20b.ts#L2)`,
    );
    expect([...links].map((href) => projectMarkdownTarget(href, root))).toEqual([
      { path: name },
      { path: "docs/a b.ts", line: 2 },
    ]);
  }
});
