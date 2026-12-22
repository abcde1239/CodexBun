// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRendererRoot, removeRendererRoot } from "../../../support/rendererRoot";
import { beforeEach, afterEach, test, expect, vi } from "vite-plus/test";
import { EnvironmentActions } from "@renderer/features/settings/components/projects/EnvironmentActions";
import { NotificationSettings } from "@renderer/features/settings/components/general/NotificationSettings";
import { defaultDesktopNotifications } from "@shared/app/notifications";
const request = vi.hoisted(() => ({
  getProjectEnvironment: vi.fn(),
  getDesktopNotificationPreferences: vi.fn(),
  saveProjectEnvironment: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request }),
}));
let el: HTMLDivElement, root: Root;
beforeEach(() => {
  ({ container: el, root } = createRendererRoot());
});
afterEach(async () => {
  await removeRendererRoot(root, el);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("environment refresh preserves edits, and the form is disabled until a pending reload settles", async () => {
  const config = { editor: "code", shell: "powershell", revision: 1, actions: [] };
  const deferred = Promise.withResolvers<typeof config>();
  request.getProjectEnvironment.mockResolvedValueOnce(config).mockReturnValueOnce(deferred.promise);
  await act(async () => root.render(<EnvironmentActions workspacePath="example" />));
  const refresh = el.querySelector<HTMLButtonElement>('button[aria-label="重新载入配置"]')!;
  const shell = el.querySelectorAll("select")[1]!;
  await act(async () => {
    shell.value = "bash";
    shell.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => refresh.click());
  expect(request.getProjectEnvironment).toHaveBeenCalledTimes(1);
  expect(shell.value).toBe("bash");
  await act(async () =>
    [...el.querySelectorAll("button")].find((b) => b.textContent === "撤销环境修改")!.click(),
  );
  expect(shell.value).toBe("powershell");
  await act(async () => refresh.click());
  expect(shell.matches(":disabled")).toBe(true);
  await act(async () => deferred.resolve({ ...config, shell: "cmd" }));
  expect(shell.matches(":disabled")).toBe(false);
  expect(shell.value).toBe("cmd");
});

test("a failed notification read can be retried without navigating or saving", async () => {
  request.getDesktopNotificationPreferences
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(defaultDesktopNotifications);
  await act(async () => root.render(<NotificationSettings />));
  expect(document.querySelector('.app-notification [role="alert"]')?.textContent).toContain(
    "读取失败",
  );
  await act(async () =>
    el.querySelector<HTMLButtonElement>('button[aria-label="重新读取通知偏好"]')!.click(),
  );
  expect(request.getDesktopNotificationPreferences).toHaveBeenCalledTimes(2);
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(el.textContent).toContain("每次审批时通知");
});
