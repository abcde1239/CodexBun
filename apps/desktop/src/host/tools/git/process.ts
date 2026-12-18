import { spawn } from "node:child_process";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";
import {
  releaseProcessIo,
  watchProcessClose,
  type ProcessTermination,
} from "../../platform/process/processStop.ts";

export class GitReadError extends Error {}

type GitStopReason = "cancelled" | "timed-out" | "output-limit";
export class GitProcessStoppedError extends GitReadError {
  readonly reason: GitStopReason;
  readonly termination: ProcessTermination;
  constructor(reason: GitStopReason, termination: ProcessTermination) {
    const action = {
      cancelled: "Git read was cancelled",
      "timed-out": "Git read timed out",
      "output-limit": "Git read exceeded its output limit",
    }[reason];
    super(
      termination === "confirmed" ? `${action}.` : `${action}; process exit was not confirmed.`,
    );
    this.reason = reason;
    this.termination = termination;
  }
}

const fail = () => new GitReadError("Git could not read this repository safely.");
const win = process.platform === "win32";

export async function findGit(root: string) {
  const envPath = process.env.PATH ?? process.env.Path ?? "";
  for (const entry of envPath.split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(dir)) continue;
    try {
      const file = await realpath(join(dir, win ? "git.exe" : "git"));
      const rel = relative(root, file);
      if ((rel.startsWith(`..${sep}`) || isAbsolute(rel)) && (await stat(file)).isFile())
        return file;
    } catch {
      /* Not an installed Git on this PATH entry. */
    }
  }
  throw new GitReadError("Git was not found on the trusted executable path.");
}

// No inherited Git config, repository selectors, credentials, loader flags, shell or pager.
// Launch from Git's own directory, not the untrusted project (including on Windows).
export function runGit(
  file: string,
  args: string[],
  limit: number,
  allowExitOne = false,
  input?: { stdin?: Buffer; isolatedIndex?: string; signal?: AbortSignal },
) {
  if (input?.signal?.aborted)
    return Promise.reject(new GitProcessStoppedError("cancelled", "confirmed"));
  const env: NodeJS.ProcessEnv = {
    PATH: dirname(file),
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    ...(input?.isolatedIndex && { GIT_INDEX_FILE: input.isolatedIndex }),
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    ...(win ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}),
  };
  return new Promise<{ bytes: Buffer; truncated: boolean; code: number | null }>(
    (resolve, reject) => {
      const child = spawn(
        file,
        ["--no-pager", "--no-optional-locks", "--literal-pathspecs", "--no-lazy-fetch", ...args],
        {
          cwd: dirname(file),
          env,
          shell: false,
          windowsHide: true,
          stdio: [input?.stdin ? "pipe" : "ignore", "pipe", "ignore"],
        },
      );
      const lifecycle = watchProcessClose(child);
      const chunks: Buffer[] = [];
      let size = 0;
      let reason: GitStopReason | undefined;
      const result = (code: number | null, truncated = false) => ({
        bytes: Buffer.concat(chunks, size),
        truncated,
        code,
      });
      const stop = (next: GitStopReason) => {
        if (reason) return;
        reason = next;
        cleanup();
        void lifecycle.stop().then(async (termination) => {
          if (termination === "unconfirmed") {
            child.stdout?.removeAllListeners("data");
            releaseProcessIo(child);
          }
          if (next === "output-limit" && termination === "confirmed")
            resolve(result(await lifecycle.closed, true));
          else reject(new GitProcessStoppedError(next, termination));
        });
      };
      const abort = () => stop("cancelled");
      const deadline = setTimeout(() => stop("timed-out"), 6000);
      const cleanup = () => {
        clearTimeout(deadline);
        input?.signal?.removeEventListener("abort", abort);
      };
      child.stdout?.on("data", (chunk: Buffer) => {
        if (reason) return;
        const keep = Math.min(chunk.length, limit - size);
        if (keep) chunks.push(chunk.subarray(0, keep));
        size += keep;
        if (keep < chunk.length) stop("output-limit");
      });
      child.on("error", () => {
        if (reason) return;
        cleanup();
        reject(fail());
      });
      void lifecycle.closed.then((code) => {
        if (reason) return;
        cleanup();
        if (code !== 0 && !(allowExitOne && code === 1)) reject(fail());
        else resolve(result(code));
      });
      input?.signal?.addEventListener("abort", abort, { once: true });
      if (input?.signal?.aborted) abort();
      else if (input?.stdin) {
        child.stdin?.on("error", () => {}); // close reports a rejected command
        child.stdin?.end(input.stdin);
      }
    },
  );
}
