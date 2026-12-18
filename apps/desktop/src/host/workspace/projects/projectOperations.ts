import { randomUUID } from "node:crypto";
import type { Workspace } from "@shared/workspace/workspace.ts";
import type { Operation } from "@shared/settings/programming.ts";
import { commandOutputLimit } from "../../platform/process/commandProcess.ts";

const operationRoots = new Set<string>();
export const projectHasOperation = (path: string) => operationRoots.has(path);

function retainedOutput(text: string) {
  if (text.length <= commandOutputLimit) return text;
  // A substring can keep the entire original log alive in the result cache.
  return Buffer.from(text.slice(-commandOutputLimit), "utf16le").toString("utf16le");
}

type OperationRequest = { workspacePath: string; id: string };

export function createProjectOperations({
  hasActiveSession,
  reserveNavigation,
  isCurrent,
  assertProjectRoot,
}: {
  hasActiveSession: (path: string) => boolean;
  reserveNavigation: () => () => void;
  isCurrent: (owner: Workspace) => boolean;
  assertProjectRoot: (path: string) => void;
}) {
  let closed = false;
  function reserveProjectOperation(path: string) {
    if (closed) throw new Error("项目工具已关闭。");
    if (projectHasOperation(path) || hasActiveSession(path))
      throw new Error("此项目已有进行中的会话或操作。");
    operationRoots.add(path);
  }

  async function withProjectOperation<T>(path: string, run: () => Promise<T>) {
    reserveProjectOperation(path);
    try {
      return await run();
    } finally {
      operationRoots.delete(path);
    }
  }

  const operations = new Map<
    string,
    { owner: Workspace; controller: AbortController; result: Operation; promise: Promise<void> }
  >();
  // Keep active operations pollable. Only completed results compete for retention.
  const completed = new Map<string, ReturnType<typeof setTimeout>>();
  function forgetCompleted(id: string) {
    clearTimeout(completed.get(id));
    completed.delete(id);
    operations.delete(id);
  }
  function start(
    owner: Workspace,
    run: (
      signal: AbortSignal,
      output: (text: string) => void,
    ) => Promise<{ output: string; exitCode: number | null; truncated: boolean }>,
  ) {
    const id = randomUUID();
    reserveProjectOperation(owner.path);
    let releaseNavigation: () => void;
    try {
      releaseNavigation = reserveNavigation();
    } catch (error) {
      operationRoots.delete(owner.path);
      throw error;
    }
    const controller = new AbortController();
    const result: Operation = {
      id,
      status: "running",
      output: "",
      exitCode: null,
      truncated: false,
    };
    const promise = Promise.resolve()
      .then(() =>
        run(controller.signal, (text) => {
          const current = operations.get(id);
          if (current) {
            const combined = current.result.output + text;
            current.result.truncated ||= combined.length > commandOutputLimit;
            current.result.output = retainedOutput(combined);
          }
        }),
      )
      .then(
        (done) => {
          const current = operations.get(id);
          if (!current) return;
          const output = done.output || current.result.output;
          current.result = {
            ...current.result,
            status: controller.signal.aborted
              ? "cancelled"
              : done.exitCode === 0
                ? "completed"
                : "failed",
            output: retainedOutput(output),
            exitCode: done.exitCode,
            truncated:
              current.result.truncated || done.truncated || output.length > commandOutputLimit,
          };
        },
        (error) => {
          const current = operations.get(id);
          if (current) {
            const output = `${current.result.output}\n${error instanceof Error ? error.message : String(error)}`;
            current.result = {
              ...current.result,
              status: controller.signal.aborted ? "cancelled" : "failed",
              output: retainedOutput(output),
              truncated: current.result.truncated || output.length > commandOutputLimit,
            };
          }
        },
      )
      .finally(() => {
        if (closed) operations.delete(id);
        else {
          if (completed.size >= 16) forgetCompleted(completed.keys().next().value!);
          completed.set(id, setTimeout(() => forgetCompleted(id), 10 * 60_000).unref());
        }
        try {
          releaseNavigation();
        } finally {
          operationRoots.delete(owner.path);
        }
      });
    operations.set(id, { owner, controller, result, promise });
    return { ...result };
  }
  function owned({ workspacePath, id }: OperationRequest) {
    const row = operations.get(id);
    if (!row || row.owner.path !== workspacePath || !isCurrent(row.owner))
      throw new Error("操作不属于当前项目。");
    assertProjectRoot(row.owner.path);
    if (operations.get(id) !== row) throw new Error("操作不属于当前项目。");
    return row;
  }

  return {
    start,
    withProjectOperation,
    get: (request: OperationRequest) => ({ ...owned(request).result }),
    cancel: (request: OperationRequest) => owned(request).controller.abort(),
    async close() {
      closed = true;
      for (const id of completed.keys()) forgetCompleted(id);
      for (const row of operations.values()) row.controller.abort();
      await Promise.all([...operations.values()].map((row) => row.promise));
    },
  };
}
