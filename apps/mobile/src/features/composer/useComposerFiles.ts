import { createComposerSearchQueue } from "@codexbun/presentation/composer";
import { isFileSearchQuery } from "@codexbun/mobile-protocol/chats";
import { useEffect, useMemo, useState } from "react";

export type SearchComposerFiles = (query: string) => Promise<{ paths: string[] }>;

const empty: readonly string[] = [];
const fileSearchDelay = 250;
const fileSearchLimit = 12;

export function useComposerFiles(
  search: SearchComposerFiles | undefined,
  query: string | undefined,
) {
  const queue = useMemo(() => createComposerSearchQueue<{ paths: string[] }>(), [search]);
  const scope = useMemo(() => {
    const pathQuery = query?.replaceAll("\\", "/").replace(/^\.\//u, "");
    return search && isFileSearchQuery(pathQuery) ? { search, query: pathQuery } : null;
  }, [search, query]);
  const [result, setResult] = useState<{ scope: typeof scope; paths: readonly string[] }>();
  useEffect(() => {
    if (!scope) return;
    let live = true;
    const timer = setTimeout(() => {
      void queue
        .run(() => scope.search(scope.query))
        .then(
          (response) => {
            if (!live || !Array.isArray(response?.paths)) return;
            const paths = [
              ...new Set(response.paths.filter((path) => typeof path === "string" && path)),
            ];
            setResult({ scope, paths: paths.slice(0, fileSearchLimit) });
          },
          // Older servers have no file search route. Keep the resource picker usable.
          () => {},
        );
    }, fileSearchDelay);
    return () => {
      live = false;
      clearTimeout(timer);
      queue.cancelPending();
    };
  }, [scope, queue]);
  return result?.scope === scope ? result.paths : empty;
}
