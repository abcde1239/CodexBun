import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createAgentProfiles } from "@host/workspace/resources/agentProfiles.ts";
import { createExternalAgentSessions } from "@host/workspace/resources/externalAgentSessions.ts";
import { createExternalDelegations } from "@host/workspace/resources/externalDelegations.ts";
import { externalAgentHistory } from "@host/workspace/resources/externalAgentHistory.ts";
import { recoveryJournal, scopeHash } from "@host/workspace/resources/agentRecovery.ts";
import type { AgentRow } from "@shared/conversation/externalAgents.ts";

const scope = { workspacePath: "project-private-path", parentThreadId: "conversation-private-id" };
const address = "http://127.0.0.1:4111/";
const answer = "答案".repeat(1500);
const token = "synthetic-test-credential";

async function withDirectory(run: (dir: string) => Promise<void> | void) {
  const root = realpathSync(tmpdir());
  const dir = mkdtempSync(join(root, "a2a-history-"));
  try {
    await run(dir);
  } finally {
    if (dirname(realpathSync(dir)) === root) rmSync(dir, { force: true, recursive: true });
  }
}

function fixture(
  dir: string,
  override?: (
    method: string,
    exchange: number,
  ) =>
    | {
        state?: string;
        text?: string;
        contextId?: string;
      }
    | undefined,
) {
  const credentials = new Map<string, string>();
  const owners: AbortController[] = [];
  const profiles = createAgentProfiles(dir, {
    get: async ({ name }) => credentials.get(name) ?? null,
    set: async ({ name, value }) => {
      credentials.set(name, value);
    },
    delete: async ({ name }) => credentials.delete(name),
  });
  const open = (assertCurrent = () => {}) => {
    const ctrl = new AbortController();
    owners.push(ctrl);
    const settled = vi.fn();
    return {
      ...createExternalAgentSessions(
        (_, parentThreadId, lifetime) =>
          createExternalDelegations({ parentThreadId, lifetime, assertCurrent }),
        dir,
        ctrl.signal,
        profiles,
        settled,
      ),
      settled,
      close: () => ctrl.abort(),
    };
  };
  const methods: string[] = [];
  let exchange = 0;
  let block: Promise<void> | undefined;
  const request = vi.fn(async (url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: false },
        supportedInterfaces: [
          { protocolBinding: "JSONRPC", protocolVersion: "1.0", url: new URL(url).origin + "/" },
        ],
      });
    const { id, method } = JSON.parse(options.body as string);
    methods.push(method);
    if (method === "SendMessage") exchange++;
    const n = exchange;
    const result = override?.(method, n);
    const state = result?.state ?? (n % 2 ? "TASK_STATE_INPUT_REQUIRED" : "TASK_STATE_COMPLETED");
    if (block) await block;
    const task = {
      id: "private-remote-task-" + Math.ceil(n / 2),
      contextId: result?.contextId ?? "private-remote-context",
      status: { state },
      artifacts: [{ parts: [{ text: result?.text ?? answer + "final-suffix" }] }],
    };
    return Response.json({ id, jsonrpc: "2.0", result: method === "GetTask" ? task : { task } });
  });
  vi.stubGlobal("fetch", request);
  return {
    open,
    methods,
    request,
    block: (pending: Promise<void>) => {
      block = pending;
    },
    path: join(dir, "external-history.v1.json"),
    close() {
      for (const owner of owners) owner.abort();
      vi.unstubAllGlobals();
    },
  };
}

async function send(
  api: ReturnType<ReturnType<typeof fixture>["open"]>,
  profileId: string,
  text: string,
  previousId?: string,
) {
  const { ticket } = await api.task({ ...scope, action: "prepare", profileId, text, previousId });
  const { delegationId } = await api.task({ ...scope, action: "confirm", ticket: ticket! });
  return delegationId!;
}

