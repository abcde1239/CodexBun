import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentRange, ProjectFilePreview } from "@shared/workspace/projectFiles";
import { getProjectFile } from "@renderer/services/projectTools/files";

const queue = new Set<() => void>();
let running = 0;
function drain() {
  for (const start of queue) {
    if (running >= 3) return;
    queue.delete(start);
    start();
  }
}

// Each preview is keyed by workspace and path. Do not cache contents across conversations.
export function useReplyPreview(workspace?: string, path?: string, range?: DocumentRange) {
  const container = useRef<HTMLSpanElement>(null);
  const [fileState, setResult] = useState<ProjectFilePreview | null | "retrying">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setResult(undefined);
    if (!workspace || !path) return;
    let active = true;
    let started = false;
    const start = async () => {
      started = true;
      observer?.disconnect();
      running++;
      try {
        const file = await (range
          ? getProjectFile(workspace, path, range)
          : getProjectFile(workspace, path));
        if (active) setResult(file.relativePath === path ? file : null);
      } catch {
        if (active) setResult(null);
      } finally {
        running--;
        drain();
      }
    };
    const run = () => void start();
    const enqueue = () => {
      if (!active || started) return;
      queue.add(run);
      drain();
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              // Keep observing while queued: scrolling away should not start a large read later.
              if (entries.at(-1)?.isIntersecting) enqueue();
              else queue.delete(run);
            },
            { rootMargin: "320px" },
          );
    if (observer && container.current) observer.observe(container.current);
    else enqueue();
    return () => {
      active = false;
      queue.delete(run);
      observer?.disconnect();
    };
  }, [workspace, path, range, attempt]);
  // Clear both React render snapshots: drop the file now, then reset to pending when the observer re-arms.
  const retry = useCallback(() => {
    setResult("retrying");
    setAttempt((value) => value + 1);
  }, []);
  const result = fileState === "retrying" ? undefined : fileState;
  return { container, result, retry };
}
