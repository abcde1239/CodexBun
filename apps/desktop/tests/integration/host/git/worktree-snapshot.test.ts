import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  captureWorktreeIdentity,
  reclaimWorktree,
  restoreWorktree,
} from "@host/tools/git/worktreeSnapshot.ts";

const temporary = realpathSync.native(tmpdir());
const roots: string[] = [];
const idle = () => {};
afterEach(() => {
  for (const root of roots.splice(0)) {
    if (
      realpathSync.native(root) !== root ||
      dirname(root) !== temporary ||
      !basename(root).startsWith("worktree-snapshot-")
    )
      throw new Error("Unexpected fixture path");
    rmSync(root, { recursive: true, force: true });
  }
});
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}
const seed = repositorySeed((repo) => {
  git(repo, "init", "--template=", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  writeFileSync(join(repo, "note"), "original");
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "base",
  );
});

async function fixture() {
  const root = mkdtempSync(join(temporary, "worktree-snapshot-"));
  roots.push(root);
  const repo = join(root, "project"),
    path = join(root, "managed tree"),
    snapshot = join(root, "recovery", "entry");
  mkdirSync(dirname(snapshot), { mode: 0o700 });
  seed(repo);
  git(repo, "worktree", "add", "-q", "--detach", path);
  const admin = git(path, "rev-parse", "--absolute-git-dir");
  const tree = { repo, path, identity: await captureWorktreeIdentity(repo, path) };
  return { root, repo, path, tree, snapshot, admin };
}

test("moves the enrolled directory and restores its original path, detached commit and empty directories", async () => {
  const { tree, snapshot, path, repo } = await fixture();
  git(
    path,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "detached work",
  );
  const head = git(path, "rev-parse", "HEAD");
  const config = readFileSync(join(repo, ".git", "config"));
  mkdirSync(join(path, "empty"));
  await reclaimWorktree(tree, snapshot, idle);
  expect(existsSync(path)).toBe(false);
  expect(git(snapshot, "rev-parse", "HEAD")).toBe(head);
  mkdirSync(path);
  await expect(restoreWorktree(tree, snapshot, idle)).rejects.toThrow();
  expect(existsSync(join(path, basename(snapshot)))).toBe(false);
  rmdirSync(path);
  await restoreWorktree(tree, snapshot, idle);
  expect(existsSync(snapshot)).toBe(false);
  expect(await captureWorktreeIdentity(repo, path)).toBe(tree.identity);
  expect(git(path, "rev-parse", "HEAD")).toBe(head);
  expect(readFileSync(join(path, "note"), "utf8")).toBe("original");
  expect(existsSync(join(path, "empty"))).toBe(true);
  expect(readFileSync(join(repo, ".git", "config"))).toEqual(config);
}, 30000);

test.each([
  "dirty",
  "staged",
  "untracked",
  "ignored",
  "assume-unchanged",
  "branch",
  "locked",
  "operation",
  "index lock",
])(
  "refuses %s without relocating the checkout",
  async (state) => {
    const { tree, snapshot, path, repo, admin } = await fixture();
    if (state === "dirty" || state === "staged" || state === "assume-unchanged") {
      writeFileSync(join(path, "note"), "changed");
      if (state === "staged") git(path, "add", "note");
      if (state === "assume-unchanged") git(path, "update-index", "--assume-unchanged", "note");
    }
    if (state === "untracked" || state === "ignored") writeFileSync(join(path, state), "keep");
    if (state === "branch") git(path, "switch", "-qc", "topic");
    if (state === "locked") git(repo, "worktree", "lock", path);
    if (state === "operation") mkdirSync(join(admin, "sequencer"));
    if (state === "index lock") writeFileSync(join(admin, "index.lock"), "keep");
    await expect(reclaimWorktree(tree, snapshot, idle)).rejects.toThrow();
    expect(existsSync(join(path, ".git"))).toBe(true);
    expect(existsSync(snapshot)).toBe(false);
  },
  20000,
);

test("rejects peer substitution, a replaced checkout, a different repository and path aliases", async () => {
  const { tree, snapshot, path, repo, root } = await fixture();
  const peer = join(root, "peer");
  git(repo, "worktree", "add", "-q", "--detach", peer);
  await expect(reclaimWorktree({ ...tree, path: peer }, snapshot, idle)).rejects.toThrow();
  const other = join(root, "other");
  mkdirSync(other);
  git(other, "init", "-q");
  await expect(captureWorktreeIdentity(other, path)).rejects.toThrow();
  await expect(captureWorktreeIdentity(repo, repo)).rejects.toThrow();
  const alias = join(root, "alias");
  symlinkSync(dirname(snapshot), alias, "junction");
  await expect(reclaimWorktree(tree, join(alias, "entry"), idle)).rejects.toThrow();
  git(repo, "worktree", "move", path, join(root, "enrolled"));
  git(repo, "worktree", "add", "-q", "--detach", path);
  await expect(reclaimWorktree(tree, snapshot, idle)).rejects.toThrow();
  expect(existsSync(snapshot)).toBe(false);
}, 30000);

test("rechecks idleness at the move boundary in both directions", async () => {
  const { tree, snapshot, path } = await fixture();
  const becomesBusy = () => {
    let seen = false;
    return () => {
      if (seen) throw new Error("active chat");
      seen = true;
    };
  };
  await expect(reclaimWorktree(tree, snapshot, becomesBusy())).rejects.toThrow("active chat");
  await reclaimWorktree(tree, snapshot, idle);
  await expect(restoreWorktree(tree, snapshot, becomesBusy())).rejects.toThrow("active chat");
  expect(existsSync(snapshot)).toBe(true);
  expect(existsSync(path)).toBe(false);
}, 30000);

