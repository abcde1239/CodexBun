import { validateComputerFrame } from "../../platform/computerFrame.ts";

function imageInput(prompt: string, dataUrl: string) {
  validateComputerFrame(dataUrl);
  return [
    {
      role: "user",
      content: [
        { type: "input_text", text: prompt },
        { type: "input_image", image_url: dataUrl },
      ],
    },
  ];
}

// Only a completed text response is accepted. No tool dispatcher or server-side continuation.
export async function requestResponseText(
  baseUrl: string,
  key: string,
  model: string,
  prompt: string,
  signal: AbortSignal,
  dataUrl?: string,
) {
  const response = await fetch(baseUrl + "/responses", {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: dataUrl === undefined ? prompt : imageInput(prompt, dataUrl),
      tools: [],
      tool_choice: "none",
      store: false,
      stream: false,
    }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("供应商请求失败，请检查供应商设置。");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 256 * 1024) {
      await reader.cancel();
      throw new Error("供应商返回的文本过大。");
    }
    chunks.push(value);
  }
  const invalid = () => new Error("供应商未返回完整的纯文本。");
  let result;
  try {
    result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid();
  }
  if (result?.status !== "completed" || !Array.isArray(result.output)) throw invalid();
  let text = "";
  for (const item of result.output) {
    if (item?.type === "reasoning") continue;
    if (item?.type !== "message" || item.role !== "assistant" || !Array.isArray(item.content))
      throw invalid();
    for (const part of item.content) {
      if (part?.type !== "output_text" || typeof part.text !== "string") throw invalid();
      text += part.text;
    }
  }
  if (!text.trim()) throw invalid();
  return text;
}
