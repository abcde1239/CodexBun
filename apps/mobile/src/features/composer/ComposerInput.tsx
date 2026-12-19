import { type ComponentRef, type ReactNode, useEffect, useRef } from "react";
import { StyleSheet, Text, TextInput, type GestureResponderEvent } from "react-native";
import type { ComposerPresentation, ComposerSelection } from "./composerEdit";
import { usePalette } from "../../shared/ui/Controls";
import { selectedBrowseHandle } from "../resources/resourceCatalog";
import { useComposerResourceFont } from "./composerResourceFont";
import { composerMessages } from "./composer.messages";

type Span = ComposerPresentation["spans"][number];

export function ComposerInput({
  editLabel,
  editor,
  editable = true,
  selectionRequest,
  onSelection,
  onEdit,
  onRemove,
  onOpen,
  onFocus,
  onBlur,
}: {
  editLabel?: string;
  editor: ComposerPresentation;
  editable?: boolean;
  selectionRequest: ComposerSelection | undefined;
  onSelection: (selection: ComposerSelection) => void;
  onEdit: (text: string) => void;
  onRemove: (span: Span) => void;
  onOpen: ((handle: string) => void) | undefined;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const c = usePalette();
  const fontFamily = useComposerResourceFont();
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  const selection = useRef<ComposerSelection>({ start: 0, end: 0 });
  const touch = useRef<{ x: number; y: number; time: number } | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelTap = () => {
    touch.current = undefined;
    clearTimeout(timer.current);
  };
  useEffect(() => () => clearTimeout(timer.current), [editor.text, onOpen]);
  useEffect(() => {
    if (selectionRequest) {
      selection.current = selectionRequest;
      ref.current?.setSelection(selectionRequest.start, selectionRequest.end);
    }
  }, [selectionRequest]);

  function finishTap(event: GestureResponderEvent) {
    const start = touch.current;
    cancelTap();
    if (
      !onOpen ||
      !start ||
      Date.now() - start.time > 300 ||
      Math.hypot(event.nativeEvent.pageX - start.x, event.nativeEvent.pageY - start.y) > 8
    )
      return;
    // EditText calculates the caret from the tap, including bidi, wrapping and scroll.
    // Its selection event can be delivered just after the touch event.
    timer.current = setTimeout(() => {
      const caret = selection.current;
      if (caret.start !== caret.end) return;
      const span = editor.spans.find((item) => item.start <= caret.start && caret.start < item.end);
      const handle = span && selectedBrowseHandle(span.item);
      if (handle) onOpen(handle);
    }, 50);
  }

  const actions = editor.spans.flatMap(({ item, label }) => [
    ...(onOpen && selectedBrowseHandle(item)
      ? [{ name: `open:${item.handle}`, label: composerMessages.openResource(label) }]
      : []),
    { name: `remove:${item.handle}`, label: composerMessages.removeResource(label) },
  ]);
  const runs: ReactNode[] = [];
  let cursor = 0;
  for (const span of editor.spans) {
    if (cursor < span.start) runs.push(editor.text.slice(cursor, span.start));
    runs.push(
      <Text key={span.item.handle} style={{ color: c.blue, fontWeight: "600" }}>
        <Text style={{ fontFamily, fontWeight: "400" }}>{span.glyph}</Text>
        {"\u00a0" + span.label}
      </Text>,
    );
    cursor = span.end;
  }
  if (cursor < editor.text.length) runs.push(editor.text.slice(cursor));

  return (
    <TextInput
      ref={ref}
      editable={editable}
      autoFocus={!!editLabel}
      accessibilityLabel={editLabel ?? composerMessages.textMessage}
      accessibilityHint={composerMessages.mentionHint}
      accessibilityActions={actions}
      onAccessibilityAction={(event) => {
        const name = event.nativeEvent.actionName;
        const separator = name.indexOf(":");
        if (separator < 0) return;
        const action = name.slice(0, separator);
        const handle = name.slice(separator + 1);
        const span = editor.spans.find(({ item }) => item.handle === handle);
        if (!span) return;
        if (action === "remove") onRemove(span);
        if (action === "open") {
          const detail = selectedBrowseHandle(span.item);
          if (detail) onOpen?.(detail);
        }
      }}
      placeholder={composerMessages.placeholder}
      placeholderTextColor={c.soft}
      underlineColorAndroid="transparent"
      cursorColor={c.ink}
      onFocus={onFocus}
      onBlur={() => {
        cancelTap();
        onBlur();
      }}
      onTouchStart={(event) => {
        cancelTap();
        touch.current = {
          x: event.nativeEvent.pageX,
          y: event.nativeEvent.pageY,
          time: Date.now(),
        };
      }}
      onTouchEnd={finishTap}
      onTouchCancel={cancelTap}
      onScroll={cancelTap}
      multiline
      textBreakStrategy="simple"
      maxLength={2000 + editor.spans.reduce((width, span) => width + span.body.length, 0)}
      onChangeText={(text) => {
        cancelTap();
        onEdit(text);
      }}
      onSelectionChange={(event) => {
        selection.current = event.nativeEvent.selection;
        onSelection(selection.current);
      }}
      style={[styles.input, { color: c.ink }]}
      {...(!editor.spans.length && { value: editor.text })}
    >
      {/* Android Fabric consumes Text children as attributed spans in the EditText. */}
      {editor.spans.length ? <Text>{runs}</Text> : undefined}
    </TextInput>
  );
}

const styles = StyleSheet.create({
  input: {
    backgroundColor: "transparent",
    borderWidth: 0,
    outlineWidth: 0,
    minHeight: 48,
    maxHeight: 140,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    textAlignVertical: "center",
  },
});
