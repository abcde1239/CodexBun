// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { ReviewFileRow } from "@renderer/features/threads/components/review/ReviewFileRow";
import { ProjectReviewSettings } from "@renderer/features/settings/components/projects/ProjectReviewSettings";
import type { ReviewSymbolResult, ReviewSettingChange } from "@shared/workspace/projectReview";

const rpc = vi.hoisted(() => ({
  navigateReviewSymbol: vi.fn(),
  getProjectReviewSettings: vi.fn(),
  setProjectReviewSetting: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  getDesktopRpc: async () => ({ request: rpc }),
}));
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(container);
  root = createRoot(container);
}
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test("saves the selected project's switch and discards a late settings read for the previous project", async () => {
  setup();
  const a = Promise.withResolvers<object>();
  rpc.getProjectReviewSettings.mockImplementation(({ workspacePath }) =>
    workspacePath === "A"
      ? a.promise
      : { workspacePath, reviewEnabled: true, navigationEnabled: true },
  );
  rpc.setProjectReviewSetting.mockImplementation(
    ({ workspacePath, setting, enabled }: ReviewSettingChange) => ({
      workspacePath,
      reviewEnabled: true,
      navigationEnabled: true,
      [setting]: enabled,
    }),
  );
  await act(async () => root.render(<ProjectReviewSettings workspacePath="A" />));
  await act(async () => root.render(<ProjectReviewSettings workspacePath="B" />));
  await act(async () =>
    a.resolve({ workspacePath: "A", reviewEnabled: false, navigationEnabled: false }),
  );
  const [reviews, navigation] = container.querySelectorAll<HTMLInputElement>("input");
  expect(reviews.checked).toBe(true);
  await act(async () => navigation.click());
  expect(rpc.setProjectReviewSetting).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "B",
    setting: "navigationEnabled",
    enabled: false,
  });
  expect(navigation.checked).toBe(false);
  expect(reviews.checked).toBe(true);
});

test("retry after a failed read and refresh a setting changed in another window on focus", async () => {
  setup();
  const enabled = { workspacePath: "A", reviewEnabled: true, navigationEnabled: true };
  rpc.getProjectReviewSettings
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({ ...enabled, reviewEnabled: false });
  await act(async () => root.render(<ProjectReviewSettings workspacePath="A" />));
  const retry = container.querySelector("button")!;
  expect(retry.textContent).toBe("重试");
  await act(async () => retry.click());
  expect(container.querySelector("input")!.checked).toBe(true);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(container.querySelector("input")!.checked).toBe(false);
  expect(rpc.setProjectReviewSetting).not.toHaveBeenCalled();
});

test("a review action queries the new side of a rename and ignores results after switching projects", async () => {
  setup();
  const location = {
    path: "lib.ts",
    line: 3,
    column: 1,
    startLine: 3,
    context: ["export const value = 1;"],
  };
  rpc.navigateReviewSymbol.mockResolvedValueOnce({ locations: [location], partial: false });
  const deferred = Promise.withResolvers<ReviewSymbolResult>();
  rpc.navigateReviewSymbol.mockReturnValueOnce(deferred.promise);
  function row(project: string) {
    return (
      <ReviewFileRow
        path="old.ts"
        destination="new.ts"
        navigationWorkspace={project}
        status="completed"
        initiallyOpen
        change={{
          path: "old.ts",
          movePath: "new.ts",
          operation: "update",
          diff: "@@ -1 +1 @@\n-gone();\n+value();\n",
        }}
      />
    );
  }
  await act(async () => root.render(row("A")));
  const details = container.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  expect(container.querySelector("select")?.textContent).not.toContain("gone");
  const action = (name: string) =>
    [...container.querySelectorAll("button")].find((btn) => btn.textContent === name)!;
  await act(async () => action("转到定义").click());
  expect(rpc.navigateReviewSymbol).toHaveBeenCalledWith(
    {
      workspacePath: "A",
      path: "new.ts",
      line: 1,
      column: 1,
      lineText: "value();",
      action: "definition",
    },
    expect.anything(),
  );
  expect(container.querySelector("mark")?.textContent).toContain("export const value");
  await act(async () => action("查找引用").click());
  await act(async () => root.render(row("B")));
  await act(async () => deferred.resolve({ locations: [location], partial: false }));
  expect(container.querySelector("mark")).toBeNull();
});
