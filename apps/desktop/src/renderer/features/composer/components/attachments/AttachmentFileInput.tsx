import type { Ref } from "react";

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
