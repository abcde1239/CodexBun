import { defaultDesktopNotifications } from "@shared/app/notifications.ts";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vite-plus/test";
import { chatBridge } from "../../../../src/host/app/mobile/chatBridge.ts";
import { timelinePage } from "../../../../src/host/app/mobile/historyTimeline.ts";
import type { ComposerResourceInput } from "@host/codex/resources/composerResources.ts";
import { stageComposerAttachments } from "@host/codex/turns/composerAttachments";
import { readHistory } from "../../../../src/host/codex/threads/history.ts";
import type { ThreadTimeline } from "@codexbun/mobile-protocol/chats";
import type { RestoredTurn } from "../../../../src/shared/conversation/conversation.ts";
import { MobileTranscript } from "../../../../src/host/app/mobile/transcript.ts";
import { responseFeed } from "../../../../src/host/app/mobile/responseFeed.ts";
import { isProgress, MobileCreationError } from "@codexbun/mobile-protocol/chats";
const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  other = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  path = "/private/project";

it("restores each accepted instruction separately, including identical text and multiline input", () => {
  const texts = ["first\nsecond line", "same", "same"];
  const turns = readHistory(id, [
    {
      id: "turn",
      status: "completed",
      items: texts.map((text, i) => ({
        id: String(i),
        type: "userMessage",
        content: [{ type: "text", text }],
      })),
    },
  ]);
  const { lines: rows } = timelinePage(turns);
  expect(rows).toMatchObject(texts.map((text) => ({ role: "user", text })));
  expect(rows[1].id).toBeTruthy();
  expect(rows[2].id).toBeTruthy();
  expect(rows[1].id).not.toBe(rows[2].id);
});

it("exposes a side approval on its own mobile route and rejects history and sends across owners", async () => {
  const threads = [{ id, title: "Main" }];
  const decideCommandApproval = vi.fn();
  const submitMessage = vi.fn();
  const host = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage, decideCommandApproval },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
    vi.fn(),
  );
  const target = {
    threadId: other,
    turnId: "side-turn",
    itemId: "side-item",
    approvalKey: "side-approval",
  };
  const source = { workspacePath: path, requestId: "side-user-request", sideChat: true } as const;
  try {
    const [project] = (await host.dispatch({ action: "projects" })) as { id: string }[];
    host.observe({
      ...source,
      event: {
        ...target,
        type: "commandApprovalRequested",
        command: "git status",
        cwd: path,
        reason: null,
        hasRuleSuggestion: false,
      },
    });
    const list = () =>
      host.dispatch({ action: "threads", route: project.id }) as Promise<
        { id: string; name: string }[]
      >;
    const [main, side] = await list();
    expect(side.name).toBe("侧聊审批");
    await expect(host.dispatch({ action: "collaborators", route: side.id })).rejects.toThrow();
    await expect(host.dispatch({ action: "history", route: side.id })).resolves.toEqual({
      lines: [],
    });
    await expect(
      host.dispatch({ action: "send", route: side.id, op: id, text: "wrong" }),
    ).rejects.toThrow();
    expect(submitMessage).not.toHaveBeenCalled();
    await expect(host.dispatch({ action: "approvals", route: main.id })).resolves.toEqual([]);
    await expect(host.dispatch({ action: "approvals", route: side.id })).resolves.toMatchObject([
      { id: target.approvalKey },
    ]);
    const decide = { action: "decideApproval", op: target.approvalKey, text: "decline" };
    await expect(host.dispatch({ ...decide, route: main.id })).rejects.toThrow();
    await expect(host.dispatch({ ...decide, route: side.id })).resolves.toEqual({ answered: true });
    expect(decideCommandApproval).toHaveBeenCalledExactlyOnceWith({
      ...target,
      workspacePath: path,
      requestId: source.requestId,
      decision: "decline",
    });
    await expect(list()).resolves.toEqual([main]);
  } finally {
    await host.close();
  }
});

it("coalesces progress for a stalled reader and delivers the final snapshot once", async () => {
  const threads = [{ id, title: "A" }];
  const h = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
    vi.fn(),
  );
  vi.useFakeTimers();
  try {
    const [project] = (await h.dispatch({ action: "projects" })) as { id: string }[];
    const [route] = (await h.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    await h.dispatch({ action: "send", route: route.id, op: id, text: "test" });
    const response = h.stream(route.id, id, new AbortController().signal);
    const scope = { threadId: id, turnId: "turn" };
    const source = { workspacePath: path, requestId: id };
    h.observe({ ...source, event: { ...scope, type: "turn" } });
    for (let i = 0; i < 60; i++) {
      h.observe({ ...source, event: { ...scope, type: "delta", itemId: "reply", text: "x" } });
      await vi.advanceTimersByTimeAsync(50);
    }
    const image = "![Fixture](./preview.png)";
    h.observe({ ...source, event: { ...scope, type: "delta", itemId: "reply", text: image } });
    h.observe({ ...source, event: { ...scope, type: "completed" } });
    await vi.advanceTimersByTimeAsync(50);
    const frames = (await response.text())
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    expect(frames).toMatchObject([
      { status: "pending" },
      {
        status: "completed",
        reply: "x".repeat(60) + image,
        timeline: [{ fileLinks: [{ href: "./preview.png", image: true }] }],
      },
    ]);
  } finally {
    await h.close();
    vi.useRealTimers();
  }
});

it("binds control to the live operation, thread and permission and deduplicates steering", async () => {
  const threads = [
    { id, title: "A" },
    { id: other, title: "B" },
  ];
  const steerTurn = vi.fn(async () => ({})),
    interruptTurn = vi.fn(async () => ({}));
  const h = chatBridge(
    {
      getProjectThreads: async () => ({ threads }),
      submitMessage: vi.fn(),
      interruptTurn,
      steerTurn,
    },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
    vi.fn(),
  );
  try {
    const [project] = (await h.dispatch({ action: "projects" })) as { id: string }[];
    const [a, b] = (await h.dispatch({ action: "threads", route: project.id })) as { id: string }[];
    for (const [route, threadId] of [
      [a.id, id],
      [b.id, other],
    ]) {
      await h.dispatch({ action: "send", route, op: threadId, text: "test" });
      h.observe({
        workspacePath: path,
        requestId: threadId,
        event: { type: "turn", threadId, turnId: "turn-" + threadId },
      });
    }
    const text = {
      id: "unique-control-000001",
      mode: "read-only",
      action: "steer",
      text: "follow up",
    };
    const control = { action: "control", route: a.id, op: id, text };
    await expect(h.dispatch({ ...control, route: b.id })).rejects.toThrow();
    await expect(
      h.dispatch({ ...control, text: { ...text, mode: "full-access" } }),
    ).rejects.toThrow();
    const uncommitted = vi.fn().mockRejectedValue(new Error("commit failed"));
    await expect(h.dispatch(control, uncommitted)).rejects.toThrow("commit failed");
    expect(steerTurn).not.toHaveBeenCalled();
    await Promise.all([h.dispatch(control), h.dispatch(control)]);
    expect(steerTurn).toHaveBeenCalledExactlyOnceWith(
      {
        workspacePath: path,
        requestId: id,
        threadId: id,
        turnId: "turn-" + id,
        text: "follow up",
      },
      text.id,
    );
    const lost = { ...control, text: { ...text, id: "unique-control-000002" } };
    steerTurn.mockRejectedValueOnce(new Error("lost reply"));
    await expect(h.dispatch(lost)).rejects.toThrow("lost reply");
    await expect(h.dispatch(lost)).rejects.toThrow("lost reply");
    expect(steerTurn).toHaveBeenCalledTimes(2);
    await expect(h.dispatch({ ...control, text: { ...text, text: "changed" } })).rejects.toThrow();
    await h.dispatch({
      ...control,
      route: b.id,
      op: other,
      text: { id: text.id, mode: "read-only", action: "interrupt" },
    });
    expect(interruptTurn).toHaveBeenCalledExactlyOnceWith({
      workspacePath: path,
      requestId: other,
      threadId: other,
      turnId: "turn-" + other,
    });
    h.observe({
      workspacePath: path,
      requestId: id,
      event: { type: "completed", threadId: id, turnId: "turn-" + id },
    });
    await expect(h.dispatch(control)).rejects.toThrow();
  } finally {
    await h.close();
  }
});

