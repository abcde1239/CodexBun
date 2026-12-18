import { useLayoutEffect, useState, type RefObject } from "react";
import { changedRange } from "../components/resources/inlineResourceDraft";

export const computerMention = "@Computer";

export function useComposerComputerMention(
  editor: RefObject<HTMLTextAreaElement | null>,
  scope: string,
  draft: string,
  replacement: unknown,
) {
  const [selectedComputer, setSelectedComputer] = useState<{ scope: string; draft: string }>();
  const hasComputerMention = selectedComputer?.scope === scope && selectedComputer.draft === draft;
  useLayoutEffect(() => {
    if (!hasComputerMention) setSelectedComputer(undefined);
  }, [hasComputerMention]);

  // A paste can replace the selected marker with identical text. The final string alone
  // cannot distinguish that edit from appending to the instruction.
  useLayoutEffect(() => {
    const field = editor.current;
    if (!hasComputerMention || !field) return;
    let touchesMarker = false;
    function beforeInput() {
      const offset = field!.value.indexOf(computerMention);
      touchesMarker =
        field!.selectionStart < offset + computerMention.length && field!.selectionEnd > offset;
    }
    function input() {
      if (touchesMarker) setSelectedComputer(undefined);
      touchesMarker = false;
    }
    field.addEventListener("beforeinput", beforeInput);
    field.addEventListener("input", input);
    return () => {
      field.removeEventListener("beforeinput", beforeInput);
      field.removeEventListener("input", input);
    };
  }, [hasComputerMention, replacement]);

  function editComputerMention(value: string, caret?: number) {
    if (hasComputerMention) {
      const { start, end } = changedRange(draft, value, caret);
      const offset = draft.indexOf(computerMention);
      const keep =
        (start >= offset + computerMention.length || end <= offset) &&
        value.includes(computerMention) &&
        value.match(/@computer/giu)?.length === 1;
      setSelectedComputer((current) =>
        current && keep ? { ...current, draft: value } : undefined,
      );
    }
  }
  return {
    hasComputerMention,
    editComputerMention,
    selectComputerMention: (value: string) => setSelectedComputer({ scope, draft: value }),
    clearComputerMention: () => {
      if (hasComputerMention)
        setSelectedComputer((current) => (current === selectedComputer ? undefined : current));
    },
  };
}
