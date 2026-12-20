import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import * as fileIndex from "@host/tools/files/projectIndex.ts";
import type { FileIndexResult } from "@shared/workspace/fileManagement.ts";

const path = "/private/phone-project";
const selectedPath = "/private/desktop-project";
const fileIndexDirectory = "/private/file-index";
const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const sideId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const threads = [{ id, title: "Main" }];

function result(matches: FileIndexResult["matches"] = []): FileIndexResult {
  return {
    matches,
    total: matches.length,
    indexed: matches.length,
    excludedContents: 0,
    updatedAt: 0,
  };
}

async function setup() {
  let saved = [selectedPath, path];
  let archived = false;
  let visibleThreads = threads;
  const suggest = vi.fn(async (_cwd: string, _query: string) => result());
  const close = vi.fn(async () => {});
  const index = vi
    .spyOn(fileIndex, "projectFileIndex")
    .mockReturnValue({ suggest, close, search: vi.fn(), invalidate: vi.fn() });
  const bridge = chatBridge(
    {
      fileIndexDirectory,
      getProjectThreads: async () => ({ threads: visibleThreads }),
      submitMessage: vi.fn(),
      decideCommandApproval: vi.fn(),
    },
    {
      savedPaths: () => saved,
      projectThreads: () => ({
        activeThreadId: id,
        threads,
        ...(archived && { overrides: [{ id, archivedTitle: "Main" }] }),
      }),
    },
    vi.fn(),
  );
  const [, project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const list = () =>
    bridge.dispatch({ action: "threads", route: project.id }) as Promise<{ id: string }[]>;
  const [route] = await list();
  const search = (text: unknown, key: unknown = route.id) =>
    bridge.dispatch({ action: "fileSearch", route: key, text });
  return {
    bridge,
    project,
    search,
    suggest,
    close,
    index,
    list,
    archive: () => {
      archived = true;
    },
    removeProject: () => {
      saved = [selectedPath];
    },
    removeRoute: async () => {
      visibleThreads = [];
      await list();
    },
  };
}

afterEach(() => vi.restoreAllMocks());

it("returns only the first 12 portable project file labels from the saved route's index", async () => {
  const { bridge, search, suggest, index } = await setup();
  const paths = Array.from({ length: 14 }, (_, n) => `src/文件-${n}.ts`);
  suggest.mockResolvedValue(
    result([
      ...[
        "../outside.ts",
        "/absolute.ts",
        "C:/other.ts",
        "src\\other.ts",
        "a/../other.ts",
        ".env",
        "",
      ].map((path) => ({ path })),
      ...paths.map((path) => ({ path, preview: "do not expose", line: 42 })),
    ]),
  );
  try {
    expect(index).not.toHaveBeenCalled();
    await expect(search("文件")).resolves.toEqual({ paths: paths.slice(0, 12) });
    expect(index).toHaveBeenCalledExactlyOnceWith(fileIndexDirectory, expect.any(AbortSignal));
    expect(suggest).toHaveBeenCalledExactlyOnceWith(path, "文件");
  } finally {
    await bridge.close();
  }
});

it("rejects invalid queries, projectless and approval-only requests, and archived routes before indexing", async () => {
  const { bridge, search, suggest, index, list, project, archive } = await setup();
  bridge.observe({
    workspacePath: path,
    requestId: "side-request",
    sideChat: true,
    event: {
      type: "commandApprovalRequested",
      threadId: sideId,
      turnId: "side-turn",
      itemId: "side-item",
      approvalKey: "side-approval",
      command: "git status",
      cwd: path,
      reason: null,
      hasRuleSuggestion: false,
    },
  });
  try {
    const [, side] = await list();
    await expect(search("file", side.id)).rejects.toThrow();
    await expect(search("file", project.id)).rejects.toThrow();
    await expect(bridge.dispatch({ action: "fileSearch", text: "file" })).rejects.toThrow();
    for (const text of [null, "\n", "a".repeat(201)]) await expect(search(text)).rejects.toThrow();
    archive();
    await expect(search("file")).rejects.toThrow();
    expect(index).not.toHaveBeenCalled();
    expect(suggest).not.toHaveBeenCalled();
  } finally {
    await bridge.close();
  }
});

it.each(["archive", "removeProject", "removeRoute"] as const)(
  "does not publish an in-flight search after route invalidation: %s",
  async (invalidate) => {
    const fixture = await setup();
    const pending = Promise.withResolvers<FileIndexResult>();
    fixture.suggest.mockReturnValueOnce(pending.promise);
    try {
      const response = fixture.search("file").catch((error: unknown) => error);
      expect(fixture.suggest).toHaveBeenCalledOnce();
      await fixture[invalidate]();
      pending.resolve(result([{ path: "private-file.ts" }]));
      expect(await response).toBeInstanceOf(Error);
    } finally {
      pending.resolve(result());
      await fixture.bridge.close();
    }
  },
);

it("bounds pending reads, releases failed slots, and aborts and drains the index on bridge close", async () => {
  const { bridge, search, suggest, close, index } = await setup();
  const pending = Array.from({ length: 5 }, () => Promise.withResolvers<FileIndexResult>());
  for (const { promise } of pending) suggest.mockReturnValueOnce(promise);
  const drained = Promise.withResolvers<void>();
  close.mockReturnValue(drained.promise);
  try {
    const responses = pending
      .slice(0, 4)
      .map(() => search("file").catch((error: unknown) => error));
    await expect(search("file")).rejects.toThrow("busy");
    expect(suggest).toHaveBeenCalledTimes(4);
    pending[0].reject(new Error("index failed"));
    expect(await responses[0]).toEqual(new Error("index failed"));
    const replacement = search("next").catch((error: unknown) => error);
    expect(suggest).toHaveBeenCalledTimes(5);

    let closed = false;
    const closing = Promise.resolve(bridge.close()).then(() => {
      closed = true;
    });
    expect(index.mock.calls[0][1].aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    await expect(search("file")).rejects.toThrow();
    expect(suggest).toHaveBeenCalledTimes(5);
    for (const read of pending) read.resolve(result([{ path: "file.ts" }]));
    for (const response of [...responses.slice(1), replacement])
      expect(await response).toBeInstanceOf(Error);
    expect(closed).toBe(false);
    drained.resolve();
    await closing;
  } finally {
    for (const read of pending) read.resolve(result());
    drained.resolve();
    await bridge.close();
  }
});

it("serves path-only suggestions from the real index over authenticated loopback", () => {
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  execFileSync(
    "bun",
    [`--tsconfig=${file("../../../../tsconfig.json")}`, file("./file-search.bun.ts")],
    { timeout: 12000, stdio: "inherit" },
  );
}, 15000);
