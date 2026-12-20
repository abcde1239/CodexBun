export function validModel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    value.trim() === value &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)
  );
}

export async function readProviderModels(baseUrl: string, apiKey: string, owner?: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = owner ? AbortSignal.any([owner, timeout]) : timeout;
  const url = new URL(baseUrl + "/models");
  const models = new Set<string>();
  const cursors = new Set<string>();
  let bytes = 0;
  for (;;) {
    let payload: { data?: unknown; has_more?: boolean; last_id?: string };
    try {
      const response = await fetch(url, {
        headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("HTTP " + response.status);
      }
      if (!response.body) throw new Error();
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.length;
        if (bytes > 2 * 1024 * 1024) {
          await reader.cancel();
          throw new Error();
        }
        chunks.push(item.value);
      }
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      const status =
        error instanceof Error && /^HTTP \d{3}$/.test(error.message)
          ? "（" + error.message + "）"
          : "";
      throw new Error("无法获取供应商模型列表" + status + "，请检查基础地址和密钥后重试。");
    }
    if (!Array.isArray(payload?.data)) throw new Error("供应商未返回兼容的模型列表。");
    for (const entry of payload.data) if (validModel(entry?.id)) models.add(entry.id);
    if (models.size > 4096) throw new Error("供应商模型列表过大。");
    if (payload.has_more !== true) break;
    const cursor = payload.last_id ?? payload.data.at(-1)?.id;
    if (!validModel(cursor) || cursors.has(cursor) || cursors.size >= 64)
      throw new Error("供应商模型分页无效。");
    cursors.add(cursor);
    url.searchParams.set("after", cursor);
  }
  if (!models.size) throw new Error("供应商尚未返回可选模型，请检查地址或稍后重试。");
  return [...models];
}
