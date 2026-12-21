import { useLayoutEffect, useState, type RefObject } from "react";
import { changedRange } from "../components/resources/inlineResourceDraft";

export const computerMention = "@Computer";
export const themeMention = "@theme-create";
export type ToolMention = typeof computerMention | typeof themeMention;

export function useComposerToolMention(
  editor: RefObject<HTMLTextAreaElement | null>,
  scope: string,
  draft: string,
  replacement: unknown,
  themeAvailable: boolean,
  staged = false,
) {
  const [selection, setSelection] = useState<{
    scope: string;
    draft: string;
    marker: ToolMention;
  }>();
  const marker =
    selection?.scope === scope &&
    selection.draft === draft &&
    (selection.marker !== themeMention || themeAvailable)
      ? selection.marker
      : undefined;
  useLayoutEffect(() => {
    if (!marker && !staged) setSelection(undefined);
  }, [marker, staged]);

  // A paste can replace the selected marker with identical text. The final string alone
  // cannot distinguish that edit from appending to the instruction.
  useLayoutEffect(() => {
    const field = editor.current;
    if (!marker || !field) return;
    const token = marker;
    let touchesMarker = false;
    function beforeInput() {
      const offset = field!.value.indexOf(token);
      touchesMarker = field!.selectionStart < offset + token.length && field!.selectionEnd > offset;
    }
    function input() {
      if (touchesMarker) setSelection(undefined);
      touchesMarker = false;
    }
    field.addEventListener("beforeinput", beforeInput);
    field.addEventListener("input", input);
    return () => {
      field.removeEventListener("beforeinput", beforeInput);
      field.removeEventListener("input", input);
    };
  }, [marker, replacement]);

  function editToolMention(value: string, caret?: number) {
    if (staged) setSelection(undefined);
    else if (marker) {
      const { start, end } = changedRange(draft, value, caret);
      const offset = draft.indexOf(marker);
      const keep =
        (start >= offset + marker.length || end <= offset) &&
        value.includes(marker) &&
        value.toLowerCase().split(marker.toLowerCase()).length === 2;
      setSelection((current) => (current && keep ? { ...current, draft: value } : undefined));
    }
  }
  return {
    marker,
    editToolMention,
    selectToolMention: (value: string, marker: ToolMention) =>
      setSelection({ scope, draft: value, marker }),
    clearToolMention: () => {
      if (marker) setSelection((current) => (current === selection ? undefined : current));
    },
  };
}
