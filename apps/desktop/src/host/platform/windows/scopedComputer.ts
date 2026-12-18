import { closeSync, lstatSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";

type PrepareDriver = (signal: AbortSignal) => Promise<string>;
type LifetimeWork = (lifetime: AbortSignal) => Promise<void>;
type Task = {
  id: string;
  owner: AbortController;
  controller: AbortController;
  lifetime: AbortSignal;
  windowKey?: string;
  start: () => void;
};
type Tasks = { waiting: Set<Task>; running: Set<Task>; revoking: boolean };

// All workbench windows using the same preference share the native desktop and its queues.
const byMarker = new Map<string, Tasks>();
let nextComputerInstance = 0;
const enabling = new Map<string, Set<AbortController>>();

function pump(tasks: Tasks) {
  if (tasks.revoking) return;
  for (const task of tasks.waiting) {
    // An exclusive request is a FIFO barrier. A blocked window request only
    // stalls that window; unrelated background calls can still start.
    if (!task.windowKey && tasks.running.size) break;
    if (
      task.windowKey &&
      [...tasks.running].some((active) => !active.windowKey || active.windowKey === task.windowKey)
    )
      continue;
    tasks.waiting.delete(task);
    tasks.running.add(task);
    task.start();
    if (!task.windowKey) break;
  }
}

export function createScopedComputer(userData: string, prepare: PrepareDriver) {
  const marker = resolve(userData, "scoped-computer-enabled");
  const owner = new AbortController();
  function enabled() {
    if (process.platform !== "win32") return false;
    const entry = lstatSync(marker, { throwIfNoEntry: false });
    return entry?.isFile() === true && entry.size === 0;
  }
  async function set(input: { enabled: boolean }) {
    if (typeof input?.enabled !== "boolean") throw new Error("无效的电脑操控设置。");
    owner.signal.throwIfAborted();
    if (input.enabled) {
      if (process.platform !== "win32") throw new Error("窗口操控需要 Windows。");
      const pending = enabling.get(marker) ?? new Set<AbortController>();
      const request = new AbortController();
      const signal = AbortSignal.any([owner.signal, request.signal]);
      pending.add(request);
      enabling.set(marker, pending);
      try {
        await prepare(signal);
        signal.throwIfAborted();
      } finally {
        pending.delete(request);
        if (!pending.size) enabling.delete(marker);
      }
      if (enabled()) return true;
      mkdirSync(userData, { recursive: true });
      try {
        closeSync(openSync(marker, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !enabled()) throw error;
      }
    } else {
      try {
        unlinkSync(marker);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      } finally {
        const tasks = byMarker.get(marker);
        if (tasks) tasks.revoking = true;
        try {
          for (const request of enabling.get(marker) ?? []) request.abort();
          for (const task of allTasks()) task.controller.abort();
        } finally {
          if (tasks) tasks.revoking = false;
        }
      }
    }
    return input.enabled;
  }

  function allTasks() {
    const tasks = byMarker.get(marker);
    return tasks ? [...tasks.running, ...tasks.waiting] : [];
  }

  async function runTask(signal: AbortSignal, work: LifetimeWork, windowKey?: string) {
    if (!enabled()) throw new Error("请先在设置中心启用窗口操控。");
    const controller = new AbortController();
    const lifetime = AbortSignal.any([owner.signal, signal, controller.signal]);
    lifetime.throwIfAborted();
    const tasks = byMarker.get(marker) ?? {
      waiting: new Set<Task>(),
      running: new Set<Task>(),
      revoking: false,
    };
    byMarker.set(marker, tasks);
    const done = Promise.withResolvers<void>();
    function advance() {
      pump(tasks);
      if (!tasks.running.size && !tasks.waiting.size) byMarker.delete(marker);
    }
    const task: Task = {
      id: String(++nextComputerInstance),
      owner,
      controller,
      lifetime,
      windowKey,
      start() {
        lifetime.removeEventListener("abort", cancelWaiting);
        const execute = async () => {
          lifetime.throwIfAborted();
          // The marker may also have been removed externally during the wait.
          if (!enabled()) throw new Error("请先在设置中心启用窗口操控。");
          await work(lifetime);
          lifetime.throwIfAborted();
        };
        const release = () => {
          // A cancelled active call keeps its lease until the backend settles.
          tasks.running.delete(task);
          advance();
        };
        void execute().then(
          () => {
            release();
            done.resolve();
          },
          (error) => {
            release();
            done.reject(error);
          },
        );
      },
    };
    function cancelWaiting() {
      if (!tasks.waiting.delete(task)) return;
      done.reject(lifetime.reason);
      advance();
    }
    lifetime.addEventListener("abort", cancelWaiting, { once: true });
    tasks.waiting.add(task);
    advance();
    return done.promise;
  }
  return {
    enabled,
    set,
    runTask,
    activeTask() {
      const tasks = allTasks().filter((task) => !task.lifetime.aborted);
      const task = tasks.find((task) => task.owner === owner) ?? tasks[0];
      return task ? { id: task.id } : null;
    },
    stopTask(input: { id: string }) {
      const task = allTasks().find((task) => task.id === input?.id && !task.lifetime.aborted);
      if (!task) return false;
      task.controller.abort();
      return true;
    },
    close() {
      owner.abort();
    },
  };
}
