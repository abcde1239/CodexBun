import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { plainDraftOffset, type projectDraft } from "../components/resources/inlineResourceDraft";

type Projection = ReturnType<typeof projectDraft>;
export type ProjectPathMarker = { path: string; start: number; end: number };
type TextEdit = { start: number; end: number; length: number; invalidateInterior?: boolean };
type Snapshot = { scope: string; text: string; markers: ProjectPathMarker[] };
const NO_MARKERS: readonly ProjectPathMarker[] = [];

function moveMarkers(
  markers: readonly ProjectPathMarker[],
  { start, end, length, invalidateInterior }: TextEdit,
) {
  if (start === end && !length && !invalidateInterior) return [...markers];
  const delta = length - (end - start);
  return markers.flatMap((marker) => {
    if (marker.end <= start) return [marker];
    if (marker.start >= end)
      return [delta ? { ...marker, start: marker.start + delta, end: marker.end + delta } : marker];
    return [];
  });
}

export function projectPathMarkerRanges(draft: Projection, markers: readonly ProjectPathMarker[]) {
  return markers.flatMap((marker) => {
    let { start, end } = marker;
    for (const mention of draft.mentions) {
      if (mention.offset > marker.start && mention.offset < marker.end) return [];
      const size = mention.end - mention.start;
      if (mention.offset <= marker.start) start += size;
      if (mention.offset < marker.end) end += size;
    }
    return [{ ...marker, start, end }];
  });
}

export function useComposerProjectPathMarkers(
  editor: RefObject<HTMLTextAreaElement | null>,
  scope: string,
  draft: Projection,
  enabled: boolean,
  replacement: unknown,
  staged = false,
) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const inputSelection = useRef<
    | {
        event: Event;
        snapshot: Snapshot;
        touched: ReadonlySet<ProjectPathMarker>;
      }
    | undefined
  >(undefined);
  const current =
    enabled && snapshot?.scope === scope && snapshot.text === draft.text ? snapshot : undefined;

  useLayoutEffect(() => {
    if (snapshot && !current && !staged) setSnapshot(undefined);
  }, [current, snapshot, staged]);

  // A native replacement can paste exactly the same text. Invalidate touched selections
  // even when React sees no textual change and would not call onChange.
  useLayoutEffect(() => {
    const field = editor.current;
    if (!current || !field) return;
    const active = field;
    const selected = current;
    let touched: ReadonlySet<ProjectPathMarker> | undefined;
    function beforeInput() {
      const start = plainDraftOffset(draft, active.selectionStart);
      const end = plainDraftOffset(draft, active.selectionEnd);
      touched =
        end > start
          ? new Set(selected.markers.filter((marker) => start < marker.end && end > marker.start))
          : undefined;
    }
    function input(event: Event) {
      const edit = touched;
      touched = undefined;
      inputSelection.current = undefined;
      if (!edit?.size) return;
      if (active.value !== draft.value) {
        // React's onChange owns changed text. Keep the actual selection, since a diff can
        // mistake a retyped path in the replacement's shared prefix for an untouched marker.
        inputSelection.current = { event, snapshot: selected, touched: edit };
        return;
      }
      setSnapshot((state) => {
        if (state !== selected) return state;
        const markers = state.markers.filter((marker) => !edit.has(marker));
        return markers.length ? { ...state, markers } : undefined;
      });
    }
    active.addEventListener("beforeinput", beforeInput);
    active.addEventListener("input", input);
    return () => {
      active.removeEventListener("beforeinput", beforeInput);
      active.removeEventListener("input", input);
      if (inputSelection.current?.snapshot === selected) inputSelection.current = undefined;
    };
  }, [current, draft, editor, replacement]);

  function editPaths(
    text: string,
    edits: readonly TextEdit[],
    added?: ProjectPathMarker,
    inputEvent?: Event,
  ) {
    if (!enabled) return;
    const input = inputSelection.current;
    const selection = input?.event === inputEvent ? input : undefined;
    if (selection) inputSelection.current = undefined;
    setSnapshot((state) => {
      let markers: readonly ProjectPathMarker[] =
        state?.scope === scope && state.text === draft.text ? state.markers : NO_MARKERS;
      if (!markers.length && !added) return undefined;
      if (selection && selection.snapshot === state)
        markers = markers.filter((marker) => !selection.touched.has(marker));
      for (const edit of edits) markers = moveMarkers(markers, edit);
      const next = added ? [...markers, added].sort((a, b) => a.start - b.start) : [...markers];
      return next.length ? { scope, text, markers: next } : undefined;
    });
  }

  return {
    markers: current?.markers ?? NO_MARKERS,
    editPaths,
    clearPaths: () => {
      if (current) setSnapshot((state) => (state === current ? undefined : state));
    },
  };
}
