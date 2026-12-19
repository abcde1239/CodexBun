import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { watchProcessClose } from "../../../platform/process/processStop.ts";
import { excludeWindowsReparse, physical, readRaw } from "../../../tools/git/unstage.ts";
import {
  withWorktreeDirectories,
  worktreeParentIdentity,
} from "../../../tools/git/worktreeParent.ts";
import {
  createTaskCheckout,
  unsafeTask,
  verifyTaskCheckout,
  readTaskBaseline,
  type TaskCheckout,
} from "../isolatedTaskCheckout.ts";
import {
  maxTaskFile,
  requireCompensationPlatform,
  withTaskFile,
  withTaskIndexLock,
  type FileState,
} from "./taskFile.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxPaths = 8;
const maxReceipt = maxTaskFile * 2;
const maxProposal = maxPaths * (maxTaskFile * 2 + 512);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const invalidRequest = () => new Error("Invalid isolated task request or write scope.");

function filePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 160 &&
    path
      .split("/")
      .every(
        (part) =>
          /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(part) &&
          !/[. ]$/.test(part) &&
          !/^(?:git~\d|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part),
      )
  );
}

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidRequest();
  return value as Record<string, unknown>;
}

async function readReceipt(path: string, limit = maxReceipt) {
  const checked = new Set<string>();
  const info = await physical(path, "file", checked);
  if (!info || info.nlink !== 1n) throw unsafeTask();
  await excludeWindowsReparse(checked);
  const chunks: Buffer[] = [];
  await readRaw(path, info, limit, (chunk) => chunks.push(Buffer.from(chunk)));
  return record(JSON.parse(utf8.decode(Buffer.concat(chunks))) as unknown);
}

const receiptPath = (root: string, path: string, kind: "before" | "after") =>
  join(root, `${createHash("sha256").update(path).digest("hex")}.${kind}.json`);

async function ownedFiles<T>(
  checkout: TaskCheckout,
  paths: readonly string[],
  run: (readBaseline: (path: string) => Promise<Buffer>) => Promise<T>,
) {
  const repo = await verifyTaskCheckout(checkout);
  const admin = repo.args[0].slice("--git-dir=".length);
  const parents = new Set<string>();
  for (const path of paths) {
    for (
      let dir = dirname(join(checkout.worktree, path));
      dir !== checkout.worktree;
      dir = dirname(dir)
    ) {
      if (dir === dirname(dir)) throw unsafeTask();
      parents.add(dir);
    }
  }
  return withWorktreeDirectories(checkout.worktree, (hold) =>
    withWorktreeDirectories(admin, async () => {
      const ordered = [...parents].sort((a, b) => a.length - b.length);
      // Check from the root outward before acquiring each descendant handle.
      const checked = new Set<string>();
      for (const dir of ordered) {
        await physical(dir, "dir", checked);
        hold(dir);
      }
      await excludeWindowsReparse(checked);
      return withTaskIndexLock(join(admin, "index.lock"), async () => {
        const current = await verifyTaskCheckout(checkout);
        if (current.args[0] !== repo.args[0]) throw unsafeTask();
        return run((path) => readTaskBaseline(current, checkout.head, path, maxTaskFile));
      });
    }),
  );
}

type FailurePhase = "prepare" | "command" | "proposal" | "preflight" | "apply";
type TaskFailureResult = {
  id: string;
  worktree: string;
  applied: string[];
  phase: FailurePhase;
  reviewPath?: string;
};
export class IsolatedTaskFailure extends Error {
  readonly result: TaskFailureResult;
  constructor(result: TaskFailureResult) {
    super("Isolated task did not complete; inspect the retained worktree before retrying.");
    this.result = result;
  }
}

async function writeReceipt(path: string, value: object) {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function requireAbsent(path: string) {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry) throw unsafeTask();
}