test("opt-in retains only future exchanges and restores bounded display history without dispatch", () =>
  withDirectory(async (dir) => {
    const f = fixture(dir);
    try {
      const first = f.open();
      await first.settings({ action: "toggle", enabled: true });
      const {
        profiles: [peer],
      } = await first.settings({ action: "add", address, bearer: token });
      expect(peer.retainHistory).toBeUndefined();
      const id = await send(first, peer.id, "never persist this prior prompt");
      await vi.waitFor(() => expect(first.settled).toHaveBeenCalledTimes(1));
      expect(existsSync(f.path)).toBe(false);
      const handlesOnly = f.open();
      const [recovered] = (await handlesOnly.task({ ...scope, action: "list" })).rows;
      expect(recovered).toMatchObject({ recovered: true, canCheck: true });
      expect(recovered.task).toBeUndefined();
      expect(recovered.savedExcerpt).toBeUndefined();
      handlesOnly.close();
      const config = await first.settings({ action: "retainHistory", id: peer.id, enabled: true });
      expect(config.profiles[0].retainHistory).toBe(true);
      expect(existsSync(f.path)).toBe(false);
      expect(await send(first, peer.id, "first approved retained prompt", id)).toBe(id);
      await vi.waitFor(() => expect(first.settled).toHaveBeenCalledTimes(2));
      const nextId = await send(first, peer.id, "next approved prompt", id);
      expect(nextId).not.toBe(id);
      await vi.waitFor(() => expect(first.settled).toHaveBeenCalledTimes(3));
      expect(await send(first, peer.id, "same task follow-up", nextId)).toBe(nextId);
      await vi.waitFor(() => expect(first.settled).toHaveBeenCalledTimes(4));
      const raw = readFileSync(f.path, "utf8");
      for (const privateValue of [
        scope.workspacePath,
        scope.parentThreadId,
        address,
        token,
        "private-remote-",
        "never persist this prior prompt",
        "final-suffix",
      ])
        expect(raw).not.toContain(privateValue);
      const live = (await first.task({ ...scope, action: "list", detailId: nextId })).rows.find(
        (r) => r.delegationId === nextId,
      );
      expect(live?.task).toBe("same task follow-up");
      expect(live?.savedExcerpt).toBeUndefined();
      first.close();
      f.request.mockClear();
      const reopened = f.open();
      const list = (await reopened.task({ ...scope, action: "list" })).rows;
      expect(list).toHaveLength(2);
      for (const row of list) {
        expect(row).toMatchObject({ historical: true, canContinue: false, cancelRequested: false });
        expect(row.result).toBeUndefined();
        expect(row.earlier).toBeUndefined();
      }
      const detail = (
        await reopened.task({ ...scope, action: "list", detailId: nextId })
      ).rows.find((r) => r.delegationId === nextId);
      expect(detail).toMatchObject({
        previousId: id,
        state: "completed",
        task: "same task follow-up",
        savedExcerpt: true,
        recovered: true,
        result: { text: answer.slice(0, 2048), truncated: true },
        earlier: [{ task: "next approved prompt", answer: answer.slice(0, 2048), partial: true }],
      });
      for (const foreign of [
        { ...scope, parentThreadId: "other" },
        { ...scope, workspacePath: "other" },
      ])
        expect(
          (await reopened.task({ ...foreign, action: "list", detailId: nextId })).rows,
        ).toEqual([]);
      await expect(reopened.task({ ...scope, action: "cancel", id: nextId })).rejects.toThrow();
      expect(f.request).not.toHaveBeenCalled();
      await expect(
        reopened.task({
          ...scope,
          action: "prepare",
          profileId: peer.id,
          previousId: nextId,
          text: "not authorized by history",
        }),
      ).rejects.toThrow();
      expect(f.methods).toEqual(Array(4).fill("SendMessage"));
      await reopened.task({ ...scope, action: "get", id: nextId });
      const queried = (
        await reopened.task({ ...scope, action: "list", detailId: nextId })
      ).rows.find((r) => r.delegationId === nextId);
      expect(queried).toMatchObject({
        task: "same task follow-up",
        savedExcerpt: true,
        result: { text: answer + "final-suffix", truncated: false },
      });
      expect(queried?.historical).toBeUndefined();
      expect(f.methods).toEqual([...Array(4).fill("SendMessage"), "GetTask"]);
      await reopened.task({ ...scope, action: "forget", id: nextId });
      expect(readFileSync(f.path, "utf8")).not.toContain(nextId);
      await reopened.settings({ action: "remove", id: peer.id });
      expect(existsSync(f.path)).toBe(false);
      expect((await reopened.task({ ...scope, action: "list" })).rows).toEqual([]);
    } finally {
      f.close();
    }
  }));

