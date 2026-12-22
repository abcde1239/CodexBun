import { quoteDragType, quoteText } from "../selection/selectionSnapshot";
import type { DragEvent } from "react";

export function composerDropHandlers(
  disabled: boolean,
  add: (files: File[]) => void,
  quote?: (text: string) => void,
) {
  return {
    onDragOver(event: DragEvent<HTMLFormElement>) {
      const transfer = event.dataTransfer;
      const files = transfer.types.includes("Files");
      if (!files && !transfer.types.includes(quoteDragType)) return;
      event.preventDefault();
      transfer.dropEffect = (files ? !disabled : !!quote) ? "copy" : "none";
    },
    onDrop(event: DragEvent<HTMLFormElement>) {
      const transfer = event.dataTransfer;
      const files = transferredFiles(transfer);
      if (files.length || transfer.types?.includes("Files")) {
        event.preventDefault();
        if (!disabled && files.length) add(files);
      } else if (transfer.types?.includes(quoteDragType)) {
        event.preventDefault();
        const text = transfer.getData(quoteDragType);
        if (text.trim()) quote?.(quoteText(text));
      }
    },
  };
}

export function transferredFiles(transfer: DataTransfer): File[] {
  const files = Array.from(transfer.files ?? []);
  if (files.length) return files;
  return Array.from(transfer.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}