it("keeps an existing share when discovery temporarily misses it and removes it on a complete scan", async () => {
  let partial = false,
    omit = false;
  const threads = [
    { id, title: "A" },
    { id: other, title: "B" },
  ];
  const h = chatBridge(
    {
      getProjectThreads: vi.fn(),
      getMobileThreads: async () => ({
        threads: omit ? threads.slice(1) : threads,
        ...(partial && { partialReason: "engine_scan_limit" }),
      }),
      submitMessage: vi.fn(),
    },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
    vi.fn(),
    undefined,
    async () => [],
  );
  try {
    const [project] = (await h.dispatch({ action: "projects" })) as { id: string }[];
    const query = { action: "threads", route: project.id };
    const [a] = (await h.dispatch(query)) as { id: string }[];
    partial = omit = true;
    await expect(h.dispatch(query)).rejects.toThrow();
    await expect(h.dispatch({ action: "history", route: a.id })).resolves.toEqual({ lines: [] });
    partial = false;
    await h.dispatch(query);
    await expect(h.dispatch({ action: "history", route: a.id })).rejects.toThrow();
  } finally {
    await h.close();
  }
});

it("only serves linked files for the issuing thread of a still shared project", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cb-linked-preview-")));
  let shared = true;
  const threads = [
    { id, title: "A" },
    { id: other, title: "B" },
  ];
  const turn: RestoredTurn = {
    threadId: id,
    turnId: "t",
    prompt: "read",
    status: "completed",
    events: [
      {
        type: "message",
        threadId: id,
        turnId: "t",
        itemId: "reply",
        text: [
          "[位置](notes.md#L2-L3) `会议纪要.docx#L2` `preview.pdf`",
          "![直链](./图%231.png) ![引用][fixture] [原文件][fixture]",
          "![外网](https://example.test/remote.png) ![外网](//example.test/remote.png)",
          "![目录外](../private.png) ![隐藏文件](.git/private.png) ![伪装](fake.png)",
          "![文字文件](notes.md) ![数据](data:image/png;base64,AAAA)",
          "",
          "[fixture]: ./图%231.png",
        ].join("\n"),
      },
    ],
  };
  turn.events.push(
    {
      type: "toolDetail",
      threadId: id,
      turnId: "t",
      itemId: "image",
      toolType: "imageView",
      title: "查看图片",
      text: join(root, "图#1.png"),
      status: "completed",
    },
    {
      type: "toolDetail",
      threadId: id,
      turnId: "t",
      itemId: "other-image",
      toolType: "imageView",
      title: "查看图片",
      text: join(root, "..", "private.png"),
      status: "completed",
    },
  );
  const attachmentDirectory = join(root, "staged");
  const staged = (await stageComposerAttachments(attachmentDirectory, root, id, [
    {
      name: "attached.pdf",
      mimeType: "application/pdf",
      base64: readFileSync(
        new URL("../../../fixtures/office/preview.pdf", import.meta.url),
      ).toString("base64"),
    },
  ]))!;
  const user = staged.append("读取附件", []);
  const [attached] = readHistory(id, [
    {
      id: "attached",
      status: "completed",
      items: [
        {
          id: "ask",
          type: "userMessage",
          content: [{ type: "text", text: user.text, text_elements: user.textElements }],
        },
      ],
    },
  ]);
  const bridge = chatBridge(
    { attachmentDirectory, getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    {
      savedPaths: () => (shared ? [root] : []),
      projectThreads: () => ({ activeThreadId: id, threads }),
    },
    vi.fn(),
    undefined,
    async () => [turn, attached],
  );
  try {
    writeFileSync(join(root, "notes.md"), "第一行\n第二行\n第三行");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBd0AAAAASUVORK5CYII=",
      "base64",
    );
    writeFileSync(join(root, "图#1.png"), png);
    writeFileSync(join(root, "fake.png"), "不是图片");
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [a, b] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    const page = (await bridge.dispatch({ action: "timeline", route: a.id })) as ThreadTimeline;
    const message = page.lines.find((line) => line.role === "user" && line.attachments?.length);
    const attachment = message?.role === "user" && message.attachments?.[0].preview;
    if (!attachment) throw Error("Missing attachment preview");
    const preparation = { kind: "excerpt", range: { kind: "pdf", page: 1 } };
    expect(message?.role === "user" && message.attachments?.[0]).toMatchObject({ preparation });
    expect(JSON.stringify(page)).not.toContain(JSON.stringify(attachmentDirectory).slice(1, -1));
    const attachmentRequest = {
      action: "filePreview",
      route: a.id,
      op: attachment.ticket,
      text: attachment.href,
    };
    await expect(bridge.dispatch(attachmentRequest)).resolves.toEqual({
      relativePath: "attached.pdf",
      text: "第 1 页\nDocument preview marker",
      document: true,
    });
    await expect(bridge.dispatch({ ...attachmentRequest, route: b.id })).rejects.toThrow();
    const images = page.lines.filter(
      (line) => line.role === "activity" && line.toolType === "imageView",
    );
    expect(images).toHaveLength(2);
    expect(images[1]).not.toHaveProperty("imagePreview");
    expect(JSON.stringify(images)).not.toContain("private.png");
    const firstImage = images[0];
    if (firstImage.role !== "activity" || !firstImage.imagePreview)
      throw Error("Missing image preview");
    const imageRequest = {
      action: "filePreview",
      route: a.id,
      op: firstImage.imagePreview.ticket,
      text: firstImage.imagePreview.href,
    };
    await expect(bridge.dispatch(imageRequest)).resolves.toMatchObject({
      relativePath: "图#1.png",
    });
    await expect(bridge.dispatch({ ...imageRequest, route: b.id })).rejects.toThrow();
    const row = page.lines.find((row) => row.role === "assistant");
    if (row?.role !== "assistant" || !row.fileLinks?.length) throw Error("Missing linked file");
    expect(row.fileLinks).toMatchObject([
      { href: "notes.md#L2-L3" },
      { href: "会议纪要.docx#L2" },
      { href: "preview.pdf" },
      { href: "./图%231.png", image: true },
      { href: "fake.png", image: true },
    ]);
    const [markdownImage, fakeImage] = row.fileLinks.slice(3);
    const markdownRequest = { ...imageRequest, op: markdownImage.ticket, text: markdownImage.href };
    expect(await bridge.dispatch(markdownRequest)).toMatchObject({
      relativePath: "图#1.png",
      imageUrl: `data:image/png;base64,${png.toString("base64")}`,
    });
    await expect(bridge.dispatch({ ...markdownRequest, route: b.id })).rejects.toThrow();
    await expect(bridge.dispatch({ ...markdownRequest, text: "../private.png" })).rejects.toThrow();
    await expect(
      bridge.dispatch({ ...markdownRequest, op: fakeImage.ticket, text: fakeImage.href }),
    ).rejects.toThrow();
    const legacy = (await bridge.dispatch({ action: "history", route: a.id })) as ThreadTimeline;
    expect(legacy.lines.find((line) => line.role === "assistant")).toMatchObject({
      fileLinks: row.fileLinks,
    });
    expect(legacy.lines).toContainEqual({
      role: "user",
      text: "读取附件",
      attachments: [{ name: "attached.pdf", mimeType: "application/octet-stream", preparation }],
    });
    const { href, ticket } = row.fileLinks[0];
    const request = { action: "filePreview", route: a.id, op: ticket, text: href };
    expect(await bridge.dispatch(request)).toEqual({
      relativePath: "notes.md",
      line: 2,
      endLine: 3,
      text: "第一行\n第二行\n第三行",
    });
    await expect(bridge.dispatch({ ...request, route: b.id })).rejects.toThrow();
    await expect(bridge.dispatch({ ...request, text: "other.md" })).rejects.toThrow();
    writeFileSync(join(root, "notes.md"), Buffer.from([0, 65]));
    await expect(bridge.dispatch(request)).rejects.toThrow("不支持");
    copyFileSync(
      new URL("../../../fixtures/office/notes.docx", import.meta.url),
      join(root, "会议纪要.docx"),
    );
    const office = row.fileLinks[1];
    const officeRequest = { ...request, op: office.ticket, text: office.href };
    expect(await bridge.dispatch(officeRequest)).toEqual({
      relativePath: "会议纪要.docx",
      text: "会议纪要\n甲\t乙\n丙",
      document: true,
    });
    copyFileSync(
      new URL("../../../fixtures/office/preview.pdf", import.meta.url),
      join(root, "preview.pdf"),
    );
    const pdf = row.fileLinks[2];
    const pdfRequest = { ...request, op: pdf.ticket, text: pdf.href };
    await expect(bridge.dispatch(pdfRequest)).resolves.toEqual({
      relativePath: "preview.pdf",
      text: "第 1 页\nDocument preview marker",
      document: true,
    });
    await expect(bridge.dispatch({ ...pdfRequest, route: b.id })).rejects.toThrow();
    shared = false;
    await expect(bridge.dispatch(pdfRequest)).rejects.toThrow();
    await expect(bridge.dispatch(officeRequest)).rejects.toThrow();
    await expect(bridge.dispatch(markdownRequest)).rejects.toThrow();
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("reads the thread model and passes a selected skill handle through mobile submit", async () => {
  const handle = "ab".repeat(24);
  const reference = {
    kind: "skills" as const,
    name: "Review",
    handle,
    presentation: {
      displayName: "Review",
      icon: "https://example.test/review.png",
      source: "discovered" as const,
    },
  };
  // Internal metadata added by an upstream caller must not cross the mobile wire.
  const internal = {
    ...reference,
    presentation: { ...reference.presentation, engineId: "internal-app-id", root: "C:/private" },
  };
  const legacy = { kind: reference.kind, name: reference.name, handle: "ef".repeat(24) };
  const submitMessage = vi.fn();
  const host = {
    readThreadPermission: vi.fn(async () => "auto-review" as const),
    getProjectThreads: async () => ({ threads: [{ id, title: "Thread" }] }),
    listGlobalMobileResources: vi.fn(async () => ({
      references: [internal, legacy],
      names: ["Review"],
      partial: false,
    })),
    listMobileResources: vi.fn(async () => ({
      references: [internal, legacy],
      names: ["Review"],
      partial: false,
    })),
    submitMessage,
  };
  const h = chatBridge(
    host,
    {
      savedPaths: () => [path],
      projectThreads: () => ({ activeThreadId: id, threads: [{ id, title: "Thread" }] }),
    },
    vi.fn(),
    undefined,
    async (_cwd, _binary, _signal, _id, _bound, _parents, _receipts, reportModel) => {
      reportModel?.({ model: "test-model", effort: "high" });
      return [];
    },
  );
  const [global, concurrent] = await Promise.all([
    h.dispatch({ action: "resources", text: "skills" }),
    h.dispatch({ action: "resources", text: "skills" }),
  ]);
  expect(global).toEqual({
    references: [reference, legacy],
    inlineReferences: true,
    partial: false,
  });
  expect(concurrent).toEqual(global);
  expect(host.listGlobalMobileResources).toHaveBeenCalledExactlyOnceWith("skills");
  expect(host.listMobileResources).not.toHaveBeenCalled();
  const [project] = (await h.dispatch({ action: "projects" })) as { id: string }[];
  const [{ id: route }] = (await h.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  expect(await h.dispatch({ action: "timeline", route })).toEqual({
    lines: [],
    permissionMode: "auto-review",
    model: { model: "test-model", effort: "high" },
  });
  expect(await h.dispatch({ action: "resources", route, text: "skills" })).toEqual({
    references: [reference, legacy],
    inlineReferences: true,
    partial: false,
  });
  expect(host.listMobileResources).toHaveBeenCalledWith(
    { workspacePath: path, kind: "skills" },
    id,
  );
  const send = { action: "send", route, op: "mobile-skill-operation", text: "review this" };
  await h.dispatch({ ...send, options: { resourceHandles: [handle], resourceOffsets: [4] } });
  expect(submitMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      resourceHandles: [handle],
      resourceOffsets: [4],
      permissionMode: "read-only",
    }),
    "mobile",
  );
  await expect(
    h.dispatch({ ...send, options: { resourceHandles: ["cd".repeat(24)] } }),
  ).rejects.toThrow();
  await expect(
    h.dispatch({
      ...send,
      op: "invalid-handle-test",
      options: { resourceHandles: ["C:/skills/review"] },
    }),
  ).rejects.toThrow();
  expect(submitMessage).toHaveBeenCalledTimes(1);
  const stale = await h.dispatch({
    ...send,
    op: "changed-mode-request",
    options: {
      permissionMode: "full-access",
      followSessionPermission: true,
    },
  });
  expect(stale).toMatchObject({ status: "failed", failureReason: "permission-changed" });
  expect(
    await h.stream(route, "changed-mode-request", new AbortController().signal).json(),
  ).toEqual(stale);
  expect(host.readThreadPermission).toHaveBeenCalledWith(path, id);
  expect(submitMessage).toHaveBeenCalledTimes(1);
  await h.dispatch({
    ...send,
    op: "current-mode-request",
    options: {
      permissionMode: "auto-review",
      followSessionPermission: true,
    },
  });
  expect(submitMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ permissionMode: "auto-review" }),
    "mobile",
  );
  const computer = {
    ...send,
    op: "phone-computer-request",
    text: "请 @Computer 查看窗口",
    options: { permissionMode: "request-approval", computerUse: true },
  };
  await h.dispatch(computer);
  expect(submitMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ computerUse: true, text: computer.text }),
    "mobile",
  );
  await expect(
    h.dispatch({ ...computer, options: { permissionMode: "request-approval" } }),
  ).rejects.toThrow();
});
it("reports a desktop turn once, matches its route, and rechecks archive and project visibility on read", () => {
  let archived = false,
    visible = true;
  const preferences = {
    ...defaultDesktopNotifications,
    enabled: false,
    sound: false,
    approvals: true,
    completed: true,
    attention: true,
  };
  const feed = responseFeed(
    {
      savedPaths: () => (visible ? [path] : []),
      projectThreads: () => ({
        activeThreadId: id,
        threads: [{ id, title: "private" }],
        overrides: archived ? [{ id, archivedTitle: "private" }] : [],
      }),
    },
    () => preferences,
  );
  const observe = (type: "turn" | "completed", threadId = id) =>
    feed.observe({
      requestId: "desktop-request",
      workspacePath: path,
      event: { type, threadId, turnId: "private-turn" },
    });
  observe("turn");
  observe("completed", other);
  expect(feed.snapshot().events).toEqual([]);
  const approval = (approvalKey: string) =>
    feed.observe({
      requestId: "desktop-request",
      workspacePath: path,
      event: {
        type: "fileApprovalRequested",
        threadId: id,
        turnId: "private-turn",
        itemId: "item",
        approvalKey,
        changes: [],
        reason: null,
      },
    });
  approval("first");
  approval("first");
  approval("second");
  preferences.approvals = false;
  approval("muted");
  observe("completed");
  observe("completed");
  expect(feed.snapshot().events).toEqual([
    { sequence: 1, status: "fileApproval" },
    { sequence: 2, status: "fileApproval" },
    { sequence: 3, status: "completed" },
  ]);
  expect(feed.snapshot(false).events).toEqual([{ sequence: 3, status: "completed" }]);
  archived = true;
  expect(feed.snapshot().events).toEqual([]);
  archived = false;
  visible = false;
  expect(feed.snapshot().events).toEqual([]);
});
it("scopes mobile reads, uses the specified route independently of the displayed thread, and delivers one read-only submission per operation", async () => {
  const selected = other;
  const submitMessage = vi.fn(),
    announce = vi.fn();
  const h = chatBridge(
    {
      getProjectThreads: async () => ({ threads: [{ id, title: "A" }] }),
      submitMessage,
    },
    {
      savedPaths: () => [path],
      projectThreads: () => ({ activeThreadId: selected, threads: [{ id, title: "A" }] }),
    },
    announce,
  );
  const [project] = (await h.dispatch({ action: "projects" })) as { id: string }[];
  const [{ id: route }] = (await h.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const op = "phone-operation-001",
    send = { action: "send", route, op, text: "hello" };
  await h.dispatch(send);
  await h.dispatch(send);
  expect(submitMessage).toHaveBeenCalledExactlyOnceWith(
    {
      workspacePath: path,
      expectedThreadId: id,
      requestId: op,
      text: "hello",
      permissionMode: "read-only",
    },
    "mobile",
  );
  expect(announce).toHaveBeenCalledOnce();
  await expect(h.dispatch({ ...send, text: "different" })).rejects.toThrow();
  const event = (type: "turn" | "completed", threadId = id) =>
    h.observe({ requestId: op, workspacePath: path, event: { type, threadId, turnId: "1" } });
  event("turn");
  event("completed", other);
  const msg = (type: "message" | "delta", text: string) =>
    h.observe({
      requestId: op,
      workspacePath: path,
      event: { type, threadId: id, turnId: "1", itemId: "a", text },
    });
  msg("delta", "hel");
  msg("message", "hello");
  msg("delta", "late");
  event("completed");
  expect(await h.dispatch({ action: "progress", route, op })).toEqual({
    timeline: [{ id: expect.any(String), role: "assistant", text: "hello" }],
    reply: "hello",
    status: "completed",
    turnAccepted: true,
  });
});
it("pages back to an editable saved prompt without dropping rows or enabling structured prompts", async () => {
  const threads = [{ id, title: "History" }];
  const raw = Array.from({ length: 27 }, (_, i) => ({
    id: "turn-" + i,
    status: "completed",
    items: [
      {
        id: "user-" + i,
        type: "userMessage",
        content: [
          {
            type: "text",
            text: "message-" + i,
            ...(i === 0 ? {} : { text_elements: i === 1 ? [{ placeholder: "ref" }] : [] }),
          },
        ],
      },
    ],
  }));
  const submitMessage = vi.fn();
  const bridge = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: null, threads }) },
    vi.fn(),
    undefined,
    async () => readHistory(id, raw),
  );
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    const latest = (await bridge.dispatch({ action: "timeline", route })) as ThreadTimeline;
    expect(latest.lines).toHaveLength(24);
    expect(latest.before).toBeTruthy();
    const older = (await bridge.dispatch({
      action: "timeline",
      route,
      text: latest.before,
    })) as ThreadTimeline;
    expect(older.before).toBeUndefined();
    expect([...older.lines, ...latest.lines].map((line) => line.text)).toEqual(
      raw.map((_, i) => "message-" + i),
    );
    expect(older.lines[1]).not.toHaveProperty("editKey", expect.any(String));
    const first = older.lines[0];
    expect(first.role === "user" && first.editKey).toEqual(expect.any(String));
    await bridge.dispatch({
      action: "send",
      route,
      op: "phone-older-message",
      text: "replacement",
      options: { editKey: first.role === "user" && first.editKey },
    });
    expect(submitMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        editFrom: { turnId: "turn-0", expectedLastTurnId: "turn-26", originalText: "message-0" },
      }),
      "mobile",
    );
  } finally {
    await bridge.close();
  }
});