function invoke(program: string, args: string[], cwd: string, collect: boolean) {
  return new Promise<Buffer>((resolve, reject) => {
    // Trusted, explicit argv only. Prevent inherited Git routing from accidentally
    // making a normal Git command operate on the caller's index or worktree.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
    );
    const child = spawn(program, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", collect ? "pipe" : 2, "inherit"],
    });
    const lifecycle = watchProcessClose(child);
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      void lifecycle
        .stop()
        .finally(() =>
          reject(
            new Error("Isolated command exceeded the execution limit; no proposal was applied."),
          ),
        );
    }
    const timer = setTimeout(stop, 5 * 60_000);
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stopped) return;
      bytes += chunk.length;
      if (bytes > maxProposal) stop();
      else chunks.push(chunk);
    });
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("Isolated command could not be launched."));
    });
    void lifecycle.closed.then((code) => {
      clearTimeout(timer);
      if (stopped) return;
      if (code === 0) resolve(Buffer.concat(chunks, bytes));
      else
        reject(new Error("Isolated command did not exit successfully; no proposal was applied."));
    });
  });
}

function proposal(output: Buffer, allowed: readonly string[]) {
  const value: unknown = JSON.parse(utf8.decode(output));
  if (!Array.isArray(value) || value.length > allowed.length) throw invalidRequest();
  const changes = new Map<string, Buffer>();
  for (const item of value as unknown[]) {
    const row = record(item);
    if (
      Object.keys(row).length !== 2 ||
      !filePath(row.path) ||
      !allowed.includes(row.path) ||
      changes.has(row.path) ||
      typeof row.text !== "string"
    )
      throw invalidRequest();
    const bytes = Buffer.from(row.text, "utf8");
    if (bytes.length > maxTaskFile || bytes.includes(0) || utf8.decode(bytes) !== row.text)
      throw invalidRequest();
    changes.set(row.path, bytes);
  }
  return changes;
}

export async function runIsolatedTask({
  source,
  runs,
  program,
  args,
  paths = [],
  onCreated,
}: {
  source: string;
  runs: string;
  program: string;
  args: string[];
  paths?: string[];
  onCreated?: (id: string, worktree: string) => void;
}) {
  if (
    !isAbsolute(program) ||
    args.length > 64 ||
    args.reduce((total, arg) => total + arg.length, 0) > 16000 ||
    paths.length > maxPaths ||
    !paths.every(filePath) ||
    new Set(paths.map((path) => path.toLowerCase())).size !== paths.length
  )
    throw invalidRequest();
  if (paths.length) requireCompensationPlatform();
  const executable = await realpath(program);
  if (process.platform === "win32" && !/\.exe$/i.test(executable)) throw invalidRequest();
  const id = randomUUID();
  const parentIdentity = await worktreeParentIdentity(runs, source);
  const run = join(runs, id);
  await withWorktreeDirectories(runs, async () => {
    if ((await worktreeParentIdentity(runs, source)) !== parentIdentity) throw unsafeTask();
    await mkdir(run, { mode: 0o700 });
  });
  const checkout = await createTaskCheckout(source, run);
  onCreated?.(id, checkout.worktree);
  const runIdentity = await worktreeParentIdentity(run);
  const withJournal = <T>(use: () => Promise<T>) =>
    withWorktreeDirectories(run, async () => {
      if ((await worktreeParentIdentity(run)) !== runIdentity) throw unsafeTask();
      return use();
    });
  const applied: string[] = [];
  let reviewPath: string | undefined;
  let phase: FailurePhase = "prepare";
  try {
    await withJournal(() => writeReceipt(join(run, "task.json"), { version: 1, id, ...checkout }));
    const snapshots = new Map<string, FileState>();
    async function verifyFile(path: string, baseline: Buffer, original?: FileState) {
      return withTaskFile(join(checkout.worktree, path), (read) => {
        const state = read();
        if (!state.bytes.equals(baseline) || (original && state.signature !== original.signature))
          throw unsafeTask();
        return state;
      });
    }
    if (paths.length)
      await ownedFiles(checkout, paths, async (baseline) => {
        for (const path of paths) {
          const snapshot = await verifyFile(path, await baseline(path));
          if (snapshot.bytes.includes(0)) throw unsafeTask();
          utf8.decode(snapshot.bytes);
          snapshots.set(path, snapshot);
        }
      });
    phase = "command";
    const output = await invoke(executable, args, checkout.worktree, paths.length > 0);
    if (paths.length) {
      phase = "proposal";
      const changes = proposal(output, paths);
      const proposedPaths = [...changes.keys()];
      phase = "preflight";
      if (proposedPaths.length)
        await withJournal(() =>
          ownedFiles(checkout, proposedPaths, async (baseline) => {
            // Validate every proposed path before the first write. File checks are
            // repeated under their exclusive handles just before each mutation.
            for (const path of proposedPaths) {
              await verifyFile(path, await baseline(path), snapshots.get(path)!);
              await requireAbsent(receiptPath(run, path, "before"));
              await requireAbsent(receiptPath(run, path, "after"));
            }
            phase = "apply";
            for (const [path, bytes] of changes) {
              const original = snapshots.get(path)!;
              if (original.bytes.equals(bytes)) continue;
              if (!(await baseline(path)).equals(original.bytes)) throw unsafeTask();
              // Preserve the original before mutation. Before-only grants no undo.
              await writeReceipt(receiptPath(run, path, "before"), {
                path,
                bytes: original.bytes.toString("base64"),
              });
              const after = await withTaskFile(join(checkout.worktree, path), (read, write) => {
                if (read().signature !== original.signature) throw unsafeTask();
                reviewPath = path;
                return write(original.signature, bytes);
              });
              await writeReceipt(receiptPath(run, path, "after"), {
                path,
                signature: after.signature,
                base: checkout.identity,
              });
              applied.push(path);
              reviewPath = undefined;
            }
          }),
        );
    }
    return { id, worktree: checkout.worktree, applied };
  } catch {
    throw new IsolatedTaskFailure({
      id,
      worktree: checkout.worktree,
      applied,
      phase,
      ...(reviewPath && { reviewPath }),
    });
  }
}

