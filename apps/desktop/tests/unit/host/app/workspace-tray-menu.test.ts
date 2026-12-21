import { expect, test, vi } from "vite-plus/test";
import { attachWorkspaceTray } from "@host/app/window/workspaceTray.ts";
import { showTrayPopup } from "@host/platform/windows/trayPopup.ts";
import { workspaceTrayMenu } from "@host/app/window/workspaceTrayMenu.ts";

test("tray groups routes by priority, deduplicates entries and retains local route identity", () => {
  const rows = [
    { workspacePath: "local-chat:", id: "a", title: "A & B", projectName: "" },
    { workspacePath: "p", id: "a", title: "Current", projectName: "P" },
    { workspacePath: "p", id: "b", title: "Bookmark", projectName: "P" },
    ...Array.from({ length: 8 }, (_, index) => ({
      workspacePath: "p",
      id: "recent" + index,
      title: "Recent " + index,
      projectName: "P",
    })),
  ];
  const { menu, routes } = workspaceTrayMenu(rows, [{ workspacePath: "p", threadId: "a" }], {
    unread: ['["local-chat:","a"]', '["p","a"]'],
    pinned: ['["p","b"]', '["lost","x"]'],
  });
  expect(menu).toMatchObject([
    { label: "运行中", submenu: [{ label: "Current · P" }] },
    { label: "未读", submenu: [{ label: "A && B · 本地聊天" }] },
    { label: "置顶", submenu: [{ label: "Bookmark · P" }] },
    {
      label: "最近会话",
      submenu: [
        ...Array.from({ length: 6 }, (_, index) => ({ label: `Recent ${index} · P` })),
        { label: "更多", submenu: [{ label: "Recent 6 · P" }, { label: "Recent 7 · P" }] },
      ],
    },
    { type: "separator" },
    { action: "new-chat" },
    { action: "open" },
    { type: "separator" },
    { action: "quit" },
  ]);
  expect(routes.get('chat:["local-chat:","a"]')).toEqual({
    workspacePath: "local-chat:",
    threadId: "a",
    local: true,
  });
  expect(routes.size).toBe(rows.length);
});

vi.mock("@host/platform/windows/trayPopup.ts", () => ({ showTrayPopup: vi.fn() }));

test("open tray selections retain the original route while the directory refreshes", async () => {
  vi.useFakeTimers();
  try {
    const on = vi.fn();
    const activateDesktop = vi.fn();
    const row = { workspacePath: "p", id: "first", title: "title", projectName: "p" };
    const readChats = vi.fn().mockResolvedValueOnce([row]).mockResolvedValue([]);
    const tray = attachWorkspaceTray(
      { visible: true, on, remove: vi.fn() },
      {
        activateDesktop,
        readChats,
        restoreWindow: vi.fn(),
        quit: vi.fn(),
        isClosing: () => false,
        activeRoutes: () => [],
      },
    );
    tray.updatePreferences({ pinned: [], unread: [] });
    await vi.advanceTimersByTimeAsync(300);
    const selection = Promise.withResolvers<string>();
    vi.mocked(showTrayPopup).mockReturnValueOnce(selection.promise);
    const click = on.mock.calls[0]![1] as () => Promise<void>;
    const done = click();
    tray.scheduleRefresh();
    await vi.advanceTimersByTimeAsync(300);
    expect(readChats).toHaveBeenCalledTimes(2);
    selection.resolve('chat:["p","first"]');
    await done;
    expect(activateDesktop).toHaveBeenCalledWith({
      workspacePath: "p",
      threadId: "first",
      local: false,
    });
  } finally {
    vi.useRealTimers();
  }
});
