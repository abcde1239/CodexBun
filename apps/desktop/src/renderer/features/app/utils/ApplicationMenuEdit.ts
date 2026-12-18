type TextControl = HTMLInputElement | HTMLTextAreaElement;

type EditContext = {
  editor?: HTMLElement;
  control?: TextControl;
  offsets?: [start: number, end: number, direction: "forward" | "backward" | "none"];
  range?: Range;
};

export function readMenuEditContext(target: Element | null): EditContext {
  const control =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && /^(text|search|url|tel)$/i.test(target.type))
      ? target
      : undefined;
  const editor =
    control ??
    (target instanceof HTMLElement && target.isContentEditable
      ? (target.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])') ?? target)
      : undefined);
  const selection = target?.ownerDocument.getSelection();
  return {
    editor,
    control,
    offsets:
      control?.selectionStart != null && control.selectionEnd != null
        ? [control.selectionStart, control.selectionEnd, control.selectionDirection ?? "none"]
        : undefined,
    range:
      !control &&
      !(target instanceof HTMLInputElement) &&
      selection?.rangeCount &&
      !selection.isCollapsed
        ? selection.getRangeAt(0).cloneRange()
        : undefined,
  };
}

export function canCopyMenuSelection({ control, offsets, range }: EditContext) {
  return (
    typeof document.execCommand === "function" &&
    (control
      ? control.isConnected && Boolean(offsets && offsets[0] !== offsets[1])
      : Boolean(range?.commonAncestorContainer.isConnected))
  );
}

function restoreRange(range: Range) {
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function copyMenuSelection(context: EditContext) {
  if (!canCopyMenuSelection(context)) return;
  context.editor?.focus({ preventScroll: true });
  if (context.control && context.offsets) context.control.setSelectionRange(...context.offsets);
  else if (context.range) restoreRange(context.range);
  // Native WebView copy keeps the usual clipboard formats and stays inside
  // this trusted menu click. Do not expose paste, which requires permission.
  return document.execCommand("copy");
}

export function selectAllMenuText({ editor, control }: EditContext) {
  if (!editor?.isConnected) return;
  editor.focus({ preventScroll: true });
  if (control) control.select();
  else {
    const range = document.createRange();
    range.selectNodeContents(editor);
    restoreRange(range);
  }
}
