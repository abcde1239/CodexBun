import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openRepo } from "@host/tools/git/repository.ts";
import * as gitProcess from "@host/tools/git/process.ts";
import { readGitStatus, readGitDiff } from "@host/tools/git/worktree";
import { cmd, repo } from "./readFixture";

test("ignores whitespace only in the requested preview, keeping status, index and disk intact", async () => {
  const root = repo();
  const blank = "-空格 [a].txt";
  const mixed = "mixed.txt";
  const binary = "binary.dat";
  const mode = "mode.txt";
  writeFileSync(join(root, blank), "alpha beta\n");
  writeFileSync(join(root, mixed), "near old\nalpha beta\n");
  writeFileSync(join(root, binary), Buffer.from([0, 32, 42]));
  writeFileSync(join(root, mode), "no content change\n");
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  writeFileSync(join(root, blank), "alpha  beta\n");
  cmd(root, "add", "--", blank);
  cmd(root, "update-index", "--chmod=+x", "--", mode);
  writeFileSync(join(root, blank), "alpha    beta\n");
  writeFileSync(join(root, mixed), "near new\nalpha    beta\n");
  writeFileSync(join(root, binary), Buffer.from([0, 32, 32, 42]));
  const files = [blank, mixed, binary, mode, ".git/index"].map((path) => join(root, path));
  const before = files.map((path) => readFileSync(path));
  const statusBefore = await readGitStatus(root);
  expect(statusBefore.entries).toEqual(
    expect.arrayContaining([
      { path: blank, group: "staged", status: "M" },
      { path: blank, group: "unstaged", status: "M" },
    ]),
  );
  for (const group of ["staged", "unstaged"] as const) {
    const selection = { path: blank, group };
    const unfiltered = await readGitDiff(root, selection);
    expect(unfiltered.text).toContain(group === "staged" ? "+alpha  beta" : "+alpha    beta");
    expect(await readGitDiff(root, selection, false)).toEqual(unfiltered);
    expect(await readGitDiff(root, selection, true)).toEqual({
      text: "",
      truncated: false,
      whitespaceOnly: true,
    });
  }
  const meaningful = await readGitDiff(root, { path: mixed, group: "unstaged" }, true);
  expect(meaningful.text).toContain("+near new");
  expect(meaningful.text).not.toContain("+alpha");
  expect((await readGitDiff(root, { path: binary, group: "unstaged" }, true)).text).toMatch(
    /Binary files .* differ/,
  );
  expect((await readGitDiff(root, { path: mode, group: "staged" }, true)).text).toContain(
    "new mode 100755",
  );
  await expect(
    readGitDiff(root, { path: blank, group: "unstaged" }, "--no-index" as unknown as boolean),
  ).rejects.toThrow(/cannot be displayed safely/);
  await expect(readGitDiff(root, { path: "missing", group: "unstaged" }, true)).rejects.toThrow(
    /No matching current Git change/,
  );
  expect(await readGitStatus(root)).toEqual(statusBefore);
  expect(files.map((path) => readFileSync(path))).toEqual(before);
}, 20_000);

