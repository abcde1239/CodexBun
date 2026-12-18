// An Explorer location is not a project-relative preview or a grant to read a file.
export function localLocation(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1024 || !/^[a-z]:[\\/]/i.test(value)) return;
  const parts = value.slice(3).replaceAll("\\", "/").split("/");
  if (!parts.at(-1)) parts.pop();
  if (
    !parts.length ||
    parts.length > 64 ||
    parts.some(
      (part) =>
        !part ||
        /[\p{Cc}\p{Cf}<>:"|?*]|[ .]$/u.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  )
    return;
  return value.slice(0, 2) + "\\" + parts.join("\\");
}
