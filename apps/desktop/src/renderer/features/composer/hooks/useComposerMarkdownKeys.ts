import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import {
  useMarkdownLinePreference,
  useMarkdownShortcutPreference,
} from "@renderer/features/settings/preferences/composerMarkdownPreference";

type Edit = {
  replacement: string;
  start: number;
  end: number;
  caretStart: number;
  caretEnd: number;
};

// Track fenced blocks so a list or closing fence inside a code sample stays literal.
function insideFence(prefix: string) {
  let fence = "";
  for (const line of prefix.split("\n")) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (!match) continue;
    const [, run, rest] = match;
    if (fence) {
      if (run[0] === fence[0] && run.length >= fence.length && !rest.trim()) fence = "";
    } else if (run[0] !== "`" || !rest.includes("`")) fence = run;
  }
  return Boolean(fence);
}
function continueLine(text: string, start: number, end: number): Edit | undefined {
  if (start !== end || (start < text.length && text[start] !== "\n")) return;
  const before = text.slice(0, start),
    lineStart = before.lastIndexOf("\n") + 1,
    line = before.slice(lineStart);
  const fence = /^( {0,3})(`{3,}|~{3,})(?:[\w.+#-]+)?$/u.exec(line);
  const list = /^(\s*)(?:([-+*]) |(\d{1,9})([.)]) )(.*)$/u.exec(line);
  if ((!list && !fence) || insideFence(before.slice(0, lineStart))) return;
  if (fence) {
    // Do not duplicate an existing closing delimiter further down the draft.
    if (
      text
        .slice(end)
        .split("\n")
        .some((value) => {
          const run = value.trim();
          return run.length >= fence[2].length && run === fence[2][0].repeat(run.length);
        })
    )
      return;
    const cursor = start + 1 + fence[1].length;
    return {
      start,
      end,
      replacement: `\n${fence[1]}\n${fence[1]}${fence[2]}`,
      caretStart: cursor,
      caretEnd: cursor,
    };
  }
  if (!list) return;
  const [, indent, bullet, number, suffix, content] = list;
  const task = bullet && /^\[[ xX]\] /u.test(content);
  if (!(task ? content.slice(4) : content).trim()) return;
  const marker = bullet ? `${bullet} ${task ? "[ ] " : ""}` : `${Number(number) + 1}${suffix} `;
  const replacement = `\n${indent}${marker}`;
  return {
    start,
    end,
    replacement,
    caretStart: start + replacement.length,
    caretEnd: start + replacement.length,
  };
}

export function useComposerMarkdownKeys(
  editor: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  onEdit: (text: string) => void,
  onWrap?: (start: number, end: number, marker: string) => void,
) {
  const lines = useMarkdownLinePreference(),
    shortcuts = useMarkdownShortcutPreference();
  const selection = useRef<{
    value: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  useLayoutEffect(() => {
    const next = selection.current;
    selection.current = null;
    const input = editor.current;
    if (next && input && input.value === next.value && document.activeElement === input)
      input.setSelectionRange(next.start, next.end, next.direction);
  }, [draft, editor]);
  return (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const input = event.currentTarget;
    if (
      event.defaultPrevented ||
      input.disabled ||
      input.readOnly ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.altKey ||
      event.metaKey ||
      input.value !== draft
    )
      return;
    const start = input.selectionStart,
      end = input.selectionEnd,
      key = event.key.toLowerCase();
    let edit: Edit | undefined;
    let marker: string | undefined;
    if (
      shortcuts.value === "on" &&
      event.ctrlKey &&
      !event.shiftKey &&
      (key === "b" || key === "i")
    ) {
      marker = key === "b" ? "**" : "_";
      edit = {
        start,
        end,
        replacement: marker + draft.slice(start, end) + marker,
        caretStart: start + marker.length,
        caretEnd: end + marker.length,
      };
    } else if (lines.value === "on" && !event.ctrlKey && event.shiftKey && key === "enter")
      edit = continueLine(draft, start, end);
    if (!edit) return;
    event.preventDefault();
    if (event.repeat) return;
    const value = draft.slice(0, edit.start) + edit.replacement + draft.slice(edit.end);
    selection.current = {
      value,
      start: edit.caretStart,
      end: edit.caretEnd,
      direction: input.selectionDirection,
    };
    if (marker && onWrap) onWrap(start, end, marker);
    else onEdit(value);
  };
}
