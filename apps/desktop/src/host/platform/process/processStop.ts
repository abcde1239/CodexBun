import { execFile, type ChildProcess } from "node:child_process";
import { isAbsolute, join } from "node:path";

export type ProcessTermination = "confirmed" | "unconfirmed";
const defaultForceWaitMs = 2000;

function forceStop(child: ChildProcess, timeout: number) {
  const running = () => child.exitCode === null && child.signalCode === null;
  const direct = () => {
    if (!running()) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // Only observing close can confirm the stop.
    }
  };
  if (!running()) return;
  const root = process.env.SystemRoot;
  if (process.platform === "win32" && child.pid && root && isAbsolute(root)) {
    try {
      execFile(
        join(root, "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, timeout },
        (error) => {
          if (error) direct();
        },
      );
      return;
    } catch {
      // If the helper could not start, still try to stop the direct child.
    }
  }
  direct();
}

// Register immediately after spawning. A kill request is not a close receipt.
export function watchProcessClose(child: ChildProcess) {
  let didClose = false;
  let stopping: Promise<ProcessTermination> | undefined;
  const closed = new Promise<number | null>((resolve) => {
    child.once("close", (code) => {
      didClose = true;
      resolve(code);
    });
  });
  function wait(ms: number) {
    if (didClose) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      void closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }
  function stop({
    graceMs = 0,
    forceWaitMs = defaultForceWaitMs,
  } = {}): Promise<ProcessTermination> {
    if (stopping) return stopping;
    stopping = (async () => {
      if (didClose || (graceMs > 0 && (await wait(graceMs)))) return "confirmed" as const;
      forceStop(child, forceWaitMs);
      return (await wait(forceWaitMs)) ? "confirmed" : "unconfirmed";
    })().finally(() => {
      stopping = undefined;
    });
    return stopping;
  }
  return { closed, stop };
}

// Command runners can stop collecting output once their caller's deadline has passed.
// Long-lived process owners should instead retain the watcher and block restart until close.
export function releaseProcessIo(child: ChildProcess) {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}