it("binds edit receipts to the original message and latest turn and replays a submission only once", async () => {
  const threads = [{ id, title: "A" }];
  const turn = (turnId: string, prompt: string): RestoredTurn => ({
    threadId: id,
    turnId,
    editablePrompt: true,
    prompt,
    status: "completed",
    events: [],
  });
  const history = [turn("one", "old text"), turn("two", "follow up")];
  const submitMessage = vi.fn();
  const bridge = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: null, threads }) },
    vi.fn(),
    undefined,
    async () => history,
  );
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    const { lines } = (await bridge.dispatch({ action: "timeline", route })) as {
      lines: { editKey: string }[];
    };
    const send = {
      action: "send",
      route,
      op: "phone-editor-first",
      text: "updated",
      options: { editKey: lines[0].editKey },
    };
    await Promise.all([bridge.dispatch(send), bridge.dispatch(send)]);
    expect(submitMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        expectedThreadId: id,
        editFrom: { turnId: "one", expectedLastTurnId: "two", originalText: "old text" },
      }),
      "mobile",
    );
    history.push(turn("three", "arrived on desktop"));
    const stale = { ...send, op: "phone-editor-stale" };
    await expect(bridge.dispatch(stale)).resolves.toMatchObject({ status: "failed" });
    await expect(bridge.dispatch(stale)).resolves.toMatchObject({ status: "failed" });
    expect(submitMessage).toHaveBeenCalledTimes(1);
  } finally {
    await bridge.close();
  }
});
it("projects only recent prompts and assistant text, never structured tools or raw engine IDs", async () => {
  const row: RestoredTurn = {
    threadId: id,
    turnId: "1",
    prompt: "question",
    status: "completed",
    events: [
      { type: "message", threadId: id, turnId: "1", text: "answer" },
      { type: "planDelta", threadId: id, turnId: "1", itemId: "secret", text: "private plan" },
    ],
  };
  const threads = [{ id, title: "Main" }];
  const bridge = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
    vi.fn(),
    undefined,
    async () => [row],
  );
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    await expect(bridge.dispatch({ action: "history", route })).resolves.toEqual({
      lines: [
        { role: "user", text: "question" },
        { role: "assistant", text: "answer" },
      ],
    });
  } finally {
    await bridge.close();
  }
});
it("lists untouched and empty projects, skips archived rows and drops stale routes", async () => {
  let paths = [path, "/demo/empty"],
    archived = false;
  const list = vi.fn(async ({ workspacePath }: { workspacePath: string }) => ({
    threads:
      workspacePath === path
        ? [
            { id, title: "first" },
            { id: other, title: "hidden" },
          ]
        : [],
  }));
  const h = chatBridge(
    { getProjectThreads: list, submitMessage: vi.fn() },
    {
      savedPaths: () => paths,
      projectThreads: () => ({
        activeThreadId: null,
        threads: [],
        overrides: [
          { id: other, archivedTitle: "hidden" },
          ...(archived ? [{ id, archivedTitle: "first" }] : []),
        ],
      }),
    },
    () => {},
  );
  const get = async (action: string, route?: string) =>
    (await h.dispatch({ action, route })) as { id: string; name: string }[];
  const projects = await get("projects");
  expect(projects.map((p) => p.name)).toEqual(["project", "empty"]);
  expect(list).not.toHaveBeenCalled();
  expect(await get("threads", projects[1].id)).toEqual([]);
  const visible = await get("threads", projects[0].id);
  expect(visible.map((t) => t.name)).toEqual(["first"]);
  expect(await get("threads", projects[0].id)).toEqual(visible);
  archived = true;
  expect(await get("threads", projects[0].id)).toEqual([]);
  await expect(h.dispatch({ action: "history", route: visible[0].id })).rejects.toThrow();
  paths = paths.slice(1);
  expect(await get("projects")).toEqual(projects.slice(1));
  await expect(get("threads", projects[0].id)).rejects.toThrow();
});