test.each(["forget", "opt-out"])(
  "cross-window %s purges content and blocks in-flight writes",
  (action) =>
    withDirectory(async (dir) => {
      const f = fixture(dir);
      try {
        const sending = f.open(),
          settings = f.open();
        await settings.settings({ action: "toggle", enabled: true });
        const {
          profiles: [peer],
        } = await settings.settings({ action: "add", address, bearer: token });
        const {
          profiles: [, remote],
        } = await settings.settings({
          action: "add",
          address: "https://remote.example",
          bearer: token,
        });
        await expect(
          settings.settings({ action: "retainHistory", id: remote.id, enabled: true }),
        ).rejects.toThrow();
        const retention = (enabled: boolean) =>
          settings.settings({ action: "retainHistory", id: peer.id, enabled });
        await retention(true);
        const id = await send(sending, peer.id, "delete my retained prompt");
        await vi.waitFor(() => expect(sending.settled).toHaveBeenCalledTimes(1));
        expect(readFileSync(f.path, "utf8")).toContain("delete my retained prompt");
        const { promise, resolve } = Promise.withResolvers<void>();
        f.block(promise);
        await send(sending, peer.id, "do not save after revoked", id);
        if (action === "forget") await settings.task({ ...scope, action: "forget", id });
        else await retention(false);
        expect(existsSync(f.path)).toBe(false);
        if (action === "opt-out") await retention(true);
        resolve();
        await vi.waitFor(() => expect(sending.settled).toHaveBeenCalledTimes(2));
        expect(existsSync(f.path)).toBe(false);
        await send(sending, peer.id, "save only new exchange", id);
        await vi.waitFor(() => expect(sending.settled).toHaveBeenCalledTimes(3));
        const raw = readFileSync(f.path, "utf8");
        expect(raw).toContain("save only new exchange");
        expect(raw).not.toMatch(/delete my retained prompt|do not save after revoked/);
      } finally {
        f.close();
      }
    }),
);

test.each(["attached", "restored"])(
  "a verified GetTask completes the same retained exchange for an %s handle",
  (source) =>
    withDirectory(async (dir) => {
      const f = fixture(dir, (method, n) => {
        if (method === "SendMessage" && n === 2)
          return { state: "TASK_STATE_WORKING", text: "initial progress" };
        if (method === "GetTask")
          return { state: "TASK_STATE_COMPLETED", text: "verified final answer" };
      });
      try {
        const api = f.open();
        await api.settings({ action: "toggle", enabled: true });
        const {
          profiles: [peer],
        } = await api.settings({ action: "add", address, bearer: token });
        await api.settings({ action: "retainHistory", id: peer.id, enabled: true });
        const id = await send(api, peer.id, "first prompt");
        await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(1));
        expect(await send(api, peer.id, "second prompt", id)).toBe(id);
        await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(2));
        const history = () => JSON.parse(readFileSync(f.path, "utf8"));
        expect(history()).toMatchObject([
          {
            state: "running",
            turn: { task: "second prompt", answer: "initial progress", partial: true },
          },
        ]);
        const earlier = history()[0].earlier;
        expect(earlier).toMatchObject([{ task: "first prompt" }]);
        const recheck = { ...scope, action: "get", id } as const;
        const reader = source === "restored" ? f.open() : api;
        if (source === "restored") api.close();
        expect((await reader.task(recheck)).rows[0].state).toBe("completed");
        expect(history()).toEqual([
          expect.objectContaining({
            state: "completed",
            turn: { task: "second prompt", answer: "verified final answer", partial: false },
            earlier,
          }),
        ]);
        reader.close();
        const later = f.open();
        expect(
          (await later.task({ ...scope, action: "list", detailId: id })).rows[0],
        ).toMatchObject({
          state: "completed",
          historical: true,
          result: { text: "verified final answer", truncated: false },
        });
        const persisted = readFileSync(f.path, "utf8");
        await later.task(recheck);
        expect(readFileSync(f.path, "utf8")).toBe(persisted);
        expect(f.methods).toEqual(["SendMessage", "SendMessage", "GetTask", "GetTask"]);
      } finally {
        f.close();
      }
    }),
);

