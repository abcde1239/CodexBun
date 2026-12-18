// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { GitPatchPreview } from "@renderer/features/git/components/GitPatchPreview";
import { numberedGitPatch } from "@renderer/features/git/utils/numberedGitPatch";

test("old/new coordinates count context once on each side, ignore metadata and reset at each hunk", () => {
  const text =
    "diff --git a/test b/test\n--- a/test\n+++ b/test\n@@ -6,2 +6,2 @@ function\n keep\r\n--- content\n+++ content\n\\ No newline at end of file\n@@ -12 +12 @@\n-<last>\n+末行";
  const rows = numberedGitPatch(text, false)!;
  expect(rows.map((r) => [r.old, r.next])).toEqual([
    [undefined, undefined],
    [undefined, undefined],
    [undefined, undefined],
    [undefined, undefined],
    [6, 6],
    [7, undefined],
    [undefined, 7],
    [undefined, undefined],
    [undefined, undefined],
    [12, undefined],
    [undefined, 12],
  ]);
  expect(rows.map((r) => r.text).join("")).toBe(text);
  const html = renderToStaticMarkup(<GitPatchPreview text={text} truncated={false} />);
  const root = document.createElement("div");
  root.innerHTML = html;
  expect(root.querySelector("last")).toBeNull();
  expect(root.querySelectorAll('[role="img"]')).toHaveLength(5);
  expect(root.querySelector('[aria-label="旧行 6，新行 6"]')).not.toBeNull();
});
test.each([
  [
    "@@ -0,0 +1,2 @@\n+first\n+last",
    [
      [undefined, 1],
      [undefined, 2],
    ],
  ],
  [
    "@@ -1,2 +0,0 @@\n-first\n-last",
    [
      [1, undefined],
      [2, undefined],
    ],
  ],
] as const)("zero-count side has no line zero: %s", (text, expected) =>
  expect(
    numberedGitPatch(text, false)
      ?.slice(1)
      .map((r) => [r.old, r.next]),
  ).toEqual(expected),
);
test.each([
  "@@ -1,2 +1 @@\n-old\n+new",
  "@@ -1 +1 @@\n-old\n+new\n+extra",
  "@@ -0 +1 @@\n-old\n+new",
  "@@ -1 +0 @@\n-old\n+new",
  "@@@ -1 +1 @@@\n same",
  "@@ -1 +1 @@\n?bad",
  "@@ -9007199254740991 +1 @@\n same",
  "@@ -1 +1 @@\n same\n@@ -1 +1 @@\n again",
  "--- a\n+++ b",
  "+a\n-b",
])("unsupported or inconsistent patch falls back intact: %s", (text) =>
  expect(numberedGitPatch(text, false)).toBeUndefined(),
);
test("bounded inclusive limits; explicit host truncation overrides even a complete hunk", () => {
  const full = "@@ -1,399 +1,399 @@\n" + " x\n".repeat(399);
  expect(numberedGitPatch(full, false)).toHaveLength(400);
  expect(numberedGitPatch(full + " x\n", false)).toBeUndefined();
  const header = "@@ -0,0 +1 @@\n+";
  const max = header.padEnd(65_536, "x");
  expect(numberedGitPatch(max, false)).toHaveLength(2);
  expect(numberedGitPatch(max + "x", false)).toBeUndefined();
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<GitPatchPreview text={full} truncated />);
  expect(root.querySelector("pre")?.textContent).toBe(full);
  expect(root.querySelector("pre")?.childNodes).toHaveLength(1);
});
