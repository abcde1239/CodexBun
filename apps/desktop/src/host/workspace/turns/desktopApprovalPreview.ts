export function desktopApprovalPreviewError(message: string) {
  if (message.length > 1000) return "confirmation_preview_too_long";
  if (message.split(/\r?\n/).length > 16) return "confirmation_preview_too_many_lines";
  return undefined;
}