test("a restored waiting-auth exchange stays refreshable through an intermediate auth receipt", () =>
  withDirectory(async (dir) => {
    let checks = 0;
    const f = fixture(dir, (method) => {
      if (method === "SendMessage")
        return { state: "TASK_STATE_AUTH_REQUIRED", text: "initial auth" };
      if (++checks === 1)
        return { state: "TASK_STATE_AUTH_REQUIRED", text: "still waiting for auth" };
      return { state: "TASK_STATE_COMPLETED", text: "answer after auth" };
    });
    try {
      const api = f.open();
      await api.settings({ action: "toggle", enabled: true });
      const {
        profiles: [peer],
      } = await api.settings({ action: "add", address, bearer: token });
      await api.settings({ action: "retainHistory", id: peer.id, enabled: true });
      const id = await send(api, peer.id, "prompt requiring auth");
      await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(1));
      const [initial] = JSON.parse(readFileSync(f.path, "utf8"));
      expect(initial).toMatchObject({
        state: "waiting-auth",
        refresh: { key: expect.any(String) },
      });
      api.close();
      const reader = f.open();
      const recheck = { ...scope, action: "get", id } as const;
      expect((await reader.task(recheck)).rows[0].state).toBe("waiting-auth");
      expect(JSON.parse(readFileSync(f.path, "utf8"))).toEqual([
        { ...initial, turn: { ...initial.turn, answer: "still waiting for auth" } },
      ]);
      expect((await reader.task(recheck)).rows[0].state).toBe("completed");
      expect(JSON.parse(readFileSync(f.path, "utf8"))).toEqual([
        {
          scope: initial.scope,
          profileId: peer.id,
          delegationId: id,
          state: "completed",
          turn: { task: "prompt requiring auth", answer: "answer after auth", partial: false },
        },
      ]);
      expect(f.methods).toEqual(["SendMessage", "GetTask", "GetTask"]);
    } finally {
      f.close();
    }
  }));

test.each(["opt-out/re-enable", "forget", "no prior consent", "conflicting context"])(
  "GetTask does not write a retained answer with %s",
  (condition) =>
    withDirectory(async (dir) => {
      const f = fixture(dir, (method) =>
        method === "SendMessage"
          ? { state: "TASK_STATE_WORKING", text: "partial only" }
          : {
              state: "TASK_STATE_COMPLETED",
              text: "do not retain this answer",
              contextId: condition === "conflicting context" ? "another context" : undefined,
            },
      );
      const get = Promise.withResolvers<void>();
      try {
        const origin = f.open();
        await origin.settings({ action: "toggle", enabled: true });
        const {
          profiles: [peer],
        } = await origin.settings({ action: "add", address, bearer: token });
        const settings = f.open();
        const retain = (enabled: boolean) =>
          settings.settings({ action: "retainHistory", id: peer.id, enabled });
        if (condition !== "no prior consent") await retain(true);
        const id = await send(origin, peer.id, "original prompt");
        await vi.waitFor(() => expect(origin.settled).toHaveBeenCalledTimes(1));
        if (condition === "no prior consent") await retain(true);
        const existing = existsSync(f.path) ? readFileSync(f.path, "utf8") : undefined;
        const reader = f.open();
        origin.close();
        f.block(get.promise);
        const pending = reader.task({ ...scope, action: "get", id });
        await vi.waitFor(() => expect(f.methods).toEqual(["SendMessage", "GetTask"]));
        if (condition === "opt-out/re-enable") {
          await retain(false);
          await retain(true);
        }
        if (condition === "forget") await settings.task({ ...scope, action: "forget", id });
        get.resolve();
        await pending;
        if (condition === "conflicting context")
          expect(readFileSync(f.path, "utf8")).toBe(existing);
        else expect(existsSync(f.path)).toBe(false);
      } finally {
        get.resolve();
        f.close();
      }
    }),
);

