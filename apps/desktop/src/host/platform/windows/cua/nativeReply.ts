type DriverRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): DriverRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as DriverRecord)
    : undefined;
}

export type NativeRpcReply = Readonly<{
  jsonrpc: "2.0";
  id: number;
  result?: DriverRecord;
  error?: DriverRecord;
}>;

export function parseNativeRpcReply(
  value: unknown,
  expectedId?: number,
): NativeRpcReply | undefined {
  const reply = record(value);
  if (!reply || reply.jsonrpc !== "2.0") throw new Error("Invalid native JSON-RPC envelope");
  if (!Object.hasOwn(reply, "id") && typeof reply.method === "string") return;
  const hasResult = Object.hasOwn(reply, "result");
  const hasError = Object.hasOwn(reply, "error");
  const result = hasResult ? record(reply.result) : undefined;
  const error = hasError ? record(reply.error) : undefined;
  if (
    expectedId === undefined ||
    reply.id !== expectedId ||
    Object.hasOwn(reply, "method") ||
    hasResult === hasError ||
    (!result && !(error && Number.isSafeInteger(error.code) && typeof error.message === "string"))
  )
    throw new Error("Invalid native JSON-RPC response");
  return reply as NativeRpcReply;
}

function failureFlags(state: DriverRecord) {
  const refused =
    state.effect === "refused" ||
    state.status === "refused" ||
    Boolean(state.refusal) ||
    state.committed === "not_committed";
  const failed =
    refused ||
    state.isError === true ||
    state.ok === false ||
    state.success === false ||
    state.status === "failed" ||
    state.status === "error";
  return { refused, failed };
}

/** Driver data is private to the host. Project it explicitly before constructing a tool result. */
export function parseNativeToolReply(raw: NativeRpcReply) {
  const result = raw.result ?? {};
  const structuredContent = record(result.structuredContent);
  const content = Array.isArray(result.content) ? (result.content as readonly unknown[]) : [];
  const text = content.flatMap((value) => {
    const part = record(value);
    return part?.type === "text" && typeof part.text === "string" ? [part.text] : [];
  });
  const images = content.flatMap((value) => {
    const part = record(value);
    return part?.type === "image" && typeof part.data === "string"
      ? [
          {
            data: part.data,
            mimeType: typeof part.mimeType === "string" ? part.mimeType : undefined,
          },
        ]
      : [];
  });
  const combined = text.join("\n").trimStart();
  let data: unknown;
  if (combined.startsWith("{") || combined.startsWith("[")) {
    try {
      data = JSON.parse(combined);
    } catch {
      // The complete text and each source block remain available on the internal receipt.
    }
  }
  const hasStructured = Object.hasOwn(result, "structuredContent");
  const value = hasStructured ? result.structuredContent : data;
  const state: DriverRecord = record(value) ?? {};
  const outer = failureFlags(result);
  const inner = failureFlags(state);
  const refused = outer.refused || inner.refused;
  const failed =
    raw.error !== undefined ||
    (hasStructured && !structuredContent && !Array.isArray(value)) ||
    outer.failed ||
    inner.failed;
  return {
    raw,
    structuredContent,
    content,
    text,
    images,
    data,
    value,
    state,
    refused,
    failed,
  };
}

export type NativeToolReply = ReturnType<typeof parseNativeToolReply>;

/** Evidence sufficient to release a navigation's do-not-replay guard. */
export function provesKeyNotSubmitted(
  state: DriverRecord,
  delivery: "background" | "foreground",
  outer?: DriverRecord,
) {
  const validRoute = (value: unknown) =>
    value === undefined ||
    value === "ax" ||
    value === "uia" ||
    value === "px" ||
    value === "acs" ||
    value === "atspi" ||
    value === "x11" ||
    value === "background" ||
    (delivery === "foreground" && value === "foreground");
  return (
    (state.status === "refused" ||
      state.effect === "refused" ||
      state.committed === "not_committed") &&
    (state.committed === "not_committed" || state.dispatched === false) &&
    [state, outer].every((row) => {
      if (!row) return true;
      return (
        validRoute(row.route) &&
        validRoute(row.path) &&
        (row.delivery_mode === undefined || row.delivery_mode === delivery) &&
        (row.code === undefined ||
          row.code === "background_unavailable" ||
          row.code === "input_refused") &&
        (row.reason_code === undefined ||
          row.reason_code === "background_unavailable" ||
          row.reason_code === "input_refused") &&
        (row.status === undefined ||
          row.status === "refused" ||
          row.status === "failed" ||
          row.status === "error") &&
        (row.effect === undefined || row.effect === "refused") &&
        (row.ok === undefined || row.ok === false) &&
        (row.success === undefined || row.success === false) &&
        (row.verified === undefined || row.verified === false) &&
        (row.committed === undefined || row.committed === "not_committed") &&
        (row.dispatched === undefined || row.dispatched === false) &&
        (row.partial === undefined || row.partial === false) &&
        (row.delivered_chars === undefined || row.delivered_chars === 0) &&
        (row.requested_chars === undefined ||
          (typeof row.requested_chars === "number" &&
            Number.isSafeInteger(row.requested_chars) &&
            row.requested_chars >= 0))
      );
    })
  );
}