test.each(["checkout", "admin"])(
  "detects a physical replacement of the %s with identical Git pointers",
  async (kind) => {
    const { tree, snapshot, path, admin, root } = await fixture();
    const original = kind === "checkout" ? path : admin;
    const saved = join(root, "saved");
    renameSync(original, saved);
    cpSync(saved, original, { recursive: true });
    expect(git(path, "status", "--porcelain")).toBe("");
    await expect(reclaimWorktree(tree, snapshot, idle)).rejects.toThrow();
    expect(existsSync(snapshot)).toBe(false);
  },
  20000,
);

test("an occupied or edited snapshot stays in place for recovery", async () => {
  const { tree, snapshot, path } = await fixture();
  mkdirSync(snapshot);
  await expect(reclaimWorktree(tree, snapshot, idle)).rejects.toThrow();
  rmdirSync(snapshot);
  await reclaimWorktree(tree, snapshot, idle);
  writeFileSync(join(snapshot, "ignored"), "preserve");
  await expect(restoreWorktree(tree, snapshot, idle)).rejects.toThrow();
  expect(readFileSync(join(snapshot, "ignored"), "utf8")).toBe("preserve");
  expect(existsSync(path)).toBe(false);
}, 30000);

// GetCompressedFileSizeW reports bytes occupied, including transparent NTFS
// compression. Reading the ordinary file size alone cannot establish savings.
function allocation(paths: string[]): { allocated: number; compressed: boolean }[] {
  const script = `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Add-Type -Name Disk -Namespace Fixture -MemberDefinition '[DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern uint GetCompressedFileSizeW(string path, IntPtr high);'
$rows = foreach ($path in (ConvertFrom-Json $env:FIXTURE_FILES)) {
  @{allocated=[Fixture.Disk]::GetCompressedFileSizeW($path,[IntPtr]::Zero); compressed=(([IO.File]::GetAttributes($path) -band 0x800) -ne 0)}
}

ConvertTo-Json -InputObject @($rows) -Compress
`;
  return JSON.parse(
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { env: { ...process.env, FIXTURE_FILES: JSON.stringify(paths) }, encoding: "utf8" },
    ),
  );
}

test.skipIf(process.platform !== "win32")(
  "NTFS reduces allocated bytes only for eligible individual files and restores identical bytes",
  async (context) => {
    const { tree, snapshot, path, repo } = await fixture();
    const drive = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "([IO.DriveInfo]::new($env:FIXTURE_ROOT)).DriveFormat",
      ],
      {
        env: { ...process.env, FIXTURE_ROOT: path.slice(0, 3) },
        encoding: "utf8",
      },
    );
    context.skip(drive.trim() !== "NTFS", "Fixture volume does not support NTFS compression");
    const data = Buffer.alloc(1024 * 1024, 0x61);
    const shared = join(repo, ".git", "fixture-private");
    writeFileSync(shared, data);
    linkSync(shared, join(path, "hardlinked"));
    mkdirSync(join(path, "nested"));
    const names = ["compress me.bin", "hardlinked", join("nested", "child"), "over-budget.bin"];
    writeFileSync(join(path, names[0]), data);
    writeFileSync(join(path, names[2]), data);
    writeFileSync(join(path, names[3]), Buffer.alloc(8 * 1024 * 1024 + 1, 65));
    git(path, "add", ".");
    git(
      path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "compression fixture",
    );
    const before = allocation(names.map((name) => join(path, name)));
    context.skip(
      before.some((row) => row.compressed),
      "Fixture volume already compresses new files",
    );
    // Exercise the desktop runtime's Windows directory leases and process timeout.
    const engine = new URL("../../../../src/host/tools/git/worktreeSnapshot.ts", import.meta.url)
      .href;
    const runInHost = (action: "reclaimWorktree" | "restoreWorktree") =>
      execFileSync(
        "bun",
        [
          "--no-env-file",
          "-e",
          `const engine = await import(process.argv[1]);
        const tree = JSON.parse(process.argv[3]);
        await engine[process.argv[2]](tree, process.argv[4], () => {});`,
          engine,
          action,
          JSON.stringify(tree),
          snapshot,
        ],
        { timeout: 20000, windowsHide: true },
      );
    runInHost("reclaimWorktree");
    const after = allocation(names.map((name) => join(snapshot, name)));
    expect(after[0].compressed).toBe(true);
    expect(after[0].allocated).toBeLessThan(before[0].allocated);
    console.info(`NTFS fixture allocation: ${before[0].allocated} -> ${after[0].allocated} bytes`);
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(readFileSync(shared).equals(data)).toBe(true);
    runInHost("restoreWorktree");
    expect(readFileSync(join(path, names[0])).equals(data)).toBe(true);
    expect(await captureWorktreeIdentity(repo, path)).toBe(tree.identity);
  },
  90_000,
);

test.skipIf(process.platform !== "win32")(
  "an unavailable compression pass still yields a restorable snapshot",
  async () => {
    const { tree, snapshot, path } = await fixture();
    const file = join(path, "note");
    const bytes = Buffer.alloc(128 * 1024, 65);
    writeFileSync(file, bytes);
    git(
      path,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qam",
      "readonly file",
    );
    chmodSync(file, 0o444);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await reclaimWorktree(tree, snapshot, idle);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining("snapshot retained"));
      await restoreWorktree(tree, snapshot, idle);
      expect(readFileSync(file).equals(bytes)).toBe(true);
    } finally {
      warning.mockRestore();
      if (existsSync(file)) chmodSync(file, 0o666);
    }
  },
  30000,
);
