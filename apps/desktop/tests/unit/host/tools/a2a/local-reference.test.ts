import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { resolveContextReference } from "@host/workspace/context/resolveContextReference.ts";
import { createExternalAgentSessions } from "@host/workspace/resources/externalAgentSessions.ts";
import { createExternalDelegations } from "@host/workspace/resources/externalDelegations.ts";
import { createAgentProfiles } from "@host/workspace/resources/agentProfiles.ts";

test("local references bind one Git layer and reject drift without sending source", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-ref-"));
  const path = "例 [1].ts";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, windowsHide: true });
  const write = (value: string) => writeFileSync(join(dir, path), value + "\n");
  const ctrl = new AbortController();
  const ref = (group: "file" | "staged" | "unstaged", file = path) =>
    resolveContextReference(
      dir,
      group === "file" ? { kind: "file", path: file } : { kind: "git-diff", group, path: file },
      ctrl.signal,
    );
  try {
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    write("old");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "start");
    write("staged-code");
    git("add", ".");
    write("unstaged-code");
    const staged = await ref("staged"),
      unstaged = await ref("unstaged"),
      file = await ref("file");
    for (const [job, args] of [
      [staged, ["--cached"]],
      [unstaged, []],
    ] as const) {
      const patch = git(
        "--literal-pathspecs",
        "-c",
        "core.quotePath=false",
        "diff",
        ...args,
        "--no-color",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        "--",
        path,
      );
      expect(job.revision).toBe(createHash("sha256").update(patch).digest("hex"));
    }
    expect(staged.pointer).toMatchObject({ head: git("rev-parse", "HEAD").toString().trim() });
    for (const item of [staged, unstaged, file]) {
      expect(item.pointer.path).toBe(path);
      expect(JSON.stringify(item.pointer)).not.toMatch(
        /staged-code|patchSha256|identity|modifiedNs/,
      );
    }
    writeFileSync(join(dir, ".env.local"), "fixture");
    await expect(ref("file", ".env.local")).rejects.toThrow();
    await expect(ref("file", "../outside")).rejects.toThrow();
    write("legitimate \uFFFD");
    expect((await ref("unstaged")).revision).toHaveLength(64);
    writeFileSync(join(dir, path), Buffer.from([65, 0xff, 10]));
    await expect(ref("unstaged")).rejects.toThrow();
    write("changed since preview");
    expect(await staged.valid()).toBe(true);
    expect(await unstaged.valid()).toBe(false);
    expect(await file.valid()).toBe(false);
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "next",
    );
    expect(await staged.valid()).toBe(false);
  } finally {
    ctrl.abort();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

async function withLocalPeer(
  run: (fixture: {
    api: ReturnType<typeof createExternalAgentSessions>;
    scope: { workspacePath: string; parentThreadId: string };
    profileId: string;
    messages: string[];
    outcomes: unknown[][];
  }) => Promise<void>,
) {
  const root = realpathSync(tmpdir());
  const dir = mkdtempSync(join(root, "a2a-session-"));
  const owner = new AbortController();
  const messages: string[] = [];
  const outcomes: unknown[][] = [];
  const address = "http://localhost:8765/";
  const profiles = createAgentProfiles(dir, {
    get: async () => JSON.stringify([address, "test"]),
    set: async () => {},
    delete: async () => true,
  });
  const api = createExternalAgentSessions(
    (_, parentThreadId, lifetime) =>
      createExternalDelegations({ parentThreadId, lifetime, assertCurrent() {} }),
    dir,
    owner.signal,
    profiles,
    undefined,
    (...args) => {
      outcomes.push(args);
    },
  );
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: false },
        supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: address }],
      });
    const { id, params } = JSON.parse(options.body as string);
    messages.push(params.message.parts[0].text);
    return Response.json({
      id,
      jsonrpc: "2.0",
      result: { task: { id: "t", contextId: "c", status: { state: "TASK_STATE_COMPLETED" } } },
    });
  });
  try {
    await api.settings({ action: "toggle", enabled: true });
    const profileId = (await api.settings({ action: "add", address, bearer: "test" })).profiles[0]
      .id;
    await run({
      api,
      scope: { workspacePath: dir, parentThreadId: "parent" },
      profileId,
      messages,
      outcomes,
    });
  } finally {
    owner.abort();
    vi.unstubAllGlobals();
    if (dirname(realpathSync(dir)) === root) rmSync(dir, { recursive: true, force: true });
  }
}

