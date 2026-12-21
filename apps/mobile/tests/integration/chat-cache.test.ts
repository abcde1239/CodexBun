import { expect, it, vi } from "vite-plus/test";
import { submittedPrompt, outstandingPrompts } from "../../src/features/composer/threadDrafts.ts";
import { createChatCache } from "../../src/infrastructure/storage/chatCache.ts";
it("keeps receipt anchors without retaining historical bodies, including duplicate and follow-up prompts", () => {
  const anchor = { role: "assistant" as const, id: "a", text: "x".repeat(200_000) };
  const old = { role: "user" as const, text: "again" };
  const prompt = submittedPrompt({ op: "1", text: old.text }, [anchor, old]);
  expect(JSON.stringify(prompt.baseline).length).toBeLessThan(150);
  expect(outstandingPrompts([prompt], [anchor, old])).toEqual([prompt]);
  expect(outstandingPrompts([prompt], [anchor, old, { ...old }])).toEqual([]);
  const previous = { ...old, id: "u" };
  const follow = submittedPrompt({ op: "2", text: old.text, followUp: true }, [previous, anchor]);
  expect(outstandingPrompts([follow], [previous, anchor])).toEqual([follow]);
  expect(outstandingPrompts([follow], [previous, { ...old, id: "new" }, anchor])).toEqual([]);
});