it("merges command start and completion in place and isolates restored events by turn", () => {
  const command = {
    threadId: id,
    turnId: "one",
    itemId: "private-id",
    command: "pwd",
    cwd: "/private",
    exitCode: null,
    aggregatedOutput: null,
  };
  const { lines } = timelinePage([
    {
      threadId: id,
      turnId: "one",
      prompt: "hi",
      status: "completed",
      events: [
        { ...command, type: "commandStarted", status: "inProgress" },
        { ...command, type: "commandOutputDelta", delta: "stale" },
        {
          ...command,
          type: "commandCompleted",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: "final",
        },
        { ...command, turnId: "other", type: "commandOutputDelta", delta: "wrong" },
        {
          ...command,
          type: "mcpToolCall",
          itemId: "other",
          tool: "search",
          server: "local",
          stage: "completed",
          status: "completed",
        },
      ],
    },
  ]);
  expect(lines.map((l) => l.role)).toEqual(["user", "command", "activity"]);
  expect(lines[1]).toMatchObject({ command: "pwd", output: "final", exitCode: 0 });
  expect(JSON.stringify(lines)).not.toMatch(/private|stale|wrong/);
});

it("ignores desktop-only events before they can evict mobile transcript rows", () => {
  const route = { threadId: id, turnId: "one" };
  const transcript = new MobileTranscript(id, route.turnId);
  for (let index = 0; index < 24; index++) {
    transcript.observe({
      ...route,
      type: "message",
      itemId: "reply-" + index,
      text: "Reply " + index,
    });
  }
  const before = transcript.lines("stream");
  expect(before).toHaveLength(24);
  for (const status of ["running", "completed", "unknown"] as const) {
    expect(
      transcript.observe({ ...route, type: "contextCompaction", itemId: "compact", status }),
    ).toBe(false);
  }
  expect(
    transcript.observe({ ...route, type: "delta", itemId: "next", text: "", phase: "commentary" }),
  ).toBe(false);
  expect(transcript.lines("stream")).toEqual(before);
});

