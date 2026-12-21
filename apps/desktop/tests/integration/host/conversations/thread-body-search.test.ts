import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createThreadBodySearch } from "@host/workspace/threads/threadBodySearch.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { allocateScratch } from "@host/workspace/localChat/localScratch.ts";

const id = (n: number) => `0198eb48-8953-7f24-9acc-${String(n).padStart(12, "0")}`;
function turn(turnId: string, text: string, moderated = false) {
  return {
    id: turnId,
    itemsView: "full",
    status: "completed",
    items: [{ id: "message", type: "agentMessage", text, moderation: { moderated } }],
  };
}

test("authorizes registered and projectless scopes and preserves distinct turn IDs through paging", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "chat-search-")));
  const make = (name: string) => realpathSync.native(mkdtempSync(join(root, name)));
  const first = make("first");
  const second = make("second");
  const outside = make("outside");
  const scratchBase = join(root, "local");
  const store = createThreadStore(join(root, "store"));
  store.select(first);
  store.select(second);
  const scratch = allocateScratch(scratchBase, () => [first, second]);
  scratch.bind(id(3), "Projectless");
  const row = (n: number, cwd: string, extra = {}) => ({
    id: id(n),
    cwd,
    source: "cli",
    ephemeral: false,
    archived: false,
    ...extra,
  });
  const data = [
    row(1, first),
    row(2, second),
    row(3, scratch.cwd(), { source: "appServer", originator: "codexBun" }),
    row(4, outside),
    row(5, first, { archived: true }),
    row(6, first, { ephemeral: true }),
    row(7, first, { source: "appServer", originator: "codexBun" }),
  ];
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "thread/list") {
      expect(params.currentAccountOnly).toBe(true);
      expect(params.archived).toBe(false);
      const ids = params.includedThreadIds as string[] | undefined;
      return { data: ids ? data.filter((r) => ids.includes(r.id)) : data, nextCursor: null };
    }
    expect(method).toBe("thread/turns/list");
    expect(params.sortDirection).toBe("desc");
    expect(params.itemsView).toBe("full");
    expect([id(1), id(2), id(3)]).toContain(params.threadId);
    if (params.threadId === id(1)) {
      return params.cursor
        ? {
            data: [turn("older-original", "a".repeat(511_990) + "prefix NEEDLE.+ suffix")],
            nextCursor: null,
          }
        : {
            data: [
              turn("newer-original", "prefix NEEDLE.+ suffix"),
              turn("hidden", "needle.+", true),
            ],
            nextCursor: "opaque-older-page",
          };
    }
    return { data: [turn("other-original", "needle.+")], nextCursor: null };
  });
  const open = vi.fn(async () => ({ request, close: async () => {} }));
  const search = createThreadBodySearch({
    store,
    scratchBase,
    owner: new AbortController().signal,
    open,
  });
  try {
    expect(open).not.toHaveBeenCalled();
    const firstPage = await search({ kind: "start", id: "request", query: "needle.+" });
    expect(firstPage).toMatchObject({ more: false, partial: [] });
    expect(
      firstPage?.hits.map(({ workspacePath, threadId, turnId }) => [
        workspacePath,
        threadId,
        turnId,
      ]),
    ).toEqual([
      [first, id(1), "newer-original"],
      [first, id(1), "older-original"],
      [second, id(2), "other-original"],
      ["local-chat:", id(3), "other-original"],
    ]);
    expect(firstPage?.hits[1].snippet).toEqual({
      before: "…" + "a".repeat(49) + "prefix ",
      match: "NEEDLE.+",
      after: " suffix",
    });
  } finally {
    scratch.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("cancellation aborts the owned engine and ignores its late response", async () => {
  const pending = Promise.withResolvers<{ data: never[]; nextCursor: null }>();
  const started = Promise.withResolvers<AbortSignal>();
  const close = vi.fn(async () => {});
  const search = createThreadBodySearch({
    store: {
      registeredPaths: () => [],
      savedProjectSettings: () => undefined,
      savedProjectCatalog: () => ({ registeredCount: 0, projects: [] }),
      projectThreads: () => {
        throw new Error("Unexpected project read");
      },
    },
    scratchBase: "unused",
    owner: new AbortController().signal,
    open: async ({ signal }) => ({
      request: () => {
        started.resolve(signal!);
        return pending.promise;
      },
      close,
    }),
  });
  const response = search({ kind: "start", id: "stale", query: "needle" });
  const signal = await started.promise;
  await search({ kind: "cancel", id: "stale" });
  expect(signal.aborted).toBe(true);
  pending.resolve({ data: [], nextCursor: null });
  await expect(response).resolves.toBeNull();
  expect(close).toHaveBeenCalledOnce();
});

test("a continuation rechecks authorization and reports a withdrawn route as partial", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "chat-search-authorization-")));
  const store = createThreadStore(join(root, "store"));
  store.select(root);
  const row = { id: id(8), cwd: root, source: "cli", ephemeral: false, archived: false };
  let available = true;
  let historyReads = 0;
  const search = createThreadBodySearch({
    store,
    scratchBase: join(root, "local"),
    owner: new AbortController().signal,
    open: async () => ({
      async request(method, params) {
        if (method === "thread/list") return { data: available ? [row] : [], nextCursor: null };
        const page = ++historyReads;
        expect(method).toBe("thread/turns/list");
        expect(params).toMatchObject({ threadId: id(8) });
        return { data: [turn("page-" + page, "same phrase")], nextCursor: "cursor-" + page };
      },
      async close() {},
    }),
  });
  try {
    const page = await search({ kind: "start", id: "scan", query: "same phrase" });
    expect(page?.hits).toHaveLength(4);
    expect(page).toMatchObject({ more: true, partial: [] });
    available = false;
    await expect(search({ kind: "next", id: "scan" })).resolves.toEqual({
      hits: [],
      more: false,
      partial: ["unavailable"],
    });
    expect(historyReads).toBe(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
