import { useLayoutEffect, useRef, useState } from "react";
import type { replaceComposer } from "./composerEdit";
import type { SearchComposerFiles } from "./useComposerFiles";

type PathRange = { path: string; start: number; end: number };
type Marker = PathRange & { id: number };
type DraftEdit = Omit<ReturnType<typeof replaceComposer>["draftEdit"], "invalidateInterior"> & {
  invalidateInterior?: boolean;
};
type Snapshot = { search: SearchComposerFiles; draft: string; markers: Marker[] };
const noMarkers: readonly Marker[] = [];

// Like the draft selection, markers belong to this mounted thread and search capability.
// They are never reconstructed from text or serialized as resource references.
export function useComposerPathMarkers(search: SearchComposerFiles | undefined, draft: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const nextId = useRef(0);
  const active =
    search && snapshot?.search === search && snapshot.draft === draft ? snapshot : undefined;
  useLayoutEffect(() => {
    if (snapshot && !active) setSnapshot(undefined);
  }, [snapshot, active]);

  function editPaths(
    next: string,
    { start, end, length, invalidateInterior }: DraftEdit,
    add?: PathRange,
  ) {
    if (!search || (!active && !add)) return;
    if (start === end && !length && !invalidateInterior && !add) return;
    const marker = add && { ...add, id: nextId.current++ };
    setSnapshot((previous) => {
      const delta = length - (end - start);
      const markers =
        previous === active
          ? (active?.markers.flatMap((item) => {
              if (item.end <= start) return [item];
              if (item.start < end) return [];
              return [delta ? { ...item, start: item.start + delta, end: item.end + delta } : item];
            }) ?? [])
          : [];
      if (marker) {
        markers.push(marker);
        markers.sort((a, b) => a.start - b.start);
      }
      return markers.length ? { search, draft: next, markers } : undefined;
    });
  }

  return { markers: active?.markers ?? noMarkers, editPaths };
}