export async function compensateIsolatedFile(runs: string, id: string, path: string) {
  requireCompensationPlatform();
  if (!uuid.test(id) || !filePath(path)) throw invalidRequest();
  await worktreeParentIdentity(runs);
  const run = join(runs, id);
  const runIdentity = await worktreeParentIdentity(run);
  return withWorktreeDirectories(run, async () => {
    if ((await worktreeParentIdentity(run)) !== runIdentity) throw unsafeTask();
    const task = await readReceipt(join(run, "task.json"), 8192);
    const { source, worktree, identity, head } = task;
    if (
      task.version !== 1 ||
      task.id !== id ||
      typeof source !== "string" ||
      typeof worktree !== "string" ||
      resolve(worktree) !== worktree ||
      dirname(worktree) !== run ||
      typeof identity !== "string" ||
      typeof head !== "string"
    )
      throw unsafeTask();
    const before = await readReceipt(receiptPath(run, path, "before"));
    const after = await readReceipt(receiptPath(run, path, "after"), 1024);
    if (
      before.path !== path ||
      after.path !== path ||
      after.base !== identity ||
      typeof before.bytes !== "string" ||
      typeof after.signature !== "string"
    )
      throw unsafeTask();
    const original = Buffer.from(before.bytes, "base64");
    if (original.length > maxTaskFile || original.toString("base64") !== before.bytes)
      throw unsafeTask();
    const signature = after.signature;
    await ownedFiles({ source, worktree, identity, head }, [path], async (readBaseline) => {
      const baseline = await readBaseline(path);
      // A before receipt is not an authority for bytes. Only the verified
      // original committed blob may ever be restored, even if JSON was altered.
      if (!baseline.equals(original)) throw unsafeTask();
      return withTaskFile(join(worktree, path), (_read, write) => write(signature, baseline));
    });
    return { id, worktree, compensated: path };
  });
}
