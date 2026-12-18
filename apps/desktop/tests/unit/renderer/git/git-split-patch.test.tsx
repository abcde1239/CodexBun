// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { GitPatchPreview } from "@renderer/features/git/components/GitPatchPreview";

test("split aligns replacements, keeps surplus lines on their own side, and returns to unified", () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  const text =
    "@@ -8,3 +15,2 @@\n keep\n-first\n-second\n\\ No newline at end of file\n+replacement\n";
  const react = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = react.IS_REACT_ACT_ENVIRONMENT;
  react.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    act(() => root.render(<GitPatchPreview text={text} truncated={false} />));
    expect(node.querySelector("pre")?.textContent).toBe(text);
    const toggle = node.querySelector("button")!;
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect([...node.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
      "旧版本",
      "新版本",
    ]);
    const rows = [...node.querySelectorAll<HTMLTableRowElement>("tbody tr")].map((row) =>
      [...row.cells].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ["@@ -8,3 +15,2 @@\n"],
      ["8 keep", "15 keep"],
      ["9-first", "16+replacement"],
      ["10-second\\ No newline at end of file", ""],
    ]);
    act(() => toggle.click());
    expect(node.querySelector("pre")?.textContent).toBe(text);
    act(() => root.render(<GitPatchPreview text={text} truncated />));
    expect(node.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    react.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
