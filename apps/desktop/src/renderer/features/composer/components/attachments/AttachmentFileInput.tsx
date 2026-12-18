import type { DragEvent, Ref } from "react";

export function AttachmentFileInput({
  inputRef,
  disabled,
  add,
}: {
  inputRef: Ref<HTMLInputElement>;
  disabled: boolean;
  add: (files: File[]) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      hidden
      multiple
      disabled={disabled}
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (!disabled && files.length) add(files);
      }}
    />
  );
}

export function acceptFileDrop(event: DragEvent, disabled: boolean) {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = disabled ? "none" : "copy";
}

export function transferredFiles(transfer: DataTransfer): File[] {
  const files = Array.from(transfer.files);
  if (files.length) return files;
  return Array.from(transfer.items ?? []).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}
