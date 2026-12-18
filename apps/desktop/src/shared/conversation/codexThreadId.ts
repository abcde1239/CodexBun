const threadIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function isCodexThreadId(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && threadIdPattern.test(value);
}