test.each(["forgotten", "replaced"])(
  "a late recovery receipt cannot authorize continuation from a %s handle",
  (change) =>
    withDirectory(async (dir) => {
      let contextId: string | undefined;
      const f = fixture(dir, () => ({ contextId, text: "peer asks a question" }));
      const reply = Promise.withResolvers<void>();
      try {
        const origin = f.open();
        await origin.settings({ action: "toggle", enabled: true });
        const {
          profiles: [peer],
        } = await origin.settings({ action: "add", address, bearer: token });
        const id = await send(origin, peer.id, "original prompt");
        await vi.waitFor(() => expect(origin.settled).toHaveBeenCalledTimes(1));
        origin.close();
        const reader = f.open();
        f.block(reply.promise);
        const get = { ...scope, action: "get", id } as const;
        const pending = reader.task(get);
        await vi.waitFor(() => expect(f.methods).toEqual(["SendMessage", "GetTask"]));
        if (change === "forgotten") {
          await f.open().task({ ...scope, action: "forget", id });
        } else {
          const journal = recoveryJournal(dir);
          const [handle] = journal.read();
          contextId = "replacement-context";
          journal.change((r) => r.delegationId === id, { ...handle, contextId });
        }
        reply.resolve();
        expect((await pending).rows.some((r) => r.canContinue)).toBe(false);
        const list = await reader.task({ ...scope, action: "list" });
        expect(list.rows).toEqual(
          change === "forgotten"
            ? []
            : [expect.objectContaining({ recovered: true, canContinue: false })],
        );
        await expect(
          reader.task({
            ...scope,
            action: "prepare",
            profileId: peer.id,
            text: "reply",
            previousId: id,
          }),
        ).rejects.toThrow();
        expect(f.methods).toEqual(["SendMessage", "GetTask"]);
        if (change === "replaced") {
          expect((await reader.task(get)).rows[0].canContinue).toBe(true);
          expect(f.methods).toEqual(["SendMessage", "GetTask", "GetTask"]);
        }
      } finally {
        reply.resolve();
        f.close();
      }
    }),
);

test("peek returns newest live results without restoring or querying the peer", () =>
  withDirectory(async (dir) => {
    const f = fixture(dir);
    try {
      const api = f.open();
      await api.settings({ action: "toggle", enabled: true });
      const {
        profiles: [peer],
      } = await api.settings({ action: "add", address, bearer: token });
      await api.settings({ action: "retainHistory", id: peer.id, enabled: true });
      const lookupCount = f.request.mock.calls.length;
      expect(api.peek(scope)).toEqual([]);
      expect(f.request).toHaveBeenCalledTimes(lookupCount);
      const first = await send(api, peer.id, "first prompt");
      await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(1));
      expect(await send(api, peer.id, "follow-up", first)).toBe(first);
      await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(2));
      const second = await send(api, peer.id, "new task");
      await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(3));
      const requestCount = f.request.mock.calls.length;
      const rows = api.peek(scope);
      expect(rows.map((r) => r.delegationId)).toEqual([second, first]);
      expect(rows[0].result?.text).toBe(answer + "final-suffix");
      expect(rows[0]).not.toHaveProperty("peerId");
      expect(JSON.stringify(rows)).not.toContain("private-remote-");
      rows[0].result!.text = "modified snapshot";
      expect(api.peek(scope)[0].result?.text).toBe(answer + "final-suffix");
      expect(api.peek({ ...scope, parentThreadId: "other" })).toEqual([]);
      expect(api.peek({ ...scope, workspacePath: "other" })).toEqual([]);
      api.close();
      expect(api.peek(scope)).toEqual([]);
      expect(f.open().peek(scope)).toEqual([]);
      expect(f.request).toHaveBeenCalledTimes(requestCount);
    } finally {
      f.close();
    }
  }));

