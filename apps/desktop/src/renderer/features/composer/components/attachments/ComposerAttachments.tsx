import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { menuLabels as resourceLabels } from "@renderer/interactions/contextMenu/locale";
import { useState } from "react";
import { AttachmentFileIcon } from "@renderer/features/messages/components/AttachmentFileIcon";
import { ImagePreviewDialog } from "@renderer/features/messages/components/ImagePreviewDialog";
import type { useComposerAttachments } from "../../hooks/useComposerAttachments";
import { DraftFilePreview } from "./DraftFilePreview";

// CodexMonitor dd61b9a: ComposerAttachments.tsx (MIT notice in renderer/style.css).
// Draft thumbnails use validated data URLs, never native paths or remote previews.
export function ComposerAttachments({
  items,
  onRemove,
  disabled,
}: {
  items: ReturnType<typeof useComposerAttachments>["items"];
  onRemove: (id: string) => void;
  disabled: boolean;
}) {
  const [previewId, setPreviewId] = useState<string>();
  const preview = items.find(({ id }) => id === previewId);
  if (!items.length) return null;
  return (
    <div className="composer-attachments">
      {items.map((item) => {
        const { id } = item;
        const name = "url" in item ? item.name : item.file.name;
        return (
          <div
            className="composer-attachment"
            data-kind={"url" in item ? "image" : "file"}
            key={id}
          >
            {"url" in item ? (
              <ResourceButton
                openLabel={resourceLabels.preview}
                copyText={name}
                removeItem={disabled ? undefined : () => onRemove(id)}
                imageName={name}
                type="button"
                className="composer-attachment-thumb"
                aria-label={`查看 ${name}`}
                aria-haspopup="dialog"
                title={name}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  setPreviewId(id);
                }}
              >
                <img src={item.url} alt="" draggable={false} />
              </ResourceButton>
            ) : (
              <ResourceButton
                openLabel={resourceLabels.preview}
                copyText={name}
                removeItem={disabled ? undefined : () => onRemove(id)}
                type="button"
                className="composer-file-preview"
                aria-label={`查看 ${name}`}
                aria-haspopup="dialog"
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  setPreviewId(id);
                }}
              >
                <span className="composer-file-cover" aria-hidden="true">
                  <AttachmentFileIcon name={name} />
                </span>
                <span className="composer-file-caption">
                  <AttachmentFileIcon name={name} />
                  <bdi className="composer-attachment-name" title={name}>
                    {name}
                  </bdi>
                </span>
              </ResourceButton>
            )}
            <button
              type="button"
              className="composer-attachment-remove"
              aria-label={`移除 ${name}`}
              data-hover-tag={`移除 ${name}`}
              disabled={disabled}
              onClick={() => onRemove(id)}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
              >
                <path d="m5 5 6 6m0-6-6 6" />
              </svg>
            </button>
          </div>
        );
      })}
      {preview &&
        ("url" in preview ? (
          <ImagePreviewDialog
            src={preview.url}
            name={preview.name}
            onClose={() => setPreviewId(undefined)}
          />
        ) : (
          <DraftFilePreview
            file={preview.file}
            size={preview.size}
            onClose={() => setPreviewId(undefined)}
          />
        ))}
    </div>
  );
}
