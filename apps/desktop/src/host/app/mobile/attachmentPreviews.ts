import { createHash } from "node:crypto";
import {
  isMobileMessageAttachment,
  type MobileFilePreview,
  type MobileMessageAttachment,
} from "@codexbun/mobile-protocol/chats";

export type AttachmentContent = { imageUrl: string } | { text: string } | { documentPath: string };
export type AttachmentPreviewSource =
  | MobileFilePreview
  | { relativePath: string; documentPath: string };
export type TimelineAttachment = (
  name: string,
  content?: AttachmentContent,
) => MobileMessageAttachment;
const attachmentHref = /^[a-f0-9-]{36}\.(txt|png|jpg|doc)$/;
const maxPreviewBytes = 48 * 1024 * 1024;

export function attachmentMetadata(
  name: string,
  content?: AttachmentContent,
): MobileMessageAttachment {
  const entry: MobileMessageAttachment = { name, mimeType: "application/octet-stream" };
  if (content && "text" in content) {
    entry.mimeType = "text/plain";
    if (content.text) entry.bytes = Buffer.byteLength(content.text);
  } else if (content && "imageUrl" in content) {
    const prefix = content.imageUrl.match(/^data:(image\/(?:png|jpeg));base64,/);
    if (prefix) {
      const padding = content.imageUrl.endsWith("==") ? 2 : content.imageUrl.endsWith("=") ? 1 : 0;
      entry.mimeType = prefix[1];
      entry.bytes = ((content.imageUrl.length - prefix[0].length) / 4) * 3 - padding;
    }
  }
  if (!isMobileMessageAttachment({ name, mimeType: entry.mimeType })) entry.name = "附件";
  return entry;
}

export function mobileAttachmentPreviews(identity: (...parts: string[]) => string) {
  const previews = new Map<string, { preview: AttachmentPreviewSource; bytes: number }>();
  let size = 0;

  function remove(ticket: string) {
    const old = previews.get(ticket);
    if (!old) return;
    size -= old.bytes;
    previews.delete(ticket);
  }

  function previewTicket(route: string, href: string) {
    return identity("attachment-preview", route, href);
  }

  function reference(
    route: string,
    attachment: MobileMessageAttachment,
    content: AttachmentContent,
    requestedHref?: string,
  ) {
    const suffix =
      "text" in content
        ? "txt"
        : "documentPath" in content
          ? "doc"
          : attachment.mimeType === "image/png"
            ? "png"
            : attachment.mimeType === "image/jpeg"
              ? "jpg"
              : undefined;
    if (!suffix || (requestedHref && !requestedHref.endsWith(`.${suffix}`))) return;
    const value =
      "text" in content
        ? content.text
        : "imageUrl" in content
          ? content.imageUrl
          : content.documentPath;
    if (value.length > maxPreviewBytes) return;
    const bytes = Buffer.byteLength(value);
    if (bytes > maxPreviewBytes) return;
    const digest = createHash("sha256").update(value).digest("hex");
    const href = `${identity("attachment-content", route, digest, attachment.name)}.${suffix}`;
    return { href, bytes };
  }

  return {
    attachment(route: string, name: string, content?: AttachmentContent): MobileMessageAttachment {
      const attachment = attachmentMetadata(name, content);
      if (!content) return attachment;
      const candidate = reference(route, attachment, content);
      if (!candidate) return attachment;
      const { href, bytes } = candidate;
      const ticket = previewTicket(route, href);
      remove(ticket);
      while (previews.size >= 256 || size + bytes > maxPreviewBytes) {
        const oldest = previews.keys().next().value;
        if (!oldest) return attachment;
        remove(oldest);
      }
      previews.set(ticket, { preview: { ...content, relativePath: attachment.name }, bytes });
      size += bytes;
      return { ...attachment, preview: { href, ticket } };
    },
    authorized(route: string, href: string, ticket: unknown): ticket is string {
      return (
        attachmentHref.test(href) &&
        typeof ticket === "string" &&
        ticket === previewTicket(route, href)
      );
    },
    read(ticket: string) {
      const entry = previews.get(ticket);
      if (!entry) return;
      previews.delete(ticket);
      previews.set(ticket, entry);
      return entry.preview;
    },
    match(
      route: string,
      href: string,
      attachment: MobileMessageAttachment,
      content: AttachmentContent,
    ) {
      if (reference(route, attachment, content, href)?.href === href)
        return { ...content, relativePath: attachment.name };
    },
    clear() {
      previews.clear();
      size = 0;
    },
  };
}