it("expires idle histories without dropping refreshed pages or leaving a timer after clear", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async () => Response.json({ lines: [{ role: "assistant", text: "ok" }] }));
  const cache = createChatCache({ origin: "https://example.test", token: "phone" });
  try {
    await cache.history("a");
    await cache.history("b");
    vi.advanceTimersByTime(60_000);
    await cache.history("b");
    vi.advanceTimersByTime(60_001);
    expect(cache.cachedHistory("a")).toBeUndefined();
    expect(cache.cachedHistory("b")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    cache.clear();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("keeps a single submission per active thread across view changes and waits for its receipt to persist", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "phone" });
  const save = Promise.withResolvers<void>();
  const fetcher = vi.fn(async () => Response.json({ status: "pending", reply: "" }));
  vi.stubGlobal("fetch", fetcher);
  try {
    const a = cache.submit("a", "receipt-a", "one", {}, () => save.promise);
    expect(cache.pendingSend("a")?.result).toBe(a);
    expect(() => cache.submit("a", "duplicate", "two", {}, async () => {})).toThrow();
    await cache.submit("b", "receipt-b", "three", {}, async () => {});
    expect(fetcher.mock.calls).toHaveLength(1);
    save.resolve();
    await a;
    expect(fetcher.mock.calls).toHaveLength(2);
    expect(cache.pendingSend("a")).toBeUndefined();
    expect(
      await cache.submit("a", "receipt-c", "four", {}, async () => {
        throw Error();
      }),
    ).toEqual({ kind: "not-sent" });
    expect(fetcher.mock.calls).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("separates a fetch boundary and cooldown from a cache cancellation before dispatch", async () => {
  const cache = createChatCache({ origin: "https://submission.test", token: "phone" });
  const save = Promise.withResolvers<void>();
  const persist = vi.fn(() => save.promise);
  const fetcher = vi.fn(
    async () =>
      new Response(null, {
        status: 503,
        headers: { "Retry-After": "30" },
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    const canceled = cache.submit("a", "local", "one", {}, persist);
    await Promise.resolve();
    expect(persist).toHaveBeenCalledOnce();
    cache.clear();
    save.resolve();
    await expect(canceled).resolves.toEqual({ kind: "not-sent" });
    expect(fetcher).not.toHaveBeenCalled();

    const dispatch = vi.fn();
    await expect(cache.submit("a", "first", "one", {}, async () => {}, dispatch)).resolves.toEqual({
      kind: "unconfirmed",
    });
    await expect(cache.submit("a", "second", "two", {}, async () => {}, dispatch)).resolves.toEqual(
      { kind: "not-sent" },
    );
    expect(dispatch).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  [
    "relay JSON",
    () => Response.json({}, { status: 404, headers: { "X-CodexBun-Protocol": "1-2" } }),
    { kind: "not-sent", reason: "route" },
  ],
  ["proxy JSON", () => Response.json({}, { status: 404 }), { kind: "unconfirmed" }],
  [
    "proxy HTML",
    () => new Response("missing", { status: 404, headers: { "Content-Type": "text/html" } }),
    { kind: "unconfirmed" },
  ],
] as const)("classifies %s through the message route contract", async (_kind, response, result) => {
  vi.stubGlobal("fetch", response);
  try {
    const cache = createChatCache({ origin: "https://share-route.test", token: "phone" });
    expect(await cache.submit("a", "original", "draft", {}, async () => {})).toEqual(result);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps cached history on a gateway's HTML refusal and clears it on a host permission denial", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  const lines = [{ role: "assistant", text: "previous reply" }];
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ lines }))
      .mockResolvedValueOnce(
        new Response("forbidden", { status: 403, headers: { "Content-Type": "text/html" } }),
      )
      .mockResolvedValueOnce(
        Response.json({}, { status: 403, headers: { "X-CodexBun-Protocol": "1-2" } }),
      ),
  );
  try {
    await cache.history("t");
    await expect(cache.history("t")).rejects.toThrow("gateway");
    expect(cache.cachedHistory("t")).toEqual(lines);
    await expect(cache.history("t")).rejects.toMatchObject({ status: 403 });
    expect(cache.cachedHistory("t")).toBeUndefined();
  } finally {
    cache.clear();
    vi.unstubAllGlobals();
  }
});
it.each([true, false])(
  "rechecks the project and share after a relay restart (authorized=%s)",
  async (authorized) => {
    const cache = createChatCache({ origin: "https://example.test", token: "device" });
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      expect(options.method).toBe("GET");
      const path = new URL(url).pathname;
      seen.push(path);
      if (path === "/v1/projects")
        return Response.json({ projects: [{ id: "p", name: "project", threads: [] }] });
      if (path.endsWith("/threads"))
        return Response.json({ threads: authorized ? [{ id: "t", name: "thread" }] : [] });
      if (seen.length <= 2) return Response.json({}, { status: 404 });
      return Response.json({ lines: [{ role: "assistant", text: "restored" }] });
    });
    try {
      const read = cache.readThread("p", "t", 0, false);
      if (authorized)
        await expect(read).resolves.toEqual([{ role: "assistant", text: "restored" }]);
      else await expect(read).rejects.toMatchObject({ status: 404 });
      expect(seen).toEqual([
        "/v1/threads/t/timeline",
        "/v1/threads/t/history",
        "/v1/projects",
        "/v1/projects/p/threads",
        ...(authorized ? ["/v1/threads/t/timeline"] : []),
      ]);
    } finally {
      cache.clear();
      vi.unstubAllGlobals();
    }
  },
);
it("deduplicates directory reads on navigation and discards malformed history before caching", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ projects: [] }))
    .mockResolvedValueOnce(Response.json({ projects: [{ id: "p", name: "Project", threads: [] }] }))
    .mockResolvedValueOnce(Response.json({ lines: [{ role: "command", text: "cmd" }] }))
    .mockResolvedValueOnce(Response.json({ lines: [{ role: "assistant", text: "ok" }] }));
  vi.stubGlobal("fetch", fetcher);
  try {
    await Promise.all([cache.projects(), cache.projects()]);
    await cache.projects();
    expect(fetcher).toHaveBeenCalledOnce();
    cache.invalidateProjects();
    expect((await cache.projects()).projects[0].id).toBe("p");
    await expect(cache.history("t")).rejects.toThrow("Invalid conversation history");
    expect(cache.cachedHistory("t")).toBeUndefined();
    expect(await cache.history("t")).toEqual([{ role: "assistant", text: "ok" }]);
  } finally {
    cache.clear();
    vi.unstubAllGlobals();
  }
});
it("keeps a post-create directory read when an older poll completes later", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  let resolve!: (response: Response) => void;
  const fresh = [{ id: "new", name: "New" }];
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockReturnValueOnce(
        new Promise<Response>((done) => {
          resolve = done;
        }),
      )
      .mockResolvedValueOnce(Response.json({ threads: fresh })),
  );
  try {
    const old = cache.threads("p");
    cache.invalidateThreads("p");
    expect(await cache.threads("p")).toEqual(fresh);
    resolve(Response.json({ threads: [] }));
    await expect(old).rejects.toThrow();
    expect(cache.cachedThreads("p")).toEqual(fresh);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("shares a history prefetch, serves its fresh snapshot and drops a late result after invalidation", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  let reply = (_v: Response) => {};
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        reply = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    const a = cache.history("t", 30000),
      b = cache.history("t", 30000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const final = cache.refreshHistory("t");
    reply(Response.json({ lines: [{ role: "assistant", text: "current" }] }));
    expect(await a).toEqual(await b);
    expect(fetcher).toHaveBeenCalledTimes(2);
    reply(Response.json({ lines: [{ role: "assistant", text: "completed" }] }));
    expect(await final).toEqual([{ role: "assistant", text: "completed" }]);
    expect(await cache.history("t", 30000)).toEqual(await final);
    const late = cache.history("t");
    cache.clear();
    reply(Response.json({ lines: [] }));
    await expect(late).rejects.toThrow();
    expect(cache.cachedHistory("t")).toBeUndefined();
  } finally {
    cache.clear();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])(
  "does not restart the history refresh of a removed share (network error: %s)",
  async (networkError) => {
    const cache = createChatCache({ origin: "https://example.test", token: "device" });
    const response = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(response.promise)
      .mockResolvedValue(Response.json({ lines: [{ role: "assistant", text: "removed chat" }] }));
    vi.stubGlobal("fetch", fetcher);
    try {
      const prefetch = cache.history("removed");
      const refresh = cache.readThread("project", "removed", 0, true);
      cache.forgetHistory([{ id: "removed", name: "Removed" }]);
      if (networkError) response.reject(new Error("offline"));
      else response.resolve(Response.json({ lines: [] }));
      await expect(prefetch).rejects.toThrow("superseded read");
      await expect(refresh).rejects.toThrow("superseded read");
      expect(fetcher).toHaveBeenCalledOnce();
      expect(cache.cachedHistory("removed")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("warms the leading shared conversations and shares concurrent directory reads", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    seen.push(path);
    if (path.endsWith("/threads"))
      return Response.json({
        threads: path.includes("/empty/") ? [] : [{ id: path.split("/")[3], name: "Thread" }],
      });
    if (path.endsWith("/timeline")) return Response.json({ lines: [] });
    return Response.json({ references: [], partial: false });
  });
  try {
    const projects = ["empty", "project", "unused"].map((id) => ({ id, name: id, threads: [] }));
    const resources = cache.warmResources();
    const first = cache.warmDirectories(projects, {});
    await Promise.all([
      resources,
      first,
      cache.threads("project"),
      cache.warmDirectories(projects, {}),
    ]);
    await cache.resources("t", "plugins");
    await cache.resources("other-project-thread", "skills");
    expect(seen.sort()).toEqual([
      "/v1/projects/empty/threads",
      "/v1/projects/project/threads",
      "/v1/projects/unused/threads",
      "/v1/resources/apps",
      "/v1/resources/plugins",
      "/v1/resources/skills",
      "/v1/threads/project/timeline",
      "/v1/threads/unused/timeline",
    ]);
  } finally {
    cache.clear();
    vi.unstubAllGlobals();
  }
});

it("preloads without a project and isolates handles from a legacy host by conversation", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    seen.push(path);
    if (path.startsWith("/v1/resources/")) return Response.json({}, { status: 404 });
    return Response.json({
      references: [{ kind: "skills", name: "Demo", handle: path }],
      partial: false,
    });
  });
  try {
    await cache.warmResources();
    await cache.warmResources();
    const a = await cache.resources("a", "skills");
    const b = await cache.resources("b", "skills");
    expect(a.references[0].handle).not.toBe(b.references[0].handle);
    expect(seen.sort()).toEqual([
      "/v1/resources/apps",
      "/v1/resources/plugins",
      "/v1/resources/skills",
      "/v1/threads/a/resources/skills",
      "/v1/threads/b/resources/skills",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("invalidates visible resource snapshots and rejects late reads after catalog access is denied", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "device" });
  const revisions: number[] = [];
  const unsubscribe = cache.subscribeResourceInvalidation(() =>
    revisions.push(cache.resourceEpoch()),
  );
  let resolveSkills!: (response: Response) => void;
  vi.stubGlobal("fetch", (url: string) =>
    url.endsWith("/skills")
      ? new Promise<Response>((resolve) => {
          resolveSkills = resolve;
        })
      : Promise.resolve(Response.json({}, { status: 403 })),
  );
  try {
    const late = cache.resources("t", "skills");
    const denied = cache.resources("t", "apps");
    await expect(denied).rejects.toThrow();
    expect(revisions).toEqual([1]);
    resolveSkills(Response.json({ references: [], partial: false }));
    await expect(late).rejects.toThrow("superseded read");
    unsubscribe();
    cache.clear();
    expect(revisions).toEqual([1]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shares only pending older pages and rejects them after forgetting the chat", async () => {
  const cache = createChatCache({ origin: "https://example.test", token: "phone" });
  const fetcher = vi.fn(async () => Response.json({ lines: [] }));
  vi.stubGlobal("fetch", fetcher);
  try {
    const first = cache.olderHistory("a", "p");
    await Promise.all([first, cache.olderHistory("a", "p"), cache.olderHistory("a", "q")]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const pending = cache.olderHistory("a", "p");
    cache.forgetHistory([{ id: "a", name: "A" }]);
    await expect(pending).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["timeline", "history"])(
  "retains optional attachment preparation through %s validation and cache",
  async (endpoint) => {
    const attachments = [
      { name: "brief.txt", mimeType: "text/plain", preparation: { kind: "body" } },
      {
        name: "table.xlsx",
        mimeType: "application/octet-stream",
        preparation: { kind: "excerpt", range: { kind: "xlsx", sheet: 1 } },
      },
      {
        name: "reference.bin",
        mimeType: "application/octet-stream",
        preparation: { kind: "reference" },
      },
      {
        name: "scan.pdf",
        mimeType: "application/octet-stream",
        preparation: { kind: "unavailable" },
      },
      { name: "legacy.txt", mimeType: "text/plain" },
    ];
    const lines = [{ role: "user", text: "review inputs", attachments }];
    let valid = true;
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith(`/${endpoint}`)) return Response.json({}, { status: 404 });
      return Response.json({
        lines: valid
          ? lines
          : [
              {
                role: "user",
                text: "invalid",
                attachments: [
                  {
                    ...attachments[1],
                    preparation: {
                      kind: "excerpt",
                      range: { kind: "xlsx", sheet: 0, path: "private" },
                    },
                  },
                ],
              },
            ],
      });
    });
    const cache = createChatCache({ origin: "https://example.test", token: "phone" });
    try {
      expect(await cache.history("thread")).toEqual(lines);
      expect(cache.cachedHistory("thread")).toEqual(lines);
      valid = false;
      await expect(cache.refreshHistory("thread")).rejects.toThrow("Invalid conversation history");
      expect(cache.cachedHistory("thread")).toEqual(lines);
    } finally {
      cache.clear();
      vi.unstubAllGlobals();
    }
  },
);

it.each(["complete", "interrupted", "unbind", "legacy", "permission", "route", "cleared"])(
  "dispatches attachments only after upload: %s",
  async (scenario) => {
    const cache = createChatCache({ origin: "https://example.test", token: "phone" });
    const dispatch = vi.fn();
    const sent: unknown[] = [];
    let chunks = 0;
    const id = "00000000-0000-4000-8000-000000000001";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/catalog"))
        return Response.json({
          models: [],
          attachments: true,
          attachmentChunks: scenario !== "legacy",
        });
      if (typeof init.body !== "string") throw Error("missing json");
      const body = JSON.parse(init.body);
      if (url.endsWith("/attachment-chunks")) {
        if (body.cancel) return Response.json({ id, offset: 0 });
        chunks++;
        if (scenario === "unbind") cache.clear();
        if (chunks === 2 && (scenario === "permission" || scenario === "route"))
          return Response.json(
            {},
            {
              status: scenario === "permission" ? 403 : 404,
              headers: { "X-CodexBun-Protocol": "1-2" },
            },
          );
        if (scenario === "interrupted" && chunks === 2) throw Error("offline");
        return Response.json({ id, offset: body.offset + body.chunk.length });
      }
      sent.push(body);
      return Response.json({ status: "pending", reply: "" });
    });
    try {
      await cache.catalog(0);
      if (scenario === "cleared") cache.clear();
      const inline = scenario === "legacy" || scenario === "cleared";
      const options = {
        attachments: [{ name: "x.txt", mimeType: "text/plain", base64: "YWFh".repeat(55000) }],
      };
      const op = "attachment-operation";
      const result = await cache.submit("a", op, "hello", options, async () => {}, dispatch);
      expect(chunks).toBe(inline ? 0 : scenario === "unbind" ? 1 : 2);
      if (scenario === "complete" || inline) {
        expect(result.kind).toBe("received");
        expect(dispatch).toHaveBeenCalledOnce();
        expect(sent).toEqual([
          {
            op,
            text: "hello",
            ...(inline ? { options } : { options: {}, uploadId: id }),
          },
        ]);
      } else {
        expect(result.kind).toBe("not-sent");
        if (scenario === "permission" || scenario === "route")
          expect(result).toMatchObject({ reason: scenario });
        expect(dispatch).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
      }
    } finally {
      cache.clear();
      vi.unstubAllGlobals();
    }
  },
);
