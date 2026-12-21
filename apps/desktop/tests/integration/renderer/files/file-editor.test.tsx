// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { FileEditor, hasFileDraft } from "@renderer/features/files/components/FileEditor";
import { editTextarea } from "../../../support/editTextarea";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
vi.mock("@renderer/services/platform/electrobun", () => ({ getDesktopRpc: vi.fn() }));
let host: HTMLDivElement, root: Root;
const save = vi.fn();
beforeEach(() => {
  ({ container: host, root } = createRendererRoot());
  vi.mocked(getDesktopRpc).mockResolvedValue({ request: { saveProjectFile: save } } as never);
  save.mockReset();
});
afterEach(async () => {
  await removeRendererRoot(root, host);
  vi.unstubAllGlobals();
});
function button(label: string) {
  return [...host.querySelectorAll("button")].find((button) => button.textContent === label)!;
}
test("preserves newer typing while an earlier save waits and keeps the exact original for the next save", async () => {
  await act(async () =>
    root.render(<FileEditor workspacePath="fixture-editor" path="a.txt" text="original" />),
  );
  await act(async () => button("编辑").click());
  await act(async () => editTextarea(host.querySelector("textarea")!, "first edit"));
  const pending = Promise.withResolvers<{ saved: true }>();
  save.mockReturnValueOnce(pending.promise);
  await act(async () => button("保存").click());
  await act(async () => editTextarea(host.querySelector("textarea")!, "newer typing"));
  await act(async () => pending.resolve({ saved: true }));
  expect(host.querySelector("textarea")!.value).toBe("newer typing");
  expect(button("保存").disabled).toBe(false);
  save.mockResolvedValue({ saved: true });
  await act(async () => button("保存").click());
  expect(save).toHaveBeenLastCalledWith({
    workspacePath: "fixture-editor",
    relativePath: "a.txt",
    original: "first edit",
    text: "newer typing",
  });
  expect(button("保存").disabled).toBe(true);
});
test("keeps a failed conflict draft when changing files and returning", async () => {
  save.mockRejectedValue(new Error("项目内容已变化，请重新读取。"));
  await act(async () =>
    root.render(<FileEditor key="a" workspacePath="fixture-conflict" path="a.txt" text="old" />),
  );
  await act(async () => button("编辑").click());
  await act(async () => editTextarea(host.querySelector("textarea")!, "unsaved"));
  await act(async () => button("保存").click());
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "已变化",
  );
  await act(async () =>
    root.render(<FileEditor key="b" workspacePath="fixture-conflict" path="b.txt" text="other" />),
  );
  await act(async () =>
    root.render(
      <FileEditor key="a2" workspacePath="fixture-conflict" path="a.txt" text="external" />,
    ),
  );
  expect(host.querySelector("textarea")!.value).toBe("unsaved");
  expect(button("保存").disabled).toBe(false);
});
test("adopts a late save receipt after switching away and returning without losing newer typing", async () => {
  const pending = Promise.withResolvers<{ saved: true }>();
  save.mockReturnValueOnce(pending.promise);
  await act(async () =>
    root.render(<FileEditor key="first" workspacePath="fixture-late" path="a.txt" text="old" />),
  );
  await act(async () => button("编辑").click());
  await act(async () => editTextarea(host.querySelector("textarea")!, "saved edit"));
  await act(async () => button("保存").click());
  await act(async () =>
    root.render(<FileEditor key="other" workspacePath="fixture-late" path="b.txt" text="other" />),
  );
  await act(async () =>
    root.render(<FileEditor key="return" workspacePath="fixture-late" path="a.txt" text="old" />),
  );
  await act(async () => editTextarea(host.querySelector("textarea")!, "newer draft"));
  await act(async () => pending.resolve({ saved: true }));
  expect(host.querySelector("textarea")!.value).toBe("newer draft");
  expect(button("保存").disabled).toBe(false);
  save.mockResolvedValue({ saved: true });
  await act(async () => button("保存").click());
  expect(save).toHaveBeenLastCalledWith({
    workspacePath: "fixture-late",
    relativePath: "a.txt",
    original: "saved edit",
    text: "newer draft",
  });
});

test.each([true, false])(
  "retains a revert across unmount only if the pending save succeeds: %s",
  async (success) => {
    const workspacePath = `fixture-revert-${success}`;
    const pending = Promise.withResolvers<{ saved: true }>();
    save.mockReturnValueOnce(pending.promise);
    const show = (text: string) =>
      act(async () =>
        root.render(<FileEditor workspacePath={workspacePath} path="a.txt" text={text} />),
      );
    await show("original");
    await act(async () => button("编辑").click());
    await act(async () => editTextarea(host.querySelector("textarea")!, "submitted"));
    await act(async () => button("保存").click());
    await act(async () => editTextarea(host.querySelector("textarea")!, "original"));
    await act(async () => root.render(null));
    await act(async () => {
      if (success) pending.resolve({ saved: true });
      else pending.reject(new Error("write failed"));
    });
    expect(hasFileDraft(workspacePath, "a.txt")).toBe(success);
    if (!success) return;
    await show("submitted");
    expect(host.querySelector("textarea")!.value).toBe("original");
    save.mockResolvedValueOnce({ saved: true });
    await act(async () => button("保存").click());
    expect(save).toHaveBeenLastCalledWith({
      workspacePath,
      relativePath: "a.txt",
      original: "submitted",
      text: "original",
    });
  },
);
