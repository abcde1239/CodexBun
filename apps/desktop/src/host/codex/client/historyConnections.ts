import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { openAppServer } from "./appServer.ts";
import { resolveCodexCommand } from "../runtime/launchCommand.ts";

type Server = Awaited<ReturnType<typeof openAppServer>>;
type OpenOptions = { workspace: string; binary?: string; signal: AbortSignal };
type Entry = {
  owner: AbortController;
  server: Promise<Server>;
  inUse: boolean;
  expires: number;
  idle?: ReturnType<typeof setTimeout>;
};

function stamp(path: string) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : "";
}

function nodeArchitecture(binary: string) {
  const file = openSync(binary, "r");
  try {
    const dos = Buffer.alloc(64);
    if (readSync(file, dos, 0, dos.length, 0) !== dos.length || dos.readUInt16LE(0) !== 0x5a4d)
      return;
    const pe = Buffer.alloc(6);
    if (
      readSync(file, pe, 0, pe.length, dos.readUInt32LE(60)) !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550
    )
      return;
    const machine = pe.readUInt16LE(4);
    if (machine === 0x8664) return "x64";
    if (machine === 0xaa64) return "arm64";
  } finally {
    closeSync(file);
  }
}

function npmEngineFiles(node: string, entry: string) {
  if (process.platform !== "win32") return;
  const arch = nodeArchitecture(node);
  if (!arch) return;
  const manifest = join(dirname(entry), "..", "package.json");
  if (
    !stamp(manifest) ||
    statSync(manifest).size > 64 * 1024 ||
    JSON.parse(readFileSync(manifest, "utf8")).name !== "@openai/codex"
  )
    return;
  const platformManifest = createRequire(realpathSync(entry)).resolve(
    "@openai/codex-win32-" + arch + "/package.json",
  );
  const triple = (arch === "x64" ? "x86_64" : "aarch64") + "-pc-windows-msvc";
  const nativeBinary = join(dirname(platformManifest), "vendor", triple, "bin", "codex.exe");
  if (!statSync(nativeBinary, { throwIfNoEntry: false })?.isFile()) return;
  return [entry, manifest, platformManifest, nativeBinary];
}

function launchKey(workspace: string, binary?: string) {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex");
    if (
      !isAbsolute(home) ||
      (process.env.CODEX_SQLITE_HOME && !isAbsolute(process.env.CODEX_SQLITE_HOME))
    )
      return;
    const cmd = resolveCodexCommand(binary);
    // The resolver only returns arguments for the stock global npm layout.
    const npmFiles = cmd.prefix.length === 1 ? npmEngineFiles(cmd.file, cmd.prefix[0]) : undefined;
    if (cmd.prefix.length && !npmFiles) return;
    const config = join(home, "config.toml");
    const cfg = statSync(config, { throwIfNoEntry: false });
    if (
      cfg &&
      (cfg.size > 128 * 1024 ||
        !cfg.isFile() ||
        /cli_auth_credentials_store|project_root_markers|include\s*=/.test(
          readFileSync(config, "utf8"),
        ))
    )
      return;
    const root = realpathSync.native(workspace);
    const paths = [cmd.file, ...(npmFiles ?? []), config, join(home, "auth.json")];
    const projectDirs = [root];
    for (let dir = root; ; dir = dirname(dir)) {
      const git = statSync(join(dir, ".git"), { throwIfNoEntry: false });
      if (git?.isFile() || (git?.isDirectory() && stamp(join(dir, ".git", "HEAD")))) {
        for (let current = root; current !== dir; current = dirname(current))
          projectDirs.push(dirname(current));
        break;
      }
      if (dirname(dir) === dir) break;
    }
    if (projectDirs.some((dir) => stamp(join(dir, ".codex", "config.toml")))) return;
    const dir = statSync(root, { bigint: true });
    return JSON.stringify([
      root,
      String(dir.dev),
      String(dir.ino),
      cmd.file,
      home,
      process.env.CODEX_SQLITE_HOME,
      paths.map((path) => [path, stamp(path)]),
    ]);
  } catch {
    return;
  }
}

function openHistory({ workspace, binary, signal }: OpenOptions, onDisconnect = () => {}) {
  return openAppServer({
    workspace,
    binary,
    signal,
    purpose: "thread-history",
    onNotification() {},
    onDisconnect,
  });
}

export function createHistoryConnections() {
  const entries = new Map<string, Entry>();
  const closing = new Set<Promise<void>>();
  const temporary = new Set<{ owner: AbortController; close: () => Promise<void> }>();
  let closed = false;
  function retire(key: string, entry: Entry, abort = false) {
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    clearTimeout(entry.idle);
    if (abort) entry.owner.abort();
    const task = entry.server
      .then((server) => server.close())
      .catch(() => {})
      .finally(() => closing.delete(task));
    closing.add(task);
  }
  return {
    async read<T>(options: OpenOptions, read: (server: Server) => Promise<T>): Promise<T> {
      const { workspace, binary, signal } = options;
      signal.throwIfAborted();
      if (closed) throw new Error("History reader is closed");
      const key = launchKey(workspace, binary);
      if (key) {
        for (const [id, entry] of entries) {
          if (!entry.inUse && entry.expires <= performance.now()) retire(id, entry);
        }
        let entry = entries.get(key);
        if (!entry && entries.size + closing.size < 3) {
          const owner = new AbortController();
          const created: Entry = {
            owner,
            inUse: false,
            expires: performance.now() + 20_000,
            server: Promise.resolve().then(() =>
              openHistory({ ...options, signal: owner.signal }, () => retire(key, created)),
            ),
          };
          entry = created;
          entries.set(key, entry);
        }
        if (entry && !entry.inUse) {
          const lease = entry;
          clearTimeout(lease.idle);
          lease.inUse = true;
          const abort = () => retire(key, lease, true);
          signal.addEventListener("abort", abort, { once: true });
          try {
            const server = await lease.server;
            lease.owner.signal.throwIfAborted();
            const result = await read(server);
            signal.throwIfAborted();
            lease.owner.signal.throwIfAborted();
            if (launchKey(workspace, binary) !== key)
              throw new Error("Codex history configuration has changed");
            return result;
          } catch (error) {
            retire(key, lease);
            throw error;
          } finally {
            signal.removeEventListener("abort", abort);
            lease.inUse = false;
            if (entries.get(key) === lease) {
              lease.idle = setTimeout(() => retire(key, lease), 6000);
              lease.idle.unref?.();
            }
          }
        }
      }
      const owner = new AbortController();
      const lifetime = AbortSignal.any([signal, owner.signal]);
      const opening = openHistory({ ...options, signal: lifetime });
      let cleanup: Promise<void> | undefined;
      const entry = {
        owner,
        close: () =>
          (cleanup ??= opening
            .then((server) => server.close())
            .catch(() => {})
            .finally(() => temporary.delete(entry))),
      };
      temporary.add(entry);
      try {
        const server = await opening;
        lifetime.throwIfAborted();
        const result = await read(server);
        lifetime.throwIfAborted();
        return result;
      } finally {
        void entry.close();
      }
    },
    async close() {
      closed = true;
      for (const [key, entry] of entries) retire(key, entry, true);
      const retiring = [...temporary].map((entry) => {
        entry.owner.abort();
        return entry.close();
      });
      await Promise.all([...closing, ...retiring]);
    },
  };
}

export type HistoryConnections = ReturnType<typeof createHistoryConnections>;
