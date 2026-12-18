import { presentationMessages } from "./messages.ts";

// This classifies explicit Markdown targets for the UI; the existing project-file
// service remains authoritative about file type, name, real path and project ownership.
export function projectMarkdownTarget(
  href: string,
  workspacePath?: string,
): {
  path?: string;
  outsidePath?: string;
  line?: number;
  endLine?: number;
  reason?: string;
} {
  if (!href || href.startsWith("#")) return {};
  const absoluteDrive = /^\/?[a-z]:[\\/]/i;
  if (/^file:\/\/\/(?!\/)/i.test(href)) href = href.slice(7);
  const unsupported = { reason: presentationMessages.fileLink.unsupported };
  const anchor = /(?:#L|:)([1-9]\d*)(?:-L?([1-9]\d*))?$/.exec(href);
  const line = anchor ? Number(anchor[1]) : undefined;
  const endLine = anchor?.[2] ? Number(anchor[2]) : undefined;
  if (endLine && (!Number.isSafeInteger(endLine) || endLine < line!)) return unsupported;
  if (line && !Number.isSafeInteger(line)) return unsupported;
  if (anchor) href = href.slice(0, anchor.index);
  if (/[?#]/.test(href)) return unsupported;
  let path: string;
  try {
    path = decodeURIComponent(href).replaceAll("\\", "/");
  } catch {
    return unsupported;
  }
  if (!absoluteDrive.test(path) && /^[a-z][a-z\d+.-]*:/i.test(path)) return {};
  if (path.startsWith("//") || /[\p{Cc}\p{Cf}]/u.test(path)) return unsupported;
  if (absoluteDrive.test(path) || path.startsWith("/")) {
    const windows = absoluteDrive.test(path);
    if (windows) path = path.replace(/^\//, "");
    const base = workspacePath?.replaceAll("\\", "/").replace(/\/+$/, "");
    if (
      base === undefined ||
      !(windows
        ? path.toLowerCase().startsWith(`${base.toLowerCase()}/`)
        : path.startsWith(`${base}/`))
    )
      return {
        reason: presentationMessages.fileLink.outsideProject,
        outsidePath: path,
        line,
        endLine,
      };
    path = path.slice(base.length + 1);
  }
  path = path.replace(/^(?:\.\/)+/, "");
  const parts = path.split("/");
  if (parts.includes(".."))
    return { reason: presentationMessages.fileLink.crossesProjectDirectory };
  if (parts.some((s) => !s || s === "." || /[<>:"|?*]/.test(s))) return unsupported;
  return { path, line, endLine };
}
