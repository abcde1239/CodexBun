import { readToolDetail } from "@host/codex/events/toolDetails.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { expect, test } from "vite-plus/test";

const content = (value: unknown) => [{ type: "inputText", text: JSON.stringify(value) }];
const web = {
  id: "web",
  type: "dynamicToolCall",
  tool: "web_extract",
  namespace: null,
  arguments: {
    url: "https://request.example/query/hidden?token=url-secret",
    cursor: "request-cursor",
  },
  status: "completed",
  success: true,
  contentItems: content({
    url: "https://final.example:8443/private/path?ticket=secret#fragment",
    title: "公告 — https://final.example/page?ticket=title-secret",
    text: "private page body",
    truncated: true,
    nextCursor: "response-cursor",
  }),
};
const search = {
  id: "search",
  type: "dynamicToolCall",
  tool: "session_search",
  status: "completed",
  success: true,
  arguments: {
    workspacePath: "D:/private-project",
    query: "private query",
    cursor: { threadId: "request-cursor", updatedAt: 1 },
  },
  contentItems: content({
    matches: [
      { threadId: "private-chat-id", title: "private title", snippet: "private chat text" },
    ],
    scannedThreads: 8,
    partial: true,
    partialReasons: ["history_unavailable"],
    nextCursor: { threadId: "response-cursor", updatedAt: 10 },
  }),
};
const detail = (item: Record<string, unknown>, method = "item/completed") =>
  readToolDetail(method, { item }, "thread", "turn");

test("shows only webpage metadata and search counts in live and restored tool details", () => {
  const expected = [
    {
      title: "网页提取",
      text: "来源：final.example\n标题：公告 — final.example\n正文已截断\n还有下一页",
    },
    { title: "会话检索", text: "本页匹配：1 条\n结果不完整\n还有下一页" },
  ];
  for (const [index, item] of [web, search].entries()) {
    expect(detail(item)).toMatchObject({
      ...expected[index],
      toolType: "dynamicToolCall",
      status: "completed",
    });
  }
  expect(
    readHistory("thread", [{ id: "turn", status: "completed", items: [web, search] }])[0].events,
  ).toMatchObject(expected);
});

test("preserves failures and uncertainty separately from a valid zero-match page", () => {
  expect(detail(web, "item/started")).toMatchObject({
    status: "inProgress",
    text: "正在网页提取。",
  });
  expect(
    detail({
      ...web,
      success: false,
      contentItems: [{ type: "inputText", text: "error containing request-cursor" }],
    }),
  ).toMatchObject({ status: "failed", text: "网页提取失败，未获得可用结果。" });
  expect(detail({ ...search, status: "declined" })).toMatchObject({
    status: "failed",
    text: "会话检索失败，未获得可用结果。",
  });
  for (const contentItems of [
    undefined,
    [{ type: "inputText", text: "{" }],
    content({ partial: false, matches: [] }),
  ]) {
    expect(detail({ ...search, contentItems })).toMatchObject({
      status: "unknown",
      text: "无法确认结果：没有可用回执。",
    });
  }
  for (const [partial, nextCursor, flags] of [
    [true, { threadId: "next-page", updatedAt: 2 }, "\n结果不完整\n还有下一页"],
    [false, null, ""],
  ] as const) {
    expect(
      detail({ ...search, contentItems: content({ matches: [], partial, nextCursor }) }),
    ).toMatchObject({ status: "completed", text: "本页匹配：0 条" + flags });
  }
});

test("keeps namespaced tools with the same name on the generic tool display path", () => {
  expect(detail({ ...search, namespace: "fixture-plugin" })).toMatchObject({
    toolType: "dynamicToolCall",
    title: "session_search",
    text: expect.stringContaining("private query"),
  });
});