it("preserves interleaved reply, command, file and plan positions across live and restored history", () => {
  const scope = { threadId: id, turnId: "one", itemId: "reused" };
  const turn: RestoredTurn = {
    ...scope,
    prompt: "hello",
    status: "completed",
    events: [
      { ...scope, type: "delta", text: "old" },
      { ...scope, type: "commandOutputDelta", delta: "partial" },
      {
        ...scope,
        type: "fileChange",
        stage: "completed",
        status: "completed",
        changes: [{ operation: "delete", path: "secret path", diff: "secret diff" }],
      },
      {
        ...scope,
        type: "commandCompleted",
        command: "test",
        exitCode: 1,
        status: "failed",
        cwd: "private",
        aggregatedOutput: "",
      },
      { ...scope, type: "plan", text: "**plan**" },
      { ...scope, type: "message", text: "**answer**" },
      { ...scope, type: "delta", text: "late" },
      { ...scope, type: "commandOutputDelta", delta: "late" },
    ],
  };
  const transcript = new MobileTranscript(id, "one");
  for (const e of turn.events) transcript.observe(e);
  const live = transcript.lines("stream", false);
  expect(live).toEqual(timelinePage([turn]).lines.slice(1));
  expect(live.map((row) => row.text)).toEqual(["**answer**", "test", "变更 1 个文件", "**plan**"]);
  expect(new Set(live.map((row) => row.id)).size).toBe(4);
  expect(live[1]).toMatchObject({ output: "", exitCode: 1 });
  expect(live[3]).toMatchObject({ plan: true });
  expect(isProgress({ status: "completed", reply: "**answer**", timeline: live })).toBe(true);
  expect(JSON.stringify(live)).not.toMatch(/private|secret|late|reused/);
});

