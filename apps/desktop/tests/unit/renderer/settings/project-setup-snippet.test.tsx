// @vitest-environment jsdom
import { editTextarea } from "../../../support/editTextarea";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { ProjectEnvironmentSettings } from "@renderer/features/settings/components/projects/ProjectEnvironmentSettings";
import {
  saveSetupSnippet,
  setupSnippetLimit,
} from "@renderer/features/settings/preferences/projectSetupSnippet";
const items = [
  { path: "A", name: "Same" },
  { path: "B", name: "Same" },
];
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const writeText = vi.fn(async (_s: string) => {});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  writeText.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<ProjectEnvironmentSettings items={items} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const area = () => host.querySelector("textarea")!;
const btn = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  )!;
const click = (label: string) => act(async () => btn(label).click());
async function edit(text: string) {
  await act(async () => {
    editTextarea(area(), text);
  });
}
async function project(value: string) {
  await act(async () => {
    const s = host.querySelector("select")!;
    s.value = value;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
test("setup text is inert and scoped by registered path; only a user copy of a saved snippet writes clipboard", async () => {
  const text = "git status\n# Inspect the result before continuing";
  await edit(text);
  expect(btn("复制已保存片段").disabled).toBe(true);
  await click("保存准备片段");
  expect(writeText).not.toHaveBeenCalled();
  await project("B");
  expect(area().value).toBe("");
  expect(btn("复制已保存片段").disabled).toBe(true);
  await edit("B only");
  await click("保存准备片段");
  await click("复制已保存片段");
  expect(writeText).toHaveBeenLastCalledWith("B only");
  await project("A");
  expect(area().value).toBe(text);
  await click("复制已保存片段");
  expect(writeText).toHaveBeenLastCalledWith(text);
  await edit("");
  await click("保存准备片段");
  expect(localStorage.length).toBe(1);
  await project("B");
  expect(area().value).toBe("B only");
});
test("bounded, failed and stale writes cannot replace saved text; undo/reload recovers the authoritative value", async () => {
  expect(area().maxLength).toBe(setupSnippetLimit);
  const limit = "x".repeat(setupSnippetLimit);
  await edit(limit);
  await click("保存准备片段");
  expect(saveSetupSnippet("A", limit, limit + "x")).toBe("invalid");
  await edit("retry me");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("quota");
  });
  await click("保存准备片段");
  expect(
    [...document.querySelectorAll('.app-notification [role="alert"]')]
      .map((item) => item.textContent)
      .join(),
  ).toContain("原片段未被替换");
  expect(area().value).toBe("retry me");
  await click("撤销片段修改");
  expect(area().value).toBe(limit);
  await edit("local draft");
  await act(async () => {
    expect(saveSetupSnippet("A", limit, "other window")).toBe("saved");
  });
  expect(btn("保存准备片段").disabled).toBe(true);
  expect(saveSetupSnippet("A", limit, "late")).toBe("stale");
  await click("重新载入片段");
  expect(area().value).toBe("other window");
  writeText.mockRejectedValueOnce(new Error("denied"));
  await click("复制已保存片段");
  expect(document.querySelector(".app-notifications")?.textContent).toContain("手动选择并复制");
});
