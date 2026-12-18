// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { FileChangeDetails } from "@renderer/features/threads/components/review/FileChangeCard";
import { ApprovalCard } from "@renderer/features/threads/components/approvals/ApprovalCard";
import type { FileChange } from "@shared/conversation/conversation.ts";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const update = (diff: string): FileChange => ({
  operation: "update",
  path: "答.cjs",
  movePath: null,
  diff,
});
const render = (changes: FileChange[]) =>
  act(async () => root.render(<FileChangeDetails changes={changes} />));

test("colors only hunk and changed lines, preserving CRLF, whitespace and a missing final newline", async () => {
  const lines = [
    "--- a/答.cjs",
    "+++ b/答.cjs",
    "@@ -1,3 +1,3 @@ handler",
    " +literal context",
    "--- actual deletion",
    "+++ actual addition",
    " \t🌿  ",
    "--- a/次",
    "+++ b/次",
    "@@ -6 +6 @@",
    "-old",
    "\\ No newline at end of file",
    "+<new>",
  ];
  const diff = lines.join("\r\n");
  await render([update(diff)]);
  expect(container.querySelector(".file-change-entry code")?.textContent).toBe("答.cjs");
  const pre = container.querySelector('pre[aria-label="文件差异"]')!;
  expect(pre.textContent).toBe(diff);
  const colored = (kind: string) =>
    Array.from(pre.querySelectorAll(`[data-diff-line="${kind}"]`), (el) =>
      el.textContent?.replace(/\r?\n$/, ""),
    );
  expect(colored("hunk")).toEqual([lines[2], lines[9]]);
  expect(colored("delete")).toEqual([lines[4], "-old"]);
  expect(colored("add")).toEqual([lines[5], "+<new>"]);
  expect(pre.querySelector("new")).toBeNull();
});

test("recognizes a bare edit fragment without treating prefixed context or file headers as edits", async () => {
  const fragment = " -context\n+new\n-old\n";
  await render([update(fragment), update("--- old\n+++ new\n")]);
  const [body, headers] = container.querySelectorAll('pre[aria-label="文件差异"]');
  expect(body.textContent).toBe(fragment);
  expect(Array.from(body.querySelectorAll("[data-diff-line]"), (line) => line.textContent)).toEqual(
    ["+new\n", "-old\n"],
  );
  expect(headers.querySelector("[data-diff-line]")).toBeNull();
});

test.each(["add", "delete"] as const)(
  "%s displays file content verbatim, never as a patch",
  async (operation) => {
    const diff = "\n@@ -1 +1 @@\r\n-keep prefix\r\n+keep prefix\n\t<em>🌿</em>  \n\n";
    await render([{ operation, path: "全文.txt", diff }]);
    const entry = container.querySelector(".file-change-entry")!;
    expect(entry.querySelector("strong")?.textContent).toBe(operation === "add" ? "新增" : "删除");
    const pre = entry.querySelector('pre[aria-label="变更文件内容"]')!;
    expect(pre.textContent).toBe(diff);
    expect(pre.querySelector("[data-diff-line], em")).toBeNull();
  },
);

test("a long approval patch falls back to complete raw text instead of thousands of DOM nodes", async () => {
  const diff = "@@ -0,0 +1,4001 @@\n" + "+x\n".repeat(4000) + "+last\r\n";
  const onDecide = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <ApprovalCard
        approval={{
          type: "fileApprovalRequested",
          threadId: "t",
          turnId: "turn",
          itemId: "patch",
          approvalKey: "key",
          reason: null,
          changes: [update(diff)],
        }}
        onDecide={onDecide}
      />,
    ),
  );
  const pre = container.querySelector(
    '.file-approval .file-change-entry pre[aria-label="文件差异"]',
  )!;
  expect(pre.textContent).toBe(diff);
  expect(pre.childNodes).toHaveLength(1);
  expect(pre.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(onDecide).not.toHaveBeenCalled();
});
