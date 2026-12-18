// Local UI diagnostics only: never stringify an entire RPC payload or stack trace.
export function workspaceError(hint: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const line = detail
    .trim()
    .split(/[\r\n]/, 1)[0]
    ?.slice(0, 240);
  return line ? `${hint}（${line}）` : hint;
}
