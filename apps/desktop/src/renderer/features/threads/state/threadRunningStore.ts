import { createContext } from "react";
import { createStore } from "zustand/vanilla";

const threadKey = (workspacePath: string, threadId: string) =>
  JSON.stringify([workspacePath, threadId]);

type RunningThread = { workspacePath: string; threadId: string };
type ThreadRunningState = {
  running: readonly RunningThread[];
  publish: (workspacePath: string, threadId: string) => () => void;
};

export function createThreadRunningStore() {
  const leases = new Map<string, number>();
  return createStore<ThreadRunningState>((set) => ({
    running: [],
    publish(workspacePath: string, threadId: string) {
      const key = threadKey(workspacePath, threadId);
      const count = leases.get(key) ?? 0;
      leases.set(key, count + 1);
      if (count === 0)
        set((state) => ({ running: [...state.running, { workspacePath, threadId }] }));
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const remaining = (leases.get(key) ?? 1) - 1;
        if (remaining > 0) {
          leases.set(key, remaining);
        } else {
          leases.delete(key);
          set((state) => ({
            running: state.running.filter(
              (row) => row.workspacePath !== workspacePath || row.threadId !== threadId,
            ),
          }));
        }
      };
    },
  }));
}

export const ThreadRunningContext = createContext<ReturnType<
  typeof createThreadRunningStore
> | null>(null);