test("a changed reference consumes the ticket, a fresh preview sends exactly once", () =>
  withLocalPeer(async ({ api, scope, profileId, messages }) => {
    const dir = scope.workspacePath;
    const path = "example.ts";
    const prepare = () =>
      api.task({
        ...scope,
        action: "prepare",
        profileId,
        text: "Update",
        context: { kind: "file", path },
      });
    const confirm = (ticket: string) => api.task({ ...scope, action: "confirm", ticket });
    writeFileSync(join(dir, path), "original");
    const a = await prepare();
    writeFileSync(join(dir, path), "modified file");
    expect((await confirm(a.ticket!)).staleReference).toBe(true);
    await expect(confirm(a.ticket!)).rejects.toThrow();
    expect(messages).toEqual([]);
    const b = await prepare();
    expect(b.preview).toBe(
      `Update\n\n${JSON.stringify({ context: { root: realpathSync(dir), path, kind: "file" } })}`,
    );
    await confirm(b.ticket!);
    expect(messages).toEqual([b.preview]);
  }));

test("only the approved host call can dispatch a new output pointer, without creating the file", () =>
  withLocalPeer(async ({ api, scope, profileId, messages, outcomes }) => {
    const dir = scope.workspacePath;
    const kind = "new-file";
    const path = "reports/result.md";
    mkdirSync(join(dir, "reports"));
    mkdirSync(join(dir, "actual"));
    symlinkSync(join(dir, "actual"), join(dir, "linked"), "junction");
    writeFileSync(join(dir, "reports", "existing.md"), "leave unchanged");
    const req = {
      ...scope,
      action: "prepare",
      profileId,
      text: "Generate",
      output: { kind, path },
    } as const;
    const callOwner = {};
    await expect(api.task(req)).rejects.toThrow();
    for (const path of ["reports/existing.md", "absent/result.md", "linked/result.md"]) {
      await expect(
        api.task({ ...req, output: { kind, path } }, undefined, callOwner),
      ).rejects.toThrow();
    }
    const approved = await api.task(req, undefined, callOwner);
    expect(approved.preview).toBe(
      `Generate\n\n${JSON.stringify({ output: { root: realpathSync(dir), path, kind } })}`,
    );
    const confirm = { ...scope, action: "confirm", ticket: approved.ticket! } as const;
    const guard = vi.fn();
    await expect(api.task(confirm, guard, {})).rejects.toThrow();
    expect(messages).toEqual([]);
    expect(guard).not.toHaveBeenCalled();
    await expect(api.task(confirm, guard, callOwner)).resolves.toMatchObject({
      delegationId: expect.any(String),
    });
    await expect(api.task(confirm, guard, callOwner)).rejects.toThrow();
    expect(guard).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([approved.preview]);
    expect(existsSync(join(dir, path))).toBe(false);
    await vi.waitFor(() => expect(outcomes).toEqual([[scope, "completed"]]));
    expect((await api.task({ ...scope, action: "list" })).rows[0]?.task).toBe("Generate");
  }));

test.each(["new file", "replaced parent"] as const)(
  "a %s after preview invalidates the output ticket before dispatch",
  (change) =>
    withLocalPeer(async ({ api, scope, profileId, messages }) => {
      const dir = scope.workspacePath;
      const parent = join(dir, "reports");
      mkdirSync(parent);
      const callOwner = {};
      const { ticket } = await api.task(
        {
          ...scope,
          action: "prepare",
          profileId,
          text: "Generate",
          output: { kind: "new-file", path: "reports/result.md" },
        },
        undefined,
        callOwner,
      );
      if (change === "new file") writeFileSync(join(parent, "result.md"), "not ours");
      else {
        renameSync(parent, join(dir, "previous"));
        mkdirSync(parent);
      }
      const confirm = { ...scope, action: "confirm", ticket: ticket! } as const;
      const guard = vi.fn();
      await expect(api.task(confirm, guard, callOwner)).resolves.toMatchObject({
        staleReference: true,
      });
      await expect(api.task(confirm, guard, callOwner)).rejects.toThrow();
      expect(guard).not.toHaveBeenCalled();
      expect(messages).toEqual([]);
    }),
);
