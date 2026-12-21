import { attachmentChunkChars, type ChatOptions } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { request } from "./request";

// Staging never submits a message. Keep the original attachment body for legacy relays.
export async function prepareChatBody(
  b: Binding,
  thread: string,
  { op, text, options }: { op: string; text: string; options: ChatOptions },
  supported: boolean,
  isCurrent: () => boolean,
) {
  if (
    !supported ||
    !options.attachments ||
    options.attachments.reduce((total, file) => total + file.base64.length, 0) <=
      attachmentChunkChars
  )
    return { op, text, options };
  const { attachments, ...rest } = options;
  // Preserve the legacy JSON wire format without building a second full payload.
  function* chunks(files: NonNullable<ChatOptions["attachments"]>) {
    let pending = "[";
    for (const [index, { name, mimeType, base64 }] of files.entries()) {
      pending += `${index ? "," : ""}{"name":${JSON.stringify(name)},"mimeType":${JSON.stringify(mimeType)},"base64":"`;
      for (let start = 0; start < base64.length; start += attachmentChunkChars) {
        pending += base64.slice(start, start + attachmentChunkChars);
        while (pending.length >= attachmentChunkChars) {
          yield pending.slice(0, attachmentChunkChars);
          pending = pending.slice(attachmentChunkChars);
        }
      }
      pending += '"}';
    }
    pending += "]";
    for (let i = 0; i < pending.length; i += attachmentChunkChars)
      yield pending.slice(i, i + attachmentChunkChars);
  }
  let id: string | undefined;
  const uploadPath = `/v1/threads/${thread}/attachment-chunks`;
  try {
    let offset = 0;
    for (const chunk of chunks(attachments)) {
      if (!isCurrent()) throw new Error("binding changed");

      const ack = await request<{ id: string; offset: number }>(b, uploadPath, {
        id,
        op,
        offset,
        chunk,
      });
      if (
        !ack ||
        typeof ack.id !== "string" ||
        ack.id.length !== 36 ||
        (id && ack.id !== id) ||
        ack.offset !== offset + chunk.length
      )
        throw new Error("Incomplete attachment upload");
      id = ack.id;
      offset = ack.offset;
    }
    if (!isCurrent()) throw new Error("binding changed");
    return { op, text, options: rest, uploadId: id };
  } catch (error) {
    if (id && isCurrent()) void request(b, uploadPath, { id, op, cancel: true }).catch(() => {});
    throw error;
  }
}