it("updates the same image view row when a live event finishes", () => {
  const transcript = new MobileTranscript(id, "turn");
  const event = {
    type: "toolDetail",
    toolType: "imageView",
    itemId: "one-image",
    turnId: "turn",
    threadId: id,
    title: "查看图片",
    text: "/private/image.png",
  } as const;
  transcript.observe({ ...event, status: "inProgress" });
  const [running] = transcript.lines("stream", true);
  expect(running).toMatchObject({
    role: "activity",
    kind: "tool",
    toolType: "imageView",
    text: "查看图片",
    status: "inProgress",
  });
  transcript.observe({ ...event, status: "completed" });
  const timeline = transcript.lines("stream");
  expect(timeline).toEqual([{ ...running, status: "completed" }]);
  expect(isProgress({ status: "completed", reply: "", timeline })).toBe(true);
  expect(JSON.stringify(timeline)).not.toContain(event.text);
});

it("deduplicates concurrent creation and resolves only registered opaque project IDs", async () => {
  const project = vi.fn(() => path),
    thread = vi.fn(async () => id);
  const changed = vi.fn();
  const h = chatBridge(
    {
      getProjectThreads: async () => ({ threads: [{ id, title: "New" }] }),
      submitMessage: vi.fn(),
    },
    {
      savedPaths: () => [path],
      projectThreads: () => ({ activeThreadId: null, threads: [{ id, title: "New" }] }),
    },
    vi.fn(),
    undefined,
    undefined,
    undefined,
    { project, thread },
    changed,
  );
  const create = { action: "createProject", op: "mobile-project-request-001", text: "Example" };
  const [one, two] = (await Promise.all([h.dispatch(create), h.dispatch(create)])) as {
    id: string;
  }[];
  expect(one).toEqual(two);
  expect(project).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledExactlyOnceWith(path);
  await expect(h.dispatch({ ...create, text: "Other" })).rejects.toThrow();
  const chat = {
    action: "createThread",
    op: "mobile-thread-request-001",
    route: one.id,
    text: "New",
  };
  thread.mockRejectedValueOnce(new MobileCreationError("not-started"));
  await expect(h.dispatch(chat)).rejects.toThrow("not-started");
  expect(changed).toHaveBeenCalledTimes(1);
  const [created, replay] = await Promise.all([h.dispatch(chat), h.dispatch(chat)]);
  expect(created).toEqual(replay);
  expect(created).toMatchObject({ name: "New", id: expect.not.stringMatching(id) });
  expect(await h.dispatch({ action: "threads", route: one.id })).toEqual([created]);
  expect(thread).toHaveBeenCalledTimes(2);
  expect(changed.mock.calls).toEqual([[path], [path, "threads"]]);
  // A transport failure after thread/start may already have created the engine thread.
  thread.mockRejectedValueOnce(new Error("acknowledgement lost"));
  const uncertain = { ...chat, op: "mobile-thread-unknown-003" };
  await expect(h.dispatch(uncertain)).rejects.toThrow("acknowledgement lost");
  await expect(h.dispatch(uncertain)).rejects.toThrow("acknowledgement lost");
  expect(thread).toHaveBeenCalledTimes(3);
  await expect(
    h.dispatch({ ...chat, op: "mobile-thread-request-002", route: path }),
  ).rejects.toThrow();
});