test("skips untracked enumeration for working diffs but checks full status before offering unstage", async () => {
  const root = repo();
  const path = "tracked.txt";
  const file = join(root, path);
  writeFileSync(file, "base\n");
  cmd(root, "add", path);
  cmd(root, "commit", "-qm", "base");
  writeFileSync(file, "edit\n");
  const offer = vi.fn();
  const realGit = gitProcess.runGit;
  const spy = vi.spyOn(gitProcess, "runGit").mockImplementation(async (exe, args, ...options) => {
    const result = await realGit(exe, args, ...options);
    if (!args.includes("status") || !args.includes("--untracked-files=all")) return result;
    // Model the 1,000-row cutoff without creating a thousand files on disk.
    const tail = Array.from({ length: 1000 }, (_, i) => `?? output/${i}\0`).join("");
    return { ...result, bytes: Buffer.concat([result.bytes, Buffer.from(tail)]) };
  });
  try {
    const working = await readGitDiff(root, { path, group: "unstaged" }, false, offer);
    expect(working.text).toContain("+edit");
    expect(spy.mock.calls.find(([, args]) => args.includes("status"))?.[1]).toContain(
      "--untracked-files=no",
    );
    cmd(root, "add", path);
    const staged = await readGitDiff(root, { path, group: "staged" }, false, offer);
    expect(staged.text).toContain("+edit");
    expect(offer).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
  await readGitDiff(root, { path, group: "staged" }, false, offer);
  expect(offer).toHaveBeenCalledOnce();
}, 20_000);

test("does not report a disappearing diff as a whitespace-only change", async () => {
  const root = repo();
  const path = "stale.txt";
  const file = join(root, path);
  const original = "alpha beta\n";
  writeFileSync(file, original);
  cmd(root, "add", "--", path);
  cmd(root, "commit", "-qm", "base");
  writeFileSync(file, "meaningful change\n");
  const realGit = gitProcess.runGit;
  const spy = vi.spyOn(gitProcess, "runGit").mockImplementation((filePath, args, ...options) => {
    if (args.includes("--ignore-space-change")) writeFileSync(file, original);
    return realGit(filePath, args, ...options);
  });
  try {
    await expect(readGitDiff(root, { path, group: "unstaged" }, true)).rejects.toThrow(
      /No matching current Git change/,
    );
  } finally {
    spy.mockRestore();
  }
});

test("separates both sides of an unborn index and reads literal Unicode/option-like files without changing index bytes", async () => {
  const root = repo(),
    file = "-图 [abc].txt";
  writeFileSync(join(root, file), "INDEX-only\n");
  cmd(root, "add", "--", file);
  writeFileSync(join(root, file), "WORK-only\n");
  writeFileSync(join(root, "private.txt"), "DO_NOT_DISPLAY");
  const before = readFileSync(join(root, ".git", "index"));
  expect(await readGitStatus(root)).toEqual({
    isRepository: true,
    branch: "main",
    truncated: false,
    entries: [
      { path: file, group: "staged", status: "A" },
      { path: file, group: "unstaged", status: "M" },
      { path: "private.txt", group: "untracked", status: "?" },
    ],
  });
  const staged = await readGitDiff(root, { path: file, group: "staged" });
  expect(staged.text).toContain("+INDEX-only");
  expect(staged.text).not.toMatch(/WORK-only|DO_NOT_DISPLAY/);
  expect(staged.truncated).toBe(false);
  const unstaged = await readGitDiff(root, { path: file, group: "unstaged" });
  expect(unstaged.text).toContain("-INDEX-only");
  expect(unstaged.text).toContain("+WORK-only");
  for (const path of ["private.txt", "-p", "../outside", ":(glob)*", ".", file.toLowerCase() + "!"])
    await expect(readGitDiff(root, { path, group: "staged" })).rejects.toThrow(/matching current/);
  expect(readFileSync(join(root, ".git", "index"))).toEqual(before);
  cmd(root, "add", "--", file);
  await expect(readGitDiff(root, { path: file, group: "unstaged" })).rejects.toThrow(
    /matching current/,
  );
});

test("reuses only identical preview config bytes, never a write check or a rejected revision", async () => {
  const root = repo();
  const config = join(root, ".git", "config");
  const base = readFileSync(config, "utf8");
  const replace = (section: string) => {
    writeFileSync(config, `${base}\n[${section}]\n name = example\n`);
    utimesSync(config, 1700000000, 1700000000);
  };
  replace("user");
  const spy = vi.spyOn(gitProcess, "runGit");
  const parses = () => spy.mock.calls.filter(([, args]) => args[0] === "config").length;
  try {
    await readGitStatus(root);
    await readGitStatus(root);
    expect(parses()).toBe(1);
    await openRepo(root);
    expect(parses()).toBe(2);
    replace("test");
    for (let i = 0; i < 2; i++)
      await expect(readGitStatus(root)).rejects.toThrow(/Unsupported Git repository/);
    expect(parses()).toBe(4);
  } finally {
    spy.mockRestore();
  }
}, 20_000);

test("stops a preview if the config changes while Git parses its snapshot", async () => {
  const root = repo();
  const config = join(root, ".git", "config");
  const realGit = gitProcess.runGit;
  const spy = vi.spyOn(gitProcess, "runGit").mockImplementation(async (exe, args, ...options) => {
    const result = await realGit(exe, args, ...options);
    if (args[0] === "config") writeFileSync(config, "[test]\n name = replacement\n");
    return result;
  });
  try {
    await expect(readGitStatus(root)).rejects.toThrow(/Unsupported Git repository/);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("does not execute project Git, fsmonitor, diff or textconv; rejects config includes and clean filters", async () => {
  const root = repo(),
    name = "sample.txt";
  writeFileSync(join(root, name), "base\n");
  writeFileSync(join(root, ".gitattributes"), "*.txt diff=custom\n");
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  writeFileSync(join(root, name), "next\n");
  const sentinel = join(root, "RAN"),
    command = "echo started > RAN";
  cmd(root, "config", "diff.custom.textconv", command);
  cmd(root, "config", "diff.custom.command", command);
  cmd(root, "config", "core.fsmonitor", command);
  const git = join(root, process.platform === "win32" ? "git.exe" : "git");
  writeFileSync(git, "not Git", { mode: 0o755 });
  vi.stubEnv("PATH", root + delimiter + process.env.PATH);
  const result = await readGitDiff(root, { path: name, group: "unstaged" }, true);
  expect(result.text).toContain("+next");
  expect(existsSync(sentinel)).toBe(false);
  // Revert PATH before using the fixture's setup commands (the host resolves independently).
  vi.unstubAllEnvs();
  rmSync(git); // Win32 also searches the child working directory.
  cmd(root, "config", "filter.secret.clean", command);
  await expect(readGitStatus(root)).rejects.toThrow(
    "Unsupported Git repository layout or configuration.",
  );
  cmd(root, "config", "--remove-section", "filter.secret");
  cmd(root, "config", "include.path", join(root, "PRIVATE-CONFIG"));
  await expect(readGitStatus(root)).rejects.toThrow(
    /^Unsupported Git repository layout or configuration\.$/,
  );
  expect(existsSync(sentinel)).toBe(false);
});

test("case-sensitive exact status matching, bounded patch, file-to-directory and alternate-object redirections fail closed", async () => {
  const root = repo();
  writeFileSync(join(root, "changed"), "old\n");
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  writeFileSync(join(root, "changed"), "long text\n".repeat(22000));
  await expect(readGitDiff(root, { path: "CHANGED", group: "unstaged" })).rejects.toThrow();
  const patch = await readGitDiff(root, { path: "changed", group: "unstaged" });
  expect(patch.truncated).toBe(true);
  expect(Buffer.byteLength(patch.text)).toBeLessThanOrEqual(128 * 1024);
  rmSync(join(root, "changed"));
  mkdirSync(join(root, "changed"));
  writeFileSync(join(root, "changed", "inner"), "inner\n");
  cmd(root, "add", "-A");
  await expect(readGitDiff(root, { path: "changed", group: "staged" })).rejects.toThrow();
  await expect(readGitDiff(root, { path: "changed", group: "staged" }, true)).rejects.toThrow();
  writeFileSync(join(root, ".git", "objects", "info", "alternates"), "/secret/object/database\n");
  await expect(readGitStatus(root)).rejects.toThrow(
    /^Unsupported Git repository layout or configuration\.$/,
  );
});

test("reports renames and unmerged XY states but declines ambiguous diffs; missing Git has a safe diagnostic", async () => {
  const root = repo();
  writeFileSync(join(root, "first"), "base\n");
  cmd(root, "add", "first");
  cmd(root, "commit", "-qm", "base");
  cmd(root, "mv", "first", "renamed");
  expect((await readGitStatus(root)).entries).toEqual([
    { path: "renamed", originalPath: "first", group: "staged", status: "R" },
  ]);
  await expect(readGitDiff(root, { path: "renamed", group: "staged" })).rejects.toThrow(
    /cannot be displayed/,
  );
  cmd(root, "commit", "-qm", "rename");
  cmd(root, "switch", "-qc", "side");
  writeFileSync(join(root, "renamed"), "side\n");
  cmd(root, "commit", "-qam", "side");
  cmd(root, "switch", "-q", "main");
  writeFileSync(join(root, "renamed"), "main\n");
  cmd(root, "commit", "-qam", "main");
  expect(() => cmd(root, "merge", "--no-edit", "side")).toThrow();
  expect((await readGitStatus(root)).entries).toEqual([
    { path: "renamed", group: "unstaged", status: "UU" },
  ]);
  await expect(readGitDiff(root, { path: "renamed", group: "unstaged" })).rejects.toThrow(
    /cannot be displayed/,
  );
  vi.stubEnv("PATH", root);
  await expect(readGitStatus(root)).rejects.toThrow(
    /^Git was not found on the trusted executable path\.$/,
  );
});

test("summary counts HEAD-to-index lines only for complete staged snapshots, never on file preview", async () => {
  const root = repo();
  const name = "-图 [a].txt";
  writeFileSync(join(root, name), "keep\nold\n");
  cmd(root, "add", ".");
  cmd(root, "commit", "-qm", "base");
  writeFileSync(join(root, name), "keep\nnew\nmore\n");
  writeFileSync(join(root, "added"), "one\ntwo");
  cmd(root, "add", ".");
  cmd(root, "config", "diff.external", "missing-external-diff-sentinel");
  cmd(root, "config", "diff.custom.textconv", "missing-textconv-sentinel");
  mkdirSync(join(root, ".git/info"), { recursive: true });
  writeFileSync(join(root, ".git/info/attributes"), "*.txt diff=custom\n");
  const index = readFileSync(join(root, ".git/index"));
  const spy = vi.spyOn(gitProcess, "runGit");
  try {
    expect((await readGitStatus(root)).stagedLines).toEqual({ added: 4, removed: 1 });
    const stats = () => spy.mock.calls.filter(([, args]) => args.includes("--numstat"));
    expect(stats()).toHaveLength(1);
    expect(stats()[0][1]).toEqual(
      expect.arrayContaining(["--cached", "--no-ext-diff", "--no-textconv", "--bare"]),
    );
    expect(stats()[0][1].some((arg) => arg.startsWith("--work-tree="))).toBe(false);
    await readGitDiff(root, { path: name, group: "staged" });
    writeFileSync(join(root, "unknown"), "private");
    expect((await readGitStatus(root)).stagedLines).toBeUndefined();
    rmSync(join(root, "unknown"));
    writeFileSync(join(root, name), "unstaged");
    expect((await readGitStatus(root)).stagedLines).toBeUndefined();
    expect(stats()).toHaveLength(1);
    expect(readFileSync(join(root, ".git/index"))).toEqual(index);
  } finally {
    spy.mockRestore();
  }
});

test("summary distinguishes an empty text addition from binary or incomplete numstat", async () => {
  const root = repo();
  writeFileSync(join(root, "empty"), "");
  cmd(root, "add", ".");
  expect((await readGitStatus(root)).stagedLines).toEqual({ added: 0, removed: 0 });
  writeFileSync(join(root, "binary"), Buffer.from([0, 1, 2]));
  cmd(root, "add", ".");
  expect((await readGitStatus(root)).stagedLines).toBeUndefined();
  const realGit = gitProcess.runGit;
  const spy = vi
    .spyOn(gitProcess, "runGit")
    .mockImplementation((file, args, ...options) =>
      args.includes("--numstat")
        ? Promise.resolve({ bytes: Buffer.alloc(0), truncated: true, code: 0 })
        : realGit(file, args, ...options),
    );
  try {
    const status = await readGitStatus(root);
    expect(status.entries).toHaveLength(2);
    expect(status.stagedLines).toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});

// The worktree tests do not cover commit graph selection, immutable endpoints, or tree-to-tree stats.

test("listed working modifications use live raw patches without trusting stale file state", async () => {
  const root = repo();
  const path = "file.txt";
  const file = join(root, path);
  writeFileSync(file, "old\n");
  cmd(root, "add", path);
  cmd(root, "commit", "-qm", "base");
  writeFileSync(file, "listed\n");
  const spy = vi.spyOn(gitProcess, "runGit");
  const offer = vi.fn();
  const options = { signal: new AbortController().signal, listedModification: true };
  const preview = () => readGitDiff(root, { path, group: "unstaged" }, false, offer, options);
  try {
    expect((await readGitStatus(root)).branch).toBe("main");
    expect(spy.mock.calls.some(([, args]) => args.includes("for-each-ref"))).toBe(false);
    spy.mockClear();
    writeFileSync(file, "current\n");
    expect((await preview()).text).toContain("+current");
    expect(spy.mock.calls.some(([, args]) => args.includes("status"))).toBe(false);
    writeFileSync(file, "old\n");
    await expect(preview()).rejects.toThrow(/No matching/);
    rmSync(file);
    await expect(preview()).rejects.toThrow(/No matching/);
    expect(offer).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
}, 20_000);

test("status scan sees changes between invocations without updating the index or local config", async () => {
  const root = repo();
  const tracked = join(root, "tracked.txt");
  const added = join(root, "新文件.txt");
  writeFileSync(tracked, "base\n");
  cmd(root, "add", "tracked.txt");
  cmd(root, "commit", "-qm", "base");
  const metadata = () => ["index", "config"].map((name) => readFileSync(join(root, ".git", name)));
  const before = metadata();
  const spy = vi.spyOn(gitProcess, "runGit");
  try {
    expect((await readGitStatus(root)).entries).toEqual([]);
    writeFileSync(tracked, "updated\n");
    writeFileSync(added, "new\n");
    expect((await readGitStatus(root)).entries).toEqual(
      expect.arrayContaining([
        { path: "tracked.txt", group: "unstaged", status: "M" },
        { path: "新文件.txt", group: "untracked", status: "?" },
      ]),
    );
    rmSync(added);
    rmSync(tracked);
    expect((await readGitStatus(root)).entries).toEqual([
      { path: "tracked.txt", group: "unstaged", status: "D" },
    ]);
    for (const [, args] of spy.mock.calls) {
      expect(args.includes("core.fscache=true")).toBe(
        process.platform === "win32" && args.includes("status"),
      );
    }
    expect(metadata()).toEqual(before);
  } finally {
    spy.mockRestore();
  }
}, 60000);