test("peek suppresses a stale lease, disabled configuration or mismatched profile", () =>
  withDirectory(async (dir) => {
    const f = fixture(dir);
    let current = true;
    try {
      const api = f.open(() => {
        if (!current) throw Error("lease retired");
      });
      await api.settings({ action: "toggle", enabled: true });
      const config = await api.settings({ action: "add", address, bearer: token });
      const id = await send(api, config.profiles[0].id, "private prompt");
      await vi.waitFor(() => expect(api.settled).toHaveBeenCalledTimes(1));
      const requestCount = f.request.mock.calls.length;
      const path = join(dir, "external-agents.v1.json");
      expect(api.peek(scope)[0].delegationId).toBe(id);
      current = false;
      expect(api.peek(scope)).toEqual([]);
      current = true;
      writeFileSync(path, JSON.stringify({ ...config, enabled: false }));
      expect(api.peek(scope)).toEqual([]);
      writeFileSync(path, JSON.stringify({ ...config, profiles: [] }));
      expect(api.peek(scope)).toEqual([]);
      writeFileSync(
        path,
        JSON.stringify({
          ...config,
          profiles: [{ ...config.profiles[0], address: "http://127.0.0.1:4112/" }],
        }),
      );
      expect(api.peek(scope)).toEqual([]);
      writeFileSync(path, JSON.stringify(config));
      expect(api.peek(scope)[0].delegationId).toBe(id);
      expect(f.request).toHaveBeenCalledTimes(requestCount);
    } finally {
      f.close();
    }
  }));

test("the local journal evicts older rows by scope and byte limit and ignores oversized snapshots", () =>
  withDirectory((dir) => {
    const history = externalAgentHistory(dir);
    const profileId = randomUUID();
    const scoped = scopeHash("many in one scope");
    const file = join(dir, "external-history.v1.json");
    const row = (task: string): AgentRow => ({
      delegationId: `a2a:${randomUUID()}`,
      name: "Peer",
      profileId,
      state: "completed",
      task,
      result: { text: "字".repeat(2048), truncated: false },
      canContinue: false,
      canCheck: false,
      cancelRequested: false,
    });
    for (let i = 0; i < 25; i++) history.save(scoped, profileId, row(`row ${i}`));
    const entries = history.list(scoped, () => true);
    expect(entries).toHaveLength(24);
    expect(entries[0].turn.task).toBe("row 1");
    // Exercise serialized-byte pressure with larger multi-turn rows across scopes.
    for (let i = 0; i < 45; i++) {
      const current = row("retained");
      for (let j = 0; j < 5; j++) history.save(scopeHash(String(i)), profileId, current);
    }
    expect(readFileSync(file).length).toBeLessThanOrEqual(1024 * 1024);
    expect(history.list(scoped, () => true)).toEqual([]);
    expect(history.list(scopeHash("44"), () => true)[0].earlier).toHaveLength(4);
    expect(history.list(scopeHash("44"), () => false)).toEqual([]);
    const otherProfile = randomUUID();
    history.save(scopeHash("44"), otherProfile, row("another profile"));
    history.remove((entry) => entry.profileId === profileId);
    expect(history.list(scopeHash("44"), () => true).map((entry) => entry.profileId)).toEqual([
      otherProfile,
    ]);
    writeFileSync(file, "x".repeat(1024 * 1024 + 1));
    expect(history.list(scopeHash("44"), () => true)).toEqual([]);
    history.remove(() => true);
    expect(existsSync(file)).toBe(false);
  }));
