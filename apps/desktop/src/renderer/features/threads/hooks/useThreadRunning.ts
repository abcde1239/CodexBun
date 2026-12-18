import { useContext } from "react";
import { useStore } from "zustand";
import { createThreadRunningStore, ThreadRunningContext } from "../state/threadRunningStore";

const idleStore = createThreadRunningStore();

export function usePublishRunningThread() {
  return useContext(ThreadRunningContext)?.getState().publish;
}

export function useIsThreadRunning(workspacePath: string, threadId: string) {
  const store = useContext(ThreadRunningContext) ?? idleStore;
  return useStore(store, ({ running }) =>
    running.some((row) => row.workspacePath === workspacePath && row.threadId === threadId),
  );
}

export function useRunningThreads() {
  const store = useContext(ThreadRunningContext) ?? idleStore;
  return useStore(store, ({ running }) => running);
}
