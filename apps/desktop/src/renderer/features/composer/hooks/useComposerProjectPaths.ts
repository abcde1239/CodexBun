import { createComposerSearchQueue } from "@codexbun/presentation/composer";
import { searchProjectPaths } from "@renderer/services/projectTools/files";
import { useEffect, useMemo, useState } from "react";

const SEARCH_DELAY_MS = 150;
const NO_PATHS: readonly string[] = [];

export function useComposerProjectPaths(
  workspacePath: string,
  tokenKey: string | undefined,
  query: string,
) {
  const queue = useMemo(() => createComposerSearchQueue<string[]>(), [workspacePath]);
  const request = useMemo(() => {
    const pathQuery = query.replaceAll("\\", "/").replace(/^\.\//u, "");
    return tokenKey && pathQuery ? { workspacePath, query: pathQuery } : undefined;
  }, [workspacePath, tokenKey, query]);
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>;
    paths?: string[];
  }>();

  useEffect(() => {
    if (!request) return;
    let live = true;
    const timer = setTimeout(() => {
      void queue
        .run(() => searchProjectPaths(request.workspacePath, request.query))
        .then(
          (paths) => {
            if (live) setResult({ request, paths });
          },
          () => {
            if (live) setResult({ request });
          },
        );
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      queue.cancelPending();
    };
  }, [queue, request]);

  const current = request && result?.request === request ? result : undefined;
  return {
    paths: current?.paths ?? NO_PATHS,
    pending: Boolean(request && !current),
    failed: Boolean(current && !current.paths),
  };
}