it("preserves pre-turn rejections across restart and keeps turn failures distinct", async () => {
  const root = mkdtempSync(join(tmpdir(), "mobile-rejections-"));
  const threads = [{ id, title: "Example" }];
  const submitMessage = vi.fn().mockImplementationOnce(() => {
    throw new Error("Expired resource handle");
  });
  const announce = vi.fn();
  let modelAvailable = false;
  const start = () =>
    chatBridge(
      {
        getProjectThreads: async () => ({ threads }),
        readThreadPermission: async () => "read-only",
        submitMessage,
      },
      { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
      announce,
      undefined,
      undefined,
      async () => (modelAvailable ? [{ id: "stale", label: "Stale", efforts: ["high"] }] : []),
      undefined,
      undefined,
      join(root, "operations.sqlite"),
    );
  let bridge = start();
  async function register() {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [row] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    return row.id;
  }
  try {
    const route = await register();
    const send = { action: "send", route, op: "mobile-rejected-operation", text: "A draft" };
    const rejected = { status: "failed", reply: "", submissionRejected: true };
    const staleModel = {
      ...send,
      op: "mobile-rejected-model",
      options: { model: "stale", effort: "high" },
    };
    expect(isProgress(rejected)).toBe(true);
    expect(isProgress({ ...rejected, status: "pending" })).toBe(false);
    expect(isProgress({ ...rejected, submissionRejected: false })).toBe(false);
    expect(isProgress({ status: "failed", reply: "", turnAccepted: true })).toBe(true);
    expect(isProgress({ status: "failed", reply: "", turnAccepted: false })).toBe(false);
    expect(isProgress({ ...rejected, turnAccepted: true })).toBe(false);
    expect(
      isProgress({
        status: "failed",
        reply: "",
        turnAccepted: true,
        failureReason: "permission-changed",
      }),
    ).toBe(false);
    await expect(bridge.dispatch(send)).resolves.toEqual(rejected);
    await expect(bridge.dispatch(send)).resolves.toEqual(rejected);
    await expect(bridge.dispatch({ action: "models" })).resolves.toEqual([]);
    await expect(bridge.dispatch(staleModel)).resolves.toEqual(rejected);
    expect(submitMessage).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();

    const rejectedPermission = { ...send, op: "mobile-rejected-permission" };
    const changedPermission = { ...rejected, failureReason: "permission-changed" };
    await expect(
      bridge.dispatch({
        ...rejectedPermission,
        options: { permissionMode: "request-approval", followSessionPermission: true },
      }),
    ).resolves.toEqual(changedPermission);
    expect(submitMessage).toHaveBeenCalledTimes(1);

    const mismatch = { ...send, op: "mobile-provider-mismatch" };
    await expect(bridge.dispatch(mismatch)).resolves.toMatchObject({ status: "pending" });
    bridge.observe({
      workspacePath: path,
      requestId: mismatch.op,
      event: { type: "error", message: "Other provider", submissionRejected: true },
    });
    await expect(bridge.dispatch({ ...mismatch, action: "progress" })).resolves.toEqual(rejected);

    const started = { ...send, op: "mobile-started-operation" };
    await expect(bridge.dispatch(started)).resolves.toMatchObject({ status: "pending" });
    const source = { workspacePath: path, requestId: started.op };
    bridge.observe({ ...source, event: { type: "turn", threadId: id, turnId: "started" } });
    bridge.observe({
      ...source,
      event: { type: "error", message: "Engine failed", confirmedFailure: true },
    });
    const failed = { status: "failed", reply: "", turnAccepted: true };
    await expect(bridge.dispatch({ ...started, action: "progress" })).resolves.toEqual(failed);

    await bridge.close();
    modelAvailable = true;
    bridge = start();
    expect(await register()).toBe(route);
    await expect(bridge.dispatch({ ...mismatch, action: "progress" })).resolves.toEqual(rejected);
    await expect(bridge.dispatch({ ...send, action: "progress" })).resolves.toEqual(rejected);
    expect(await bridge.stream(route, send.op, new AbortController().signal).json()).toEqual(
      rejected,
    );
    await expect(bridge.dispatch({ ...rejectedPermission, action: "progress" })).resolves.toEqual(
      changedPermission,
    );
    await expect(bridge.dispatch({ ...started, action: "progress" })).resolves.toEqual(failed);
    await expect(bridge.dispatch({ action: "models" })).resolves.toMatchObject([{ id: "stale" }]);
    await expect(bridge.dispatch({ ...staleModel, action: "progress" })).resolves.toEqual(rejected);
    await expect(bridge.dispatch(staleModel)).resolves.toEqual(rejected);
    await expect(bridge.dispatch({ ...staleModel, text: "different" })).rejects.toThrow();
    await expect(bridge.dispatch(send)).resolves.toEqual(rejected);
    await expect(bridge.dispatch(mismatch)).resolves.toEqual(rejected);
    expect(submitMessage).toHaveBeenCalledTimes(3);
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("accepts 1000 completed operations and rejects replay after eviction or host restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "mobile-receipts-"));
  const threads = [{ id, title: "Example" }];
  const submitMessage = vi.fn();
  const start = () =>
    chatBridge(
      {
        getProjectThreads: async () => ({ threads }),
        submitMessage,
      },
      { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: id, threads }) },
      vi.fn(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      join(root, "operations.sqlite"),
    );
  let bridge = start();
  async function register() {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [row] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    return row.id;
  }
  try {
    const route = await register();
    const send = (i: number) => ({
      action: "send",
      route,
      op: "fixture-operation-" + i,
      text: "sample",
    });
    for (let i = 0; i < 1000; i++) {
      const input = send(i);
      await bridge.dispatch(input);
      for (const type of ["turn", "completed"] as const)
        bridge.observe({
          requestId: input.op,
          workspacePath: path,
          event: { type, threadId: id, turnId: "turn" + i },
        });
    }
    await expect(bridge.dispatch(send(0))).resolves.toMatchObject({ status: "completed" });
    await expect(bridge.dispatch({ ...send(0), text: "changed" })).rejects.toThrow();
    for (let i = 1000; i < 1256; i++) await bridge.dispatch(send(i));
    const overflow = send(1256);
    const capacityRejection = { status: "failed", reply: "", submissionRejected: true };
    for (let i = 1256; i < 1264; i++) {
      await expect(bridge.dispatch(send(i))).resolves.toEqual(capacityRejection);
      await expect(bridge.dispatch({ ...send(i), action: "progress" })).resolves.toEqual({
        status: "unknown",
        reply: "",
      });
    }
    await expect(bridge.dispatch(send(1000))).resolves.toMatchObject({ status: "pending" });
    await bridge.close();
    bridge = start();
    expect(await register()).toBe(route);
    await expect(bridge.dispatch(send(0))).resolves.toMatchObject({ status: "completed" });
    await expect(bridge.dispatch(send(1000))).resolves.toMatchObject({ status: "unknown" });
    await expect(bridge.dispatch({ ...overflow, action: "progress" })).resolves.toEqual({
      status: "unknown",
      reply: "",
    });
    expect(await bridge.stream(route, send(0).op, new AbortController().signal).json()).toEqual({
      status: "completed",
      reply: "",
      turnAccepted: true,
    });
    expect(submitMessage).toHaveBeenCalledTimes(1256);
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it("recovers acknowledged creates and resumes only a checkpointed engine thread after restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "mobile-creation-"));
  const project = vi.fn(() => path);
  const engineStart = vi.fn(() => id);
  const thread = vi.fn(
    async (_path: string, name: string, checkpoint?: (id: string) => void, resume?: string) => {
      if (resume) return resume;
      const newId = engineStart();
      if (name === "Recover") checkpoint?.(newId);
      throw Error("lost response");
    },
  );
  const threads = [{ id, title: "Recover" }];
  const setup = () =>
    chatBridge(
      {
        getProjectThreads: async () => ({ threads }),
        submitMessage: vi.fn(),
      },
      { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: null, threads }) },
      vi.fn(),
      undefined,
      undefined,
      undefined,
      { project, thread },
      undefined,
      join(root, "operations.sqlite"),
    );
  let bridge = setup();
  try {
    const add = { action: "createProject", op: "project-op-restart", text: "Example" };
    const row = (await bridge.dispatch(add)) as { id: string };
    const recover = {
      action: "createThread",
      op: "thread-with-checkpoint",
      route: row.id,
      text: "Recover",
    };
    const unknown = { ...recover, op: "thread-before-checkpoint", text: "Unknown" };
    await expect(bridge.dispatch(recover)).rejects.toThrow();
    await expect(bridge.dispatch(unknown)).rejects.toThrow();
    await bridge.close();
    bridge = setup();
    expect(await bridge.dispatch(add)).toEqual(row);
    expect(project).toHaveBeenCalledOnce();
    await expect(bridge.dispatch(unknown)).rejects.toThrow();
    const recovered = await bridge.dispatch(recover);
    expect(thread.mock.lastCall?.[3]).toBe(id);
    expect(await bridge.dispatch(recover)).toEqual(recovered);
    expect(engineStart).toHaveBeenCalledTimes(2);
    await expect(bridge.dispatch({ ...recover, text: "Other" })).rejects.toThrow();
  } finally {
    await bridge.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("resolves structured historical resources exactly in their original phone thread and rechecks project access", async () => {
  const secondPath = "/another/project";
  const paths = [path, secondPath];
  const threads = [
    { id, title: "A" },
    { id: other, title: "B" },
  ];
  const first: ComposerResourceInput = {
    kind: "skills",
    name: "Same",
    path: "/fixture/one/SKILL.md",
  };
  const second: ComposerResourceInput = { ...first, path: "/fixture/two/SKILL.md" };
  const bound = "a".repeat(48);
  const result = { kind: "skill" as const, name: "Same", markdown: "# Fixture" };
  const browse = vi.fn<(input: ComposerResourceInput) => Promise<typeof result>>(
    async () => result,
  );
  const history: typeof import("@host/codex/threads/projectThreads.ts").readProjectThreadHistory =
    async (cwd, _binary, _owner, thread) =>
      readHistory(
        thread,
        [
          {
            id: "turn",
            status: "completed",
            items: [
              {
                id: "question",
                type: "userMessage",
                content: [
                  { type: "text", text: "@Plain @Same", text_elements: [] },
                  { type: "skill", name: first.name, path: first.path },
                  { type: "skill", name: second.name, path: second.path },
                ],
              },
            ],
          },
        ],
        { workspace: cwd },
      );
  const h = chatBridge(
    {
      getProjectThreads: async () => ({ threads }),
      submitMessage: vi.fn(),
      resolveMobileBrowse: (cwd, handle) => {
        if (cwd !== path || handle !== bound) throw Error();
        return first;
      },
    },
    {
      savedPaths: () => paths,
      projectThreads: () => ({ activeThreadId: id, threads }),
    },
    vi.fn(),
    undefined,
    history,
    undefined,
    undefined,
    undefined,
    ":memory:",
    undefined,
    undefined,
    browse,
  );
  try {
    const [project, another] = (await h.dispatch({ action: "projects" })) as { id: string }[];
    const [a, b] = (await h.dispatch({ action: "threads", route: project!.id })) as {
      id: string;
    }[];
    const [otherProject] = (await h.dispatch({ action: "threads", route: another!.id })) as {
      id: string;
    }[];
    const { lines } = (await h.dispatch({ action: "timeline", route: a!.id })) as ThreadTimeline;
    const user = lines.find((line) => line.role === "user");
    if (user?.role !== "user") throw Error();
    const handles =
      user.resourceLabels?.flatMap((label) => (label.browseHandle ? [label.browseHandle] : [])) ??
      [];
    expect(handles).toHaveLength(2);
    expect(new Set(handles).size).toBe(2);
    expect(JSON.stringify(lines)).not.toContain("/fixture/");
    expect(user.resourceLabels?.some((label) => label.name === "Plain")).toBe(false);
    const read = (route: string, handle: string) =>
      h.dispatch({ action: "resourceBrowse", route, text: { handle } });
    await expect(read(a!.id, handles[0]!)).resolves.toEqual(result);
    await expect(read(a!.id, handles[1]!)).resolves.toEqual(result);
    expect(browse.mock.calls.map((args) => args[0])).toEqual([first, second]);
    await expect(read(b!.id, handles[0]!)).rejects.toThrow();
    await expect(read(otherProject!.id, handles[0]!)).rejects.toThrow();
    await expect(read(otherProject!.id, bound)).rejects.toThrow();
    await expect(read(a!.id, first.path)).rejects.toThrow();

    let finish!: (value: typeof result) => void;
    browse.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const raced = read(a!.id, bound);
    paths.shift();
    finish(result);
    await expect(raced).rejects.toThrow();
    expect(browse).toHaveBeenCalledTimes(3);
  } finally {
    await h.close();
  }
});

it("uses the same confirmed duration and answer identity for completed live and historical work", () => {
  const scope = { threadId: id, turnId: "work-turn" };
  const turn: RestoredTurn = {
    ...scope,
    status: "completed",
    prompt: "task",
    durationMs: 65500,
    events: [
      { ...scope, type: "message", itemId: "comment", text: "working", phase: "commentary" },
      {
        ...scope,
        type: "commandCompleted",
        itemId: "cmd",
        command: "test",
        exitCode: 0,
        status: "completed",
        cwd: "private",
        aggregatedOutput: "ok",
      },
      { ...scope, type: "message", itemId: "final", text: "done", phase: "final_answer" },
    ],
  };
  const transcript = new MobileTranscript(id, scope.turnId);
  for (const event of turn.events) transcript.observe(event);
  const timeline = transcript.lines("stream", false, turn.durationMs);
  expect(timeline).toEqual(timelinePage([turn]).lines.slice(1));
  const work = { answer: timeline[2].id, durationMs: 65500 };
  expect(timeline.map((r) => r.work)).toEqual([
    { ...work, fold: true },
    { ...work, fold: true },
    work,
  ]);
  expect(isProgress({ status: "completed", reply: "done", timeline })).toBe(true);
  expect(timelinePage([{ ...turn, status: "interrupted" }]).lines.every((r) => !r.work)).toBe(true);
  expect(transcript.lines("stream", true).every((r) => !r.work)).toBe(true);
});

it("keeps an opaque phone cursor across engine pages and refuses forged receipts", async () => {
  const threads = [{ id, title: "History" }];
  const bridge = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: null, threads }) },
    vi.fn(),
    undefined,
    async (...args) => {
      const page = args[9];
      expect(page?.limit).toBe(4);
      return [
        {
          threadId: id,
          turnId: page?.before ? "old" : "new",
          prompt: page?.before ? "older" : "latest",
          status: "completed",
          events: [],
          ...(!page?.before ? { historyBefore: "engine-token" } : {}),
        },
      ];
    },
  );
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    const latest = (await bridge.dispatch({ action: "timeline", route })) as ThreadTimeline;
    expect(latest.before).toMatch(/^0\.0\.[a-f0-9-]{36}$/);
    const older = (await bridge.dispatch({
      action: "timeline",
      route,
      text: latest.before,
    })) as ThreadTimeline;
    expect(older.lines[0].text).toBe("older");
    expect(older.before).toBeUndefined();
    await expect(
      bridge.dispatch({ action: "timeline", route, text: "engine-token" }),
    ).rejects.toThrow();
  } finally {
    await bridge.close();
  }
});

