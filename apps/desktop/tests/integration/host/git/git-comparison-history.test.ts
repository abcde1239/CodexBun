import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import * as gitProcess from "@host/tools/git/process.ts";
import {
  readGitComparisonHistory,
  readGitComparisonRefs,
  readGitComparisonStats,
} from "@host/tools/git/comparison";
import { cmd, repo } from "./readFixture";

test("lists local tips and detached HEAD, then compares selected commits without using the index or worktree", async () => {
  const root = repo();
  const text = "-图 [a].txt";
  const binary = "binary.dat";
  expect(await readGitComparisonRefs(root)).toEqual({ head: null, refs: [], truncated: false });
  writeFileSync(join(root, text), "old\nkeep\n");
  writeFileSync(join(root, binary), Buffer.from([0, 1, 2]));
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  const from = cmd(root, "rev-parse", "HEAD").toString().trim();
  cmd(root, "branch", "baseline");
  writeFileSync(join(root, text), "new\nkeep\nmore\n");
  writeFileSync(join(root, binary), Buffer.from([0, 1, 3]));
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "target");
  const to = cmd(root, "rev-parse", "HEAD").toString().trim();
  cmd(root, "switch", "-q", "--detach", to);
  cmd(root, "update-ref", "refs/remotes/origin/main", to);
  writeFileSync(join(root, text), "staged only\n");
  cmd(root, "add", "--", text);
  writeFileSync(join(root, text), "worktree only\n");
  const index = join(root, ".git/index");
  const before = readFileSync(index);
  const head = { ref: "HEAD", oid: to };
  const baseline = { ref: "refs/heads/baseline", oid: from };
  expect(await readGitComparisonRefs(root)).toEqual({
    head,
    refs: [baseline, { ref: "refs/heads/main", oid: to }],
    truncated: false,
  });
  expect(await readGitComparisonHistory(root, head)).toEqual({
    commits: [
      { oid: to, subject: "target" },
      { oid: from, subject: "base" },
    ],
    truncated: false,
  });
  const target = { tip: head, commitOid: to };
  const expected = {
    files: [
      { path: text, lines: { added: 2, removed: 1 } },
      { path: binary, lines: null },
    ],
    truncated: false,
  };
  expect(
    await readGitComparisonStats(root, { base: { tip: baseline, commitOid: from }, head: target }),
  ).toEqual(expected);
  expect(
    await readGitComparisonStats(root, { base: { tip: head, commitOid: from }, head: target }),
  ).toEqual(expected);
  expect(readFileSync(index)).toEqual(before);
  expect(readFileSync(join(root, text), "utf8")).toBe("worktree only\n");
}, 20_000);

test("rejects invalid, out-of-history and stale endpoints; uses pinned OIDs if a ref moves after validation", async () => {
  const root = repo();
  const name = "text.txt";
  writeFileSync(join(root, name), "base\n");
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  const from = cmd(root, "rev-parse", "HEAD").toString().trim();
  cmd(root, "branch", "baseline");
  writeFileSync(join(root, name), "target\n");
  cmd(root, "commit", "-qam", "target");
  const to = cmd(root, "rev-parse", "HEAD").toString().trim();
  const base = { tip: { ref: "refs/heads/baseline", oid: from }, commitOid: from };
  const head = { tip: { ref: "refs/heads/main", oid: to }, commitOid: to };
  await expect(
    readGitComparisonStats(root, { base, head: { ...head, commitOid: "HEAD~1" } }),
  ).rejects.toThrow("已失效");
  await expect(
    readGitComparisonStats(root, { base: { ...base, commitOid: to }, head }),
  ).rejects.toThrow("已失效");
  await expect(
    readGitComparisonHistory(root, { ref: "refs/heads/main", oid: from }),
  ).rejects.toThrow("已失效");

  const realGit = gitProcess.runGit;
  const spy = vi.spyOn(gitProcess, "runGit").mockImplementation((file, args, ...options) => {
    if (args.includes("diff-tree")) {
      expect(args.slice(-3)).toEqual([from, to, "--"]);
      cmd(root, "update-ref", "refs/heads/main", from, to);
    }
    return realGit(file, args, ...options);
  });
  try {
    expect(await readGitComparisonStats(root, { base, head })).toEqual({
      files: [{ path: name, lines: { added: 1, removed: 1 } }],
      truncated: false,
    });
    await expect(readGitComparisonStats(root, { base, head })).rejects.toThrow("已失效");
    expect(spy.mock.calls.filter(([, args]) => args.includes("diff-tree"))).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
}, 20_000);

test("does not publish partial or malformed per-file comparison stats", async () => {
  const root = repo();
  cmd(root, "commit", "--allow-empty", "-qm", "base");
  const oid = cmd(root, "rev-parse", "HEAD").toString().trim();
  const head = { tip: { ref: "HEAD", oid }, commitOid: oid };
  const realGit = gitProcess.runGit;
  let output = { bytes: Buffer.from("2\t1\tfile\0"), truncated: true, code: null as number | null };
  const spy = vi
    .spyOn(gitProcess, "runGit")
    .mockImplementation((file, args, ...options) =>
      args.includes("diff-tree") ? Promise.resolve(output) : realGit(file, args, ...options),
    );
  try {
    await expect(readGitComparisonStats(root, { base: head, head })).rejects.toThrow(
      "无法安全读取",
    );
    output = { bytes: Buffer.from("-\t1\tfile\0"), truncated: false, code: 0 };
    await expect(readGitComparisonStats(root, { base: head, head })).rejects.toThrow(
      "无法安全读取",
    );
  } finally {
    spy.mockRestore();
  }
}, 20_000);

test("shares concurrent history only after both live tips match, then rechecks a moved branch", async () => {
  const root = repo();
  cmd(root, "commit", "--allow-empty", "-qm", "base");
  const oid = cmd(root, "rev-parse", "HEAD").toString().trim();
  const api = createWindowWorkspace(async () => [root]);
  const tip = { ref: "refs/heads/main", oid };
  const history = () => api.getGitComparisonHistory({ workspacePath: root, tip });
  const realGit = gitProcess.runGit;
  const gate = Promise.withResolvers<void>();
  let replies = 0;
  const spy = vi.spyOn(gitProcess, "runGit").mockImplementation(async (file, args, ...options) => {
    const result = await realGit(file, args, ...options);
    if (args.includes("rev-parse") || args.includes("for-each-ref")) {
      if (++replies === 4) gate.resolve();
      await gate.promise;
    }
    return result;
  });
  try {
    await api.selectWorkspace();
    const [first, second] = await Promise.all([history(), history()]);
    expect(first.commits[0].oid).toBe(oid);
    expect(second).toEqual(first);
    expect(replies).toBe(4);
    cmd(root, "commit", "--allow-empty", "-qm", "new");
    await expect(history()).rejects.toThrow("已失效");
    expect(spy.mock.calls.filter(([, args]) => args.includes("log"))).toHaveLength(1);
  } finally {
    gate.resolve();
    spy.mockRestore();
    await api.close();
  }
}, 20_000);
