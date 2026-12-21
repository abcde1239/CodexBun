import { uploadPreview } from "@renderer/services/conversations/stageFile";
import { hasProgramHeader, isProgramName } from "@codexbun/presentation/executablePreview";
import { locale } from "@codexbun/presentation/locale";
import { AttachmentPreviewDialog } from "@renderer/features/messages/components/ImagePreviewDialog";
import type { ComposerFileAttachment } from "@shared/composer/attachmentInput";

const previewBytes = 8 * 1024;

function textExcerpt(file: ComposerFileAttachment, size: number) {
  if (isProgramName(file.name)) return;
  if (
    !/^text\//iu.test(file.mimeType) &&
    !/^application\/(?:json|xml|x-ndjson)$/iu.test(file.mimeType) &&
    !/\.(?:txt|md|csv|tsv|log|jsonl?|xml|ya?ml|toml|ini|html?|css|tsx?|jsx?|py|rs|sh|ps1|sql)$/iu.test(
      file.name,
    )
  )
    return;
  const encoded = file.upload ? uploadPreview(file) : file.base64;
  if (encoded === undefined) return;
  const prefix = atob(encoded.slice(0, 4 * Math.ceil(previewBytes / 3))).slice(0, previewBytes);
  const bytes = Uint8Array.from(prefix, (byte) => byte.charCodeAt(0));
  if (hasProgramHeader(bytes)) return;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: size > previewBytes,
    });
    if (!/\p{Cc}/u.test(text.replace(/[\t\r\n]/g, ""))) return text;
  } catch {
    return;
  }
}

export function DraftFilePreview({
  file,
  size,
  onClose,
}: {
  file: ComposerFileAttachment;
  size: number;
  onClose: () => void;
}) {
  const excerpt = textExcerpt(file, size);
  return (
    <AttachmentPreviewDialog label="文件附件预览" onClose={onClose}>
      <div className="draft-file-preview">
        <h2>
          <bdi>{file.name}</bdi>
        </h2>
        <p>
          <bdi>{file.mimeType}</bdi> · {size.toLocaleString(locale)} 字节
        </p>
        {excerpt !== undefined && (
          <>
            {size > previewBytes && <p>仅显示开头 {previewBytes / 1024} KiB。</p>}
            <pre dir="auto" tabIndex={0} role="region" aria-label="文件文本预览">
              {excerpt || "空文本文件"}
            </pre>
          </>
        )}
      </div>
    </AttachmentPreviewDialog>
  );
}