it("paginates full mobile prompts without making longer desktop previews editable", () => {
  const texts = ["a", "b", "c", "d"].map((c) => c.repeat(32768));
  texts.push("x".repeat(32767) + "🐇");
  const turns = readHistory(
    id,
    texts.map((text, i) => ({
      id: String(i),
      status: "completed",
      items: [{ id: String(i), type: "userMessage", content: [{ type: "text", text }] }],
    })),
  );
  const page = timelinePage(
    turns,
    () => other,
    undefined,
    () => id,
  );
  expect(page.lines.at(-1)).toMatchObject({ truncated: true, text: "x".repeat(32767) });
  expect(page.lines.at(-1)).not.toHaveProperty("editKey");
  expect(page.before).toBeTruthy();
  let cursor = page.before;
  const all = [...page.lines];
  while (cursor && all.length < texts.length) {
    const next = timelinePage(
      turns,
      () => other,
      cursor,
      () => id,
    );
    expect(next.lines.length).toBeGreaterThan(0);
    all.unshift(...next.lines);
    cursor = next.before;
  }
  expect(all.slice(0, -1)).toMatchObject(
    texts.slice(0, -1).map((text) => ({ text, editKey: other })),
  );
  expect(cursor).toBeUndefined();
});
it("projects current activity independently of notification delivery and removes archived targets", async () => {
  const threads = [{ id, title: "Thread" }];
  let archived = false;
  const host = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage: vi.fn() },
    {
      savedPaths: () => [path],
      projectThreads: () => ({
        activeThreadId: id,
        threads,
        overrides: archived ? [{ id, archivedTitle: "Thread" }] : [],
      }),
    },
    vi.fn(),
  );
  const read = async () =>
    (
      (await host.dispatch({
        action: "projects",
      })) as import("@codexbun/mobile-protocol/chats").ProjectEntry[]
    )[0];
  try {
    const source = { requestId: "req", workspacePath: path };
    const ref = { threadId: id, turnId: "t" };
    host.observe({ ...source, event: { ...ref, type: "turn" } });
    host.observe({
      ...source,
      event: {
        ...ref,
        type: "planQuestionRequested",
        itemId: "i",
        questionKey: "private",
        questions: [],
      },
    });
    const project = await read();
    const [route] = (await host.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    expect(project.activities).toMatchObject([
      { id: route.id, name: "Thread", status: "question" },
    ]);
    expect(JSON.stringify(project)).not.toContain("private");
    host.observe({ ...source, event: { ...ref, type: "completed" } });
    expect((await read()).activities?.[0].status).toBe("completed");
    archived = true;
    expect((await read()).activities).toBeUndefined();
  } finally {
    await host.close();
  }
});
