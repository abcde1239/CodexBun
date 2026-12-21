import { chunkBytes, validateFileAttachments } from "@shared/composer/attachmentInput";
import { getDesktopRpc } from "../platform/electrobun";
const previews = new WeakMap<object, string>();
export function uploadPreview(file: object) {
  return previews.get(file);
}
export async function stageFile(
  file: File,
  mimeType: string,
  read: (blob: Blob) => Promise<string>,
  current: () => boolean,
) {
  const rpc = await getDesktopRpc();
  let id: string | undefined;
  let offset = 0;
  let base64 = "";
  try {
    while (current() && offset < file.size) {
      const url = await read(file.slice(offset, offset + chunkBytes));
      if (!current()) break;
      const chunk = url.slice(url.indexOf(",") + 1);
      if (!offset) base64 = chunk.slice(0, 10924);
      const ack = await rpc.request.stageAttachmentChunk({ id, offset, size: file.size, chunk });
      if ((id && ack.id !== id) || ack.offset !== Math.min(offset + chunkBytes, file.size)) break;
      id = ack.id;
      offset = ack.offset;
      if (offset === file.size && ack.digest) {
        if (!current()) break;
        const [attachment] = validateFileAttachments([
          {
            name: file.name,
            mimeType,
            base64: "",
            upload: { id, size: file.size, digest: ack.digest },
          },
        ]);
        previews.set(attachment, base64);
        return attachment;
      }
    }
    throw Error("Incomplete upload");
  } catch (error) {
    if (id)
      void rpc.request
        .stageAttachmentChunk({ id, offset, size: file.size, chunk: "", cancel: true })
        .catch(() => {});
    throw error;
  }
}

export async function discardDraftUpload(id: string) {
  try {
    const rpc = await getDesktopRpc();
    await rpc.request.stageAttachmentChunk({ id, offset: 0, size: 0, chunk: "", cancel: true });
  } catch {
    /* The host also reclaims abandoned uploads. */
  }
}
