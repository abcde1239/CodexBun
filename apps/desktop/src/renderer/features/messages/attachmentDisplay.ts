import type { ComposerFileAttachment } from "@shared/composer/attachmentInput";
import type { RestoredTurn } from "@shared/conversation/conversation";

export function fileAttachmentLabels(
  files?: readonly ComposerFileAttachment[],
): RestoredTurn["fileAttachments"] {
  return files?.length ? files.map(({ name }, index) => ({ name, index })) : undefined;
}

export function inlineImageLabels(images?: readonly string[], names?: readonly string[]) {
  return images?.length
    ? images.map((url, index) => ({ url, index, name: names?.[index] ?? `附件 ${index + 1}` }))
    : undefined;
}
