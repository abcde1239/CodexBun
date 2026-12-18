import { expect, test } from "vite-plus/test";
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
